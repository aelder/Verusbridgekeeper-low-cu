# Fewer requests to the Ethereum provider

These changes decrease the number of requests that Bridgekeeper sends to its Ethereum provider. The base is `VerusCoin/Verusbridgekeeper` version 1.0.8 at commit `74505c1`. In a test of 20 minutes, the usage went from 4,959 to 424 compute units each minute. This document writes CU for compute unit, and keeper for the Bridgekeeper process.

This document describes only the changes. For installation and operation, see [README.md](README.md).

## The problem

We measured one keeper on Ethereum Mainnet for 20 minutes. The provider was Alchemy. The keeper used 4,959 CU each minute, which is 214 million CU each month. The free allowance of the provider is 30 million CU each month. The keeper used the free allowance in 4.2 days. A keeper that cannot send requests cannot do the duties of a notary.

The keeper sent most of its requests for data that it already had.

| Source | CU each minute | Share | Cause |
| --- | ---: | ---: | --- |
| `getbestproofroot` fetches six final blocks again | 2,332 | 47.0% | The keeper fetched the block for each of the 7 proof roots in each command. |
| New block messages | 770 | 15.5% | Each message costs 154 CU. The keeper uses four values from it. |
| `getbestproofroot` fetches the block at head minus 30 | 668 | 13.5% | The keeper fetched this block two times in each command. |
| `getexports` | 655 | 13.2% | A fault stopped the keeper from using its stored result. |
| `getlastimportfrom` | 469 | 9.5% | The keeper read the full notary list one time each minute. |
| Other | 65 | 1.3% | |

The keeper compared its stored copy of a final block with the fetched block 2,331 times. The two were the same 2,331 times.

## The changes

There are seven changes. All of them are in `ethInteractor.js`. Six changes are always on. Change B is optional and is off by default.

| Change | What the keeper does now | Calculated decrease in CU each minute |
| --- | --- | ---: |
| 1 | It does not fetch a final block again after it confirmed the stored copy. | 2,329 |
| 2 | It fetches the block at head minus 30 one time in each command. | 333 |
| 3 | It applies the rules of Change 1 to the end block of `getexports`. | 59 |
| A | It uses the stored result of `getexports`. | 591 |
| B | It gets the head with a timed block fetch. | 650 |
| C | It reads only its own entry in the notary list. | 345 |
| D | It fetches the block at head minus 30 one time for each new head. | 279 |

### Change 1. Do not fetch a final block again

The keeper stores the proof root that it calculates from each block. This is the stored copy. Before the change, the keeper fetched the block for each proof root in each `getbestproofroot` command. It then compared the fetched block with the stored copy.

The change has these rules:

1. The keeper asks the provider for the newest final block one time every 6 minutes. It keeps the height of this block.
2. A block is final for the keeper when its height is at or below that height.
3. The keeper uses that height only when it is 32 blocks or more behind the head.
4. A stored copy is confirmed when the keeper compared it with a fetched block while the block was final.
5. For a confirmed stored copy, the keeper does not fetch the block. It compares the proof root from `verusd` with the stored copy.
6. For all other proof roots, the keeper fetches the block as before.

The rules have these reasons:

- A final block does not change. A second fetch from the same provider gives no new evidence.
- A fixed depth is not a safe rule. In May 2023, Ethereum made no block final for more than one hour. With rule 2, no new block becomes final for the keeper during such an event.
- Ethereum makes a block final 64 blocks or more behind the head. A height nearer to the head comes from a node that does not report final blocks correctly. Rule 3 rejects such a height.
- Rule 4 prevents an error when Ethereum replaces a block after the keeper stored the first copy.

If the provider gives no final block, or the keeper does not know the head, the keeper fetches each block as before.

The keeper keeps the confirmed marks in memory. After a restart, it fetches each final block two times. The first fetch gives the stored copy. The second fetch confirms it.

### Change 2. Fetch the block at head minus 30 one time in each command

The `getbestproofroot` command needs the proof root of the block at head minus 30 for two values. Before the change, the keeper fetched the block one time for each value. Now it uses one fetch for the two values.

### Change 3. Apply the rules of Change 1 to getexports

The `getexports` command fetches the block at the end of the export range to get its block hash. Now the keeper confirms the stored block hash one time after the block is final. After that, it does not fetch the block.

### Change A. Repair the stored result of getexports

The keeper stores the result of each `getexports` command. It must use the stored result when the command input and the block hash of the end block are the same as before.

The keeper did not use the stored result. It stored the block hash as JSON text, with quotation marks. It compared this text with a block hash that has no quotation marks. The comparison was always false, so each command sent 7 contract reads and 1 proof request. The fault came with commit `29f5b0e` of 22 September 2026.

Now the keeper reads the stored block hash as JSON before the comparison. It calculates the result again when the command input or the block hash of the end block changes. It also does this after it deletes the stored result. The usage of `getexports` goes from 596 to 5 CU each minute.

### Change B. Get the head with a timed block fetch

To use Change B, set the environment variable `BRIDGEKEEPER_POLL_HEAD` to `1` before you start the keeper.

```shell
BRIDGEKEEPER_POLL_HEAD=1 yarn start -log
```

The provider sends one new block message for each new block, and each message costs 154 CU. The keeper uses the block number, the time, the block hash and the block hash of the block before. A block fetch for the latest block gives the same four values and costs 20 CU.

Ethereum has one slot every 12 seconds, and each slot has a maximum of one block. With Change B, the keeper does these steps:

1. It does not subscribe to new block messages.
2. It fetches the latest block 2 seconds after the start of each slot.
3. If the head is the same as before, it fetches the latest block again 4 seconds after the start of the slot.

The keeper compares each new head with the last head:

- If the new head is the next block and it connects to the last head, the keeper continues.
- If the keeper did not see one or more blocks, it fetches those blocks and makes sure that they connect to the last head. It fetches a maximum of 32 blocks.
- If the new head is an older head that the keeper accepted before, the keeper ignores it. Such a head comes from a provider node that is behind.
- In all other cases, Ethereum replaced a block. The keeper deletes all stored copies, stored results and confirmed marks.

The last case includes a new head that has the same block number as the last head, or a lower block number. The check on new block messages does not find these two cases.

Change B has these effects on operation:

- The keeper gets a new block 2 to 4 seconds after the start of its slot. The head that `getinfo` gives to `verusd` can be 4 seconds older than before.
- The keeper calculates the slot times from the time of the last head and from its own clock. An incorrect clock moves the fetch times.

Without Change B, the test keeper used 45.5 million CU each month. This is more than the free allowance.

### Change C. Do not read the full notary list each minute

One time each minute, the `getlastimportfrom` command finds the entry of this keeper in the notary list of the contract. Before the change, the keeper read all 15 entries of the list and then its own address data. These were 16 contract reads.

Now the keeper reads the full notary list at the start. After that, it reads its own entry and its own address data each minute. These are 2 contract reads. If one of them gives a different result, the keeper reads the full notary list again. The usage of `getlastimportfrom` goes from 469 to 124 CU each minute.

A keeper that has an Ethereum account and no entry in the notary list continues to read the full list each minute.

### Change D. Fetch the block at head minus 30 one time for each new head

After Change 2, the keeper fetched the block at head minus 30 one time in each `getbestproofroot` command. This was 16.65 fetches each minute. The head changes 5 times each minute, and the block at head minus 30 changes only when the head changes.

Now the keeper keeps the proof root of this block together with the block hash of the head. It fetches the block again when the block hash of the head changes.

The keeper compares the block hash of the head and not the block number. Ethereum can replace the head with a different block that has the same block number.

## What does not change

- The keeper fetches each block that is not final in each command.
- The keeper compares the state root, the block hash, the power and the gas price of each proof root in each command.
- The keeper sends the connection check before each command.
- The functions that send transactions to Ethereum do not change.

The keeper deletes all stored copies, stored results and confirmed marks in three cases:

- The keeper finds that Ethereum replaced a block.
- Ethereum removes a notarization event that the keeper received before.
- The keeper restores the connection to the provider.

## Measured result

We applied the seven changes to a test keeper. A script sent it the same commands at the rates of the first measurement. Each run was 20 minutes.

| Source | Before, CU each minute | All changes except B | All seven changes |
| --- | ---: | ---: | ---: |
| `getbestproofroot` | 3,054 | 200 | 200 |
| New block messages, or block fetches for the latest block | 770 | 770 | 140 |
| `getexports` | 655 | 0 | 0 |
| `getlastimportfrom` | 469 | 74 | 74 |
| `getnotarizationdata` | 10 | 10 | 10 |
| Total | 4,959 | 1,054 | 424 |
| Million CU each month | 214.2 | 45.5 | 18.3 |
| Share of the free allowance | 714% | 152% | 61% |

The test keeper gave 366 `getbestproofroot` answers in each run. Each answer accepted all 7 proof roots and gave the same best proof root.

The test keeper had no Ethereum account. A notary also reads its own entry and its own address data each minute, which adds 52 CU each minute. The calculated usage for a notary is 476 CU each minute. This is 20.6 million CU each month, or 69% of the free allowance.

## Limits of the result

- The changes are not yet in operation on a keeper that `verusd` uses. The test keeper received commands from a script.
- The runs contained no import, no transaction and no replaced block. A period with imports or notarizations uses more CU.
- Each run was 20 minutes. Each restart causes more requests for the first minutes.
- The measurement did not include Change C. Unit tests examine it.
- Three corrections came after the measurement. They are rule 3 of Change 1, the older head rule of Change B, and a check of the head time. Unit tests examine them.
- We did not test how `verusd` operates when the head is 4 seconds older.
- Change A assumes that the contract gives the same exports for the same command input and the same end block. We did not examine the contract source.
- If Ethereum replaces a final block, a block fetch does not protect the bridge.
- We calculated the CU values from the public cost table of the provider. Compare them with the usage page of the provider.

## Code size

All the code changes are in `ethInteractor.js`. They add 203 lines and remove 37 lines in a file that had 2,978 lines. They add no file and no dependency. The line counts include comments and empty lines.

| Part | Lines added | Lines removed | Functions |
| --- | ---: | ---: | --- |
| Change 1 | 53 | 20 | `getFinalizedHeight`, `recheckCachedProofRoot`, `getProofRoot`, `checkProofRoot` |
| Changes 2 and D | 15 | 7 | `getBestProofRoot` |
| Changes 3 and A | 20 | 3 | `getExports` |
| Change B | 77 | 1 | `nextHeadPollDelay`, `scheduleHeadPoll`, `pollHead`, `headConnects`, `eventListener` |
| Change C | 20 | 3 | `resolveAndCacheNotaryContext`, `isActiveMappingFor` |
| Deletion of stored data | 18 | 3 | `clearBlockCaches`, `forgetConfirmedBlocks`, `init` |
| Total | 203 | 37 | |

## Tests and the request counter

The branch `reduce-provider-requests` does not contain the unit tests for the changes or the request counter. They are on the branch `reduce-provider-requests-testing`. That branch adds these items:

- The file `test/unit/requestSaving.test.js`, which contains 11 unit tests for the changes.
- The file `rpcStats.js`, which is the request counter that made the measurements in this document. It counts requests and does not change them.
- Functions in `ethInteractor.js` that give the unit tests access to the state of the module.

The other code in `ethInteractor.js` is the same on the two branches.
