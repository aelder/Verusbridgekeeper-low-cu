'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const interactor = require('../../ethInteractor.js');
const cache = require('../../cache/apicalls.js');
const constants = require('../../constants.js');
const { _internal } = interactor;

const hash = (byte) => '0x' + byte.repeat(32);
const reversed = (hex) => hex.slice(2).match(/../g).reverse().join('');
const block = (number, byte, parentByte = '00') =>
    ({ number, hash: hash(byte), parentHash: hash(parentByte), stateRoot: hash('5' + byte[1]), timestamp: 1000 + number * 12 });
const proofRootOf = (b) => ({ height: b.number, blockhash: reversed(b.hash), stateroot: reversed(b.stateRoot), power: '0', gasprice: '1.00000000' });

// A fake provider. `blocks` maps a height or tag to a block; a missing 'finalized' entry makes that request fail.
function useChain(blocks, state = {}) {
    const fetched = [];
    const web3 = { eth: {
        net: { isListening: async () => true },
        getBlock: async (tag) => {
            fetched.push(tag);
            if (blocks[tag] === undefined) throw new Error('unknown block ' + tag);
            return blocks[tag];
        },
    } };
    _internal.setStateForTest({ web3, settings: {}, finalizedHeight: null, finalizedHeightTime: 0, lastblocknumber: 1000, ...state });
    return fetched;
}

test.before(() => Promise.all([cache.initApiCache(), cache.initBlockCache()]));
test.beforeEach(() => Promise.all([_internal.clearBlockCaches(), cache.clearCachedApis()]));

test('a cached proof root of a final block is fetched once more, then never again', async () => {
    const b = block(100, 'aa');
    const fetched = useChain({ 100: b, finalized: { number: 150 } });
    const cached = JSON.stringify(proofRootOf(b));

    assert.equal((await _internal.recheckCachedProofRoot(100, cached, 't')).cachedBlock, cached);
    assert.deepEqual(fetched, ['finalized', 100]);
    assert.equal((await _internal.recheckCachedProofRoot(100, cached, 't')).cachedBlock, cached);
    assert.deepEqual(fetched, ['finalized', 100], 'no request after the block is confirmed');

    await _internal.clearBlockCaches();
    await _internal.recheckCachedProofRoot(100, cached, 't');
    assert.deepEqual(fetched, ['finalized', 100, 100], 'fetched again after the caches are cleared');
});

test('a cached proof root of a block that is not final is fetched every time', async () => {
    const b = block(200, 'aa');
    const cached = JSON.stringify(proofRootOf(b));

    let fetched = useChain({ 200: b, finalized: { number: 150 } });
    await _internal.recheckCachedProofRoot(200, cached, 't');
    await _internal.recheckCachedProofRoot(200, cached, 't');
    assert.deepEqual(fetched, ['finalized', 200, 200]);

    fetched = useChain({ 200: b });
    await _internal.recheckCachedProofRoot(200, cached, 't');
    await _internal.recheckCachedProofRoot(200, cached, 't');
    assert.deepEqual(fetched, ['finalized', 200, 200], 'a node with no finalized block changes nothing');
});

test('a finalized height near the head, or with no known head, confirms nothing', async () => {
    const b = block(100, 'aa');
    const cached = JSON.stringify(proofRootOf(b));

    // 31 blocks behind the head: a node that reports finality correctly is never this near.
    let fetched = useChain({ 100: b, finalized: { number: 100 } }, { lastblocknumber: 131 });
    await _internal.recheckCachedProofRoot(100, cached, 't');
    await _internal.recheckCachedProofRoot(100, cached, 't');
    assert.deepEqual(fetched, ['finalized', 100, 100]);

    fetched = useChain({ 100: b, finalized: { number: 100 } }, { lastblocknumber: null });
    await _internal.recheckCachedProofRoot(100, cached, 't');
    await _internal.recheckCachedProofRoot(100, cached, 't');
    assert.deepEqual(fetched, ['finalized', 100, 100], 'head not known');

    fetched = useChain({ 100: b, finalized: { number: 100 } }, { lastblocknumber: 132 });
    await _internal.recheckCachedProofRoot(100, cached, 't');
    await _internal.recheckCachedProofRoot(100, cached, 't');
    assert.deepEqual(fetched, ['finalized', 100], '32 blocks behind the head is accepted');
});

test('a cached proof root that differs from the chain is dropped and not confirmed', async () => {
    const fetched = useChain({ 100: block(100, 'bb'), finalized: { number: 150 } });
    const cached = JSON.stringify(proofRootOf(block(100, 'aa')));

    assert.equal((await _internal.recheckCachedProofRoot(100, cached, 't')).cachedBlock, null);
    assert.equal((await _internal.recheckCachedProofRoot(100, cached, 't')).cachedBlock, null);
    assert.deepEqual(fetched, ['finalized', 100, 100]);
});

test('getBestProofRoot fetches the block at head - 30 once for each head hash', async () => {
    const stable = block(970, 'aa');
    const fetched = useChain({ 970: stable, finalized: { number: 900 } },
        { lastblocknumber: 1000, lastblockhash: hash('c1') });
    await cache.setCachedBlock(proofRootOf(stable), '970');

    const first = await interactor.getBestProofRoot([{ proofroots: [] }]);
    assert.equal(first.result.laststableproofroot.blockhash, reversed(stable.hash));
    assert.deepEqual(first.result.latestproofroot, first.result.laststableproofroot);
    await interactor.getBestProofRoot([{ proofroots: [] }]);
    assert.deepEqual(fetched, ['finalized', 970], 'same head: no second fetch');

    // The head is replaced by another block with the same number.
    _internal.setStateForTest({ lastblockhash: hash('c2') });
    await interactor.getBestProofRoot([{ proofroots: [] }]);
    assert.deepEqual(fetched, ['finalized', 970, 970]);
});

test('getExports uses its cached result, and stops fetching the end block once it is final', async () => {
    const input = ['chain', 10, 100];
    const end = block(100, 'aa');
    const fetched = useChain({ 100: end, finalized: { number: 150 } });
    await Promise.all([
        cache.setCachedApi(input, 'lastgetExports'),
        cache.setCachedApi([{ height: 100 }], 'lastgetExportResult'),
        cache.setCachedApi(end.hash, 'lastgetExportsBlockHash'),
    ]);

    assert.deepEqual(await interactor.getExports(input), { result: [{ height: 100 }] });
    assert.deepEqual(fetched, ['finalized', 100]);
    assert.deepEqual(await interactor.getExports(input), { result: [{ height: 100 }] });
    assert.deepEqual(fetched, ['finalized', 100], 'no fetch once the end block is confirmed final');
});

test('getExports does not use the cached result when the end block hash differs', async () => {
    const input = ['chain', 10, 100];
    useChain({ 100: block(100, 'bb'), finalized: { number: 150 } });
    await Promise.all([
        cache.setCachedApi(input, 'lastgetExports'),
        cache.setCachedApi([{ height: 100 }], 'lastgetExportResult'),
        cache.setCachedApi(hash('aa'), 'lastgetExportsBlockHash'),
    ]);

    const reply = await interactor.getExports(input);
    assert.equal(reply.result.error, true, 'falls through to the contract, which this test does not provide');
});

function fakeDelegator(notaries, mains) {
    const reads = [];
    const read = (name, fn) => (arg) => ({ call: async () => { reads.push(name); return fn(arg); } });
    return { reads, methods: {
        notaries: read('notaries', (i) => notaries[i]),
        notaryAddressMapping: read('mapping', (iAddress) => ({ main: mains[iAddress], state: 1 })),
    } };
}

test('the notary entry is re-checked with 2 reads, and the list is scanned again when it changes', async () => {
    interactor.InteractorConfig.init('VRSC');
    const count = constants.NOTARY_COUNT.VRSC;
    const notaries = Array.from({ length: count }, (_, i) => '0xN' + i);
    const mains = Object.fromEntries(notaries.map((n, i) => [n, '0xmain' + i]));
    const delegator = fakeDelegator(notaries, mains);
    _internal.setStateForTest({ delegatorContract: delegator, account: { address: '0xMAIN3' },
        cachedNotaryIndex: null, cachedNotaryIAddress: null });

    await _internal.resolveAndCacheNotaryContext();
    assert.deepEqual(_internal.getNotaryContext(), { index: 3, iAddress: '0xN3' });
    assert.equal(delegator.reads.length, count + 4, 'first call scans the list');

    delegator.reads.length = 0;
    await _internal.resolveAndCacheNotaryContext();
    assert.deepEqual(delegator.reads.sort(), ['mapping', 'notaries']);
    assert.deepEqual(_internal.getNotaryContext(), { index: 3, iAddress: '0xN3' });

    // Our entry moves to index 5.
    [notaries[3], notaries[5]] = [notaries[5], notaries[3]];
    delegator.reads.length = 0;
    await _internal.resolveAndCacheNotaryContext();
    assert.deepEqual(_internal.getNotaryContext(), { index: 5, iAddress: '0xN3' });
    assert.ok(delegator.reads.length > count, 'the list is scanned again');

    // Our entry is removed.
    mains['0xN3'] = '0xother';
    await _internal.resolveAndCacheNotaryContext();
    assert.deepEqual(_internal.getNotaryContext(), { index: null, iAddress: null });
});

test('nextHeadPollDelay polls 2 s into a slot, again at 4 s, then waits for the next slot', () => {
    const head = 1_000_000;
    assert.equal(_internal.nextHeadPollDelay(head, null), 2000, 'no head yet');
    assert.equal(_internal.nextHeadPollDelay(head + 500, head), 13500, 'this slot has its block: next slot + 2 s');
    assert.equal(_internal.nextHeadPollDelay(head + 12000, head), 2000);
    assert.equal(_internal.nextHeadPollDelay(head + 14001, head), 1999, 'no block at 2 s: poll again at 4 s');
    assert.equal(_internal.nextHeadPollDelay(head + 16001, head), 9999, 'no block at 4 s: next slot + 2 s');
    assert.equal(_internal.nextHeadPollDelay(head - 1000, head), 3000, 'local clock behind the chain');
    assert.equal(_internal.nextHeadPollDelay(head, NaN), 2000, 'a head time that is not a number');
});

test('pollHead keeps the caches for a connected head and clears them for a replaced one', async () => {
    const stored = async () => (await cache.getCachedBlock('5')) != null;
    const head = (b) => { blocks.latest = b; blocks[b.number] = b; return _internal.pollHead(); };
    const blocks = {};
    const fetched = useChain(blocks, { lastblocknumber: null, lastblockhash: null, lasttimestamp: null });

    await head(block(10, 'a0'));
    await cache.setCachedBlock({ any: 1 }, '5');

    await head(block(11, 'a1', 'a0'));
    assert.equal(await stored(), true, 'next block that connects');

    fetched.length = 0;
    await _internal.pollHead();
    assert.deepEqual(fetched, ['latest'], 'same head: nothing else happens');

    blocks[12] = block(12, 'a2', 'a1');
    await head(block(13, 'a3', 'a2'));
    assert.equal(await stored(), true, 'a skipped block that connects');

    await head(block(13, 'b3', 'a2'));
    assert.equal(await stored(), false, 'same number, different hash');

    await cache.setCachedBlock({ any: 1 }, '5');
    await head(block(12, 'b2', 'a1'));
    assert.equal(await stored(), false, 'lower number');

    await cache.setCachedBlock({ any: 1 }, '5');
    await head(block(13, 'c3', 'ff'));
    assert.equal(await stored(), false, 'next number, wrong parent');

    await cache.setCachedBlock({ any: 1 }, '5');
    blocks[14] = block(14, 'd4', 'ff');
    await head(block(15, 'd5', 'd4'));
    assert.equal(await stored(), false, 'a skipped block that does not connect');
});

test('pollHead ignores an older head that it accepted before, and still finds a replaced block after it', async () => {
    const stored = async () => (await cache.getCachedBlock('5')) != null;
    const blocks = {};
    const fetched = useChain(blocks, { lastblocknumber: null, lastblockhash: null, lasttimestamp: null });
    const head = (b) => { blocks.latest = b; blocks[b.number] = b; return _internal.pollHead(); };
    const b10 = block(10, 'a0'), b11 = block(11, 'a1', 'a0'), b12 = block(12, 'a2', 'a1');

    await head(b10);
    await head(b11);
    await head(b12);
    await cache.setCachedBlock({ any: 1 }, '5');

    // A provider node that is behind answers with blocks 11 and 10 again.
    fetched.length = 0;
    await head(b11);
    await head(b10);
    assert.equal(await stored(), true, 'an older head of the same chain replaces nothing');
    assert.deepEqual(fetched, ['latest', 'latest']);

    fetched.length = 0;
    await head(block(13, 'a3', 'a2'));
    assert.equal(await stored(), true, 'the chain continues from block 12');
    assert.deepEqual(fetched, ['latest'], 'the last head stayed at block 12, so no block between is fetched');

    // The chain goes back to block 12, then block 13 is replaced.
    await head(b12);
    assert.equal(await stored(), true);
    await head(block(13, 'b3', 'a2'));
    assert.equal(await stored(), false, 'same number as the last head, hash not seen');

    // After a replaced block, the older heads are no longer trusted.
    await cache.setCachedBlock({ any: 1 }, '5');
    await head(b12);
    assert.equal(await stored(), false);
});
