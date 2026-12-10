/*
 * Vencord, a modification for Discord's desktop app
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import ErrorBoundary from "@components/ErrorBoundary";
import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType, PluginNative } from "@utils/types";
import { useEffect, useState } from "@webpack/common";
import type { ComponentType, CSSProperties } from "react";

import type { RiffCommandType, RiffState, RiffUpdateInfo } from "./types";
import "./style.css";

const Native = VencordNative.pluginHelpers.RiffControls as PluginNative<typeof import("./native")>;

const STATE_POLL_MS = 250;
const STALE_AFTER_MS = 5000;
const VERSION = "1.2.1";
const UPDATE_CHECK_MS = 6 * 60 * 60 * 1000;

const buttonSettings = definePluginSettings({
    shuffleColor: {
        type: OptionType.STRING,
        displayName: "Shuffle active color",
        description: "Hex color used for the Shuffle button while it is active.",
        placeholder: "#8A2BE2",
        default: "#8A2BE2"
    },
    loopColor: {
        type: OptionType.STRING,
        displayName: "Loop active color",
        description: "Hex color used for the Loop button while it is active.",
        placeholder: "#8A2BE2",
        default: "#8A2BE2"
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

function useRiffState(): RiffState | null {
    const [state, setState] = useState<RiffState | null>(null);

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
    }, []);

    return state;
}

function sendCommand(type: RiffCommandType, value?: number) {
    const request = Native?.sendCommand?.({ type, value });
    request?.catch(() => { });
}

function RiffPanelComponent() {
    const state = useRiffState();
    const colors = buttonSettings.use(["shuffleColor", "loopColor"]);
    const shuffleColor = normalizeColor(colors.shuffleColor, "#8A2BE2");
    const loopColor = normalizeColor(colors.loopColor, "#8A2BE2");
    const [dragPosition, setDragPosition] = useState<number | null>(null);
    const [coverBroken, setCoverBroken] = useState(false);
    const [update, setUpdate] = useState<RiffUpdateInfo | null>(null);
    const [updateBusy, setUpdateBusy] = useState(false);
    const [updateMessage, setUpdateMessage] = useState<string | null>(null);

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

        const request = Native?.installUpdate?.(update.downloadUrl, update.latestVersion ?? VERSION);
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

    const connected = !!state && Date.now() - state.updatedAt < STALE_AFTER_MS;
    const track = connected ? state!.track : null;
    const playing = connected ? state!.isPlaying : false;
    const duration = connected ? state!.duration || 0 : 0;
    const shuffle = connected ? state!.shuffle : false;
    const loop = connected ? state!.loop : false;
    const position = dragPosition ?? (connected ? state!.position || 0 : 0);

    useEffect(() => {
        setCoverBroken(false);
        setDragPosition(null);
    }, [track?.id, track?.thumbnail]);

    if (!connected || !track) return null;

    const commitSeek = () => {
        if (dragPosition == null) return;
        sendCommand("seek", dragPosition);
        setDragPosition(null);
    };

    const max = Math.max(1, Math.floor(duration));
    const progressPct = duration > 0 ? Math.min(100, (position / duration) * 100) : 0;
    const progressStyle = { "--vc-riff-progress": `${progressPct}%` } as CSSProperties;

    return (
        <div className="vc-riff-player">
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
                className="vc-riff-seek"
                type="range"
                min={0}
                max={max}
                step={1}
                disabled={duration <= 0}
                value={Math.min(Math.floor(position), max)}
                style={progressStyle}
                aria-label="Seek"
                onChange={event => setDragPosition(Number(event.currentTarget.value))}
                onPointerUp={commitSeek}
                onKeyUp={commitSeek}
                onBlur={commitSeek}
            />

            <div className="vc-riff-times">
                <span>{formatTime(position)}</span>
                <span>{formatTime(duration)}</span>
            </div>

            <div className="vc-riff-controls">
                <button
                    className={`vc-riff-ctl${shuffle ? " active" : ""}`}
                    aria-label="Shuffle"
                    aria-pressed={shuffle}
                    title="Shuffle"
                    style={shuffle ? { color: shuffleColor, backgroundColor: withAlpha(shuffleColor, 0.18) } : undefined}
                    onClick={() => sendCommand("shuffle")}
                >
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                        <path d="M10.59 9.17 5.41 4 4 5.41l5.17 5.17 1.42-1.41ZM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5Zm.33 9.41-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13Z" />
                    </svg>
                </button>

                {update?.hasUpdate && update.downloadUrl ? (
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
                ) : null}

                <button
                    className="vc-riff-ctl"
                    aria-label="Previous"
                    title="Previous"
                    onClick={() => sendCommand("prev")}
                >
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                        <path d="M6 6h2v12H6Zm3.5 6 8.5 6V6Z" />
                    </svg>
                </button>

                <button
                    className="vc-riff-ctl"
                    aria-label={playing ? "Pause" : "Play"}
                    title={playing ? "Pause" : "Play"}
                    onClick={() => sendCommand("playpause")}
                >
                    {playing ? (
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
                    className="vc-riff-ctl"
                    aria-label="Next"
                    title="Next"
                    onClick={() => sendCommand("next")}
                >
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                        <path d="M6 18l8.5-6L6 6v12ZM16 6v12h2V6h-2Z" />
                    </svg>
                </button>

                <button
                    className={`vc-riff-ctl${loop ? " active" : ""}`}
                    aria-label="Loop"
                    aria-pressed={loop}
                    title="Loop"
                    style={loop ? { color: loopColor, backgroundColor: withAlpha(loopColor, 0.18) } : undefined}
                    onClick={() => sendCommand("loop")}
                >
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <polyline points="17 1 21 5 17 9" />
                        <path d="M3 11V9a4 4 0 0 1 4-4h14" />
                        <polyline points="7 23 3 19 7 15" />
                        <path d="M21 13v2a4 4 0 0 1-4 4H3" />
                    </svg>
                </button>
            </div>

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

    return (
        <>
            <RiffPanel />
            {SpotifyOriginal
                ? <Original {...props} VencordOriginal={SpotifyOriginal} />
                : <Original {...props} />}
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
