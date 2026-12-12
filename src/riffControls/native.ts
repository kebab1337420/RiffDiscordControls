/*
 * Vencord, a modification for Discord's desktop app
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { getBridgeState, pushCommand, startBridge, stopBridge } from "./bridge";
import { checkUpdate, installUpdate as runUpdate } from "./updater";
import type { RiffCommand } from "./types";

export async function start(_: Electron.IpcMainInvokeEvent, port: number) {
    return startBridge(port);
}

export function stop() {
    stopBridge();
}

export function getState() {
    return getBridgeState();
}

export function sendCommand(_: Electron.IpcMainInvokeEvent, command: RiffCommand, consumerId?: string) {
    return pushCommand(command, consumerId);
}

export async function checkUpdateVersion(_: Electron.IpcMainInvokeEvent, currentVersion: string) {
    return checkUpdate(currentVersion);
}

export async function installUpdate(_: Electron.IpcMainInvokeEvent, downloadUrl: string, latestVersion: string, autoRestartDiscord = false) {
    return runUpdate(downloadUrl, latestVersion, { autoRestartDiscord });
}
