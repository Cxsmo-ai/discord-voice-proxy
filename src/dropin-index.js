"use strict";

/**
 * Drop-in loader for Discord Canary's discord_voice module.
 *
 * When installed as `index.js` inside Discord Canary's `discord_voice` folder
 * (with the original renamed to `index.original.js`), this script:
 *   1. Intercepts `require('./discord_voice.node')` via Module._load
 *   2. Wraps the real native addon in VoiceProxyController BEFORE initialize() runs
 *   3. Starts the localhost-only control server (http://127.0.0.1:47621)
 *   4. Delegates completely to `index.original.js` so all Discord Canary logic stays intact
 */

const Module = require("module");
const path = require("path");
const { ConfigStore } = require("./config");
const { PRESETS } = require("./presets");
const { VoiceProxyController } = require("./proxy-engine");
const { startControlServer } = require("./control-server");
const { collectDiagnostics } = require("./diagnostics");

function createVoiceProxyBridge(controller, configStore, getControlUrl) {
  const presetList = Object.fromEntries(
    Object.entries(PRESETS).map(([k, v]) => [k, { description: v.description }])
  );
  return {
    version: "1.1.0",
    getControlUrl() {
      return getControlUrl();
    },
    getStatus() {
      return {
        status: controller.getStatus(),
        config: configStore.get(),
        presets: presetList,
        controlUrl: getControlUrl(),
      };
    },
    getConfig() {
      return configStore.get();
    },
    updateConfig(patch) {
      const { config, warnings } = configStore.update(patch);
      return { ok: true, config, warnings, status: controller.getStatus() };
    },
    applyPreset(name) {
      const { config } = configStore.applyPreset(name);
      return { ok: true, config, status: controller.getStatus() };
    },
    reset() {
      const { config } = configStore.applyPreset("raw-studio");
      return { ok: true, config, status: controller.getStatus() };
    },
    reapplyAll() {
      const result = controller.reapplyAll("native-ui-manual");
      return { ok: true, result, status: controller.getStatus() };
    },
    getEvents(since = 0) {
      return { events: controller.getEvents(Number(since) || 0) };
    },
    clearEvents() {
      controller.clearEvents();
      return { ok: true };
    },
    getDiagnostics() {
      return collectDiagnostics({ includeHash: false });
    },
  };
}

function loadDropIn(canaryModuleDir, options = {}) {
  const originalIndex = path.join(canaryModuleDir, "index.original.js");
  const configStore = new ConfigStore(options.configPath, { watch: options.watch !== false });
  let controller = null;
  let activeControlUrl = `http://127.0.0.1:${options.port ?? configStore.get().port ?? 47621}`;

  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    const loaded = origLoad.apply(this, arguments);
    const normalized = typeof request === "string" ? request.replace(/\\/g, "/") : "";
    const isDiscordVoiceNode =
      normalized === "./discord_voice.node" ||
      normalized === "discord_voice.node" ||
      normalized.endsWith("/discord_voice.node");

    if (isDiscordVoiceNode && loaded && !loaded.__voiceProxyController) {
      controller = new VoiceProxyController(loaded, configStore);
      if (options.startServer !== false) {
        const port = options.port ?? configStore.get().port ?? 47621;
        startControlServer(controller, configStore, port, {
          unref: true,
          fallbackPorts: true,
        })
          .then((info) => {
            if (info && info.url) activeControlUrl = info.url;
          })
          .catch(() => {
            // Non-fatal if all fallback ports are occupied
          });
      }
      return controller.proxy;
    }
    return loaded;
  };

  let exported;
  try {
    exported = require(originalIndex);
  } finally {
    Module._load = origLoad;
  }

  if (controller && exported && (typeof exported === "object" || typeof exported === "function")) {
    const bridge = createVoiceProxyBridge(controller, configStore, () => activeControlUrl);
    try {
      exported.__voiceProxy = bridge;
    } catch (_) {
      // Frozen export object — ignore
    }
    try {
      if (typeof globalThis !== "undefined") {
        globalThis.__DISCORD_VOICE_PROXY_BRIDGE__ = bridge;
      }
    } catch (_) {
      // Restricted globalThis — ignore
    }
  }

  return exported;
}

module.exports = { loadDropIn, createVoiceProxyBridge };
