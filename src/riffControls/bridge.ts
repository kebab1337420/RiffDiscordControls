/*
 * Vencord, a modification for Discord's desktop app
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { randomUUID } from "crypto";
import { createServer, type Server, type ServerResponse } from "http";
import {
  existsSync,
  readFileSync,
  renameSync,
  writeFileSync,
  openSync,
  closeSync,
  unlinkSync,
  statSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";

import type { RiffCommand, RiffCommandType, RiffState, RiffTrack } from "./types";

export const DEFAULT_PORT = 52731;
const PORT_ATTEMPTS = 10;
const SERVICE_NAME = "riff-controls";
export const AUTH_TOKEN = "riff-controls-5f3c9a7e2d8b41a69c0e4f7d2b8a1c3e";
// The Riff client ships its full queue in the state payload (debug.queueItems/
// queueRows). 64 KB was too small and made the bridge answer 413 Payload Too
// Large as soon as the queue changed, which dropped the Discord panel.
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const MAX_PENDING_COMMANDS = 25;
const COMMAND_TTL_MS = 60 * 1000;
const PERSIST_FILE = join(tmpdir(), "riff-controls-pending-v2.json");
const MAX_DURATION = 24 * 60 * 60;
const COMMAND_TYPES = new Set<RiffCommandType>([
  "playpause",
  "play",
  "pause",
  "next",
  "prev",
  "seek",
  "volume",
  "shuffle",
  "loop",
  "queuePlay",
  "queueReorder",
  "searchPlay",
]);

const EMPTY_STATE: RiffState = {
  track: null,
  isPlaying: false,
  position: 0,
  duration: 0,
  volume: 1,
  shuffle: false,
  loop: false,
  updatedAt: 0,
};

let currentState: RiffState = { ...EMPTY_STATE };
let lastPushAt = 0;
let currentSeq = 0;
let currentConsumerId = "";

interface StoredCommand {
  id: string;
  command: RiffCommand;
  queuedAt: number;
  consumerId: string;
}

const LOCK_FILE = `${PERSIST_FILE}.lock`;
const LOCK_TIMEOUT_MS = 3000;
const LOCK_STALE_MS = 5000;
const LOCK_WAIT = new Int32Array(new SharedArrayBuffer(4));

let server: Server | null = null;
let boundPort: number | null = null;

function toNumber(value: unknown, max = MAX_DURATION): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? Math.min(Math.max(n, 0), max) : 0;
}

function toSeq(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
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
    platform: toText(track.platform, 50),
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
            pluginVersion: toText(state.pluginVersion, 32),
            seq: toSeq(state.seq),
        consumerId: toText(state.consumerId, 100),
        debug:
          state.debug && typeof state.debug === "object"
            ? (state.debug as Record<string, unknown>)
            : undefined,
        updatedAt: Date.now(),
      };
}

// Riff only sends the full queue when it changes and a slim debug otherwise.
// Keep the last full list in the bridge so a freshly (re)loaded Discord panel
// still gets the whole queue instead of waiting for the next full push.
function mergeDebug(
  previous: Record<string, unknown> | undefined,
  next: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!next) return previous;
  if (!previous) return next;
  if (next.queueFull === true) return next;
  if (!Array.isArray(previous.queueItems)) return next;

  const merged: Record<string, unknown> = { ...next, queueItems: previous.queueItems, queueFull: true };
  if (Array.isArray(previous.queueRows)) merged.queueRows = previous.queueRows;
  return merged;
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

function newCommandId(): string {
  try {
    return randomUUID();
  } catch {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }
}

function readStoredCommands(): StoredCommand[] {
  try {
    if (!existsSync(PERSIST_FILE)) return [];
    const parsed = JSON.parse(readFileSync(PERSIST_FILE, "utf8")) as unknown;
    if (!Array.isArray(parsed)) return [];
    const now = Date.now();
    return parsed
      .map((entry) => {
        if (!entry || typeof entry !== "object") return null;
        const record = entry as Record<string, unknown>;
        const command = sanitizeCommand(record.command);
        if (!command) return null;
        const id =
          typeof record.id === "string" && record.id ? record.id.slice(0, 100) : newCommandId();
        const queuedAt =
          typeof record.queuedAt === "number" && Number.isFinite(record.queuedAt)
            ? record.queuedAt
            : now;
        return {
          id,
          command,
          queuedAt,
          consumerId: typeof record.consumerId === "string" ? record.consumerId.slice(0, 100) : "",
        };
      })
      .filter((entry): entry is StoredCommand => entry !== null)
      .filter((entry) => now - entry.queuedAt <= COMMAND_TTL_MS);
  } catch {
    return [];
  }
}

function writeStoredCommands(commands: StoredCommand[]): void {
  const tmp = `${PERSIST_FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(commands), "utf8");
  renameSync(tmp, PERSIST_FILE);
}

function acquireQueueLock(): number | null {
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      const lock = openSync(LOCK_FILE, "wx");
      try {
        writeFileSync(LOCK_FILE, String(process.pid), "utf8");
      } catch {
        // The lock itself is enough; the PID is only a staleness hint.
      }
      return lock;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") return null;

      try {
        if (Date.now() - statSync(LOCK_FILE).mtimeMs > LOCK_STALE_MS) {
          unlinkSync(LOCK_FILE);
          continue;
        }
      } catch {
        // The lock disappeared between the failed open and the stat; retry.
      }
      Atomics.wait(LOCK_WAIT, 0, 0, 10);
    }
  }
  return null;
}

function releaseQueueLock(lock: number | null): void {
  if (lock === null) return;
  try {
    closeSync(lock);
  } catch {
    /* ignore */
  }
  try {
    unlinkSync(LOCK_FILE);
  } catch {
    /* ignore */
  }
}

function mutateQueue<T>(
  mutator: (commands: StoredCommand[]) => { commands: StoredCommand[]; result: T },
): T | null {
  const lock = acquireQueueLock();
  if (lock === null) return null;
  try {
    const next = mutator(readStoredCommands());
    writeStoredCommands(next.commands);
    return next.result;
  } catch {
    return null;
  } finally {
    releaseQueueLock(lock);
  }
}

function pendingCommandCount(): number {
  try {
    return readStoredCommands().length;
  } catch {
    return 0;
  }
}

function drainCommands(consumerId?: string): RiffCommand[] {
  const result = mutateQueue((commands) => {
    // Commands are routed to the Riff client that queued them. Entries without
    // a consumer are legacy and are consumable by any client.
    const matches = (entry: StoredCommand) => !consumerId || entry.consumerId === consumerId || entry.consumerId === "";
    return {
      commands: commands.filter((entry) => !matches(entry)),
      result: commands.filter(matches).map((entry) => ({ ...entry.command, id: entry.id })),
    };
  });
  return Array.isArray(result) ? result : [];
}

// Newer Riff clients peek and ack instead of draining: the bridge keeps the
// command until the client confirms it ran, so a failed push retries it.
function peekCommands(consumerId?: string): RiffCommand[] {
  try {
    return readStoredCommands()
      .filter((entry) => !consumerId || entry.consumerId === consumerId || entry.consumerId === "")
      .map((entry) => ({ ...entry.command, id: entry.id }));
  } catch {
    return [];
  }
}

function removeAckedCommands(ids: string[]): void {
  if (!ids.length) return;
  const acked = new Set(ids);
  mutateQueue((commands) => ({
    commands: commands.filter((entry) => !acked.has(entry.id)),
    result: true,
  }));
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
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req: import("http").IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;

    req.on("data", (chunk: Buffer) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        const error = new Error("Request body too large") as Error & { statusCode?: number };
        error.statusCode = 413;
        reject(error);
        // Drain the rest so the client can read the response instead of
        // seeing a socket reset.
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!tooLarge) resolve(Buffer.concat(chunks).toString("utf8"));
    });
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
  const url = new URL(req.url ?? "/", "http://127.0.0.1");

  try {
    if (req.method === "GET" && path === "/riff/status") {
      return sendJson(res, 200, {
        ok: true,
        service: SERVICE_NAME,
        port: boundPort,
        state: currentState,
        lastPushAt,
        pendingCount: pendingCommandCount(),
      });
    }

    if (req.method === "GET" && path === "/riff/commands") {
          const consumer = url.searchParams.get("consumer") ?? undefined;
          // acks=1 requests peek+ack mode (new plugin); otherwise drain (legacy).
          const commands = url.searchParams.get("acks") === "1"
            ? peekCommands(consumer)
            : drainCommands(consumer);
          return sendJson(res, 200, { ok: true, service: SERVICE_NAME, commands });
        }

        if (req.method === "POST" && path === "/riff/state") {
          const raw = await readBody(req);
          let body: unknown;
          try {
            body = JSON.parse(raw);
          } catch {
            return sendJson(res, 400, { ok: false, error: "Invalid JSON" });
          }

          const bodyRecord = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
                    const acks = Array.isArray(bodyRecord.acks)
                      ? bodyRecord.acks.filter((id): id is string => typeof id === "string" && id.length > 0).slice(0, 100)
                      : [];
                    if (acks.length) removeAckedCommands(acks);
                    const incomingSeq = toSeq(bodyRecord.seq);
                    const incomingConsumer = toText(bodyRecord.consumerId, 100) ?? "";
                    if (
                      incomingSeq > 0
                      && currentSeq > 0
                      && incomingSeq <= currentSeq
                      && incomingConsumer === currentConsumerId
                    ) {
                      // A delayed or duplicate state from the same Riff client must not roll
                      // the panel back (position, loop, queue). A new client gets a new
                      // consumerId and is allowed to restart its sequence.
                      return sendJson(res, 200, { ok: true, service: SERVICE_NAME, stale: true });
                    }

                    const nextState = sanitizeState(body);
                    nextState.debug = mergeDebug(currentState.debug, nextState.debug);
                    currentState = nextState;
                    if (incomingSeq > 0) {
                      currentSeq = incomingSeq;
                      currentConsumerId = incomingConsumer;
                    }
                    lastPushAt = currentState.updatedAt;
                    return sendJson(res, 200, { ok: true, service: SERVICE_NAME });
                  }

    return sendJson(res, 404, { ok: false, error: "Not found" });
  } catch (error) {
    if (!res.headersSent) {
      const status = (error as { statusCode?: number }).statusCode === 413 ? 413 : 400;
      return sendJson(res, status, {
        ok: false,
        error: status === 413 ? "Payload too large" : "Bad request",
      });
    }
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
      candidate.on("error", (error) => console.error("[RiffControls] Bridge error:", error));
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
    currentSeq = 0;
    currentConsumerId = "";
  // The command queue lives in a shared file so a bridge on another port
  // (or a restarting instance) can still deliver commands. Do not clear it.
}

export function getBridgeState(): RiffState {
  return currentState;
}

export function pushCommand(input: RiffCommand, consumerId?: string): boolean {
  const command = sanitizeCommand(input);
  if (!command) return false;

  const id = newCommandId();
  const result = mutateQueue((commands) => ({
    commands: [...commands, {
      id,
      command,
      queuedAt: Date.now(),
      consumerId: consumerId?.slice(0, 100) ?? "",
    }].slice(-MAX_PENDING_COMMANDS),
    result: true,
  }));

  return result === true;
}
