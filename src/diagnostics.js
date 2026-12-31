"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

function findLatestCanaryVoiceDir(localAppData = process.env.LOCALAPPDATA) {
  if (!localAppData) return null;
  const canaryRoot = path.join(localAppData, "DiscordCanary");
  if (!fs.existsSync(canaryRoot)) return null;

  const apps = fs
    .readdirSync(canaryRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name.startsWith("app-"))
    .map((d) => d.name)
    .sort()
    .reverse();

  for (const app of apps) {
    const modRoot = path.join(canaryRoot, app, "modules");
    if (!fs.existsSync(modRoot)) continue;
    const mods = fs
      .readdirSync(modRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name.startsWith("discord_voice-"))
      .map((d) => d.name)
      .sort()
      .reverse();
    if (mods.length > 0) {
      const voiceDir = path.join(modRoot, mods[0], "discord_voice");
      if (fs.existsSync(voiceDir)) {
        return { appVersion: app, moduleVersion: mods[0], voiceDir };
      }
    }
  }
  return null;
}

function collectDiagnostics(options = {}) {
  const found = options.voiceDir
    ? { appVersion: "custom", moduleVersion: "custom", voiceDir: options.voiceDir }
    : findLatestCanaryVoiceDir(options.localAppData);

  const result = {
    timestamp: new Date().toISOString(),
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    ffmpegAvailable: fs.existsSync("C:\\ffmpeg\\ffmpeg.exe") && fs.existsSync("C:\\ffmpeg\\ffprobe.exe"),
    canaryFound: Boolean(found),
    canary: null,
  };

  if (found) {
    const dir = found.voiceDir;
    const nodeBin = path.join(dir, "discord_voice.node");
    const indexJs = path.join(dir, "index.js");
    const backupJs = path.join(dir, "index.original.js");
    const binaries = [
      "discord_voice.node",
      "mediapipe.dll",
      "gpu_encoder_helper.exe",
      "vfx_helper.exe",
      "audio_effects_helper.exe",
    ];
    const binaryInfo = {};
    for (const b of binaries) {
      const p = path.join(dir, b);
      if (fs.existsSync(p)) {
        const st = fs.statSync(p);
        binaryInfo[b] = { exists: true, size: st.size };
      } else {
        binaryInfo[b] = { exists: false };
      }
    }

    let proxyInstalled = false;
    if (fs.existsSync(indexJs)) {
      const head = fs.readFileSync(indexJs, "utf8").slice(0, 300);
      proxyInstalled = head.includes("discord-voice-proxy") || head.includes("loadDropIn");
    }

    result.canary = {
      appVersion: found.appVersion,
      moduleVersion: found.moduleVersion,
      voiceDir: dir,
      proxyInstalled,
      backupExists: fs.existsSync(backupJs),
      discordVoiceNodeSha256:
        options.includeHash !== false && fs.existsSync(nodeBin) ? sha256File(nodeBin) : null,
      binaries: binaryInfo,
    };
  }

  return result;
}

if (require.main === module) {
  console.log(JSON.stringify(collectDiagnostics(), null, 2));
}

module.exports = { collectDiagnostics, findLatestCanaryVoiceDir, sha256File };
