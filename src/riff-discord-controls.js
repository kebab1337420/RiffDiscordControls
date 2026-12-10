/**
 * @name Discord Controls
 * @author kebab1337420
 * @version 1.2.1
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
        const repeatButton = document.getElementById("btn-repeat");
        loop = !!(repeatButton && repeatButton.classList.contains("active"))
            || (typeof localStorage !== "undefined" && localStorage.getItem("riff_repeat") === "1");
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

function applyCommand(command) {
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
            case "loop":
                if (typeof window.toggleRepeat === "function") window.toggleRepeat();
                else click("btn-repeat");
                break;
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
        data.commands.forEach(applyCommand);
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
