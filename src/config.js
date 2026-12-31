"use strict";

const fs = require("fs");
const path = require("path");
const { PRESETS } = require("./presets");

const DEFAULT_CONFIG_PATH = path.join(__dirname, "..", "proxy-config.json");

// Hard limits observed in discord_voice.node
const LIMITS = {
  OPUS_MIN_BITRATE: 6000, // 0x1770 (0x18065c353)
  OPUS_MAX_BITRATE: 510000, // 0x7c830 (0x18065c361)
  VALID_PACSIZES_48K: [480, 960, 1920, 2880, 5760], // 10, 20, 40, 60, 120 ms
  MAX_AUDIO_CHANNELS: 24, // 0x18 (0x180344cc0)
  VALID_ECHO_REF_MODES: ["mix", "loopback", "auto"],
};

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function deepMerge(target, source) {
  if (source == null || typeof source !== "object" || Array.isArray(source)) {
    return source !== undefined ? source : target;
  }
  const out = target && typeof target === "object" && !Array.isArray(target) ? { ...target } : {};
  for (const [k, v] of Object.entries(source)) {
    if (v !== null && typeof v === "object" && !Array.isArray(v)) {
      out[k] = deepMerge(out[k], v);
    } else if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

function clampConfig(cfg) {
  const warnings = [];
  const next = deepClone(cfg);

  const enc = next.connection?.audioEncoder;
  if (enc && typeof enc === "object") {
    if (typeof enc.rate === "number" && Number.isFinite(enc.rate)) {
      if (enc.rate < LIMITS.OPUS_MIN_BITRATE) {
        warnings.push(`Clamped audioEncoder.rate ${enc.rate} -> ${LIMITS.OPUS_MIN_BITRATE} (Opus min)`);
        enc.rate = LIMITS.OPUS_MIN_BITRATE;
      } else if (enc.rate > LIMITS.OPUS_MAX_BITRATE) {
        warnings.push(`Clamped audioEncoder.rate ${enc.rate} -> ${LIMITS.OPUS_MAX_BITRATE} (Opus RFC 6716 / 0x7c830 max)`);
        enc.rate = LIMITS.OPUS_MAX_BITRATE;
      }
    }
    if (typeof enc.channels === "number" && Number.isFinite(enc.channels)) {
      if (enc.channels < 1 || enc.channels > LIMITS.MAX_AUDIO_CHANNELS) {
        const clamped = Math.max(1, Math.min(LIMITS.MAX_AUDIO_CHANNELS, Math.trunc(enc.channels)));
        warnings.push(`Clamped audioEncoder.channels ${enc.channels} -> ${clamped}`);
        enc.channels = clamped;
      }
    }
    if (typeof enc.pacsize === "number" && Number.isFinite(enc.pacsize)) {
      // Snap to nearest valid 48 kHz Opus frame size (0x180659c70)
      if (!LIMITS.VALID_PACSIZES_48K.includes(enc.pacsize)) {
        const nearest = LIMITS.VALID_PACSIZES_48K.reduce((best, cur) =>
          Math.abs(cur - enc.pacsize) < Math.abs(best - enc.pacsize) ? cur : best
        );
        warnings.push(`Snapped audioEncoder.pacsize ${enc.pacsize} -> ${nearest} (valid 48kHz Opus frame size)`);
        enc.pacsize = nearest;
      }
    }
  }

  if (typeof next.connection?.encodingVoiceBitRate === "number" && Number.isFinite(next.connection.encodingVoiceBitRate)) {
    const br = next.connection.encodingVoiceBitRate;
    if (br < LIMITS.OPUS_MIN_BITRATE || br > LIMITS.OPUS_MAX_BITRATE) {
      const clamped = Math.max(LIMITS.OPUS_MIN_BITRATE, Math.min(LIMITS.OPUS_MAX_BITRATE, Math.trunc(br)));
      warnings.push(`Clamped encodingVoiceBitRate ${br} -> ${clamped}`);
      next.connection.encodingVoiceBitRate = clamped;
    }
  }

  if (typeof next.connection?.packetLossRate === "number" && Number.isFinite(next.connection.packetLossRate)) {
    const plr = next.connection.packetLossRate;
    if (plr < 0 || plr > 1) {
      const clamped = Math.max(0, Math.min(1, plr));
      warnings.push(`Clamped packetLossRate ${plr} -> ${clamped}`);
      next.connection.packetLossRate = clamped;
    }
  }

  if (
    next.engine?.echoReferenceMode !== undefined &&
    !LIMITS.VALID_ECHO_REF_MODES.includes(next.engine.echoReferenceMode)
  ) {
    warnings.push(`Invalid echoReferenceMode "${next.engine.echoReferenceMode}" -> "auto"`);
    next.engine.echoReferenceMode = "auto";
  }

  return { config: next, warnings };
}

class ConfigStore {
  constructor(configPath = DEFAULT_CONFIG_PATH, options = {}) {
    this.configPath = configPath;
    this.listeners = new Set();
    this._watcher = null;
    this._watchTimer = null;
    this._suppressWatchUntil = 0;
    this.state = this._loadOrInit();
    if (options.watch) {
      this.startWatching();
    }
  }

  _defaultState() {
    return {
      preset: "raw-studio",
      port: 47621,
      logCalls: true,
      ...deepClone(PRESETS["raw-studio"]),
    };
  }

  _loadOrInit() {
    try {
      if (fs.existsSync(this.configPath)) {
        const raw = JSON.parse(fs.readFileSync(this.configPath, "utf8"));
        const merged = deepMerge(this._defaultState(), raw);
        return clampConfig(merged).config;
      }
    } catch (_) {
      // Fall back to defaults if corrupted
    }
    const def = this._defaultState();
    this._save(def);
    return def;
  }

  _save(state) {
    try {
      this._suppressWatchUntil = Date.now() + 250;
      fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
      const tmp = `${this.configPath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2), "utf8");
      fs.renameSync(tmp, this.configPath);
    } catch (_) {
      // Non-fatal in read-only contexts
    }
  }

  startWatching() {
    if (this._watcher || !fs.existsSync(this.configPath)) return;
    try {
      this._watcher = fs.watch(this.configPath, () => {
        if (Date.now() < this._suppressWatchUntil) return;
        clearTimeout(this._watchTimer);
        this._watchTimer = setTimeout(() => {
          this.reloadFromDisk();
        }, 120);
        if (this._watchTimer.unref) this._watchTimer.unref();
      });
      if (this._watcher.unref) this._watcher.unref();
    } catch (_) {
      // Ignore watch errors on unsupported filesystems
    }
  }

  stopWatching() {
    clearTimeout(this._watchTimer);
    if (this._watcher) {
      try {
        this._watcher.close();
      } catch (_) {}
      this._watcher = null;
    }
  }

  reloadFromDisk() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.configPath, "utf8"));
      const merged = deepMerge(this._defaultState(), raw);
      const { config } = clampConfig(merged);
      if (JSON.stringify(config) !== JSON.stringify(this.state)) {
        this.state = config;
        this._emit("disk-reload");
        return true;
      }
    } catch (_) {}
    return false;
  }

  get() {
    return deepClone(this.state);
  }

  update(patch) {
    const merged = deepMerge(this.state, patch);
    merged.preset = patch.preset || "custom";
    const { config, warnings } = clampConfig(merged);
    this.state = config;
    this._save(this.state);
    this._emit("update");
    return { config: this.get(), warnings };
  }

  applyPreset(name) {
    if (!PRESETS[name]) {
      throw new Error(`Unknown preset: ${name}`);
    }
    const presetData = deepClone(PRESETS[name]);
    this.state = {
      port: this.state.port || 47621,
      logCalls: this.state.logCalls !== false,
      preset: name,
      ...presetData,
    };
    this._save(this.state);
    this._emit("preset");
    return { config: this.get(), warnings: [] };
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _emit(source) {
    const snap = this.get();
    for (const fn of this.listeners) {
      try {
        fn(snap, source);
      } catch (_) {}
    }
  }
}

module.exports = { ConfigStore, LIMITS, deepMerge, deepClone, clampConfig };
