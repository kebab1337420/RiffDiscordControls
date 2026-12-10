/**
 * @name Discord Controls
 * @author kebab1337420
 * @version 1.2.7
 * @description Lets the Vencord RiffControls plugin read Riff's playback state and control it from Discord.
 */
const SERVICE = "riff-controls";
const START_PORT = 52731;
const PORT_ATTEMPTS = 10;
const POLL_MS = 250;
const TOKEN = "riff-controls-5f3c9a7e2d8b41a69c0e4f7d2b8a1c3e";

let port = null;
let stopped = false;
let busy = false;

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
            return true;
        }
    }
    port = null;
    return false;
}

function readTrack() {
    let track = null;
    try {
        track = typeof Riff.getTrack === "function" ? Riff.getTrack() : null;
    } catch (error) {
        track = null;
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
        debug: readDebug()
    };
}

function readDebug() {
    const safe = (value) => {
        try {
            return value();
        } catch {
            return undefined;
        }
    };

    const riff = (typeof Riff !== "undefined") ? Riff : {};
    const queryAll = (selector) => typeof document?.querySelectorAll === "function"
        ? Array.from(document.querySelectorAll(selector))
        : [];

    const queueArray = safe(() => {
        if (Array.isArray(riff.queue)) return riff.queue;
        const queue = riff.queue;
        if (!queue || typeof queue !== "object") return undefined;
        for (const key of ["items", "tracks", "list", "queue", "songs"]) {
            if (Array.isArray(queue[key])) return queue[key];
        }
        for (const name of ["toArray", "getItems", "getAll", "getTracks"]) {
            if (typeof queue[name] === "function") {
                const value = queue[name]();
                if (Array.isArray(value)) return value;
            }
        }
        return undefined;
    });

    const sample = (value) => Array.isArray(value)
        ? value.slice(0, 10).map((item) => item && typeof item === "object"
            ? {
                id: item.id ?? item.trackId ?? item.identifier,
                title: item.title ?? item.name,
                artist: item.artist ?? item.artistName,
                album: item.album,
                thumbnail: item.thumbnail ?? item.artwork ?? item.cover,
                url: item.url ?? item.uri,
                duration: item.duration
            }
            : item)
        : value;

    const queueObject = safe(() => riff.queue);
    const queueKeys = safe(() => queueObject ? Object.getOwnPropertyNames(queueObject) : []) || [];
    const queueProtoKeys = safe(() => queueObject ? Object.getOwnPropertyNames(Object.getPrototypeOf(queueObject)) : []) || [];
    const queueProps = safe(() => queueKeys.slice(0, 80).map((key) => {
        const value = queueObject[key];
        return {
            key,
            type: typeof value,
            isArray: Array.isArray(value),
            length: Array.isArray(value) ? value.length : undefined,
            name: typeof value === "function" ? value.name : undefined,
            value: safe(() => {
                if (Array.isArray(value)) return sample(value);
                if (value && typeof value === "object") {
                    if (value instanceof Date) return value.toISOString();
                    const out = {};
                    for (const prop of Object.getOwnPropertyNames(value).slice(0, 20)) {
                        const nested = value[prop];
                        if (nested === null || ["string", "number", "boolean"].includes(typeof nested)) out[prop] = nested;
                        else if (Array.isArray(nested)) out[prop] = sample(nested);
                    }
                    return out;
                }
                return value;
            })
        };
    })) || [];

    const simpleValue = (value, depth = 0) => {
        if (value === null || ["string", "number", "boolean"].includes(typeof value)) return value;
        if (typeof value === "function") return { function: value.name || "anonymous" };
        if (Array.isArray(value)) return value.slice(0, 20).map((item) => simpleValue(item, depth + 1));
        if (depth > 2 || !(value instanceof Object)) return String(value);
        const out = {};
        for (const key of Object.getOwnPropertyNames(value).slice(0, 30)) {
            const nested = value[key];
            if (nested === null || ["string", "number", "boolean"].includes(typeof nested)) out[key] = nested;
            else if (Array.isArray(nested)) out[key] = nested.slice(0, 20).map((item) => simpleValue(item, depth + 1));
            else if (nested instanceof Object) out[key] = simpleValue(nested, depth + 1);
        }
        return out;
    };

    const normalizeQueueItem = (value, index) => {
        if (!value || typeof value !== "object") return { index, value };
        return {
            index,
            id: value.id ?? value.trackId ?? value.identifier ?? value.mediaId,
            title: value.title ?? value.name,
            artist: value.artist ?? value.artistName,
            album: value.album,
            thumbnail: value.thumbnail ?? value.artwork ?? value.cover,
            url: value.url ?? value.uri,
            duration: value.duration
        };
    };

    const objectInfo = (value) => safe(() => {
        if (!value || (typeof value !== "object" && typeof value !== "function")) return null;
        const keys = Object.getOwnPropertyNames(value);
        const proto = Object.getPrototypeOf(value);
        const protoKeys = proto && proto !== Object.prototype ? Object.getOwnPropertyNames(proto) : [];
        return {
            type: typeof value,
            ctor: value.constructor && value.constructor.name,
            keys: keys.slice(0, 120),
            protoKeys: protoKeys.slice(0, 120),
            props: keys.slice(0, 60).map((key) => {
                const prop = value[key];
                return {
                    key,
                    type: typeof prop,
                    name: typeof prop === "function" ? prop.name : undefined,
                    isArray: Array.isArray(prop),
                    length: Array.isArray(prop) ? prop.length : undefined
                };
            })
        };
    });

    const queueIndex = safe(() => queueObject && typeof queueObject.getIndex === "function" ? queueObject.getIndex() : undefined);
    const queueContext = safe(() => queueObject && typeof queueObject.getContext === "function" ? simpleValue(queueObject.getContext()) : undefined);
    const queueItems = safe(() => {
        if (!queueObject || typeof queueObject.get !== "function") return [];
        const items = [];
        for (let i = 0; i < 500; i++) {
            const item = safe(() => queueObject.get(i));
            if (!item) break;
            const normalized = normalizeQueueItem(item, i);
            if (!normalized.title && !normalized.id) break;
            items.push(normalized);
            if (items.length >= 500) break;
        }
        return items;
    }) || [];
    const queueRows = safe(() => queryAll("button,[role='button']")
        .filter((element) => /sh-remove|remove from queue/i.test(`${element.className} ${element.getAttribute?.("aria-label") || ""}`))
        .map((button) => {
            const row = button.closest("div, li, [role='row']");
            if (!row) return null;
            const text = (row.innerText || row.textContent || "").trim().replace(/\s+/g, " ");
            return text || null;
        })
        .filter(Boolean)) || [];
    const queueRaw = safe(() => {
        if (!queueObject || typeof queueObject.get !== "function") return [];
        return [0, 1].map((index) => simpleValue(queueObject.get(index)));
    }) || [];

    const audio = safe(() => {
        const current = typeof Riff.audio === "function" ? Riff.audio() : null;
        if (!current) return null;
        return {
            keys: Object.getOwnPropertyNames(current),
            duration: current.duration,
            currentTime: current.currentTime,
            volume: current.volume,
            paused: current.paused
        };
    });

    return {
        riffKeys: safe(() => Object.getOwnPropertyNames(riff)) || [],
        filteredKeys: safe(() => Object.getOwnPropertyNames(riff).filter((key) => /queue|playlist|upnext|up next|track|play|next|prev|seek|volume|shuffle|repeat|audio|list/i.test(key))) || [],
        queueType: typeof riff.queue,
        queueCtor: safe(() => riff.queue && riff.queue.constructor ? riff.queue.constructor.name : undefined),
        queueKeys,
        queueProtoKeys,
        queueProps,
        queueSample: sample(queueArray),
        queueIndex,
        queueContext,
        queueItems,
        queueRows,
        queueRaw,
        apiInfo: objectInfo(riff.api),
        libraryInfo: objectInfo(riff.library),
        queryInfo: objectInfo(riff.query),
        domQueue: safe(() => queryAll('[id*="queue" i], [class*="queue" i], [aria-label*="queue" i], [data-testid*="queue" i], [id*="upnext" i], [class*="upnext" i], [aria-label*="up next" i], [id*="playlist" i], [class*="playlist" i]')
            .slice(0, 20)
            .map((element) => ({
                tag: element.tagName,
                id: element.id,
                className: element.className,
                aria: element.getAttribute?.("aria-label"),
                text: (element.textContent || "").slice(0, 200)
            }))) || [],
        buttons: safe(() => queryAll("button,[role='button']")
            .slice(0, 200)
            .map((element) => ({
                id: element.id,
                label: element.getAttribute?.("aria-label") || (element.textContent || "").trim().slice(0, 80),
                className: element.className
            }))) || [],
        audio
    };
}

    async function pushState() {
    if (!port) return;
    const data = await requestJson(
        `http://127.0.0.1:${port}/riff/state`,
        {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(snapshot())
        },
        700
    );
    if (!data) port = null;
}

function click(id) {
    const element = document.getElementById(id);
    if (element) element.click();
}

const LOOP_SETTLE_MS = 600;

function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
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
    return document.getElementById("btn-repeat")
        || document.querySelector('[data-testid="repeat"]')
        || document.querySelector('button[aria-label*="repeat" i]')
        || document.querySelector('[role="button"][aria-label*="repeat" i]')
        || document.querySelector('button[aria-label*="loop" i]')
        || document.querySelector('[role="button"][aria-label*="loop" i]');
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

function ensureQueuePage() {
    return new Promise(resolve => {
        const nav = document.getElementById("nav-queue");
        if (nav) nav.click();
        setTimeout(resolve, 500);
    });
}

function findQueueRowByIndex(index) {
    if (!Number.isFinite(index) || index < 0) return null;
    const buttons = Array.from(document.querySelectorAll("button,[role='button']"))
        .filter((element) => /sh-remove|remove from queue/i.test(`${element.className} ${element.getAttribute?.("aria-label") || ""}`));
    const rows = buttons
        .map((button) => button.closest("div, li, [role='row']"))
        .filter(Boolean);
    return rows[index] || null;
}

async function applyCommand(command) {
    if (!command || typeof command.type !== "string") return;

    try {
        switch (command.type) {
            case "queuePlay": {
                const index = Number(command.value);
                await ensureQueuePage();
                const row = findQueueRowByIndex(index);
                if (row) row.click();
                await delay(800);
                break;
            }
            case "queueReorder": {
                const [from, to] = String(command.value || "").split(":").map(Number);
                if (Number.isFinite(from) && Number.isFinite(to) && from !== to) {
                    await ensureQueuePage();
                    const source = findQueueRowByIndex(from);
                    const target = findQueueRowByIndex(to);
                    if (source && target) {
                        const data = new DataTransfer();
                        source.dispatchEvent(new DragEvent("dragstart", { dataTransfer: data, bubbles: true, cancelable: true }));
                        target.dispatchEvent(new DragEvent("dragover", { dataTransfer: data, bubbles: true, cancelable: true }));
                        target.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
                        source.dispatchEvent(new DragEvent("dragend", { dataTransfer: data, bubbles: true, cancelable: true }));
                        await delay(800);
                    }
                }
                break;
            }
            case "playpause":
                click("btn-play-pause");
                break;
            case "play":
                if (!Riff.isPlaying()) click("btn-play-pause");
                break;
            case "pause":
                if (Riff.isPlaying()) click("btn-play-pause");
                break;
            case "next":
                click("btn-next");
                break;
            case "prev":
                click("btn-prev");
                break;
            case "seek": {
                const audio = Riff.audio();
                if (audio && Number.isFinite(Number(command.value))) {
                    const max = Number.isFinite(audio.duration) ? audio.duration : Number(command.value);
                    audio.currentTime = Math.max(0, Math.min(Number(command.value), max));
                }
                break;
            }
            case "volume": {
                const slider = document.getElementById("volume-slider");
                if (slider && Number.isFinite(Number(command.value))) {
                    const percent = Math.max(0, Math.min(1, Number(command.value))) * 100;
                    slider.value = String(Math.round(percent));
                    slider.dispatchEvent(new Event("input", { bubbles: true }));
                }
                break;
            }
            case "shuffle":
                click("btn-shuffle");
                break;
            case "loop": {
                const before = readLoopState();
                const clicked = clickRepeatButton();
                await delay(LOOP_SETTLE_MS);
                let after = readLoopState();

                if (after === before) {
                    const apis = [
                        () => { if (typeof window.toggleRepeat === "function") window.toggleRepeat(); },
                        () => { if (typeof Riff !== "undefined" && typeof Riff.toggleRepeat === "function") Riff.toggleRepeat(); },
                        () => { if (typeof Riff !== "undefined" && typeof Riff.toggleLoop === "function") Riff.toggleLoop(); },
                        () => { if (typeof Riff !== "undefined" && typeof Riff.toggleRepeatMode === "function") Riff.toggleRepeatMode(); }
                    ];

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

async function pullCommands() {
    if (!port) return;
    const data = await requestJson(`http://127.0.0.1:${port}/riff/commands`, { method: "GET" }, 700);
    if (!data) {
        port = null;
        return;
    }
    if (Array.isArray(data.commands) && data.commands.length) {
        for (const command of data.commands) {
            await applyCommand(command);
        }
        await pushState();
    }
}

async function tick() {
    if (stopped || busy) return;
    busy = true;
    try {
        if (!port && !(await discover())) return;
        await pushState();
        await pullCommands();
    } finally {
        busy = false;
    }
}

const interval = setInterval(tick, POLL_MS);
tick();

return {
    stop() {
        stopped = true;
        clearInterval(interval);
        port = null;
    }
};
