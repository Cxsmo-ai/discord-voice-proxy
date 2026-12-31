#!/usr/bin/env node
"use strict";

/**
 * Reversible Native Raw-Audio Patcher for discord_voice.node
 *
 * Eliminates the two hardcoded WebRTC AudioProcessing constants that cannot be disabled from JS:
 *  1. pipeline.multi_channel_capture: 0 -> 1 (prevents APM mono downmix of stereo capture)
 *  2. high_pass_filter.enabled: 1 -> 0 (eliminates -70 dB @ 40 Hz / -14 dB @ 80 Hz HPF
 *     and allows WebRTC APM ProcessStream_AudioFrame to enter bit-exact pass-through)
 *  3. echo_canceller.enforce_high_pass_filtering: 1 -> 0
 *
 * Uses exact x86-64 instruction context signatures (fails closed if not matched uniquely)
 * and always preserves a byte-identical backup (`discord_voice.node.original`).
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PATCHES = [
  // Main Voice Engine AudioProcessing (0x1800f09b0 -> [rsi+140h])
  {
    name: "main_apm_multi_channel_capture_stereo",
    description: "Main voice APM pipeline.multi_channel_capture: 0 -> 1 (true stereo capture)",
    find: Buffer.from("66c7442474000048c744247800000000c684248000000000", "hex"),
    replace: Buffer.from("66c7442474000148c744247800000000c684248000000000", "hex"),
  },
  {
    name: "main_apm_disable_hardcoded_hpf",
    description: "Main voice APM high_pass_filter.enabled: 1 -> 0 (flat 20 Hz - 19.5 kHz & bit-exact APM bypass)",
    find: Buffer.from("c784249c00000001010000c744247080bb0000", "hex"),
    replace: Buffer.from("c784249c00000000000000c744247080bb0000", "hex"),
  },
  {
    name: "main_apm_disable_aec_enforce_hpf",
    description: "Main voice APM echo_canceller.enforce_high_pass_filtering: 1 -> 0",
    find: Buffer.from("c7842498000000ff000000c68424a000000001", "hex"),
    replace: Buffer.from("c7842498000000ff000000c68424a000000000", "hex"),
  },
  // Secondary AudioProcessing factory (0x1800f16d0)
  {
    name: "secondary_apm_multi_channel_capture_stereo",
    description: "Secondary APM pipeline.multi_channel_capture: 0 -> 1",
    find: Buffer.from("66c7442424000048c744242800000000c644243000", "hex"),
    replace: Buffer.from("66c7442424000148c744242800000000c644243000", "hex"),
  },
  {
    name: "secondary_apm_disable_hardcoded_hpf",
    description: "Secondary APM high_pass_filter.enabled: 1 -> 0",
    find: Buffer.from("c744242080bb0000c744244c01010101", "hex"),
    replace: Buffer.from("c744242080bb0000c744244c00000000", "hex"),
  },
  {
    name: "secondary_apm_disable_aec_enforce_hpf",
    description: "Secondary APM echo_canceller.enforce_high_pass_filtering: 1 -> 0",
    find: Buffer.from("c7442448ff000000c644245001c644245400", "hex"),
    replace: Buffer.from("c7442448ff000000c644245000c644245400", "hex"),
  },
];

function sha256(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function findAllOccurrences(buf, needle) {
  const hits = [];
  let idx = buf.indexOf(needle, 0);
  while (idx !== -1) {
    hits.push(idx);
    idx = buf.indexOf(needle, idx + 1);
  }
  return hits;
}

function patchNativeBinary(nodePath, options = {}) {
  const backupPath = `${nodePath}.original`;
  if (!fs.existsSync(nodePath)) {
    throw new Error(`discord_voice.node not found at ${nodePath}`);
  }

  // Always patch from the clean original backup if it exists
  const sourcePath = fs.existsSync(backupPath) ? backupPath : nodePath;
  const origBuf = fs.readFileSync(sourcePath);
  const patchedBuf = Buffer.from(origBuf);
  const applied = [];

  for (const p of PATCHES) {
    const hits = findAllOccurrences(patchedBuf, p.find);
    if (hits.length !== 1) {
      throw new Error(
        `Signature "${p.name}" matched ${hits.length} times (expected exactly 1). Aborting safely without modifying binary.`
      );
    }
    const offset = hits[0];
    p.replace.copy(patchedBuf, offset);
    applied.push({ name: p.name, offset, description: p.description });
  }

  if (options.dryRun) {
    return {
      dryRun: true,
      nodePath,
      originalSha256: sha256(origBuf),
      patchedSha256: sha256(patchedBuf),
      applied,
    };
  }

  if (!fs.existsSync(backupPath)) {
    fs.writeFileSync(backupPath, origBuf);
  }
  fs.writeFileSync(nodePath, patchedBuf);

  return {
    patched: true,
    nodePath,
    backupPath,
    originalSha256: sha256(origBuf),
    patchedSha256: sha256(patchedBuf),
    applied,
  };
}

function restoreNativeBinary(nodePath) {
  const backupPath = `${nodePath}.original`;
  if (!fs.existsSync(backupPath)) {
    return { restored: false, reason: "No backup found" };
  }
  const origBuf = fs.readFileSync(backupPath);
  fs.writeFileSync(nodePath, origBuf);
  fs.unlinkSync(backupPath);
  return {
    restored: true,
    nodePath,
    restoredSha256: sha256(origBuf),
  };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const restore = args.includes("--restore");
  const dryRun = args.includes("--dry-run");
  const target = args.find((a) => !a.startsWith("--"));
  if (!target) {
    console.error("Usage: node scripts/patch-native-raw.js <path-to-discord_voice.node> [--dry-run|--restore]");
    process.exit(1);
  }
  const res = restore ? restoreNativeBinary(target) : patchNativeBinary(target, { dryRun });
  console.log(JSON.stringify(res, null, 2));
}

module.exports = { patchNativeBinary, restoreNativeBinary, PATCHES };
