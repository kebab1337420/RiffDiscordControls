/*
 * Vencord, a modification for Discord's desktop app
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export interface RiffTrack {
    id?: string;
    title?: string;
    artist?: string;
    album?: string;
    thumbnail?: string;
    url?: string;
    platform?: string;
}

export interface RiffState {
    track: RiffTrack | null;
    isPlaying: boolean;
    position: number;
    duration: number;
    volume: number;
    shuffle: boolean;
    loop: boolean;
    debug?: Record<string, unknown>;
    updatedAt: number;
}

export interface RiffQueueItem {
    queueIndex?: number;
    id?: string;
    title?: string;
    artist?: string;
    album?: string;
    thumbnail?: string;
    url?: string;
    platform?: string;
    duration?: number;
}

export interface RiffQueueInfo {
    items: RiffQueueItem[];
    rows: string[];
    index: number;
    queueSource?: string;
    /** Context the currently playing track came from: "queue", "search", "quick-search", ... */
    currentContext?: string;
}

export type RiffCommandType = "playpause" | "play" | "pause" | "next" | "prev" | "seek" | "volume" | "shuffle" | "loop" | "queuePlay" | "queueReorder" | "searchPlay";

export interface RiffUpdateInfo {
    currentVersion: string;
    latestVersion: string | null;
    hasUpdate: boolean;
    downloadUrl: string | null;
    releaseUrl: string | null;
    error: string | null;
}

export interface RiffCommand {
    type: RiffCommandType;
    value?: number | string;
    /** Set by the bridge when the command is queued; clients can use it to de-duplicate. */
    id?: string;
}