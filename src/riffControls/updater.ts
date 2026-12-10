import { get } from "https";
import { spawn } from "child_process";
import { createWriteStream } from "fs";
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
        const asset = assets.find((item: any) =>
            typeof item?.name === "string"
            && /\.exe$/i.test(item.name)
            && item.name.toLowerCase().includes(`-${latest.join(".")}`)
        );

        return {
            currentVersion,
            latestVersion: latest.join("."),
            hasUpdate: compareVersions(current, latest) < 0,
            downloadUrl: typeof asset?.browser_download_url === "string" ? asset.browser_download_url : null,
            releaseUrl: typeof release.html_url === "string"
                ? release.html_url
                : `https://github.com/${REPO}/releases/tag/${tag}`,
            error: null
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

export async function installUpdate(downloadUrl: string, latestVersion: string): Promise<{ ok: boolean; message: string }> {
    const target = join(tmpdir(), `RiffDiscordControls-Setup-${latestVersion}.exe`);

    try {
        const response = await request(downloadUrl, { "User-Agent": USER_AGENT });
        await pipeline(response, createWriteStream(target));

        const child = spawn(target, ["/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART"]);
        const code = await new Promise<number | null>((resolve) => {
            child.on("close", (exitCode) => resolve(exitCode));
            child.on("error", () => resolve(-1));
        });

        if (code === 0) {
            return { ok: true, message: `Update ${latestVersion} installed. Restart Discord and Riff to apply it.` };
        }

        return { ok: false, message: `Installer exited with code ${code ?? "unknown"}.` };
    } catch (error) {
        return { ok: false, message: `Update failed: ${error instanceof Error ? error.message : String(error)}` };
    }
}