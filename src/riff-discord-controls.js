/**
 * @name Discord Controls
 * @author kebab1337420
 * @version 1.2.4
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
        loop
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

async function applyCommand(command) {
    if (!command || typeof command.type !== "string") return;

    try {
        switch (command.type) {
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
