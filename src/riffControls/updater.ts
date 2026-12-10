import { createHash } from "crypto";
import { get } from "https";
import { spawn } from "child_process";
import { createWriteStream, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { pipeline } from "stream/promises";

const REPO = "kebab1337420/RiffDiscordControls";
const API_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
const USER_AGENT = "RiffDiscordControls-updater";

export interface UpdateInfo {
    currentVersion: string;
    latestVersion: string | null;
    hasUpdate: boolean;
    downloadUrl: string | null;
    releaseUrl: string | null;
    error: string | null;
}

const RESULT_PATH = join(process.env.LOCALAPPDATA || tmpdir(), "RiffDiscordControls", "install-result.json");

interface InstallOptions {
    autoRestartDiscord?: boolean;
}

type ElectronApp = {
    relaunch: () => void;
    exit: (code?: number) => void;
};

let electronApp: ElectronApp | null = null;
try {
    // @ts-ignore
    electronApp = require("electron").app;
} catch {
    electronApp = null;
}

function scheduleDiscordRestart(delayMs = 2500): boolean {
    if (!electronApp) return false;
    try {
        electronApp.relaunch();
    } catch {
        return false;
    }
    setTimeout(() => {
        try {
            electronApp?.exit(0);
        } catch {
            // The app may already be closed.
        }
    }, delayMs);
    return true;
}

function readInstallResult(expectedVersion: string): { ok: boolean; message: string } {
    try {
        const result = JSON.parse(readFileSync(RESULT_PATH, "utf8"));
        if (!result || result.ok !== true) {
            return { ok: false, message: `install result failed: ${result?.message ?? "unknown error"}` };
        }
        if (result.version !== expectedVersion) {
            return { ok: false, message: `install result version ${result.version} does not match ${expectedVersion}` };
        }
        if (result.vencordBuild !== true) {
            return { ok: false, message: "Vencord build was not verified" };
        }
        if (result.riffPlugin !== true) {
            return { ok: false, message: "Riff plugin was not verified" };
        }
        return { ok: true, message: "install verified" };
    } catch {
        return { ok: false, message: "install result missing or unreadable" };
    }
}

function parseVersion(value: string): number[] | null {
    const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(value.trim());
    if (!match) return null;
    return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareVersions(a: number[], b: number[]): number {
    for (let i = 0; i < 3; i++) {
        if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
    }
    return 0;
}

function request(url: string, headers: Record<string, string>, redirects = 0): Promise<import("http").IncomingMessage> {
    return new Promise((resolve, reject) => {
        const req = get(url, { headers }, (response) => {
            const status = response.statusCode ?? 0;
            const location = response.headers.location;

            if (status >= 300 && status < 400 && location && redirects < 5) {
                response.resume();
                const next = new URL(location, url).toString();
                resolve(request(next, headers, redirects + 1));
                return;
            }

            if (status !== 200) {
                response.resume();
                reject(new Error(`HTTP ${status}`));
                return;
            }

            resolve(response);
        });

        req.setTimeout(15000, () => req.destroy(new Error("Request timeout")));
        req.on("error", reject);
    });
}

async function readJson(url: string, headers: Record<string, string>): Promise<any> {
    const response = await request(url, headers);
    const chunks: Buffer[] = [];
    for await (const chunk of response) chunks.push(chunk as Buffer);
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function readText(url: string, headers: Record<string, string>): Promise<string> {
    const response = await request(url, headers);
    const chunks: Buffer[] = [];
    for await (const chunk of response) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString("utf8");
}

async function verifyChecksum(version: string, exePath: string): Promise<{ ok: boolean; message: string }> {
    try {
        const release = await readJson(`https://api.github.com/repos/${REPO}/releases/tags/v${version}`, {
            "User-Agent": USER_AGENT,
            Accept: "application/vnd.github+json"
        });
        const checksumAsset = (Array.isArray(release.assets) ? release.assets : [])
            .find((item: any) => item?.name === "SHA256SUMS.txt");
        if (!checksumAsset || typeof checksumAsset.browser_download_url !== "string") {
            return { ok: false, message: "SHA256SUMS.txt is missing from the release" };
        }

        const text = await readText(checksumAsset.browser_download_url, { "User-Agent": USER_AGENT });
        const fileName = `RiffDiscordControls-Setup-${version}.exe`;
        const line = text.split(/\r?\n/).find((entry) => {
            const parts = entry.trim().split(/\s+/);
            return parts.length >= 2 && parts[parts.length - 1].replace(/^\*/, "") === fileName;
        });
        const expected = line?.trim().split(/\s+/)[0]?.toLowerCase();
        const actual = createHash("sha256").update(readFileSync(exePath)).digest("hex");

        if (!expected) return { ok: false, message: "SHA256SUMS.txt does not contain the installer" };
        if (expected !== actual) return { ok: false, message: "SHA256 checksum mismatch" };
        return { ok: true, message: "checksum verified" };
    } catch (error) {
        return { ok: false, message: `checksum verification failed: ${error instanceof Error ? error.message : String(error)}` };
    }
}

export async function checkUpdate(currentVersion: string): Promise<UpdateInfo> {
    const current = parseVersion(currentVersion);
    if (!current) {
        return {
            currentVersion,
            latestVersion: null,
            hasUpdate: false,
            downloadUrl: null,
            releaseUrl: null,
            error: "Invalid current version"
        };
    }

    try {
        const release = await readJson(API_URL, {
            "User-Agent": USER_AGENT,
            Accept: "application/vnd.github+json"
        });

        const tag = String(release.tag_name ?? "");
        const latest = parseVersion(tag);
        if (!latest) {
            return {
                currentVersion,
                latestVersion: null,
                hasUpdate: false,
                downloadUrl: null,
                releaseUrl: null,
                error: "Invalid release tag"
            };
        }

        const assets = Array.isArray(release.assets) ? release.assets : [];
        const exactName = `RiffDiscordControls-Setup-${latest.join(".")}.exe`;
        const asset = assets.find((item: any) =>
            typeof item?.name === "string"
            && item.name.toLowerCase() === exactName.toLowerCase()
        );
        const available = compareVersions(current, latest) < 0;

        return {
            currentVersion,
            latestVersion: latest.join("."),
            hasUpdate: available && !!asset,
            downloadUrl: typeof asset?.browser_download_url === "string" ? asset.browser_download_url : null,
            releaseUrl: typeof release.html_url === "string"
                ? release.html_url
                : `https://github.com/${REPO}/releases/tag/${tag}`,
            error: available && !asset ? `No installer asset for ${latest.join(".")}` : null
        };
    } catch (error) {
        return {
            currentVersion,
            latestVersion: null,
            hasUpdate: false,
            downloadUrl: null,
            releaseUrl: null,
            error: String(error instanceof Error ? error.message : error)
        };
    }
}

export async function installUpdate(
    downloadUrl: string,
    latestVersion: string,
    options: InstallOptions = {}
): Promise<{ ok: boolean; message: string }> {
    const target = join(tmpdir(), `RiffDiscordControls-Setup-${latestVersion}.exe`);

    try {
        const response = await request(downloadUrl, { "User-Agent": USER_AGENT });
        await pipeline(response, createWriteStream(target));

        const checksum = await verifyChecksum(latestVersion, target);
        if (!checksum.ok) {
            return { ok: false, message: `Update aborted: ${checksum.message}.` };
        }

        try {
            rmSync(RESULT_PATH, { force: true });
        } catch {
            // Ignore a missing old result.
        }

        const child = spawn(target, ["/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART"]);
        const code = await new Promise<number | null>((resolve) => {
            child.on("close", (exitCode) => resolve(exitCode));
            child.on("error", () => resolve(-1));
        });

        if (code === 0) {
            const verification = readInstallResult(latestVersion);
            if (!verification.ok) {
                return { ok: false, message: `Installer exited 0 but ${verification.message}.` };
            }
            const autoRestart = options.autoRestartDiscord === true && scheduleDiscordRestart();
            if (autoRestart) {
                return {
                    ok: true,
                    message: `Update ${latestVersion} installed and verified. Discord will restart automatically; Riff may need a restart to load the updated plugin.`
                };
            }
            return { ok: true, message: `Update ${latestVersion} installed and verified. Restart Discord and Riff to apply it.` };
        }

        return { ok: false, message: `Installer exited with code ${code ?? "unknown"}.` };
    } catch (error) {
        return { ok: false, message: `Update failed: ${error instanceof Error ? error.message : String(error)}` };
    }
}