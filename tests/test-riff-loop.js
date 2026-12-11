const fs = require("fs");
const path = require("path");

const code = fs.readFileSync(path.join(__dirname, "..", "src", "riff-discord-controls.js"), "utf8");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createEnvironment(options) {
    const settings = options || {};
    const posted = [];
    const clicks = [];
    const queue = [];
    let active = !!settings.active;

    const button = {
        classList: {
            contains: (name) => name === "active" && active
        },
        getAttribute: (name) => {
            if (name === "aria-pressed") return String(active);
            if (name === "data-active") return String(active);
            return null;
        },
        click() {
            clicks.push("button");
            if (settings.noopButton) return;
            active = !active;
        }
    };

    const ariaButton = {
        classList: {
            contains: (name) => name === "active" && active
        },
        getAttribute: (name) => {
            if (name === "aria-pressed") return String(active);
            return null;
        },
        click() {
            clicks.push("api-button");
            if (settings.noopButton) return;
            active = !active;
        }
    };

    const windowStub = {
        addEventListener() {},
        toggleRepeat() {
            active = !active;
            clicks.push("api");
        }
    };

    const documentStub = {
        hidden: false,
        addEventListener() {},
        querySelectorAll: () => [],
        getElementById: (id) => (id === "btn-repeat" && settings.useIdButton ? button : null),
        querySelector: (selector) => {
            if (settings.useAriaButton && (selector.includes('aria-label*="repeat"') || selector.includes('aria-label*="loop"'))) return ariaButton;
            return null;
        }
    };

    const localStorageStub = {
        getItem: (key) => (key === "riff_repeat" ? (active ? "1" : "0") : null)
    };

    global.fetch = (url, options) => {
        const u = String(url);
        if (u.endsWith("/riff/status")) {
            return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, service: "riff-controls", port: 52731 }) });
        }
        if (u.endsWith("/riff/state")) {
            posted.push(JSON.parse(options.body));
            return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) });
        }
        if (u.endsWith("/riff/commands")) {
            return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, service: "riff-controls", commands: queue.splice(0, queue.length) }) });
        }
        return Promise.resolve({ ok: false, json: () => Promise.resolve(null) });
    };

    const Riff = {
        getTrack: () => ({ id: "t1", title: "Test", artist: "Artist", album: "Album", thumbnail: "", url: "", platform: "test" }),
        audio: () => ({ duration: 100, currentTime: 5, volume: 0.8 }),
        isPlaying: () => true,
        shuffle: { isOn: () => false },
        toggleRepeat() {
            active = !active;
            clicks.push("riff-api");
        }
    };

    const factory = new Function("Riff", "window", "document", "localStorage", "fetch", code);
    const api = factory(Riff, windowStub, documentStub, localStorageStub, global.fetch);

    return {
        api,
        posted,
        clicks,
        queue,
        get last() { return posted[posted.length - 1]; }
    };
}

const assert = (condition, message) => {
    if (!condition) {
        console.error("FAIL:", message);
        process.exitCode = 1;
    } else {
        console.log("ok:", message);
    }
};

(async () => {
    {
        const env = createEnvironment({ useIdButton: true, active: false });
        await sleep(350);
        assert(env.last && env.last.loop === false, "id button: initial loop=false");
        env.queue.push({ type: "loop" });
        await sleep(1300);
        assert(env.clicks.includes("button"), "id button: loop command clicks the repeat button");
        assert(env.last && env.last.loop === true, "id button: loop=true after toggle");
        env.queue.push({ type: "loop" });
        await sleep(1300);
        assert(env.last && env.last.loop === false, "id button: loop=false after second toggle");
        env.api.stop();
    }

    {
        const env = createEnvironment({ useAriaButton: true, active: false });
        await sleep(350);
        assert(env.last && env.last.loop === false, "aria button: initial loop=false");
        env.queue.push({ type: "loop" });
        await sleep(1300);
        assert(env.clicks.includes("api-button"), "aria button: loop command clicks the aria repeat button");
        assert(env.last && env.last.loop === true, "aria button: loop=true after toggle");
        env.api.stop();
    }

    {
        const env = createEnvironment({ active: false });
        await sleep(350);
        assert(env.last && env.last.loop === false, "api fallback: initial loop=false");
        env.queue.push({ type: "loop" });
        await sleep(1300);
        assert(env.clicks.some((click) => click === "api" || click === "riff-api"), "api fallback: loop command falls back to an API");
        assert(env.last && env.last.loop === true, "api fallback: loop=true after API toggle");
        env.api.stop();
    }

    {
        const env = createEnvironment({ useIdButton: true, noopButton: true, active: false });
        await sleep(350);
        env.queue.push({ type: "loop" });
        await sleep(1300);
        assert(env.clicks.includes("button"), "noop button: loop command still clicks the button");
        assert(env.clicks.some((click) => click === "api" || click === "riff-api"), "noop button: loop command falls back to an API");
        assert(env.last && env.last.loop === true, "noop button: loop=true after API fallback");
        env.api.stop();
    }

    console.log(process.exitCode ? "TESTS FAILED" : "ALL TESTS PASSED");
})();