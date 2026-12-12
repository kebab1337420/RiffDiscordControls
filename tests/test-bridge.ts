import assert from "node:assert/strict";
import { AUTH_TOKEN, pushCommand, startBridge, stopBridge } from "../src/riffControls/bridge";

const tokenHeaders = {
    "x-riff-controls-token": AUTH_TOKEN,
    "content-type": "application/json",
};

function state(seq: number, consumerId: string) {
    return {
        track: { id: "t1", title: "Test", artist: "Artist" },
        isPlaying: true,
        position: 1,
        duration: 100,
        volume: 1,
        shuffle: false,
        loop: false,
        seq,
        consumerId,
        debug: {},
    };
}

async function postState(base: string, value: unknown) {
    const response = await fetch(`${base}/riff/state`, {
        method: "POST",
        headers: tokenHeaders,
        body: JSON.stringify(value),
    });
    return { status: response.status, body: await response.json() };
}

async function get(base: string, path: string) {
    const response = await fetch(`${base}${path}`, { headers: { "x-riff-controls-token": AUTH_TOKEN } });
    return { status: response.status, body: await response.json() };
}

const port = await startBridge(52999);
assert.ok(port, "bridge should start");
const base = `http://127.0.0.1:${port}`;
const run = `test-${process.pid}-${Date.now()}`;
const consumerA = `${run}-a`;
const consumerB = `${run}-b`;

try {
    let result = await postState(base, state(1, consumerA));
    assert.equal(result.status, 200);
    assert.equal(result.body.ok, true);

    let status = await get(base, "/riff/status");
    assert.equal(status.body.state.seq, 1);
    assert.equal(status.body.state.consumerId, consumerA);

    result = await postState(base, state(2, consumerA));
    assert.equal(result.body.ok, true);

    status = await get(base, "/riff/status");
    assert.equal(status.body.state.seq, 2);

    // Delayed/duplicate state from the same client must be ignored.
    result = await postState(base, state(1, consumerA));
    assert.equal(result.body.ok, true);
    assert.equal(result.body.stale, true);
    status = await get(base, "/riff/status");
    assert.equal(status.body.state.seq, 2);

    // A new client with a fresh consumerId may restart its sequence.
    result = await postState(base, state(1, consumerB));
    assert.equal(result.body.ok, true);
    assert.equal(result.body.stale, undefined);
    status = await get(base, "/riff/status");
    assert.equal(status.body.state.consumerId, consumerB);
    assert.equal(status.body.state.seq, 1);

    result = await postState(base, state(2, consumerB));
    assert.equal(result.body.ok, true);
    result = await postState(base, state(1, consumerB));
    assert.equal(result.body.stale, true);

    // A slim debug (queue unchanged) must reuse the last full queue so a panel
    // that connects later still sees the whole list.
    result = await postState(base, {
        ...state(10, consumerB),
        debug: { queueFull: true, queueItems: [{ id: "a" }, { id: "b" }], queueRows: [], queueIndex: 0, queueLength: 2 },
    });
    assert.equal(result.body.ok, true);
    result = await postState(base, {
        ...state(11, consumerB),
        debug: { queueFull: false, queueItems: [], queueRows: [], queueIndex: 1, queueLength: 2 },
    });
    assert.equal(result.body.ok, true);
    status = await get(base, "/riff/status");
    assert.equal(status.body.state.debug.queueFull, true);
    assert.equal(status.body.state.debug.queueItems.length, 2);
    assert.equal(status.body.state.debug.queueIndex, 1);

    // A new full queue replaces the cached items.
    result = await postState(base, {
        ...state(12, consumerB),
        debug: { queueFull: true, queueItems: [{ id: "c" }], queueRows: [], queueIndex: 0, queueLength: 1 },
    });
    assert.equal(result.body.ok, true);
    status = await get(base, "/riff/status");
    assert.equal(status.body.state.debug.queueItems.length, 1);
    assert.equal(status.body.state.debug.queueItems[0].id, "c");

    // Newer clients peek and ack: the command survives repeated GETs until an
    // ack arrives in a state POST, so a failed push retries instead of losing it.
    const consumerC = `${consumerB}-acks`;
    assert.equal(pushCommand({ type: "playpause" }, consumerC), true);
    const peek1 = await get(base, `/riff/commands?consumer=${encodeURIComponent(consumerC)}&acks=1`);
    assert.equal(peek1.body.commands.length, 1);
    const peek2 = await get(base, `/riff/commands?consumer=${encodeURIComponent(consumerC)}&acks=1`);
    assert.equal(peek2.body.commands.length, 1);
    assert.equal(peek2.body.commands[0].id, peek1.body.commands[0].id);

    result = await postState(base, { ...state(1, consumerC), acks: [peek1.body.commands[0].id] });
    assert.equal(result.body.ok, true);
    const afterAck = await get(base, `/riff/commands?consumer=${encodeURIComponent(consumerC)}&acks=1`);
    assert.equal(afterAck.body.commands.length, 0);

    // Commands are routed by consumer; one client cannot drain another's queue.
    assert.equal(pushCommand({ type: "playpause" }, consumerA), true);
    assert.equal(pushCommand({ type: "next" }, consumerB), true);

    const commandsA = await get(base, `/riff/commands?consumer=${encodeURIComponent(consumerA)}`);
    assert.deepEqual(commandsA.body.commands.map((command: { type: string }) => command.type), ["playpause"]);

    const commandsB = await get(base, `/riff/commands?consumer=${encodeURIComponent(consumerB)}`);
    assert.deepEqual(commandsB.body.commands.map((command: { type: string }) => command.type), ["next"]);

    // The queue is capped/bounded; the test consumer queues are now drained.
    const leftoverA = await get(base, `/riff/commands?consumer=${encodeURIComponent(consumerA)}`);
    assert.equal(leftoverA.body.commands.length, 0);
} finally {
    stopBridge();
}

console.log("ok: bridge sequence and consumer routing");