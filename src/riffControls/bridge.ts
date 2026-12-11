/*
 * Vencord, a modification for Discord's desktop app
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { createServer, type Server, type ServerResponse } from "http";
import { existsSync, readFileSync, renameSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

import type { RiffCommand, RiffCommandType, RiffState, RiffTrack } from "./types";

export const DEFAULT_PORT = 52731;
const PORT_ATTEMPTS = 10;
const SERVICE_NAME = "riff-controls";
export const AUTH_TOKEN = "riff-controls-5f3c9a7e2d8b41a69c0e4f7d2b8a1c3e";
const MAX_BODY_BYTES = 64 * 1024;
const MAX_PENDING_COMMANDS = 25;
const COMMAND_TTL_MS = 60 * 1000;
const PERSIST_FILE = join(tmpdir(), "riff-controls-pending.json");
const MAX_DURATION = 24 * 60 * 60;
const COMMAND_TYPES = new Set<RiffCommandType>(["playpause", "play", "pause", "next", "prev", "seek", "volume", "shuffle", "loop", "queuePlay", "queueReorder", "searchPlay"]);

const EMPTY_STATE: RiffState = {
    track: null,
    isPlaying: false,
    position: 0,
    duration: 0,
    volume: 1,
    shuffle: false,
    loop: false,
    updatedAt: 0
};

let currentState: RiffState = { ...EMPTY_STATE };
let lastPushAt = 0;

interface PendingCommand {
    command: RiffCommand;
    queuedAt: number;
}

let pendingCommands: PendingCommand[] = [];
let server: Server | null = null;
let boundPort: number | null = null;

function toNumber(value: unknown, max = MAX_DURATION): number {
    const n = typeof value === "number" ? value : Number(value);
    return Number.isFinite(n) ? Math.min(Math.max(n, 0), max) : 0;
}

function toText(value: unknown, max = 512): string | undefined {
    if (typeof value !== "string") return undefined;
    const text = value.trim();
    return text ? text.slice(0, max) : undefined;
}

function sanitizeTrack(input: unknown): RiffTrack | null {
    if (!input || typeof input !== "object") return null;
    const track = input as Record<string, unknown>;
    const title = toText(track.title, 300);
    if (!title) return null;

    return {
        id: toText(track.id, 100),
        title,
        artist: toText(track.artist, 300),
        album: toText(track.album, 300),
        thumbnail: toText(track.thumbnail, 2048),
        url: toText(track.url, 2048),
        platform: toText(track.platform, 50)
    };
}

function sanitizeState(input: unknown): RiffState {
    const state = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
    return {
        track: sanitizeTrack(state.track),
        isPlaying: !!state.isPlaying,
        position: toNumber(state.position),
        duration: toNumber(state.duration),
        volume: toNumber(state.volume, 1),
        shuffle: !!state.shuffle,
        loop: !!state.loop,
        debug: state.debug && typeof state.debug === "object" ? (state.debug as Record<string, unknown>) : undefined,
        updatedAt: Date.now()
    };
}

function sanitizeCommand(input: unknown): RiffCommand | null {
    if (!input || typeof input !== "object") return null;
    const raw = input as Record<string, unknown>;
    const type = toText(raw.type, 20) as RiffCommandType | undefined;
    if (!type || !COMMAND_TYPES.has(type)) return null;

    const command: RiffCommand = { type };
    if (typeof raw.value === "number" && Number.isFinite(raw.value)) command.value = raw.value;
    else if (typeof raw.value === "string") command.value = raw.value.slice(0, 100);

    return command;
}

function pruneStaleCommands(now = Date.now()): void {
    if (pendingCommands.length === 0) return;
    const alive = pendingCommands.filter(entry => now - entry.queuedAt <= COMMAND_TTL_MS);
    if (alive.length !== pendingCommands.length) {
        pendingCommands = alive;
        persistPending();
    }
}

function persistPending(): void {
    try {
        const payload = JSON.stringify(
            pendingCommands.map(entry => ({ command: entry.command, queuedAt: entry.queuedAt }))
        );
        const tmp = `${PERSIST_FILE}.tmp`;
        writeFileSync(tmp, payload, "utf8");
        renameSync(tmp, PERSIST_FILE);
    } catch {
        // Persistence is best-effort; the bridge still works in memory.
    }
}

function loadPending(): void {
    try {
        if (!existsSync(PERSIST_FILE)) return;
        const parsed = JSON.parse(readFileSync(PERSIST_FILE, "utf8")) as Array<{ command?: unknown; queuedAt?: unknown }>;
        if (!Array.isArray(parsed)) return;
        const now = Date.now();
        pendingCommands = parsed
            .map(entry => {
                const command = sanitizeCommand(entry?.command);
                if (!command) return null;
                const queuedAt = typeof entry?.queuedAt === "number" && Number.isFinite(entry.queuedAt) ? entry.queuedAt : now;
                return { command, queuedAt };
            })
            .filter((entry): entry is PendingCommand => entry !== null)
            .filter(entry => now - entry.queuedAt <= COMMAND_TTL_MS)
            .slice(-MAX_PENDING_COMMANDS);
    } catch {
        pendingCommands = [];
    }
}

function setCors(res: ServerResponse) {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, x-riff-controls-token");
    res.setHeader("Access-Control-Allow-Private-Network", "true");
    res.setHeader("Access-Control-Max-Age", "86400");
}

function sendJson(res: ServerResponse, status: number, data: unknown) {
    const body = JSON.stringify(data);
    setCors(res);
    res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Length": Buffer.byteLength(body)
    });
    res.end(body);
}

function readBody(req: import("http").IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let size = 0;

        req.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_BODY_BYTES) {
                reject(new Error("Request body too large"));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        req.on("error", reject);
    });
}

async function handleRequest(req: import("http").IncomingMessage, res: ServerResponse) {
    setCors(res);

    if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
    }

    if (req.headers["x-riff-controls-token"] !== AUTH_TOKEN) {
        return sendJson(res, 401, { ok: false, error: "Unauthorized" });
    }

    const path = (req.url ?? "").split("?")[0];

    try {
        if (req.method === "GET" && path === "/riff/status") {
            pruneStaleCommands();
            return sendJson(res, 200, {
                ok: true,
                service: SERVICE_NAME,
                port: boundPort,
                state: currentState,
                lastPushAt,
                pendingCount: pendingCommands.length
            });
        }

        if (req.method === "GET" && path === "/riff/commands") {
            pruneStaleCommands();
            const commands = pendingCommands.map(entry => entry.command);
            pendingCommands = [];
            persistPending();
            return sendJson(res, 200, { ok: true, commands });
        }

        if (req.method === "POST" && path === "/riff/state") {
            const raw = await readBody(req);
            let body: unknown;
            try {
                body = JSON.parse(raw);
            } catch {
                return sendJson(res, 400, { ok: false, error: "Invalid JSON" });
            }

            currentState = sanitizeState(body);
            lastPushAt = currentState.updatedAt;
            return sendJson(res, 200, { ok: true });
        }

        return sendJson(res, 404, { ok: false, error: "Not found" });
    } catch {
        if (!res.headersSent) return sendJson(res, 400, { ok: false, error: "Bad request" });
        res.end();
    }
}

function listen(port: number): Promise<Server> {
    return new Promise((resolve, reject) => {
        const candidate = createServer((req, res) => void handleRequest(req, res));

        const onError = (error: Error) => {
            candidate.close();
            reject(error);
        };

        candidate.once("error", onError);
        candidate.listen(port, "127.0.0.1", () => {
            candidate.off("error", onError);
            candidate.on("error", error => console.error("[RiffControls] Bridge error:", error));
            resolve(candidate);
        });
    });
}

export async function startBridge(preferredPort = DEFAULT_PORT): Promise<number | null> {
    if (server) return boundPort;

    const start = Math.min(Math.max(Math.trunc(preferredPort) || DEFAULT_PORT, 1024), 65000);

    for (let i = 0; i < PORT_ATTEMPTS; i++) {
        const port = start + i;
        try {
            server = await listen(port);
            boundPort = port;
            loadPending();
            console.log("[RiffControls] Bridge listening on 127.0.0.1:" + port);
            return port;
        } catch (error) {
            if (i === PORT_ATTEMPTS - 1) console.error("[RiffControls] Could not start bridge:", error);
        }
    }

    server = null;
    boundPort = null;
    return null;
}

export function stopBridge() {
    if (server) {
        try {
            server.close();
        } catch (error) {
            console.error("[RiffControls] Failed to close bridge:", error);
        }
    }

    server = null;
    boundPort = null;
    currentState = { ...EMPTY_STATE };
    lastPushAt = 0;
    pendingCommands = [];
}

export function getBridgeState(): RiffState {
    return currentState;
}

export function pushCommand(input: RiffCommand): boolean {
    const command = sanitizeCommand(input);
    if (!command) return false;

    pruneStaleCommands();
    pendingCommands.push({ command, queuedAt: Date.now() });
    if (pendingCommands.length > MAX_PENDING_COMMANDS) {
        pendingCommands = pendingCommands.slice(-MAX_PENDING_COMMANDS);
    }
    persistPending();

    return true;
}