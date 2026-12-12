const fs = require("fs");
const path = require("path");

const code = fs.readFileSync(path.join(__dirname, "..", "src", "riff-discord-controls.js"), "utf8");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createEnvironment(options) {
    const settings = options || {};
    const posted = [];
        const clicks = [];
        const commandRequests = [];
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

    const playPauseButton = {
        click() {
            clicks.push("playpause");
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
        getElementById: (id) => {
            if (id === "btn-repeat" && settings.useIdButton) return button;
            if (id === "btn-play-pause") return playPauseButton;
            return null;
        },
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
        const path = u.split("?")[0];
                if (path.endsWith("/riff/status")) {
                    return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, service: "riff-controls", port: 52731 }) });
                }
                if (path.endsWith("/riff/state")) {
                    posted.push(JSON.parse(options.body));
                    return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) });
                }
                if (path.endsWith("/riff/commands")) {
                    const consumer = new URL(u).searchParams.get("consumer");
                    const matching = queue.filter(command => !command.consumerId || command.consumerId === consumer);
                    for (let i = queue.length - 1; i >= 0; i--) {
                        if (matching.includes(queue[i])) queue.splice(i, 1);
                    }
                    commandRequests.push({ url: u, consumer, commands: matching.map(command => command.type) });
                    return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, service: "riff-controls", commands: matching }) });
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
            commandRequests,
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
            const env = createEnvironment({ useIdButton: true, active: false });
            await sleep(350);
            assert(env.last && env.last.consumerId, "state includes consumerId");
            assert(env.last && Number.isFinite(env.last.seq) && env.last.seq > 0, "state includes seq");
            const firstSeq = env.last.seq;
            assert(env.commandRequests.some(request => request.consumer === env.last.consumerId), "commands requested with consumer ID");
            await sleep(350);
            assert(env.last && env.last.seq > firstSeq, "seq increments");
            env.queue.push({ type: "playpause", consumerId: "other-consumer" });
            env.queue.push({ type: "loop", consumerId: env.last.consumerId });
            await sleep(1300);
            assert(env.clicks.includes("button"), "own consumer loop command delivered");
            assert(!env.clicks.includes("playpause"), "foreign consumer command not delivered");
            assert(env.last && env.last.loop === true, "own consumer loop state changed");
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