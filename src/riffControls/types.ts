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
    updatedAt: number;
}

export type RiffCommandType = "playpause" | "play" | "pause" | "next" | "prev" | "seek" | "volume" | "shuffle" | "loop";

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
}
