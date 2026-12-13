/*
 * Vencord, a modification for Discord's desktop app
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import ErrorBoundary from "@components/ErrorBoundary";
import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType, PluginNative } from "@utils/types";
import { useEffect, useRef, useState } from "@webpack/common";
import type { ComponentType } from "react";

import type { RiffCommandType, RiffQueueInfo, RiffQueueItem, RiffState, RiffUpdateInfo } from "./types";
import "./style.css";

const Native = VencordNative.pluginHelpers.RiffControls as PluginNative<typeof import("./native")>;

const STATE_POLL_MS = 50;
const STALE_AFTER_MS = 10000;
const VERSION = "1.3.1";
const BUILD_MARKER = "riff-controls-build-1.3.1";
const UPDATE_CHECK_MS = 30 * 60 * 1000;
const LOOP_PENDING_MS = 1800;

const DEFAULT_COLOR = "#8A2BE2";
const PRESET_COLORS = ["#8A2BE2", "#E74C3C", "#2ECC71", "#3498DB", "#F39C12", "#E91E63", "#00BCD4", "#FFFFFF"];

function toSixDigit(hex: string): string {
    const value = hex.replace("#", "");
    const full = value.length === 3 ? value.split("").map(char => char + char).join("") : value;
    return `#${full.toUpperCase()}`;
}

function ColorPicker({ settingKey, label, description, setValue }: {
    settingKey: "shuffleColor" | "loopColor";
    label: string;
    description: string;
    setValue: (value: string) => void;
}) {
    const values = buttonSettings.use([settingKey]);
    const value = normalizeColor(values[settingKey], DEFAULT_COLOR);

    return (
        <div className="vc-riff-color-setting">
            <div className="vc-riff-color-setting-head">
                <span className="vc-riff-color-label">{label}</span>
                <code className="vc-riff-color-hex">{value.toUpperCase()}</code>
            </div>
            <div className="vc-riff-color-setting-body">
                <input
                    className="vc-riff-color-input"
                    type="color"
                    value={toSixDigit(value)}
                    aria-label={`${label} picker`}
                    onChange={event => setValue(event.currentTarget.value)}
                />
                <div className="vc-riff-color-presets" role="group" aria-label={`${label} presets`}>
                    {PRESET_COLORS.map(color => (
                        <button
                            key={color}
                            type="button"
                            className={`vc-riff-color-swatch${value.toLowerCase() === color.toLowerCase() ? " selected" : ""}`}
                            style={{ backgroundColor: color }}
                            aria-label={`Use ${color}`}
                            title={color}
                            onClick={() => setValue(color)}
                        />
                    ))}
                    <button
                        type="button"
                        className="vc-riff-color-reset"
                        onClick={() => setValue(DEFAULT_COLOR)}
                    >
                        Reset
                    </button>
                </div>
            </div>
            <div className="vc-riff-color-setting-description">{description}</div>
        </div>
    );
}

const buttonSettings = definePluginSettings({
    shuffleColor: {
        type: OptionType.COMPONENT,
        component: (props: any) => (
            <ColorPicker
                settingKey="shuffleColor"
                label="Shuffle active color"
                description="Click the color box to open the picker, or choose a preset."
                setValue={props.setValue}
            />
        ),
        default: DEFAULT_COLOR
    },
    loopColor: {
        type: OptionType.COMPONENT,
        component: (props: any) => (
            <ColorPicker
                settingKey="loopColor"
                label="Loop active color"
                description="Click the color box to open the picker, or choose a preset."
                setValue={props.setValue}
            />
        ),
        default: DEFAULT_COLOR
    }
});

function normalizeColor(value: unknown, fallback: string): string {
    if (typeof value !== "string") return fallback;
    const color = value.trim();
    return /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(color) ? color : fallback;
}

function withAlpha(hex: string, alpha: number): string {
    const value = hex.replace("#", "");
    const full = value.length === 3 ? value.split("").map((char) => char + char).join("") : value;
    const alphaHex = Math.round(Math.min(1, Math.max(0, alpha)) * 255).toString(16).padStart(2, "0");
    return `#${full}${alphaHex}`;
}

function formatTime(seconds: number) {
    if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
    seconds = Math.floor(seconds);

    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;

    return h > 0
        ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
        : `${m}:${String(s).padStart(2, "0")}`;
}

function paintProgress(value: number, duration: number, input: HTMLInputElement | null, time: HTMLSpanElement | null) {
    if (!input) return;
    const clamped = Math.max(0, Math.min(duration, value));
    input.value = clamped.toFixed(2);
    input.style.setProperty("--vc-riff-progress", `${duration > 0 ? (clamped / duration) * 100 : 0}%`);
    if (time) {
        const text = formatTime(clamped);
        if (time.textContent !== text) time.textContent = text;
    }
}

function extractQueue(debug: Record<string, unknown> | undefined): RiffQueueInfo {
    const items: RiffQueueItem[] = [];
    const rawItems = debug?.queueItems;
    if (Array.isArray(rawItems)) {
        for (const entry of rawItems) {
            if (!entry || typeof entry !== "object") continue;
            const item = entry as Record<string, unknown>;
            const title = typeof item.title === "string" ? item.title : "";
            const id = typeof item.id === "string" ? item.id : undefined;
            if (!title && !id) continue;
            items.push({
                queueIndex: typeof item.queueIndex === "number" && Number.isFinite(item.queueIndex) ? item.queueIndex : undefined,
                id,
                title: title || "Unknown title",
                artist: typeof item.artist === "string" ? item.artist : undefined,
                album: typeof item.album === "string" ? item.album : undefined,
                thumbnail: typeof item.thumbnail === "string" ? item.thumbnail : undefined,
                url: typeof item.url === "string" ? item.url : undefined,
                platform: typeof item.platform === "string" ? item.platform : undefined,
                duration: typeof item.duration === "number" ? item.duration : undefined
            });
        }
    }

    const rows = Array.isArray(debug?.queueRows)
        ? debug.queueRows.filter((row): row is string => typeof row === "string")
        : [];

    // -1 means "the current track is not in the visible queue" (search/radio
    // context). Do not clamp it to 0 or the panel highlights an unrelated row.
    const index = typeof debug?.queueIndex === "number" && Number.isFinite(debug.queueIndex)
        ? Math.floor(debug.queueIndex)
        : -1;

    const queueSource = typeof debug?.queueSource === "string" ? debug.queueSource : "queue";
    const currentContext = typeof debug?.currentContext === "string" ? debug.currentContext : undefined;
    return { items, rows, index, queueSource, currentContext };
}

function useRiffState(): { state: RiffState | null; refresh: () => void } {
    const [state, setState] = useState<RiffState | null>(null);
    const [refreshKey, setRefreshKey] = useState(0);

    useEffect(() => {
        let alive = true;

        const tick = () => {
            const request = Native?.getState?.();
            request?.then(next => {
                if (alive && next && typeof next === "object") setState(next);
            }).catch(() => { });
        };

        tick();
        const interval = setInterval(tick, STATE_POLL_MS);

        return () => {
            alive = false;
            clearInterval(interval);
        };
    }, [refreshKey]);

    const refresh = () => setRefreshKey(key => key + 1);

    return { state, refresh };
}

function sendCommand(type: RiffCommandType, value?: number | string, consumerId?: string) {
    const request = Native?.sendCommand?.({ type, value }, consumerId);
    request?.catch(() => { });
}

function RiffPanelComponent() {
    const { state, refresh } = useRiffState();
    const colors = buttonSettings.use(["shuffleColor", "loopColor"]);
    const shuffleColor = normalizeColor(colors.shuffleColor, "#8A2BE2");
    const loopColor = normalizeColor(colors.loopColor, "#8A2BE2");
    const [dragPosition, setDragPosition] = useState<number | null>(null);
    const [coverBroken, setCoverBroken] = useState(false);
    const [update, setUpdate] = useState<RiffUpdateInfo | null>(null);
    const [updateBusy, setUpdateBusy] = useState(false);
    const [updateMessage, setUpdateMessage] = useState<string | null>(null);
    const [queueOpen, setQueueOpen] = useState(false);
    const [queueBusy, setQueueBusy] = useState<number | null>(null);
    const [queueMessage, setQueueMessage] = useState<string | null>(null);
    const [queueDragIndex, setQueueDragIndex] = useState<number | null>(null);
    const [queueOverIndex, setQueueOverIndex] = useState<number | null>(null);
    const currentQueueRowRef = useRef<HTMLDivElement | null>(null);
    const suppressQueueClick = useRef(false);
    const autoQueueReorderRef = useRef<string | null>(null);
    const queueTimerRef = useRef<number | null>(null);
    const loopTimerRef = useRef<number | null>(null);
    const [loopPending, setLoopPending] = useState(false);
    const [optimistic, setOptimistic] = useState<{ patch: { playing?: boolean; shuffle?: boolean; loop?: boolean } } | null>(null);
    const optimisticTimerRef = useRef<number | null>(null);
    const loopBeforeRef = useRef<boolean | null>(null);
    const loopPendingRef = useRef(false);
    const [loopError, setLoopError] = useState<string | null>(null);
        const [navPending, setNavPending] = useState(false);
        const navTimerRef = useRef<number | null>(null);
        const fullQueueRef = useRef<RiffQueueInfo | null>(null);
        const debug = state?.debug;
        const hasFullQueue = !!debug && debug.queueFull === true && Array.isArray(debug.queueItems);
        const queueInfo = hasFullQueue ? extractQueue(debug) : (fullQueueRef.current ?? extractQueue(debug));
        const queueLength = typeof debug?.queueLength === "number" ? debug.queueLength : queueInfo.items.length;
        const queueCount = queueLength > 0 ? queueLength : queueInfo.items.length || queueInfo.rows.length;
        // Show the toggle as soon as the queue exists (index > 0) even if item extraction hasn't populated yet.
        const queueLabelCount = queueCount > 0 ? queueCount : queueInfo.index + 1;

    const connected = !!state && Date.now() - state.updatedAt < STALE_AFTER_MS;
    const track = connected ? state!.track : null;
    const playing = connected ? state!.isPlaying : false;
    const duration = connected ? state!.duration || 0 : 0;
    const shuffle = connected ? state!.shuffle : false;
    const loop = connected ? state!.loop : false;
    const displayPlaying = optimistic?.patch.playing ?? playing;
        const displayShuffle = optimistic?.patch.shuffle ?? shuffle;
        const displayLoop = optimistic?.patch.loop ?? loop;
        const riffPluginVersion = state?.pluginVersion;
        const runtimeOutdated = !!state && riffPluginVersion !== VERSION;
    const position = dragPosition ?? (connected ? state!.position || 0 : 0);
    const loopRef = useRef(loop);
    const seekRef = useRef<HTMLInputElement>(null);
    const timeCurrentRef = useRef<HTMLSpanElement>(null);
    const dragPositionRef = useRef(dragPosition);
    dragPositionRef.current = dragPosition;
    const progressAnchorRef = useRef({ position: 0, at: 0, playing: false, duration: 0, trackId: "" });
    const seekTargetRef = useRef<number | null>(null);
    const seekAtRef = useRef(0);

    useEffect(() => {
        loopRef.current = loop;
    }, [loop]);

    useEffect(() => {
        if (loopPendingRef.current && loopBeforeRef.current !== null && loop !== loopBeforeRef.current) {
            loopPendingRef.current = false;
            loopBeforeRef.current = null;
            setLoopPending(false);
            setLoopError(null);
        }
    }, [loop]);

    useEffect(() => {
            if (!optimistic || !state) return;
            const matches = Object.entries(optimistic.patch).every(([key, value]) => {
                if (key === "playing") return state.isPlaying === value;
                if (key === "shuffle") return state.shuffle === value;
                if (key === "loop") return state.loop === value;
                return true;
            });
            if (matches) {
                setOptimistic(null);
                if (optimisticTimerRef.current != null) {
                    window.clearTimeout(optimisticTimerRef.current);
                    optimisticTimerRef.current = null;
                }
            }
        }, [optimistic, state]);

        useEffect(() => {
            const debug = state?.debug;
            if (!debug) return;
            if (debug.queueFull === true) {
                fullQueueRef.current = extractQueue(debug);
            } else if (fullQueueRef.current) {
                fullQueueRef.current = {
                    ...fullQueueRef.current,
                    index: typeof debug.queueIndex === "number" ? debug.queueIndex : fullQueueRef.current.index,
                    queueSource: typeof debug.queueSource === "string" ? debug.queueSource : fullQueueRef.current.queueSource,
                    currentContext: typeof debug.currentContext === "string" ? debug.currentContext : fullQueueRef.current.currentContext,
                };
            }
        }, [state?.debug?.queueFull, state?.debug?.queueItems, state?.debug?.queueIndex, state?.debug?.queueSource, state?.debug?.currentContext]);

        useEffect(() => {
            if (!navPending) return;
            setNavPending(false);
            if (navTimerRef.current != null) {
                window.clearTimeout(navTimerRef.current);
                navTimerRef.current = null;
            }
        }, [track?.id]);

    // Keep a smooth clock between state samples. Riff only reports the audio
    // position when its poll runs, so the panel would otherwise jump in steps;
    // interpolate from the last sample while playing and repaint on pause/seek.
    useEffect(() => {
        const anchor = progressAnchorRef.current;
        const now = performance.now();

        if (!track || duration <= 0) {
            anchor.position = 0;
            anchor.at = now;
            anchor.playing = false;
            anchor.duration = 0;
            anchor.trackId = "";
            paintProgress(0, 0, seekRef.current, timeCurrentRef.current);
            return;
        }

        const trackId = track?.id || "";

        if (seekTargetRef.current != null) {
            if (state && state.updatedAt >= seekAtRef.current) {
                seekTargetRef.current = null;
                anchor.position = position;
                anchor.at = now;
                anchor.playing = playing;
                anchor.duration = duration;
                anchor.trackId = trackId;
            } else {
                anchor.position = seekTargetRef.current;
                anchor.at = now;
                anchor.playing = playing;
                anchor.duration = duration;
                anchor.trackId = trackId;
                paintProgress(anchor.position, duration, seekRef.current, timeCurrentRef.current);
                return;
            }
        }

        const trackChanged = anchor.trackId !== trackId || Math.abs(anchor.duration - duration) > 0.5;
        if (trackChanged) {
            anchor.position = position;
            anchor.at = now;
            anchor.playing = playing;
            anchor.duration = duration;
            anchor.trackId = trackId;
            paintProgress(position, duration, seekRef.current, timeCurrentRef.current);
            return;
        }

        if (position < anchor.position - 1) anchor.position = position;
        else anchor.position = Math.max(anchor.position, position);
        anchor.at = now;
        anchor.playing = playing;
        anchor.duration = duration;
        anchor.trackId = trackId;

        if (!playing || dragPosition != null) {
            paintProgress(anchor.position, anchor.duration, seekRef.current, timeCurrentRef.current);
        }
    }, [track?.id, duration, position, playing, dragPosition, state?.updatedAt]);

    useEffect(() => {
        if (!connected || !playing) return;
        let frame = 0;
        const tick = (now: number) => {
            const anchor = progressAnchorRef.current;
            if (dragPositionRef.current == null && anchor.duration > 0) {
                const elapsed = Math.max(0, (now - anchor.at) / 1000);
                paintProgress(anchor.position + elapsed, anchor.duration, seekRef.current, timeCurrentRef.current);
            }
            frame = requestAnimationFrame(tick);
        };
        frame = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(frame);
    }, [connected, playing, track?.id, duration]);

    useEffect(() => {
        setCoverBroken(false);
        setDragPosition(null);
    }, [track?.id, track?.thumbnail]);

    useEffect(() => {
        if (!queueOpen) {
            setQueueDragIndex(null);
            setQueueOverIndex(null);
            return;
        }
        currentQueueRowRef.current?.scrollIntoView({ block: "nearest" });
    }, [queueOpen, queueInfo.index]);

    useEffect(() => {
        if (!queueOpen) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") setQueueOpen(false);
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [queueOpen]);

    useEffect(() => () => {
            if (queueTimerRef.current != null) window.clearTimeout(queueTimerRef.current);
            if (loopTimerRef.current != null) window.clearTimeout(loopTimerRef.current);
            if (optimisticTimerRef.current != null) window.clearTimeout(optimisticTimerRef.current);
            if (navTimerRef.current != null) window.clearTimeout(navTimerRef.current);
        }, []);

    // No auto-reorder: reordering the real queue while playing a track the user
    // just picked (e.g. a random queue track) desyncs Riff's playback context
    // and drops the bridge connection. The queue panel already shows the real
    // queue, so reordering is purely manual via drag-and-drop.
    useEffect(() => {
        autoQueueReorderRef.current = null;
    }, [queueOpen, connected]);

    useEffect(() => {
        let alive = true;

        const check = () => {
            const request = Native?.checkUpdateVersion?.(VERSION);
            request?.then((info) => {
                if (alive && info && typeof info === "object") setUpdate(info);
            }).catch(() => { });
        };

        check();
        const interval = setInterval(check, UPDATE_CHECK_MS);

        return () => {
            alive = false;
            clearInterval(interval);
        };
    }, []);

    const applyUpdate = () => {
        if (!update?.downloadUrl || updateBusy) return;

        setUpdateBusy(true);
        setUpdateMessage(null);

        const request = Native?.installUpdate?.(update.downloadUrl, update.latestVersion ?? VERSION, true);
        request?.then((result) => {
            if (result?.ok) {
                setUpdate((current) => current ? { ...current, hasUpdate: false } : current);
                setUpdateMessage(result.message ?? "Update installed. Restart Discord and Riff.");
            } else {
                setUpdateMessage(result?.message ?? "Update failed.");
            }
            setUpdateBusy(false);
        }).catch(() => {
            setUpdateMessage("Update failed.");
            setUpdateBusy(false);
        });
    };

    const queuePlay = (index: number) => {
        if (queueBusy != null) return;
        if (queueTimerRef.current != null) window.clearTimeout(queueTimerRef.current);
        setQueueBusy(index);
        setQueueMessage(null);
        sendCommand("queuePlay", index, state?.consumerId);
        queueTimerRef.current = window.setTimeout(() => {
            queueTimerRef.current = null;
            setQueueBusy(null);
        }, 400);
    };

    const queueReorder = (from: number, to: number) => {
        if (from === to || queueBusy != null) return;
        if (queueTimerRef.current != null) window.clearTimeout(queueTimerRef.current);
        setQueueBusy(to);
        setQueueMessage(null);
        sendCommand("queueReorder", `${from}:${to}`, state?.consumerId);
        queueTimerRef.current = window.setTimeout(() => {
            queueTimerRef.current = null;
            setQueueBusy(null);
        }, 400);
    };

    const renderUpdateButton = () => {
        if (!update?.hasUpdate || !update.downloadUrl) return null;

        return (
            <button
                className={`vc-riff-ctl vc-riff-update${updateBusy ? " disabled" : ""}`}
                type="button"
                aria-label="Update available"
                title={updateBusy ? "Updating..." : `Update to ${update.latestVersion ?? ""}`}
                disabled={updateBusy}
                onClick={applyUpdate}
            >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                    <polyline points="7 10 12 15 17 10" />
                    <line x1="12" y1="15" x2="12" y2="3" />
                </svg>
            </button>
        );
    };

    const renderQueueToggle = () => (
        <button
            className={`vc-riff-queue-toggle vc-riff-queue${queueOpen ? " active" : ""}`}
            type="button"
            aria-label={queueOpen ? "Hide queue" : `Queue (${queueLabelCount} tracks)`}
            aria-expanded={queueOpen}
            title={queueOpen ? "Hide queue" : `Queue (${queueLabelCount} tracks)`}
            onClick={() => {
                setQueueOpen((open) => !open);
                setQueueMessage(null);
            }}
        >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M4 7h16M4 12h16M4 17h16" />
            </svg>
        </button>
    );

    const renderQueuePanel = () => {
        if (!queueOpen) return null;

        // The Riff plugin returns items already in play order (shuffle order when
        // enabled). Each item keeps its original queue index for play/reorder.
        const items = queueInfo.items.length
            ? queueInfo.items.map((item, index) => ({
                key: `${item.queueIndex ?? index}:${item.id ?? index}`,
                queueIndex: item.queueIndex ?? index,
                title: item.title,
                artist: item.artist
            }))
            : queueInfo.rows.map((row, index) => ({
                key: `row-${index}`,
                queueIndex: index,
                title: row,
                artist: undefined
            }));
        if (!items.length) return null;

        const currentIndex = queueInfo.index;

        return (
            <div className="vc-riff-queue-panel" role="dialog" aria-label="Queue">
                <div className="vc-riff-queue-head">
                    <div className="vc-riff-queue-heading">
                        <span className="vc-riff-queue-title">Queue</span>
                        <span className="vc-riff-queue-count">{queueLength > 0 ? queueLength : items.length}</span>
                    </div>
                    <button
                        className="vc-riff-queue-close"
                        type="button"
                        onClick={() => setQueueOpen(false)}
                        aria-label="Close queue"
                    >
                        ×
                    </button>
                </div>
                <div className="vc-riff-queue-list" aria-busy={queueBusy != null}>
                    {items.map((item, index) => {
                        const current = index === currentIndex;
                        const dragging = queueDragIndex === item.queueIndex;
                        const dropTarget = queueOverIndex === item.queueIndex && !dragging;
                        return (
                            <div
                                key={item.key}
                                ref={current ? currentQueueRowRef : undefined}
                                className={`vc-riff-queue-row${current ? " current" : ""}${dragging ? " dragging" : ""}${dropTarget ? " drop-target" : ""}`}
                                draggable
                                aria-current={current ? "true" : undefined}
                                title="Click to play, drag to reorder"
                                onClick={() => {
                                    if (suppressQueueClick.current) return;
                                    queuePlay(item.queueIndex);
                                }}
                                onDragStart={(event) => {
                                    suppressQueueClick.current = true;
                                    event.dataTransfer.effectAllowed = "move";
                                    event.dataTransfer.setData("text/plain", String(item.queueIndex));
                                    setQueueDragIndex(item.queueIndex);
                                }}
                                onDragEnd={() => {
                                    setQueueDragIndex(null);
                                    setQueueOverIndex(null);
                                    window.setTimeout(() => { suppressQueueClick.current = false; }, 100);
                                }}
                                onDragEnter={() => setQueueOverIndex(item.queueIndex)}
                                onDragOver={(event) => {
                                    event.preventDefault();
                                    event.dataTransfer.dropEffect = "move";
                                }}
                                onDrop={(event) => {
                                    event.preventDefault();
                                    const from = Number(event.dataTransfer.getData("text/plain"));
                                    setQueueDragIndex(null);
                                    setQueueOverIndex(null);
                                    if (Number.isFinite(from) && from !== item.queueIndex) queueReorder(from, item.queueIndex);
                                }}
                            >
                                <span className="vc-riff-queue-grip" aria-hidden="true">
                                    <svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor">
                                        <circle cx="3" cy="3" r="1.1" />
                                        <circle cx="7" cy="3" r="1.1" />
                                        <circle cx="3" cy="7" r="1.1" />
                                        <circle cx="7" cy="7" r="1.1" />
                                        <circle cx="3" cy="11" r="1.1" />
                                        <circle cx="7" cy="11" r="1.1" />
                                    </svg>
                                </span>
                                <span className="vc-riff-queue-index">
                                    {current
                                        ? <span className="vc-riff-queue-playing" role="img" aria-label="Playing"><i /><i /><i /></span>
                                        : index + 1}
                                </span>
                                <span className="vc-riff-queue-title">{item.title}</span>
                                {item.artist ? <span className="vc-riff-queue-artist">{item.artist}</span> : null}
                            </div>
                        );
                    })}
                </div>
                {queueBusy != null ? <div className="vc-riff-queue-note" role="status">Applying…</div> : null}
                {queueMessage ? <div className="vc-riff-queue-note" role="status">{queueMessage}</div> : null}
            </div>
        );
    };

    const setOptimisticPatch = (patch: { playing?: boolean; shuffle?: boolean; loop?: boolean }) => {
        setOptimistic({ patch });
        if (optimisticTimerRef.current != null) window.clearTimeout(optimisticTimerRef.current);
        optimisticTimerRef.current = window.setTimeout(() => {
            optimisticTimerRef.current = null;
            setOptimistic(null);
        }, 1500);
    };

    const startNavPending = () => {
        if (navTimerRef.current != null) window.clearTimeout(navTimerRef.current);
        setNavPending(true);
        navTimerRef.current = window.setTimeout(() => {
            navTimerRef.current = null;
            setNavPending(false);
        }, 1200);
    };

    const toggleLoop = () => {
        if (loopPendingRef.current) return;
        const before = displayLoop;
        loopBeforeRef.current = before;
        loopPendingRef.current = true;
        setLoopPending(true);
        setLoopError(null);
        setOptimisticPatch({ loop: !before });
        sendCommand("loop", undefined, state?.consumerId);
        if (loopTimerRef.current != null) window.clearTimeout(loopTimerRef.current);
        loopTimerRef.current = window.setTimeout(() => {
            loopTimerRef.current = null;
            if (!loopPendingRef.current) return;
            loopPendingRef.current = false;
            setLoopPending(false);
            if (loopBeforeRef.current !== null && loop === loopBeforeRef.current) {
                setLoopError("Loop did not change. Check that Riff is running and connected.");
            }
            loopBeforeRef.current = null;
        }, LOOP_PENDING_MS);
    };

    if (!connected) {
            return (
                <div className="vc-riff-player vc-riff-disconnected vc-riff-waiting" data-riff-build={BUILD_MARKER}>
                    <div className="vc-riff-main-row">
                                            <div className="vc-riff-main">
                                                <div className="vc-riff-disconnected-head">
                                                    <span className="vc-riff-status-dot" aria-hidden="true" />
                                                    <div className="vc-riff-titles">
                                                        <div className="vc-riff-title">Riff Controls</div>
                                                        <div className="vc-riff-artist">{state ? "Reconnecting to Riff..." : "Waiting for Riff..."}</div>
                                </div>
                                <button
                                    className="vc-riff-ctl vc-riff-refresh"
                                    type="button"
                                    onClick={refresh}
                                    aria-label="Refresh Riff status"
                                    title="Refresh"
                                >
                                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                        <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                                        <polyline points="21 3 21 9 15 9" />
                                    </svg>
                                </button>
                            </div>
                            <div className="vc-riff-update-note">
                                {state ? "Riff stopped responding. Check that it is still running, then refresh." : "Start Riff to enable the player controls."}
                            </div>
                            {renderUpdateButton()}
                            {updateMessage ? <div className="vc-riff-update-note">{updateMessage}</div> : null}
                        </div>
                                            </div>
                                        </div>
                                    );
                                }

                                if (!track) {
        const status = "No track loaded in Riff";
        const hint = "Start a track in Riff to use the player controls.";

        return (
            <div className="vc-riff-player vc-riff-disconnected" data-riff-build={BUILD_MARKER}>
                <div className="vc-riff-main-row">
                                    <div className="vc-riff-main">
                                        <div className="vc-riff-disconnected-head">
                                            <span className="vc-riff-status-dot" aria-hidden="true" />
                                            <div className="vc-riff-titles">
                                                <div className="vc-riff-title">Riff Controls</div>
                                                <div className="vc-riff-artist">{status}</div>
                            </div>
                            <button
                                className="vc-riff-ctl vc-riff-refresh"
                                type="button"
                                onClick={refresh}
                                aria-label="Refresh Riff status"
                                title="Refresh"
                            >
                                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                    <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                                    <polyline points="21 3 21 9 15 9" />
                                </svg>
                            </button>
                        </div>
                        <div className="vc-riff-update-note">{hint}</div>
                        {renderUpdateButton()}
                        {updateMessage ? <div className="vc-riff-update-note">{updateMessage}</div> : null}
                    </div>
                                    </div>
                                </div>
                            );
                        }
                        const commitSeek = () => {
        if (dragPosition == null) return;
        const target = dragPosition;
        progressAnchorRef.current.position = target;
        progressAnchorRef.current.at = performance.now();
        progressAnchorRef.current.playing = playing;
        progressAnchorRef.current.duration = duration;
        progressAnchorRef.current.trackId = track?.id || "";
        seekTargetRef.current = target;
        seekAtRef.current = Date.now();
        paintProgress(target, duration, seekRef.current, timeCurrentRef.current);
        sendCommand("seek", target, state?.consumerId);
        setDragPosition(null);
    };

    const max = Math.max(1, Math.floor(duration));

    return (
        <div className="vc-riff-player" data-riff-build={BUILD_MARKER}>
                    {runtimeOutdated ? (
                        <div className="vc-riff-update-note">
                            Riff/panel version mismatch (Riff: {riffPluginVersion ?? "unknown"}, panel: {VERSION}). Close Riff then Discord, reopen, and reinstall if needed.
                        </div>
                    ) : null}
                    <div className="vc-riff-main-row">
                            {queueCount > 0 || queueInfo.index > 0 ? renderQueueToggle() : null}
                            <div className="vc-riff-main">
                                <div className="vc-riff-info">
                        {track.thumbnail && !coverBroken ? (
                            <img
                                className="vc-riff-cover"
                                src={track.thumbnail}
                                alt=""
                                onError={() => setCoverBroken(true)}
                            />
                        ) : (
                            <div className="vc-riff-cover vc-riff-cover-empty" aria-hidden="true">
                                <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                                    <path d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6Z" />
                                </svg>
                            </div>
                        )}

                        <div className="vc-riff-titles">
                            <div className="vc-riff-title" title={track.title}>
                                {track.title || "Unknown title"}
                            </div>
                            <div className="vc-riff-artist" title={track.artist || "Unknown artist"}>
                                {track.artist || "Unknown artist"}
                            </div>
                            {track.album && (
                                <div className="vc-riff-album" title={track.album}>
                                    {track.album}
                                </div>
                            )}
                        </div>
                    </div>

                    <input
                        ref={seekRef}
                        className="vc-riff-seek"
                        type="range"
                        min={0}
                        max={max}
                        step="any"
                        disabled={duration <= 0}
                        defaultValue={Math.min(Math.floor(position), max)}
                        aria-label="Seek"
                        onChange={event => {
                            const value = Number(event.currentTarget.value);
                            setDragPosition(value);
                            paintProgress(value, duration, event.currentTarget, timeCurrentRef.current);
                        }}
                        onPointerUp={commitSeek}
                        onKeyUp={commitSeek}
                        onBlur={commitSeek}
                    />

                    <div className="vc-riff-times">
                        <span ref={timeCurrentRef} />
                        <span>{formatTime(duration)}</span>
                    </div>

                    <div className="vc-riff-controls">
                        <button
                            className={`vc-riff-ctl${displayShuffle ? " active" : ""}`}
                            aria-label="Shuffle"
                            aria-pressed={displayShuffle}
                            title="Shuffle"
                            style={displayShuffle ? { color: shuffleColor, backgroundColor: withAlpha(shuffleColor, 0.22), boxShadow: "inset 0 0 0 1px currentColor" } : undefined}
                            onClick={() => sendCommand("shuffle", undefined, state?.consumerId)}
                        >
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                <path d="M10.59 9.17 5.41 4 4 5.41l5.17 5.17 1.42-1.41ZM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5Zm.33 9.41-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13Z" />
                            </svg>
                        </button>

                        {renderUpdateButton()}

                        <button
                                                    className={`vc-riff-ctl${navPending ? " nav-pending" : ""}`}
                                                    aria-label="Previous"
                                                    title={navPending ? "Previous..." : "Previous"}
                                                    aria-busy={navPending}
                                                    onClick={() => {
                                                        startNavPending();
                                                        sendCommand("prev", undefined, state?.consumerId);
                                                    }}
                                                >
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                <path d="M6 6h2v12H6Zm3.5 6 8.5 6V6Z" />
                            </svg>
                        </button>

                        <button
                            className="vc-riff-ctl"
                            aria-label={displayPlaying ? "Pause" : "Play"}
                            title={displayPlaying ? "Pause" : "Play"}
                            onClick={() => sendCommand("playpause", undefined, state?.consumerId)}
                        >
                            {displayPlaying ? (
                                <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                    <path d="M6 5h4v14H6Zm8 0h4v14h-4Z" />
                                </svg>
                            ) : (
                                <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                    <path d="M8 5v14l11-7Z" />
                                </svg>
                            )}
                        </button>

                        <button
                                                    className={`vc-riff-ctl${navPending ? " nav-pending" : ""}`}
                                                    aria-label="Next"
                                                    title={navPending ? "Next..." : "Next"}
                                                    aria-busy={navPending}
                                                    onClick={() => {
                                                        startNavPending();
                                                        sendCommand("next", undefined, state?.consumerId);
                                                    }}
                                                >
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                <path d="M6 18l8.5-6L6 6v12ZM16 6v12h2V6h-2Z" />
                            </svg>
                        </button>

                        <button
                            className={`vc-riff-ctl${displayLoop ? " active" : ""}${loopPending ? " pending" : ""}`}
                            type="button"
                            aria-label={displayLoop ? "Loop (on)" : "Loop"}
                            aria-pressed={displayLoop}
                            aria-busy={loopPending}
                            title={loopPending ? "Loop: updating" : displayLoop ? "Loop: on" : "Loop: off"}
                            style={displayLoop
                                ? { color: loopColor, backgroundColor: withAlpha(loopColor, 0.24), boxShadow: "inset 0 0 0 1px currentColor" }
                                : undefined}
                            onClick={toggleLoop}
                        >
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <polyline points="17 1 21 5 17 9" />
                                <path d="M3 11V9a4 4 0 0 1 4-4h14" />
                                <polyline points="7 23 3 19 7 15" />
                                <path d="M21 13v2a4 4 0 0 1-4 4H3" />
                            </svg>
                        </button>
                    </div>
                </div>
            </div>

            {renderQueuePanel()}

            {loopError ? <div className="vc-riff-error">{loopError}</div> : null}
            {updateMessage ? <div className="vc-riff-update-note">{updateMessage}</div> : null}
        </div>
    );
}

const RiffPanel = ErrorBoundary.wrap(RiffPanelComponent, { noop: true });

interface PanelWrapperProps {
    VencordOriginal: ComponentType<any>;
    SpotifyOriginal?: ComponentType<any>;
    [key: string]: any;
}

function PanelWrapper({ VencordOriginal, SpotifyOriginal, ...props }: PanelWrapperProps) {
    const Original = VencordOriginal;
    const SafeOriginal = ErrorBoundary.wrap(Original, { noop: true });

    return (
        <>
            <RiffPanel />
            {SpotifyOriginal
                ? <SafeOriginal {...props} VencordOriginal={SpotifyOriginal} />
                : <SafeOriginal {...props} />}
        </>
    );
}

export default definePlugin({
    name: "RiffControls",
    description: "Adds a Riff player above the account panel, like SpotifyControls.",
    tags: ["Media", "Activity"],
    authors: [{ name: "kebab1337420", id: 0n }],
    settings: buttonSettings,

    patches: [
        {
            find: "#{intl::USER_PROFILE_ACCOUNT_POPOUT_BUTTON_A11Y_LABEL}",
            replacement: [
                {
                    // SpotifyControls is a built-in plugin and wraps AccountPanel first.
                    // Wrap its wrapper so both players can be displayed.
                    match: /(?<=\i\.jsxs?\)\()Vencord\.Plugins\.plugins\["SpotifyControls"\]\.PanelWrapper,\{VencordOriginal:(\i),/,
                    replace: '$self.PanelWrapper,{VencordOriginal:Vencord.Plugins.plugins["SpotifyControls"].PanelWrapper,SpotifyOriginal:$1,'
                },
                {
                    // Fallback when SpotifyControls is disabled.
                    match: /(?<=\i\.jsxs?\)\()(\i),{(?=[^}]*?userTag:\i,occluded:)/,
                    replace: "$self.PanelWrapper,{VencordOriginal:$1,"
                }
            ]
        }
    ],

    start() {
        Native?.start?.(52731).catch(() => { });
    },

    stop() {
        Native?.stop?.();
    },

    PanelWrapper
});