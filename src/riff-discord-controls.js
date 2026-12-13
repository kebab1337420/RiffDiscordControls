/**
 * @name Discord Controls
 * @author kebab1337420
 * @version 1.3.1
 * @description Lets the Vencord RiffControls plugin read Riff's playback state and control it from Discord.
 */
const SERVICE = "riff-controls";
const START_PORT = 52731;
const PORT_ATTEMPTS = 10;
const POLL_MS = 50;
// Re-send the full queue periodically even when nothing changed. The Discord
// bridge lives inside Discord, so restarting Discord wipes its state while this
// Riff plugin keeps running; without a periodic full push the panel would stay
// empty until the queue changes.
const FULL_DEBUG_MS = 10000;
// Do not serialize an unbounded radio queue at 20 Hz: cap the list sent to the
// bridge, keeping a window around the current track. queueLength still reports
// the real size, and each item carries its Riff queueIndex for reordering.
const MAX_QUEUE_ITEMS = 1000;
const SIGNATURE_MS = 1000;
const MAX_ACK_BATCH = 50;
const PLUGIN_VERSION = "1.3.1";
const TOKEN = "riff-controls-5f3c9a7e2d8b41a69c0e4f7d2b8a1c3e";
const CONSUMER_ID = (() => {
    try {
        if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
    } catch (error) {
        // Fall through to the timestamp/random fallback.
    }
    return `riff-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
})();
let stateSeq = 0;
// Command ids the bridge may drop. They are sent with each state push and only
// cleared once a push succeeds, so a crashed/failed push leaves them queued for
// redelivery instead of losing the command.
const unackedCommandIds = [];

let port = null;
const livePorts = new Set();
let stopped = false;
let busy = false;
let lastGoodSnapshot = null;
let lastPushOkAt = 0;
let watchdogBusy = false;

// Update-resilience layer. Riff's renderer internals are not a public API, so
// every dependency is resolved through candidates. A missing piece degrades to a
// single visible warning instead of a silent break, and controls fall back to
// alternate selectors or Riff.* functions when the UI is renamed.
const missingReported = Object.create(null);

function warnMissing(key, detail) {
    if (missingReported[key]) return;
    missingReported[key] = true;
    const suffix = detail ? " (" + detail + ")" : "";
    try { console.warn("[riff-discord-controls] missing after Riff update: " + key + suffix); } catch (error) {}
    try {
        if (typeof Riff !== "undefined" && Riff && typeof Riff.toast === "function") {
            Riff.toast("Riff Controls: " + key + " not found; some controls may be disabled");
        }
    } catch (error) {}
}

function riffApi(name) {
    try {
        if (typeof Riff !== "undefined" && Riff && typeof Riff[name] === "function") return Riff[name].bind(Riff);
    } catch (error) {}
    return null;
}

function riffIsPlaying() {
    try {
        if (typeof Riff !== "undefined" && typeof Riff.isPlaying === "function") return !!Riff.isPlaying();
    } catch (error) {}
    return false;
}

function readRiffState() {
    try {
        if (typeof window !== "undefined" && window.state && typeof window.state === "object") return window.state;
    } catch (error) {}
    const getState = riffApi("getState") || riffApi("state");
    if (getState) {
        try {
            const value = getState();
            if (value && typeof value === "object") return value;
        } catch (error) {}
    }
    return null;
}

const BUTTON_SELECTORS = {
    "btn-play-pause": ['#btn-play-pause', '[data-testid="play-pause"]', '[data-testid="playPause"]', 'button[aria-label*="play" i]', 'button[aria-label*="pause" i]'],
    "btn-next": ['#btn-next', '[data-testid="next"]', 'button[aria-label*="next" i]'],
    "btn-prev": ['#btn-prev', '[data-testid="previous"]', '[data-testid="prev"]', 'button[aria-label*="previous" i]', 'button[aria-label*="prev" i]'],
    "btn-shuffle": ['#btn-shuffle', '[data-testid="shuffle"]', 'button[aria-label*="shuffle" i]'],
    "btn-repeat": ['#btn-repeat', '[data-testid="repeat"]', 'button[aria-label*="repeat" i]', '[role="button"][aria-label*="repeat" i]', 'button[aria-label*="loop" i]', '[role="button"][aria-label*="loop" i]']
};

function findButton(id) {
    try {
        const byId = document.getElementById(id);
        if (byId) return byId;
    } catch (error) {}
    const selectors = BUTTON_SELECTORS[id] || [];
    for (const selector of selectors) {
        try {
            const element = document.querySelector(selector);
            if (element) return element;
        } catch (error) {}
    }
    return null;
}

function readCapabilities() {
    const state = readRiffState();
    return {
        state: !!state,
        getTrack: !!riffApi("getTrack"),
        audio: !!riffApi("audio"),
        isPlaying: !!riffApi("isPlaying"),
        playTrack: !!(typeof window !== "undefined" && typeof window.playTrack === "function") || !!riffApi("playTrack"),
        playButton: !!findButton("btn-play-pause"),
        nextButton: !!findButton("btn-next"),
        prevButton: !!findButton("btn-prev"),
        shuffleButton: !!findButton("btn-shuffle"),
        repeatButton: !!findButton("btn-repeat")
    };
}

function requestJson(url, options, timeoutMs) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    const requestOptions = Object.assign({ cache: "no-store", signal: controller.signal }, options || {});
    requestOptions.headers = Object.assign(
        { "x-riff-controls-token": TOKEN },
        (options && options.headers) || {}
    );
    return fetch(url, requestOptions)
        .then((response) => (response.ok ? response.json() : null))
        .catch(() => null)
        .finally(() => clearTimeout(timeout));
}

async function discover() {
    for (let i = 0; i < PORT_ATTEMPTS; i++) {
        const candidate = START_PORT + i;
        const data = await requestJson(`http://127.0.0.1:${candidate}/riff/status`, { method: "GET" }, 350);
        if (data && data.ok && data.service === SERVICE) {
            port = candidate;
            livePorts.add(candidate);
            console.log("[riff-discord-controls] discovered bridge on 127.0.0.1:" + candidate);
            return true;
        }
    }
    port = null;
    livePorts.clear();
    return false;
}

// Riff exposes the authoritative current track on window.state.currentTrack and
// the queue position on window.state.queueIndex (state.index does not exist).
function readCurrentTrack(riffState) {
    if (!riffState) return null;
    const current = riffState.currentTrack;
    if (current && typeof current === "object" && (current.id || current.title || current.url)) return current;
    const index = typeof riffState.queueIndex === "number" ? riffState.queueIndex : -1;
    if (Array.isArray(riffState.queue) && index >= 0 && index < riffState.queue.length) {
        return riffState.queue[index] || null;
    }
    return null;
}

function readTrack() {
    let track = null;
    try {
        track = typeof Riff.getTrack === "function" ? Riff.getTrack() : null;
    } catch (error) {
        track = null;
    }
    if (!track || (!track.title && !track.id && !track.url)) {
        // Fallback: after a track change Riff.getTrack() can momentarily/always
        // return an empty object. Recover the current track from the live queue
        // (or the audio element) so the bridge/plugin never reports "no track"
        // and flips to disconnected on every track change.
        const state = readRiffState();
        const queued = readCurrentTrack(state);
        const audio = typeof Riff.audio === "function" ? Riff.audio() : null;
        const src = audio && audio.currentSrc ? audio.currentSrc : null;
        if (queued || src) {
            track = queued || (src ? { title: src, url: src } : null);
        }
    }
    if (!track || (!track.title && !track.id && !track.url)) return null;

    return {
        id: track.id != null ? String(track.id) : undefined,
        title: track.title ? String(track.title) : undefined,
        artist: track.artist ? String(track.artist) : undefined,
        album: track.album ? String(track.album) : undefined,
        thumbnail: track.thumbnail ? String(track.thumbnail) : undefined,
        url: track.url ? String(track.url) : undefined,
        platform: track.platform ? String(track.platform) : undefined
    };
}

function snapshot() {
    let audio = null;
    let playing = false;
    let shuffle = false;

    try {
        audio = typeof Riff.audio === "function" ? Riff.audio() : null;
    } catch (error) {
        audio = null;
    }
    try {
        playing = typeof Riff.isPlaying === "function" ? !!Riff.isPlaying() : false;
    } catch (error) {
        playing = false;
    }
    try {
        shuffle = !!(Riff.shuffle && typeof Riff.shuffle.isOn === "function" && Riff.shuffle.isOn());
    } catch (error) {
        shuffle = false;
    }

    const duration = audio && Number.isFinite(audio.duration) ? audio.duration : 0;
    const position = audio && Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
    const volume = audio && Number.isFinite(audio.volume) ? audio.volume : 1;

    let loop = false;
    try {
        loop = readLoopState();
    } catch (error) {
        loop = false;
    }

    return {
        track: readTrack(),
        isPlaying: playing,
        position,
        duration,
        volume,
        shuffle,
        loop,
        pluginVersion: PLUGIN_VERSION,
        seq: ++stateSeq,
        consumerId: CONSUMER_ID,
        acks: unackedCommandIds.slice(-MAX_ACK_BATCH),
        debug: readDebug()
    };
}

function normalizeQueueItem(track, queueIndex) {
    if (track === null || track === undefined) return null;
    if (typeof track === "string") {
        const trimmed = track.trim();
        if (!trimmed) return null;
        const dash = trimmed.indexOf(" - ");
        return {
            queueIndex,
            title: dash > 0 ? trimmed.slice(dash + 3) : trimmed,
            artist: dash > 0 ? trimmed.slice(0, dash) : undefined
        };
    }
    if (typeof track !== "object") return null;

    const pick = (...values) => {
        for (const value of values) {
            if (typeof value === "string" && value) return value;
        }
        return undefined;
    };
    const id = track.id ?? track.trackId ?? track.identifier;
    const title = track.title ?? track.name ?? track.trackTitle;
    if ((title === undefined || title === null || title === "") && (id === undefined || id === null)) return null;

    return {
        queueIndex,
        id: id !== undefined && id !== null ? String(id) : undefined,
        title: title !== undefined && title !== null ? String(title) : undefined,
        artist: track.artist !== undefined && track.artist !== null ? String(track.artist) : undefined,
        album: track.album !== undefined && track.album !== null ? String(track.album) : undefined,
        thumbnail: pick(track.thumbnail, track.artwork, track.cover),
        url: pick(track.url, track.uri),
        platform: track.platform !== undefined && track.platform !== null ? String(track.platform) : undefined,
        duration: Number.isFinite(track.duration) ? track.duration : undefined
    };
}

// Riff keeps state.queue in playlist order and plays shuffle via state._shuffleOrder
// (indices into state.queue). Both live on window.state from the renderer.

// Restored paused sessions keep isShuffle=true but an empty _shuffleOrder until
// playback or a manual toggle. Build the plan once so the order is real right away.
let shuffleBootstrapKey = "";

function ensureShuffleOrder(riffState) {
    if (!riffState || !riffState.isShuffle) return;
    if (Array.isArray(riffState._shuffleOrder) && riffState._shuffleOrder.length > 0) return;
    if (!Array.isArray(riffState.queue) || riffState.queue.length < 2) return;
    if (typeof riffState.queueIndex !== "number" || riffState.queueIndex < 0 || riffState.queueIndex >= riffState.queue.length) return;
    if (typeof window === "undefined" || typeof window.onShuffleModeChanged !== "function") return;
    const key = `${riffState.queueIndex}:${riffState.queue.length}`;
    if (shuffleBootstrapKey === key) return;
    shuffleBootstrapKey = key;
    try {
        window.onShuffleModeChanged(true);
    } catch (error) {
        // Keep the playlist order fallback.
    }
}

function sameTrack(a, b) {
    if (!a || !b) return false;
    if (a.id !== undefined && a.id !== null && b.id !== undefined && b.id !== null && String(a.id) === String(b.id)) return true;
    if (a.url && b.url && String(a.url) === String(b.url)) return true;
    const aTitle = a.title ? String(a.title).trim().toLowerCase() : "";
    const bTitle = b.title ? String(b.title).trim().toLowerCase() : "";
    if (!aTitle || aTitle !== bTitle) return false;
    const aArtist = a.artist ? String(a.artist).trim().toLowerCase() : "";
    const bArtist = b.artist ? String(b.artist).trim().toLowerCase() : "";
    return !aArtist || !bArtist || aArtist === bArtist;
}

// The quick search overlay keeps its live results on window.quickSearchState.
// Clicking one of its rows replaces the playback queue with the whole result
// list, so mirror that list while the overlay is open.
function readQuickSearchTracks() {
    if (typeof window === "undefined") return null;
    let quick = null;
    try {
        quick = window.quickSearchState;
    } catch (error) {
        quick = null;
    }
    if (!quick || quick.open !== true) return null;
    if (!quick.query || !String(quick.query).trim()) return null;
    if (!Array.isArray(quick.tracks) || quick.tracks.length === 0) return null;
    return quick.tracks;
}

// Legacy full search page: state.searchResults is rendered inside
// #search-results-container on the discover view.
function readFullSearchTracks(riffState) {
    if (!riffState || riffState.currentView !== "discover") return null;
    if (!riffState.searchQuery || !String(riffState.searchQuery).trim()) return null;
    if (!Array.isArray(riffState.searchResults) || riffState.searchResults.length === 0) return null;
    if (typeof document === "undefined") return null;
    const container = document.getElementById("search-results-container");
    if (!container) return null;
    if (container.classList.contains("hidden") || container.classList.contains("view-hidden")) return null;
    if (container.style && container.style.display === "none") return null;
    return riffState.searchResults;
}

function readQueueSnapshot() {
    const riffState = readRiffState();
    if (!riffState) return null;

    // The "queue" is always the real queue. When the current track comes from
    // a search it may not be in the real queue; exposing the search results as
    // the queue would make the client reorder the real queue with search
    // positions and corrupt/disconnect it. So always return the real queue.
    if (!Array.isArray(riffState.queue)) return null;

    ensureShuffleOrder(riffState);

    const queue = riffState.queue;
    const items = [];
    const seen = new Set();
    const add = (queueIndex) => {
        if (!Number.isInteger(queueIndex) || queueIndex < 0 || queueIndex >= queue.length) return;
        if (seen.has(queueIndex)) return;
        const item = normalizeQueueItem(queue[queueIndex], queueIndex);
        if (!item) return;
        seen.add(queueIndex);
        items.push(item);
    };

    const shuffleOn = !!riffState.isShuffle;
    const order = (shuffleOn && Array.isArray(riffState._shuffleOrder)) ? riffState._shuffleOrder : [];

    for (const queueIndex of order) add(queueIndex);
    for (let i = 0; i < queue.length; i++) add(i);

    // queueIndex alone is not always trustworthy (e.g. a search/radio context
    // can leave it pointing at a different playlist entry). Prefer it only when
    // the entry it points to is really the current track, then fall back to an
    // identity match. If the current track is not in the queue, report -1 so the
    // panel does not highlight an unrelated row.
    const current = readCurrentTrack(riffState);
    let index = -1;
    const queueIndex = riffState.queueIndex;
    if (Number.isInteger(queueIndex) && queueIndex >= 0 && queueIndex < queue.length) {
        const at = normalizeQueueItem(queue[queueIndex], queueIndex);
        if (at && (!current || sameTrack(at, current))) {
            index = items.findIndex((item) => item.queueIndex === queueIndex);
        }
    }
    if (index < 0 && current) {
        index = items.findIndex((item) => sameTrack(item, current));
    }

    // Huge radio queues stay cheap: send at most MAX_QUEUE_ITEMS entries but
    // keep the current track inside the window so the panel can highlight it.
    if (items.length > MAX_QUEUE_ITEMS) {
        const half = Math.floor(MAX_QUEUE_ITEMS / 2);
        const start = index >= 0
            ? Math.max(0, Math.min(index - half, items.length - MAX_QUEUE_ITEMS))
            : 0;
        return {
            items: items.slice(start, start + MAX_QUEUE_ITEMS),
            index: index >= 0 ? index - start : -1,
            shuffle: shuffleOn,
            queueLength: queue.length,
            source: "queue"
        };
    }

    return { items, index, shuffle: shuffleOn, queueLength: queue.length, source: "queue" };
}

// Riff persists only the first 40 queue tracks and restores that truncated queue
// on startup. Expand the persisted copy to the full in-memory queue.
let restorePlaybackPersistence = null;

function patchPlaybackPersistence() {
    try {
        if (typeof Storage === "undefined" || typeof window === "undefined" || !window.state) return;
        if (window.__riffDiscordControlsPersistencePatched) return;
        const proto = Storage.prototype;
        const original = proto.setItem;
        const patched = function (key, value) {
            try {
                if (key === "riff_last_playback_state" && window.state && Array.isArray(window.state.queue)) {
                    const data = JSON.parse(value);
                    if (data && Array.isArray(data.queue) && data.queue.length < window.state.queue.length) {
                        data.queue = window.state.queue.slice();
                        value = JSON.stringify(data);
                    }
                }
            } catch (error) {
                // Leave the original value untouched.
            }
            return original.call(this, key, value);
        };
        proto.setItem = patched;
        window.__riffDiscordControlsPersistencePatched = true;
        restorePlaybackPersistence = () => {
            if (proto.setItem === patched) proto.setItem = original;
            window.__riffDiscordControlsPersistencePatched = false;
            restorePlaybackPersistence = null;
        };
    } catch (error) {
        // Persistence stays unpatched; queue still works for the current session.
    }
}

let lastDebug = null;
let lastDebugKey = "";
let lastFullDebugAt = 0;
let lastSignatureAt = 0;
let lastSignature = "";
let lastCheapKey = "";

function buildDebug() {
    let snapshot = null;
    try {
        snapshot = readQueueSnapshot();
    } catch (error) {
        snapshot = null;
    }
    const queueItems = snapshot ? snapshot.items : [];

    // Expose the *current* track/context alongside the queue. When the current
    // came from a search (not the real queue) the plugin must not reorder the
    // real queue to match it: doing that desyncs Riff's playback context and
    // drops the bridge connection.
    const riffState = readRiffState();
    const currentTrack = readCurrentTrack(riffState);

    return {
        queueItems,
        queueIndex: snapshot ? snapshot.index : -1,
        queueRows: [],
        queueShuffled: snapshot ? snapshot.shuffle : false,
        queueLength: snapshot ? snapshot.queueLength : 0,
        queueSource: snapshot ? snapshot.source : "queue",
        currentContext: (riffState && typeof riffState.currentTrackContext === "string") ? riffState.currentTrackContext : null,
        currentId: currentTrack && currentTrack.id ? String(currentTrack.id) : null,
        currentTitle: currentTrack && typeof currentTrack.title === "string" ? currentTrack.title : null,
        currentArtist: currentTrack && typeof currentTrack.artist === "string" ? currentTrack.artist : null,
        hasPlayTrack: !!(typeof window !== "undefined" && typeof window.playTrack === "function") || !!riffApi("playTrack"),
        capabilities: readCapabilities(),
        queueFull: true
    };
}

function readDebug() {
    const riffState = readRiffState();
    const queue = riffState && Array.isArray(riffState.queue) ? riffState.queue : null;
    const now = Date.now();
    const fullDue = !lastDebug || now - lastFullDebugAt >= FULL_DEBUG_MS;

    // Cheap key checked every tick; the expensive per-track signature is only
    // rebuilt when the cheap key changed or once per second, so a 10k-track
    // radio queue no longer gets fully stringified 20 times a second.
    const current = readCurrentTrack(riffState);
    const cheapKey = [
        riffState?.queueIndex ?? "",
        !!riffState?.isShuffle,
        riffState?.currentTrackContext ?? "",
        queue ? queue.length : 0,
        current?.id ?? ""
    ].join("|");
    if (fullDue || cheapKey !== lastCheapKey || now - lastSignatureAt >= SIGNATURE_MS) {
        lastSignature = queue
            ? queue.map((track) => {
                if (!track || typeof track !== "object") return String(track ?? "");
                return `${track.id ?? ""}:${track.title ?? ""}:${track.artist ?? ""}`;
            }).join("|")
            : "";
        lastCheapKey = cheapKey;
        lastSignatureAt = now;
    }
    const key = `${cheapKey}|${lastSignature}`;

    // The queue changes rarely; send the full item list only when it does.
    // Between changes, send a slim debug so the 50 ms playback poll stays cheap.
    if (!fullDue && key === lastDebugKey) {
        return {
            ...lastDebug,
            queueItems: [],
            queueRows: [],
            queueFull: false
        };
    }

    const full = buildDebug();
    lastDebug = full;
    lastDebugKey = key;
    lastFullDebugAt = now;
    return full;
}

async function pushState() {
    if (!port) return false;
    const body = snapshot();
    const data = await requestJson(
        `http://127.0.0.1:${port}/riff/state`,
        {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body)
        },
        700
    );
    if (!data) {
        port = null;
        return false;
    }
    pruneAckedCommands(body.acks);
    return true;
}

function click(id) {
    const element = findButton(id);
    if (!element) return false;
    try {
        element.click();
        return true;
    } catch (error) {
        return false;
    }
}

const LOOP_MAX_WAIT_MS = 600;
const LOOP_POLL_MS = 80;

function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

async function waitForLoopChange(before) {
    const started = Date.now();
    while (Date.now() - started < LOOP_MAX_WAIT_MS) {
        await delay(LOOP_POLL_MS);
        if (readLoopState() !== before) return true;
    }
    return readLoopState() !== before;
}

function readLoopApi() {
    const candidates = [
        () => typeof Riff !== "undefined" && typeof Riff.isLoop === "function" ? Riff.isLoop() : undefined,
        () => typeof Riff !== "undefined" && typeof Riff.isRepeating === "function" ? Riff.isRepeating() : undefined,
        () => typeof Riff !== "undefined" && typeof Riff.getLoop === "function" ? Riff.getLoop() : undefined,
        () => typeof Riff !== "undefined" && typeof Riff.getRepeat === "function" ? Riff.getRepeat() : undefined,
        () => typeof Riff !== "undefined" && typeof Riff.loop === "boolean" ? Riff.loop : undefined,
        () => typeof Riff !== "undefined" && typeof Riff.repeat === "boolean" ? Riff.repeat : undefined
    ];

    for (const candidate of candidates) {
        try {
            const value = candidate();
            if (typeof value === "boolean") return value;
        } catch (error) {
            // Try the next signal.
        }
    }

    return null;
}

function readLoopStorage() {
    if (typeof localStorage === "undefined") return null;

    const keys = [
        "riff_repeat",
        "riff-repeat",
        "riffRepeat",
        "riff_loop",
        "riff-loop",
        "riffLoop",
        "loop",
        "repeat",
        "repeat_mode",
        "riff_repeat_mode"
    ];

    for (const key of keys) {
        try {
            const raw = localStorage.getItem(key);
            if (raw == null) continue;
            const value = raw.trim().toLowerCase();
            if (value === "1" || value === "true" || value === "on" || value === "all" || value === "queue") return true;
            if (value === "0" || value === "false" || value === "off" || value === "none") return false;
        } catch (error) {
            // Ignore unreadable storage entries.
        }
    }

    return null;
}

function repeatButton() {
    return findButton("btn-repeat");
}

function readLoopState() {
    const button = repeatButton();

    if (button) {
        const active = button.classList?.contains("active")
            || button.classList?.contains("selected")
            || button.classList?.contains("on")
            || button.getAttribute("aria-pressed") === "true"
            || button.getAttribute("data-active") === "true";

        if (active) return true;

        const explicitlyOff = button.getAttribute("aria-pressed") === "false"
            || button.classList?.contains("inactive")
            || button.classList?.contains("off");

        if (explicitlyOff) {
            const api = readLoopApi();
            if (api !== null) return api;
            const storage = readLoopStorage();
            return storage === null ? false : storage;
        }
    }

    const api = readLoopApi();
    if (api !== null) return api;

    const storage = readLoopStorage();
    return storage === null ? false : storage;
}

function clickRepeatButton() {
    const button = repeatButton();
    if (!button) return false;
    button.click();
    return true;
}

function playQueueIndex(index) {
    const state = readRiffState();
    if (!state || !Array.isArray(state.queue)) return false;
    if (!Number.isInteger(index) || index < 0 || index >= state.queue.length) return false;
    const playTrack = (typeof window !== "undefined" && typeof window.playTrack === "function")
        ? window.playTrack.bind(window)
        : riffApi("playTrack");
    if (!playTrack) { warnMissing("playTrack"); return false; }

    const track = state.queue[index];
    if (!track) return false;

    // Play from the queue with the context that queue actually has. If the
    // current came from a search, Riff keeps a search queue and forcing "queue"
    // desyncs its playback context, which is what drops the bridge/Riff here.
    // Use the real queue context when the live queue is the real one, otherwise
    // mirror the current context so we never claim the wrong context.
    const currentContext = typeof state.currentTrackContext === "string" ? state.currentTrackContext : "queue";
    const context = (currentContext === "search" || currentContext === "quick-search") ? currentContext : "queue";

    const previousIndex = state.queueIndex;
    state.queueIndex = index;
    try {
        playTrack(track, state.queue, index, context);
    } catch (error) {
        state.queueIndex = previousIndex;
        return false;
    }
    return true;
}

// Plays a row from the search list currently shown in Riff. Riff's own search
// row handlers replace the playback queue with the whole result list, so do the
// same and keep the context at "search".
function playSearchIndex(index) {
    const state = readRiffState();
    if (!state) return false;
    if (!Number.isInteger(index) || index < 0) return false;
    const playTrack = (typeof window !== "undefined" && typeof window.playTrack === "function")
        ? window.playTrack.bind(window)
        : riffApi("playTrack");
    if (!playTrack) { warnMissing("playTrack"); return false; }

    const quickTracks = readQuickSearchTracks();
    const tracks = quickTracks || readFullSearchTracks(state);
    if (!tracks || index >= tracks.length) return false;

    const track = tracks[index];
    if (!track) return false;

    const list = tracks.map((entry) => Object.assign({}, entry, {
        exact: true,
        source: entry.platform || state.platform
    }));
    const previousContext = state.currentTrackContext;
    const previousQueue = state.queue;

    try {
        if (typeof window.recordSearchTrack === "function") window.recordSearchTrack(track);
        state.isRadioQueue = false;
        state.currentTrackContext = "search";
        if (quickTracks) {
            if (typeof window.closeQuickSearch === "function") window.closeQuickSearch();
        } else {
            state.queue = [...list];
        }
        playTrack(list[index], list, index, "search");
    } catch (error) {
        state.currentTrackContext = previousContext;
        if (!quickTracks) state.queue = previousQueue;
        return false;
    }
    return true;
}

// Mirrors Riff's own queue reorder (audio.js, enableTrackSort callback) so the
// playlist, current index and shuffle plan stay consistent.
function reorderPlaylist(from, to) {
    const state = readRiffState();
    if (!state || !Array.isArray(state.queue)) return false;

    const length = state.queue.length;
    if (!Number.isInteger(from) || !Number.isInteger(to)) return false;
    if (from < 0 || to < 0 || from >= length || to >= length || from === to) return false;

    const [moved] = state.queue.splice(from, 1);
    state.queue.splice(to, 0, moved);

    const remap = (index) => {
        if (index === from) return to;
        if (from < to && index > from && index <= to) return index - 1;
        if (from > to && index >= to && index < from) return index + 1;
        return index;
    };

    state.queueIndex = remap(state.queueIndex);
    if (Array.isArray(state.queueHistory)) state.queueHistory = state.queueHistory.map(remap);
    if (state._shufflePlayedIndices instanceof Set) {
        state._shufflePlayedIndices = new Set(Array.from(state._shufflePlayedIndices).map(remap));
    }
    if (Array.isArray(state._shuffleOrder) && state._shuffleOrder.length > 0) {
        state._shuffleOrder = state._shuffleOrder.map(remap);
    }

    if (moved) {
        if (to <= state.queueIndex) {
            delete moved._userQueued;
            delete moved._playNext;
            delete moved._playNextPriority;
        } else {
            let hasUserQueuedAfter = false;
            for (let i = to + 1; i < state.queue.length; i++) {
                const entry = state.queue[i];
                if (entry && (entry._userQueued || entry._playNext || entry._playNextPriority)) {
                    hasUserQueuedAfter = true;
                    break;
                }
            }
            const prevTrack = to - 1 > state.queueIndex ? state.queue[to - 1] : null;
            const prevIsNormal = prevTrack && !prevTrack._userQueued && !prevTrack._playNext && !prevTrack._playNextPriority;
            if (hasUserQueuedAfter) {
                moved._userQueued = true;
            } else if (prevIsNormal) {
                delete moved._userQueued;
                delete moved._playNext;
                delete moved._playNextPriority;
            }
        }
    }

    if (typeof window.renderQueueView === "function") {
        try { window.renderQueueView(); } catch (error) {}
    }
    if (typeof window.refreshQueuePanel === "function") {
        try { window.refreshQueuePanel(); } catch (error) {}
    }
    return true;
}

function reorderShufflePlan(from, to) {
    const state = readRiffState();
    if (!state || !state.isShuffle || !Array.isArray(state._shuffleOrder)) return false;

    const order = state._shuffleOrder;
    const fromPos = order.indexOf(from);
    const toPos = order.indexOf(to);
    if (fromPos < 0 || toPos < 0) return false;

    order.splice(fromPos, 1);
    let insertPos = toPos;
    if (from !== state.queueIndex) {
        const currentPos = order.indexOf(state.queueIndex);
        if (currentPos >= 0 && insertPos <= currentPos) insertPos = currentPos + 1;
    }
    insertPos = Math.min(insertPos, order.length);
    order.splice(insertPos, 0, from);

    const currentPos = order.indexOf(state.queueIndex);
    if (currentPos >= 0) state._shuffleOrderPos = currentPos;

    if (typeof window.renderQueueView === "function") {
        try { window.renderQueueView(); } catch (error) {}
    }
    if (typeof window.refreshQueuePanel === "function") {
        try { window.refreshQueuePanel(); } catch (error) {}
    }
    return true;
}

async function applyCommand(command) {
    if (!command || typeof command.type !== "string") return;

    try {
        switch (command.type) {
            case "queuePlay": {
                const index = Number(command.value);
                if (!Number.isInteger(index) || index < 0) break;
                playQueueIndex(index);
                break;
            }
            case "searchPlay": {
                const index = Number(command.value);
                if (!Number.isInteger(index) || index < 0) break;
                playSearchIndex(index);
                break;
            }
            case "queueReorder": {
                const [from, to] = String(command.value || "").split(":").map(Number);
                if (!Number.isInteger(from) || !Number.isInteger(to) || from === to) break;
                try {
                    const qstate = readRiffState();
                    const qlen = qstate && Array.isArray(qstate.queue) ? qstate.queue.length : 0;
                    if (qlen < 2 || from < 0 || to < 0 || from >= qlen || to >= qlen) break;
                    if (!reorderShufflePlan(from, to)) reorderPlaylist(from, to);
                } catch (e) {
                    // ignore invalid reorder
                }
                break;
            }
            case "playpause": {
                if (click("btn-play-pause")) break;
                const toggle = riffApi("togglePlay") || riffApi("toggle") || riffApi("playPause");
                if (toggle) { try { toggle(); } catch (error) {} }
                else warnMissing("play/pause control");
                break;
            }
            case "play":
                if (!riffIsPlaying() && !click("btn-play-pause")) {
                    const play = riffApi("play") || riffApi("resume");
                    if (play) { try { play(); } catch (error) {} }
                    else warnMissing("play control");
                }
                break;
            case "pause":
                if (riffIsPlaying() && !click("btn-play-pause")) {
                    const pause = riffApi("pause");
                    if (pause) { try { pause(); } catch (error) {} }
                    else warnMissing("pause control");
                }
                break;
            case "next":
                if (!click("btn-next")) {
                    const next = riffApi("next") || riffApi("playNext");
                    if (next) { try { next(); } catch (error) {} }
                    else warnMissing("next control");
                }
                break;
            case "prev":
                if (!click("btn-prev")) {
                    const prev = riffApi("prev") || riffApi("previous") || riffApi("playPrevious");
                    if (prev) { try { prev(); } catch (error) {} }
                    else warnMissing("previous control");
                }
                break;
            case "seek": {
                const value = Number(command.value);
                if (!Number.isFinite(value)) break;
                let audio = null;
                try {
                    audio = typeof Riff !== "undefined" && typeof Riff.audio === "function" ? Riff.audio() : null;
                } catch (error) {
                    audio = null;
                }
                if (audio) {
                    const max = Number.isFinite(audio.duration) ? audio.duration : value;
                    audio.currentTime = Math.max(0, Math.min(value, max));
                } else {
                    const seek = riffApi("seek");
                    if (seek) { try { seek(value); } catch (error) {} }
                    else warnMissing("seek control");
                }
                break;
            }
            case "volume": {
                const value = Number(command.value);
                if (!Number.isFinite(value)) break;
                const slider = document.getElementById("volume-slider")
                    || document.querySelector('[data-testid="volume"]')
                    || document.querySelector('input[type="range"][aria-label*="volume" i]');
                if (slider) {
                    const percent = Math.max(0, Math.min(1, value)) * 100;
                    slider.value = String(Math.round(percent));
                    slider.dispatchEvent(new Event("input", { bubbles: true }));
                } else {
                    const setVolume = riffApi("setVolume");
                    if (setVolume) { try { setVolume(Math.max(0, Math.min(1, value))); } catch (error) {} }
                    else warnMissing("volume control");
                }
                break;
            }
            case "shuffle": {
                if (click("btn-shuffle")) break;
                const toggle = riffApi("toggleShuffle");
                if (toggle) {
                    try { toggle(); } catch (error) {}
                } else {
                    try {
                        if (typeof Riff !== "undefined" && Riff.shuffle && typeof Riff.shuffle.toggle === "function") Riff.shuffle.toggle();
                        else warnMissing("shuffle control");
                    } catch (error) {}
                }
                break;
            }
            case "loop": {
                const before = readLoopState();
                clickRepeatButton();

                if (await waitForLoopChange(before)) break;

                const apis = [
                    () => { if (typeof window.toggleRepeat === "function") window.toggleRepeat(); },
                    () => { if (typeof Riff !== "undefined" && typeof Riff.toggleRepeat === "function") Riff.toggleRepeat(); },
                    () => { if (typeof Riff !== "undefined" && typeof Riff.toggleLoop === "function") Riff.toggleLoop(); },
                    () => { if (typeof Riff !== "undefined" && typeof Riff.toggleRepeatMode === "function") Riff.toggleRepeatMode(); }
                ];

                let after = before;
                for (const api of apis) {
                    try {
                        api();
                    } catch (error) {
                        // Try the next API.
                    }
                    await delay(250);
                    after = readLoopState();
                    if (after !== before) break;
                }

                if (after === before) {
                    console.warn("[riff-discord-controls] Loop command did not change the repeat state.");
                }
                break;
            }
        }
    } catch (error) {
        console.warn("[riff-discord-controls]", error);
    }
}

const executedCommandKeys = new Set();

function commandKey(command) {
    if (command && typeof command.id === "string" && command.id) return `id:${command.id}`;
    return null;
}

function pruneAckedCommands(ids) {
    if (!Array.isArray(ids) || !ids.length) return;
    const acked = new Set(ids);
    for (let i = unackedCommandIds.length - 1; i >= 0; i--) {
        if (acked.has(unackedCommandIds[i])) unackedCommandIds.splice(i, 1);
    }
}

async function pullCommands() {
    if (stopped) return;

    // Query only bridges that have answered before. Polling all ten ports every
        // tick made Chromium log ERR_CONNECTION_REFUSED for the dead ones (and
        // slowed the tick). If the live bridge disappears, drop it and re-discover;
        // that is one scan instead of nine errors every tick.
        const ports = new Set(livePorts);
        if (port) ports.add(port);
        if (!ports.size) {
            if (!await discover()) return;
            ports.add(port);
        }

        const batches = await Promise.all(Array.from(ports).map(async candidate => {
            const data = await requestJson(`http://127.0.0.1:${candidate}/riff/commands?consumer=${encodeURIComponent(CONSUMER_ID)}&acks=1`, { method: "GET" }, 500);
            if (!data || data.service !== SERVICE || !Array.isArray(data.commands)) {
                livePorts.delete(candidate);
                return [];
            }
            livePorts.add(candidate);
            return data.commands;
        }));

    const commands = [];
    for (const batch of batches) {
        for (const command of batch) {
            if (!command || typeof command.type !== "string") continue;
            const key = commandKey(command);
            if (key !== null) {
                if (executedCommandKeys.has(key)) continue;
                executedCommandKeys.add(key);
            }
            commands.push(command);
        }
    }

    if (executedCommandKeys.size > 1000) {
        for (const key of Array.from(executedCommandKeys)) {
            if (executedCommandKeys.size <= 500) break;
            executedCommandKeys.delete(key);
        }
    }

    if (commands.length) {
        for (const command of commands) {
            await applyCommand(command);
            // Ack only after the command ran; the bridge keeps it queued until
            // a state push succeeds, so a failed push retries instead of losing it.
            if (typeof command.id === "string" && command.id) unackedCommandIds.push(command.id);
        }
        if (unackedCommandIds.length > 200) {
            unackedCommandIds.splice(0, unackedCommandIds.length - 100);
        }
        await pushState();
    }
}

async function pushStateAll(body) {
    const ports = new Set(livePorts);
    if (port) ports.add(port);
    if (!ports.size) {
        if (!await discover()) return false;
        ports.add(port);
    }

    let anyOk = false;
    for (const candidate of Array.from(ports)) {
        const data = await requestJson(
            `http://127.0.0.1:${candidate}/riff/state`,
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body)
            },
            700
        );
        if (data) {
            anyOk = true;
            livePorts.add(candidate);
        } else {
            livePorts.delete(candidate);
        }
    }

    if (!anyOk) {
        // The bridge moved or restarted. Re-discover once instead of hammering
        // the old dead ports on every tick.
        livePorts.clear();
        port = null;
        if (await discover()) {
            const data = await requestJson(
                `http://127.0.0.1:${port}/riff/state`,
                {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(body)
                },
                700
            );
            if (data) {
                anyOk = true;
                livePorts.add(port);
            }
        }
    }
    return anyOk;
}

async function pushOnce() {
    if (stopped) return false;
    let body = null;
    try {
        body = snapshot();
    } catch (error) {
        console.warn("[riff-discord-controls] snapshot failed, pushing last known state", error);
    }
    if (!body) body = lastGoodSnapshot;
    if (!body) return false;
    // Push the current state to EVERY live bridge, not just one. If Riff is on a
    // different bridge than the one the Discord panel reads (stale/second bridge),
    // the panel still gets fresh state. Tracks the last good body for resilience.
    const ok = await pushStateAll(body);
        if (ok) {
            pruneAckedCommands(body.acks);
            lastGoodSnapshot = body;
            lastPushOkAt = Date.now();
            if (!port && livePorts.size) {
                port = Array.from(livePorts)[0];
            }
            return true;
        }
        port = null;
        console.warn("[riff-discord-controls] push failed, re-discovering bridge");
        return false;
}

function heartbeat() {
    console.log("[riff-discord-controls] heartbeat port=" + (port ?? "none")
        + " lastPushOkAgo=" + (lastPushOkAt ? Date.now() - lastPushOkAt : "n/a")
        + " stopped=" + stopped);
}

async function tick() {
    if (stopped || busy) return;
    busy = true;
    try {
        if (!port && !(await discover())) return;
                try {
                    await pullCommands();
                } catch (error) {
                    console.warn("[riff-discord-controls] pullCommands error", error);
                }
                await pushOnce();
    } catch (error) {
        // Never let a single tick kill the loop: the watchdog below keeps the
        // bridge fed and the next tick retries.
        console.warn("[riff-discord-controls] tick error", error);
    } finally {
        busy = false;
    }
}

async function watchdog() {
    if (stopped || watchdogBusy) return;
    watchdogBusy = true;
    try {
        if (!port && !(await discover())) return;
        if (Date.now() - lastPushOkAt > 8000) {
            console.warn("[riff-discord-controls] no successful push in 8s, forcing resync");
            await pushOnce();
        }
    } catch (error) {
        console.warn("[riff-discord-controls] watchdog error", error);
    } finally {
        watchdogBusy = false;
    }
}

function handleVisibilityChange() {
    if (!document.hidden) void tick();
}

function handlePageActive() {
    void tick();
}

if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("focus", handlePageActive);
    window.addEventListener("pageshow", handlePageActive);
}

patchPlaybackPersistence();

const interval = setInterval(tick, POLL_MS);
const watchdogInterval = setInterval(watchdog, 2500);
const heartbeatInterval = setInterval(heartbeat, 10000);
tick();

return {
    stop() {
        stopped = true;
        clearInterval(interval);
        clearInterval(watchdogInterval);
        clearInterval(heartbeatInterval);
        port = null;
        if (typeof document !== "undefined") {
            if (typeof document.removeEventListener === "function") {
                document.removeEventListener("visibilitychange", handleVisibilityChange);
            }
            if (typeof window.removeEventListener === "function") {
                window.removeEventListener("focus", handlePageActive);
                window.removeEventListener("pageshow", handlePageActive);
            }
        }
        if (typeof restorePlaybackPersistence === "function") restorePlaybackPersistence();
    }
};