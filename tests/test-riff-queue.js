const fs = require("fs");
const path = require("path");
const defaultPlugin = path.join(__dirname, "..", "src", "riff-discord-controls.js");
const code = fs.readFileSync(process.argv[2] || defaultPlugin, "utf8");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeEnv({ queue, isShuffle = false, order = [], queueIndex = -1, currentTrack = null, getTrack = null, commands = [] }) {
    const state = { queue, isShuffle, _shuffleOrder: order, _shuffleOrderPos: 0, queueIndex, queueHistory: [], currentTrack, currentTrackContext: "queue" };
    const posts = [];
    const urls = [];
    global.window = {
        state,
        addEventListener() { },
        playTrack() { }
    };
    class StorageShim { constructor() { this.map = new Map(); } getItem(k) { return this.map.get(k) ?? null; } setItem(k, v) { this.map.set(k, String(v)); } removeItem(k) { this.map.delete(k); } }
    global.Storage = StorageShim;
    global.localStorage = new StorageShim();
    global.document = { hidden: false, addEventListener() { }, querySelectorAll: () => [], getElementById: () => null, querySelector: () => null };
    global.Riff = {
        getTrack: getTrack || (() => currentTrack || queue[queueIndex] || null),
        isPlaying: () => true,
        audio: () => ({ duration: 1, currentTime: 0, volume: 1 }),
        shuffle: { isOn: () => isShuffle },
        queue: { get: () => queue.slice() },
        on() { return () => { }; },
        addStyle() { return () => { }; },
        storage: { get: (k, d) => d, set() { } },
        toast() { },
        query() { return null; },
        sameTrack: (a, b) => a && b && a.id === b.id,
        library: { favorites: () => [], history: () => [] }
    };
    global.fetch = async (url, options) => {
        const u = String(url);
        urls.push(u);
        if (u.includes("/riff/status")) return { ok: true, json: async () => ({ ok: true, service: "riff-controls" }) };
        if (u.includes("/riff/state")) {
            if (options && options.body) posts.push(JSON.parse(options.body));
            return { ok: true, json: async () => ({ ok: true }) };
        }
        if (u.includes("/riff/commands")) return { ok: true, json: async () => ({ ok: true, service: "riff-controls", commands }) };
        return { ok: false, json: async () => null };
    };
    global.setInterval = () => 0;
    new Function("Riff", "plugin", code)(global.Riff, { file: "test.js" });
    return { state, posts, urls };
}

(async () => {
    const mk = (n) => Array.from({ length: n }, (_, i) => ({ id: `id${i}`, title: `Track ${i}`, artist: `Artist ${i}` }));
    const results = [];
    const check = (name, cond, detail) => results.push({ name, ok: !!cond, detail });

    {
        const queue = mk(4);
        const env = makeEnv({ queue, isShuffle: true, order: [2, 0, 3, 1], queueIndex: 2, currentTrack: queue[2] });
        await sleep(150);
        const debug = env.posts[0] && env.posts[0].debug;
        check("shuffle position", debug && debug.queueIndex === 0, JSON.stringify(debug && { index: debug.queueIndex, order: debug.queueItems.map(i => i.queueIndex) }));
        check("full items", debug && debug.queueItems.length === 4 && debug.queueFull === true, "");
        check("debug current fields", debug && debug.currentId === "id2" && debug.currentTitle === "Track 2", JSON.stringify(debug && { id: debug.currentId, title: debug.currentTitle }));
    }

    {
        const queue = mk(4);
        const external = { id: "ext", title: "Search hit", artist: "Elsewhere" };
        const env = makeEnv({ queue, isShuffle: false, order: [], queueIndex: -1, currentTrack: external });
        await sleep(150);
        const debug = env.posts[0] && env.posts[0].debug;
        check("current outside queue -> -1", debug && debug.queueIndex === -1, JSON.stringify(debug && { index: debug.queueIndex }));
        check("body track from currentTrack", env.posts[0] && env.posts[0].track && env.posts[0].track.id === "ext", JSON.stringify(env.posts[0] && env.posts[0].track));
    }

    {
        const queue = mk(5);
        const env = makeEnv({ queue, isShuffle: false, order: [], queueIndex: 0, currentTrack: queue[3] });
        await sleep(150);
        const debug = env.posts[0] && env.posts[0].debug;
        check("stale queueIndex -> identity match", debug && debug.queueIndex === 3, JSON.stringify(debug && { index: debug.queueIndex }));
    }

    {
        const queue = mk(3);
        const env = makeEnv({ queue, isShuffle: false, order: [], queueIndex: 1, currentTrack: queue[1], getTrack: () => ({}) });
        await sleep(150);
        check("readTrack fallback uses queueIndex", env.posts[0] && env.posts[0].track && env.posts[0].track.id === "id1", JSON.stringify(env.posts[0] && env.posts[0].track));
    }

    {
        const queue = mk(1500);
        const env = makeEnv({ queue, isShuffle: false, order: [], queueIndex: 800, currentTrack: queue[800] });
        await sleep(150);
        const debug = env.posts[0] && env.posts[0].debug;
        check("queue capped to 1000 items", debug && debug.queueItems.length === 1000, JSON.stringify(debug && { items: debug.queueItems.length }));
        check("capped window keeps the current track", debug && debug.queueIndex === 500 && debug.queueItems[500].queueIndex === 800, JSON.stringify(debug && { index: debug.queueIndex, at: debug.queueItems[500] && debug.queueItems[500].queueIndex }));
        check("queueLength reports the real size", debug && debug.queueLength === 1500, JSON.stringify(debug && { length: debug.queueLength }));
    }

    {
        const queue = mk(2);
        const env = makeEnv({ queue, isShuffle: false, order: [], queueIndex: 0, currentTrack: queue[0], commands: [{ type: "playpause", id: "cmd-1" }] });
        await sleep(150);
        check("command poll uses ack mode", env.urls.some((u) => u.includes("/riff/commands") && u.includes("acks=1")), "");
        check("executed command is acked in the next state push", env.posts.some((p) => Array.isArray(p.acks) && p.acks.includes("cmd-1")), JSON.stringify(env.posts.map((p) => p.acks)));
    }

    for (const r of results) console.log(`${r.ok ? "ok" : "FAIL"}: ${r.name}${r.ok ? "" : " -> " + r.detail}`);
    process.exit(results.every(r => r.ok) ? 0 : 1);
})();
