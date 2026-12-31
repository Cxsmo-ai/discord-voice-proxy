/*
 * Vencord / Equicord Native Main-Process Helper for VoiceProxyNative
 *
 * Automatically loaded by Vencord's native IPC bridge (PluginNative.VoiceProxyNative).
 * Handles:
 *  1. Auto-starting the optional localhost Web Dashboard / API server (127.0.0.1:47621..47630)
 *  2. Auto-detecting Discord (Canary / PTB / Stable) discord_voice.node
 *  3. One-click reversible native APM patch (multi_channel_capture=1, high_pass_filter=0)
 *     with byte-identical backup (`discord_voice.node.original`) and restore
 */

import { IpcMainInvokeEvent } from "electron";
import fs from "fs";
import http from "http";
import path from "path";
import crypto from "crypto";

const NATIVE_PATCHES = [
    {
        name: "main_apm_multi_channel_capture_stereo",
        find: Buffer.from("66c7442474000048c744247800000000c684248000000000", "hex"),
        replace: Buffer.from("66c7442474000148c744247800000000c684248000000000", "hex"),
    },
    {
        name: "main_apm_disable_hardcoded_hpf",
        find: Buffer.from("c784249c00000001010000c744247080bb0000", "hex"),
        replace: Buffer.from("c784249c00000000000000c744247080bb0000", "hex"),
    },
    {
        name: "main_apm_disable_aec_enforce_hpf",
        find: Buffer.from("c7842498000000ff000000c68424a000000001", "hex"),
        replace: Buffer.from("c7842498000000ff000000c68424a000000000", "hex"),
    },
    {
        name: "secondary_apm_multi_channel_capture_stereo",
        find: Buffer.from("66c7442424000048c744242800000000c644243000", "hex"),
        replace: Buffer.from("66c7442424000148c744242800000000c644243000", "hex"),
    },
    {
        name: "secondary_apm_disable_hardcoded_hpf",
        find: Buffer.from("c744242080bb0000c744244c01010101", "hex"),
        replace: Buffer.from("c744242080bb0000c744244c00000000", "hex"),
    },
    {
        name: "secondary_apm_disable_aec_enforce_hpf",
        find: Buffer.from("c7442448ff000000c644245001c644245400", "hex"),
        replace: Buffer.from("c7442448ff000000c644245000c644245400", "hex"),
    },
];

let statusServer: http.Server | null = null;
let statusServerUrl: string | null = null;
let latestSnapshot: Record<string, any> = { ready: false };

function sha256(buf: Buffer) {
    return crypto.createHash("sha256").update(buf).digest("hex");
}

function findAll(buf: Buffer, needle: Buffer): number[] {
    const hits: number[] = [];
    let idx = buf.indexOf(needle, 0);
    while (idx !== -1) {
        hits.push(idx);
        idx = buf.indexOf(needle, idx + 1);
    }
    return hits;
}

function locateDiscordVoiceNode(): string | null {
    const localAppData = process.env.LOCALAPPDATA;
    if (!localAppData) return null;
    for (const channel of ["DiscordCanary", "DiscordPTB", "Discord"]) {
        const root = path.join(localAppData, channel);
        if (!fs.existsSync(root)) continue;
        const apps = fs
            .readdirSync(root)
            .filter((d) => d.startsWith("app-"))
            .sort()
            .reverse();
        for (const appDir of apps) {
            const modsDir = path.join(root, appDir, "modules");
            if (!fs.existsSync(modsDir)) continue;
            const voiceMods = fs
                .readdirSync(modsDir)
                .filter((d) => d.startsWith("discord_voice-"))
                .sort()
                .reverse();
            for (const vm of voiceMods) {
                const candidate = path.join(modsDir, vm, "discord_voice", "discord_voice.node");
                if (fs.existsSync(candidate)) return candidate;
            }
        }
    }
    return null;
}

export async function ensureLocalServer(_: IpcMainInvokeEvent, port = 47621) {
    if (statusServer && statusServerUrl) {
        return { ok: true, url: statusServerUrl, alreadyRunning: true };
    }

    const server = http.createServer((req, res) => {
        const reqPath = (req.url || "/").split("?")[0];
        if (reqPath === "/api/status") {
            res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
            res.end(JSON.stringify(latestSnapshot, null, 2));
            return;
        }
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(
            `<!doctype html><meta charset="utf-8"><title>VoiceProxyNative</title>` +
            `<body style="background:#1e1f22;color:#dbdee1;font-family:system-ui,sans-serif;padding:24px">` +
            `<h2>Discord Voice Proxy (Vencord Native)</h2>` +
            `<p>Live in-process inside Discord. Press <b>Ctrl+Shift+V</b> inside Discord for full controls.</p>` +
            `<pre style="background:#111214;padding:16px;border-radius:8px;overflow:auto">${JSON.stringify(latestSnapshot, null, 2)}</pre>` +
            `</body>`
        );
    });

    for (let p = port; p < port + 10; p++) {
        try {
            await new Promise<void>((resolve, reject) => {
                server.once("error", reject);
                server.once("listening", () => resolve());
                server.listen(p, "127.0.0.1");
            });
            server.unref();
            statusServer = server;
            statusServerUrl = `http://127.0.0.1:${p}`;
            return { ok: true, url: statusServerUrl, alreadyRunning: false };
        } catch (err: any) {
            if (err?.code !== "EADDRINUSE") {
                return { ok: false, error: String(err) };
            }
        }
    }
    return { ok: false, error: "All ports 47621-47630 busy" };
}

export async function stopLocalServer(_: IpcMainInvokeEvent) {
    if (statusServer) {
        await new Promise<void>((resolve) => statusServer!.close(() => resolve()));
        statusServer = null;
        statusServerUrl = null;
    }
    return { ok: true };
}

export async function publishSnapshot(_: IpcMainInvokeEvent, snapshot: Record<string, any>) {
    latestSnapshot = { ...snapshot, updatedAt: new Date().toISOString() };
    return { ok: true };
}

export async function getNativePatchStatus(_: IpcMainInvokeEvent) {
    const nodePath = locateDiscordVoiceNode();
    if (!nodePath) return { found: false, patched: false };
    const backupPath = `${nodePath}.original`;
    const buf = fs.readFileSync(nodePath);
    const patchedCount = NATIVE_PATCHES.filter((p) => findAll(buf, p.replace).length === 1).length;
    return {
        found: true,
        nodePath,
        backupExists: fs.existsSync(backupPath),
        patched: patchedCount === NATIVE_PATCHES.length,
        sha256: sha256(buf),
    };
}

export async function applyNativeApmPatch(_: IpcMainInvokeEvent) {
    const nodePath = locateDiscordVoiceNode();
    if (!nodePath) return { ok: false, error: "discord_voice.node not found" };
    const backupPath = `${nodePath}.original`;
    const srcPath = fs.existsSync(backupPath) ? backupPath : nodePath;
    const orig = fs.readFileSync(srcPath);
    const next = Buffer.from(orig);

    for (const p of NATIVE_PATCHES) {
        const hits = findAll(next, p.find);
        if (hits.length !== 1) {
            return { ok: false, error: `Signature ${p.name} matched ${hits.length}x (aborted safely)` };
        }
        p.replace.copy(next, hits[0]);
    }
    if (!fs.existsSync(backupPath)) fs.writeFileSync(backupPath, orig);
    fs.writeFileSync(nodePath, next);
    return { ok: true, nodePath, backupPath, patchedSha256: sha256(next), restartRequired: true };
}

export async function restoreNativeApmPatch(_: IpcMainInvokeEvent) {
    const nodePath = locateDiscordVoiceNode();
    if (!nodePath) return { ok: false, error: "discord_voice.node not found" };
    const backupPath = `${nodePath}.original`;
    if (!fs.existsSync(backupPath)) return { ok: false, error: "No backup found" };
    fs.writeFileSync(nodePath, fs.readFileSync(backupPath));
    fs.unlinkSync(backupPath);
    return { ok: true, nodePath, restartRequired: true };
}
