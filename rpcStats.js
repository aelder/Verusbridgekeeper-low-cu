'use strict';
// Optional diagnostic. Counts the Ethereum JSON-RPC requests that Bridgekeeper sends, grouped by the
// keeper command that caused them. It only observes: it never changes, delays or drops a request.
// Off unless the BRIDGEKEEPER_RPC_STATS environment variable names a file. Each minute one JSON line
// is appended to that file.
const fs = require('fs');
const { AsyncLocalStorage } = require('node:async_hooks');

const statsFile = process.env.BRIDGEKEEPER_RPC_STATS;
const enabled = Boolean(statsFile);
const commandScope = new AsyncLocalStorage();
const FLUSH_MS = 60000;
const MAX_TRACKED_HEIGHTS = 500;

let headHeight = null;
let windowStart = Date.now();
let stats = emptyStats();
let flushTimer;

function emptyStats() {
    return { commands: {}, requests: {}, blockFetches: {}, heights: {}, events: {}, notifications: {} };
}

function bump(group, key, by = 1) {
    group[key] = (group[key] || 0) + by;
}

function depthBucket(height) {
    if (headHeight == null) return 'head unknown';
    const depth = headHeight - height;
    if (depth <= 64) return 'depth 0-64';
    if (depth <= 256) return 'depth 65-256';
    if (depth <= 7200) return 'depth 257-7200';
    return 'depth over 7200';
}

function record(payload) {
    if (!payload || typeof payload.method !== 'string') return;
    const command = commandScope.getStore() || 'background';
    stats.requests[command] = stats.requests[command] || {};
    bump(stats.requests[command], payload.method);

    if (payload.method === 'eth_getBlockByNumber') {
        const tag = payload.params && payload.params[0];
        if (typeof tag === 'string' && tag.startsWith('0x')) {
            const height = parseInt(tag, 16);
            bump(stats.blockFetches, `${command} | ${depthBucket(height)}`);
            if (stats.heights[height] !== undefined || Object.keys(stats.heights).length < MAX_TRACKED_HEIGHTS) {
                bump(stats.heights, height);
            }
        } else {
            bump(stats.blockFetches, `${command} | ${tag}`);
        }
    }
}

function flush() {
    const now = Date.now();
    const line = JSON.stringify({ time: new Date(now).toISOString(), seconds: (now - windowStart) / 1000, head: headHeight, ...stats });
    stats = emptyStats();
    windowStart = now;
    fs.appendFile(statsFile, line + '\n', () => {});
}

// Wraps provider.send so every outgoing request is counted, and listens for subscription notifications.
exports.attach = (provider) => {
    if (!enabled || !provider || provider.__rpcStatsAttached) return;
    provider.__rpcStatsAttached = true;

    const send = provider.send;
    provider.send = function (payload, callback) {
        try {
            (Array.isArray(payload) ? payload : [payload]).forEach(record);
        } catch (_error) { /* counting must never affect a request */ }
        return send.call(this, payload, callback);
    };

    provider.on('data', (message) => {
        try {
            const result = message && message.params && message.params.result;
            const type = result && result.parentHash ? 'newHeads' : 'logs';
            if (type === 'newHeads' && result.number) headHeight = parseInt(result.number, 16);
            stats.notifications[type] = stats.notifications[type] || { count: 0, bytes: 0 };
            stats.notifications[type].count++;
            stats.notifications[type].bytes += JSON.stringify(message).length;
        } catch (_error) { /* ignore */ }
    });

    if (!flushTimer) {
        flushTimer = setInterval(flush, FLUSH_MS);
        flushTimer.unref();
    }
};

// Returns a function that runs `fn` so that the requests it sends are counted against `command`.
exports.forCommand = (command) => {
    if (!enabled) return (fn) => fn();
    bump(stats.commands, command);
    return (fn) => commandScope.run(command, fn);
};

exports.event = (name, by = 1) => {
    if (enabled) bump(stats.events, name, by);
};

exports.enabled = enabled;
exports.flush = () => { if (enabled) flush(); };
