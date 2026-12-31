/* eslint-disable no-console */
/**
 * Discord Voice Proxy — Super-Native Discord Menu & Settings Integration
 *
 * Embeds directly into Discord Canary's native UI using Discord's own CSS tokens:
 *  1. User Settings Sidebar tab ("Voice Proxy DSP") right below "Voice & Video"
 *  2. Live status & quick-preset banner inside "Voice & Video" settings
 *  3. Compact bottom-left Voice Area status pill (Left-click: modal, Right-click: menu)
 *  4. Native Mute / Deafen right-click context menu injection (Presets + Raw toggles)
 *  5. Global hotkey: Ctrl+Shift+V
 *
 * Transport priority:
 *  1. Direct in-process bridge (`DiscordNative.nativeModules.requireModule("discord_voice").__voiceProxy`
 *     or `globalThis.__DISCORD_VOICE_PROXY_BRIDGE__`) — 0ms latency, zero CSP friction.
 *  2. Automatic localhost HTTP fallback (`http://127.0.0.1:47621..47630`).
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    const api = factory();
    root.__DISCORD_VOICE_PROXY_UI__ = api;
    if (typeof document !== "undefined") {
      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", () => api.mount(), { once: true });
      } else {
        api.mount();
      }
    }
  }
})(typeof globalThis !== "undefined" ? globalThis : window, function () {
  "use strict";

  const STYLE_ID = "dvp-native-styles";
  const TAB_ID = "dvp-settings-tab";
  const PANEL_ID = "dvp-settings-panel";
  const BANNER_ID = "dvp-voice-video-banner";
  const PILL_ID = "dvp-userarea-pill";
  const MODAL_ID = "dvp-quick-modal";
  const CTX_ID = "dvp-floating-ctx";
  const MENU_INJECT_ATTR = "data-dvp-injected";

  const PRESET_META = [
    { id: "ultimate-celt-raw", label: "Ultimate CELT Raw", short: "CELT 510k", desc: "Every binary-verified purity lock: Fullband CELT 510k + QoS + 0ms delay + unity gain + untouched spatial" },
    { id: "raw-studio", label: "Raw Studio", short: "RAW 510k", desc: "Bit-exact APM bypass, WASAPI raw, stereo 510 kbps" },
    { id: "raw-low-latency", label: "Raw Low-Latency", short: "RAW 10ms", desc: "Raw studio + 10ms Opus frames & minimal NetEq" },
    { id: "voice-clean", label: "Voice Clean", short: "CLEAN 256k", desc: "Stereo 256 kbps with in-band FEC enabled" },
    { id: "passthrough", label: "Passthrough", short: "PASS", desc: "Zero overrides — pure Discord defaults + auditing" },
  ];

  const PACSIZE_OPTIONS = [
    { value: 480, label: "10 ms (480 samples)" },
    { value: 960, label: "20 ms (960 samples)" },
    { value: 1920, label: "40 ms (1920 samples)" },
    { value: 2880, label: "60 ms (2880 samples)" },
    { value: 5760, label: "120 ms (5760 samples)" },
  ];

  const NATIVE_CSS = `
/* Discord Voice Proxy — Native Discord Theme Tokens */
.dvp-root, .dvp-modal-card, .dvp-ctx-menu {
  font-family: var(--font-primary, "gg sans", "Noto Sans", system-ui, sans-serif);
  color: var(--text-normal, #dbdee1);
  box-sizing: border-box;
}
.dvp-root *, .dvp-modal-card *, .dvp-ctx-menu * { box-sizing: border-box; }

/* Settings Sidebar Tab */
#${TAB_ID} {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  margin-bottom: 2px;
  border-radius: 4px;
  font-size: 15px;
  font-weight: 500;
  line-height: 20px;
  color: var(--interactive-normal, #b5bac1);
  cursor: pointer;
  user-select: none;
  transition: background-color 120ms ease, color 120ms ease;
}
#${TAB_ID}:hover {
  background-color: var(--background-modifier-hover, rgba(78, 80, 88, 0.3));
  color: var(--interactive-hover, #dbdee1);
}
#${TAB_ID}[aria-selected="true"] {
  background-color: var(--background-modifier-selected, rgba(78, 80, 88, 0.6));
  color: var(--interactive-active, #ffffff);
  font-weight: 600;
}
.dvp-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
  background: var(--text-muted, #949ba4);
}
.dvp-dot.ok { background: var(--status-positive, #23a55a); box-shadow: 0 0 6px rgba(35, 165, 90, 0.55); }
.dvp-dot.warn { background: var(--status-warning, #f0b232); box-shadow: 0 0 6px rgba(240, 178, 50, 0.55); }
.dvp-dot.err { background: var(--status-danger, #f23f43); }

/* User Area / Voice Panel Native Pill */
#${PILL_ID} {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 8px;
  margin: 0 4px;
  border: 1px solid var(--background-modifier-accent, rgba(255, 255, 255, 0.08));
  border-radius: 4px;
  background: var(--background-secondary, #2b2d31);
  color: var(--interactive-normal, #b5bac1);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.02em;
  cursor: pointer;
  user-select: none;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}
#${PILL_ID}:hover {
  background: var(--background-modifier-hover, rgba(78, 80, 88, 0.45));
  color: var(--interactive-active, #ffffff);
  border-color: var(--brand-500, #5865f2);
}

/* Voice & Video Inline Native Card */
#${BANNER_ID} {
  background: var(--background-secondary, #2b2d31);
  border: 1px solid var(--background-modifier-accent, rgba(255, 255, 255, 0.08));
  border-left: 3px solid var(--brand-500, #5865f2);
  border-radius: 8px;
  padding: 14px 16px;
  margin-bottom: 20px;
}
.dvp-banner-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.dvp-banner-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  font-weight: 700;
  color: var(--header-primary, #f2f3f5);
}
.dvp-banner-sub {
  margin-top: 4px;
  font-size: 12px;
  color: var(--text-muted, #949ba4);
}
.dvp-pill-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 10px;
}

/* Native Discord Buttons */
.dvp-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border-radius: 3px;
  border: none;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  color: var(--text-normal, #dbdee1);
  background: var(--background-tertiary, #1e1f22);
  transition: background-color 120ms ease, color 120ms ease;
}
.dvp-btn:hover { background: var(--background-modifier-hover, #3f4147); color: #ffffff; }
.dvp-btn.primary { background: var(--brand-500, #5865f2); color: #ffffff; }
.dvp-btn.primary:hover { background: var(--brand-560, #4752c4); }
.dvp-btn.danger { background: var(--status-danger, #da373c); color: #ffffff; }
.dvp-btn.sm { height: 26px; padding: 0 10px; font-size: 12px; }
.dvp-btn.active {
  background: var(--brand-500, #5865f2);
  color: #ffffff;
  font-weight: 600;
}

/* Full Settings Panel */
#${PANEL_ID} {
  max-width: 740px;
  padding: 0 0 60px 0;
}
.dvp-h1 {
  font-family: var(--font-display, var(--font-primary, system-ui));
  font-size: 20px;
  font-weight: 700;
  color: var(--header-primary, #f2f3f5);
  margin: 0 0 4px 0;
}
.dvp-sub {
  font-size: 13px;
  color: var(--text-muted, #949ba4);
  margin: 0 0 16px 0;
}
.dvp-section {
  background: var(--background-secondary, #2b2d31);
  border: 1px solid var(--background-modifier-accent, rgba(255, 255, 255, 0.06));
  border-radius: 8px;
  padding: 16px;
  margin-bottom: 16px;
}
.dvp-section-title {
  font-size: 12px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--header-secondary, #b5bac1);
  margin: 0 0 12px 0;
}
.dvp-grid-2 {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 10px 18px;
}
.dvp-switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 6px 0;
  border-bottom: 1px solid var(--background-modifier-accent, rgba(255, 255, 255, 0.05));
}
.dvp-switch-row:last-child { border-bottom: none; }
.dvp-switch-label {
  font-size: 14px;
  font-weight: 500;
  color: var(--header-primary, #f2f3f5);
}
.dvp-switch-hint {
  font-size: 12px;
  color: var(--text-muted, #949ba4);
}
.dvp-toggle {
  position: relative;
  width: 40px;
  height: 24px;
  border-radius: 14px;
  border: none;
  background: #80848e;
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 150ms ease;
}
.dvp-toggle[aria-checked="true"] { background: var(--status-positive, #23a55a); }
.dvp-toggle::after {
  content: "";
  position: absolute;
  top: 3px;
  left: 3px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #ffffff;
  transition: transform 150ms ease;
}
.dvp-toggle[aria-checked="true"]::after { transform: translateX(16px); }

.dvp-field { margin-bottom: 12px; }
.dvp-field-top {
  display: flex;
  justify-content: space-between;
  font-size: 13px;
  font-weight: 500;
  margin-bottom: 6px;
}
.dvp-code {
  font-family: var(--font-code, Consolas, monospace);
  font-size: 12px;
  color: var(--header-primary, #f2f3f5);
}
.dvp-range {
  width: 100%;
  accent-color: var(--brand-500, #5865f2);
}
.dvp-select {
  width: 100%;
  height: 36px;
  padding: 0 10px;
  border-radius: 4px;
  border: 1px solid var(--background-modifier-accent, rgba(255, 255, 255, 0.08));
  background: var(--background-tertiary, #1e1f22);
  color: var(--text-normal, #dbdee1);
  font-size: 13px;
}

/* Risk & Telemetry Chips */
.dvp-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.dvp-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 8px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 600;
  background: var(--background-tertiary, #1e1f22);
  color: var(--text-normal, #dbdee1);
}
.dvp-chip.ok { background: rgba(35, 165, 90, 0.18); color: #57f287; }
.dvp-chip.warn { background: rgba(240, 178, 50, 0.18); color: #fee75c; }
.dvp-chip.err { background: rgba(242, 63, 67, 0.18); color: #ff7b7e; }

.dvp-log {
  max-height: 180px;
  overflow-y: auto;
  background: var(--background-tertiary, #1e1f22);
  border-radius: 4px;
  padding: 8px 10px;
  font-family: var(--font-code, Consolas, monospace);
  font-size: 11px;
  line-height: 1.5;
  color: var(--text-muted, #b5bac1);
}

/* Quick Native Discord Modal */
#${MODAL_ID} {
  position: fixed;
  inset: 0;
  z-index: 99999;
  background: rgba(0, 0, 0, 0.72);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
}
.dvp-modal-card {
  width: min(620px, 95vw);
  max-height: 86vh;
  overflow-y: auto;
  background: var(--background-primary, #313338);
  border: 1px solid var(--background-modifier-accent, rgba(255, 255, 255, 0.08));
  border-radius: 8px;
  box-shadow: 0 12px 36px rgba(0, 0, 0, 0.6);
  padding: 20px;
}
.dvp-modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 14px;
}

/* Native Discord Floating Context Menu */
#${CTX_ID} {
  position: fixed;
  z-index: 100000;
  min-width: 224px;
  padding: 6px 8px;
  border-radius: 4px;
  background: var(--background-floating, #111214);
  border: 1px solid var(--background-modifier-accent, rgba(255, 255, 255, 0.08));
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.55);
}
.dvp-ctx-header {
  padding: 4px 8px;
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  color: var(--text-muted, #949ba4);
}
.dvp-ctx-sep {
  height: 1px;
  margin: 4px 0;
  background: var(--background-modifier-accent, rgba(255, 255, 255, 0.08));
}
.dvp-ctx-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: 6px 8px;
  border: none;
  border-radius: 2px;
  background: transparent;
  color: var(--interactive-normal, #b5bac1);
  font-size: 13px;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
}
.dvp-ctx-item:hover {
  background: var(--brand-500, #5865f2);
  color: #ffffff;
}
.dvp-ctx-check { font-size: 12px; font-weight: 700; }

.dvp-toast {
  margin-bottom: 12px;
  padding: 8px 12px;
  border-radius: 4px;
  font-size: 12px;
  background: rgba(240, 178, 50, 0.16);
  border: 1px solid rgba(240, 178, 50, 0.45);
  color: #fee75c;
}
`;

  function createTransport(options = {}) {
    let discoveredUrl = options.baseUrl || (typeof window !== "undefined" && window.__DISCORD_VOICE_PROXY_URL__) || null;

    function getDirectBridge() {
      if (options.bridge === false || (options.baseUrl && !options.bridge)) return null;
      if (options.bridge) return options.bridge;
      try {
        const g = typeof globalThis !== "undefined" ? globalThis : window;
        if (g && g.__DISCORD_VOICE_PROXY_BRIDGE__) return g.__DISCORD_VOICE_PROXY_BRIDGE__;
        const mod = g?.DiscordNative?.nativeModules?.requireModule?.("discord_voice");
        if (mod && mod.__voiceProxy) return mod.__voiceProxy;
      } catch (_) {}
      return null;
    }

    async function discoverHttpUrl() {
      if (discoveredUrl) return discoveredUrl;
      const startPort = options.startPort || 47621;
      const fetchFn = options.fetch || (typeof fetch === "function" ? fetch.bind(globalThis) : null);
      if (!fetchFn) throw new Error("No bridge or fetch() available");
      for (let p = startPort; p < startPort + 10; p++) {
        const candidate = `http://127.0.0.1:${p}`;
        try {
          const res = await fetchFn(`${candidate}/api/status`, { method: "GET" });
          if (res.ok) {
            discoveredUrl = candidate;
            return discoveredUrl;
          }
        } catch (_) {}
      }
      throw new Error("Could not reach discord-voice-proxy on 127.0.0.1:47621-47630");
    }

    async function httpRequest(method, endpoint, body) {
      const fetchFn = options.fetch || fetch.bind(globalThis);
      const base = await discoverHttpUrl();
      const res = await fetchFn(`${base}${endpoint}`, {
        method,
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    }

    return {
      getMode() {
        return getDirectBridge() ? "in-process" : "http";
      },
      async getStatus() {
        const b = getDirectBridge();
        if (b) return b.getStatus();
        return httpRequest("GET", "/api/status");
      },
      async updateConfig(patch) {
        const b = getDirectBridge();
        if (b) return b.updateConfig(patch);
        return httpRequest("POST", "/api/config", patch);
      },
      async applyPreset(name) {
        const b = getDirectBridge();
        if (b) return b.applyPreset(name);
        return httpRequest("POST", "/api/preset", { name });
      },
      async reset() {
        const b = getDirectBridge();
        if (b) return b.reset();
        return httpRequest("POST", "/api/reset", {});
      },
      async reapplyAll() {
        const b = getDirectBridge();
        if (b) return b.reapplyAll();
        return httpRequest("POST", "/api/reapply", {});
      },
      async getEvents(since = 0) {
        const b = getDirectBridge();
        if (b) return b.getEvents(since);
        return httpRequest("GET", `/api/events?since=${encodeURIComponent(since)}`);
      },
      async clearEvents() {
        const b = getDirectBridge();
        if (b) return b.clearEvents();
        return httpRequest("POST", "/api/events/clear", {});
      },
      async getDiagnostics() {
        const b = getDirectBridge();
        if (b) return b.getDiagnostics();
        return httpRequest("GET", "/api/diagnostics");
      },
    };
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function createNativeController(options = {}) {
    const transport = createTransport(options);
    let state = {
      connected: false,
      mode: transport.getMode(),
      status: null,
      config: null,
      events: [],
      warnings: [],
      error: null,
    };
    let mounted = false;
    let observer = null;
    let pollTimer = null;
    let settingsTabActive = false;
    let hiddenNativeNodes = [];
    let keydownHandler = null;

    function getRisks() {
      if (!state.status) return [];
      const all = [];
      if (Array.isArray(state.status.engineRisks)) all.push(...state.status.engineRisks);
      if (Array.isArray(state.status.connections)) {
        for (const c of state.status.connections) {
          if (Array.isArray(c.risks)) all.push(...c.risks);
        }
      }
      return Array.from(new Set(all));
    }

    function getDotClass() {
      if (!state.connected) return "err";
      return getRisks().length === 0 ? "ok" : "warn";
    }

    function getActivePresetMeta() {
      const id = state.config?.preset || "raw-studio";
      return PRESET_META.find((p) => p.id === id) || { id, label: id, short: id.toUpperCase() };
    }

    async function refresh() {
      try {
        const [st, ev] = await Promise.all([
          transport.getStatus(),
          transport.getEvents(0).catch(() => ({ events: [] })),
        ]);
        state.connected = true;
        state.mode = transport.getMode();
        state.status = st.status || null;
        state.config = st.config || null;
        state.events = ev.events || [];
        state.error = null;
      } catch (err) {
        state.connected = false;
        state.error = err.message || String(err);
      }
      renderLiveElements();
      return state;
    }

    async function applyPreset(name) {
      const res = await transport.applyPreset(name);
      state.warnings = res.warnings || [];
      await refresh();
      return res;
    }

    async function updatePatch(patch) {
      const res = await transport.updateConfig(patch);
      state.warnings = res.warnings || [];
      await refresh();
      return res;
    }

    async function resetConfig() {
      await transport.reset();
      state.warnings = [];
      await refresh();
    }

    async function reapplyNow() {
      await transport.reapplyAll();
      await refresh();
    }

    function ensureStyles() {
      if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
      const style = document.createElement("style");
      style.id = STYLE_ID;
      style.textContent = NATIVE_CSS;
      document.head.appendChild(style);
    }

    function closeContextMenu() {
      const existing = typeof document !== "undefined" && document.getElementById(CTX_ID);
      if (existing) existing.remove();
    }

    function closeModal() {
      const existing = typeof document !== "undefined" && document.getElementById(MODAL_ID);
      if (existing) existing.remove();
    }

    function buildSwitchRow(label, hint, checked, pathKey, invert = false) {
      const val = invert ? !checked : !!checked;
      return `
        <div class="dvp-switch-row">
          <div>
            <div class="dvp-switch-label">${escapeHtml(label)}</div>
            ${hint ? `<div class="dvp-switch-hint">${escapeHtml(hint)}</div>` : ""}
          </div>
          <button type="button" class="dvp-toggle" role="switch" aria-checked="${val ? "true" : "false"}" data-dvp-toggle="${escapeHtml(pathKey)}" data-dvp-invert="${invert ? "1" : "0"}"></button>
        </div>
      `;
    }

    function buildSettingsPanelHtml(compact = false) {
      const cfg = state.config;
      const st = state.status;
      const risks = getRisks();
      const preset = getActivePresetMeta();
      const connCount = st?.activeConnectionCount ?? 0;

      if (!cfg) {
        return `
          <div class="dvp-root">
            <h2 class="dvp-h1">Voice Proxy (Raw DSP)</h2>
            <p class="dvp-sub">Status: Offline (${escapeHtml(state.error || "Waiting for discord-voice-proxy")})</p>
            <button type="button" class="dvp-btn primary" data-dvp-action="refresh">Retry Connection</button>
          </div>
        `;
      }

      const eng = cfg.engine || {};
      const conn = cfg.connection || {};
      const enc = conn.audioEncoder || {};
      const mixer = eng.audioMixerOptions || {};
      const vad = conn.inputModeOptions || {};
      const mod = cfg.module || {};
      const rateBps = enc.rate || conn.encodingVoiceBitRate || 510000;
      const channels = enc.channels || 2;
      const pacsize = enc.pacsize || 960;

      const warningsHtml = state.warnings.length
        ? `<div class="dvp-toast">Clamped / Adjusted: ${escapeHtml(state.warnings.join(" • "))}</div>`
        : "";

      const riskChips = risks.length === 0
        ? `<span class="dvp-chip ok">✓ 0 non-raw DSP risks detected</span>`
        : risks.map((r) => `<span class="dvp-chip warn">⚠ ${escapeHtml(r)}</span>`).join("");

      const integ = st?.integrity;
      const integrityHtml = integ ? `
        <div class="dvp-grid-2" style="grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin-bottom:12px;">
          <div style="background:var(--background-tertiary,#1e1f22);border-radius:6px;padding:10px;border-left:3px solid ${integ.frequencyGraph.untouched ? "var(--status-positive,#23a55a)" : "var(--status-warning,#f0b232)"};">
            <div style="font-size:11px;font-weight:700;text-transform:uppercase;color:var(--text-muted,#949ba4);">Frequency Graph</div>
            <div style="font-size:16px;font-weight:700;color:var(--header-primary,#f2f3f5);margin-top:2px;">${integ.frequencyGraph.score}% ${integ.frequencyGraph.untouched ? "UNTOUCHED" : "ALTERED"}</div>
            <div style="font-size:11px;color:var(--text-muted,#949ba4);margin-top:2px;">20 Hz – 20 kHz Flat</div>
          </div>
          <div style="background:var(--background-tertiary,#1e1f22);border-radius:6px;padding:10px;border-left:3px solid ${integ.distortion.untouched ? "var(--status-positive,#23a55a)" : "var(--status-warning,#f0b232)"};">
            <div style="font-size:11px;font-weight:700;text-transform:uppercase;color:var(--text-muted,#949ba4);">Distortion / THD</div>
            <div style="font-size:16px;font-weight:700;color:var(--header-primary,#f2f3f5);margin-top:2px;">${integ.distortion.score}% ${integ.distortion.untouched ? "UNTOUCHED" : "RISK"}</div>
            <div style="font-size:11px;color:var(--text-muted,#949ba4);margin-top:2px;">0 dB Unity • No Limiter</div>
          </div>
          <div style="background:var(--background-tertiary,#1e1f22);border-radius:6px;padding:10px;border-left:3px solid ${integ.spatial.untouched ? "var(--status-positive,#23a55a)" : "var(--status-warning,#f0b232)"};">
            <div style="font-size:11px;font-weight:700;text-transform:uppercase;color:var(--text-muted,#949ba4);">Spatial / Stereo</div>
            <div style="font-size:16px;font-weight:700;color:var(--header-primary,#f2f3f5);margin-top:2px;">${integ.spatial.score}% ${integ.spatial.untouched ? "UNTOUCHED" : "ALTERED"}</div>
            <div style="font-size:11px;color:var(--text-muted,#949ba4);margin-top:2px;">L/R Phase & Imaging</div>
          </div>
        </div>
      ` : "";

      const presetButtons = PRESET_META.map(
        (p) => `<button type="button" class="dvp-btn sm ${cfg.preset === p.id ? "active" : ""}" data-dvp-preset="${p.id}" title="${escapeHtml(p.desc)}">${escapeHtml(p.label)}</button>`
      ).join("");

      const pacOptions = PACSIZE_OPTIONS.map(
        (o) => `<option value="${o.value}" ${Number(pacsize) === o.value ? "selected" : ""}>${o.label}</option>`
      ).join("");

      const eventLines = state.events
        .slice(-20)
        .reverse()
        .map((e) => `[${new Date(e.ts).toLocaleTimeString()}] ${escapeHtml(e.type)} ${e.detail ? escapeHtml(JSON.stringify(e.detail)) : ""}`)
        .join("<br>");

      return `
        <div class="dvp-root">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:6px;">
            <div>
              <h2 class="dvp-h1">Voice Proxy (Raw DSP) ${st?.loopbackActive ? `<span class="dvp-chip ok" style="vertical-align:middle;margin-left:6px;">● MIC TEST LIVE</span>` : ""}</h2>
              <div class="dvp-sub">
                Bridge: <strong>${escapeHtml(state.mode)}</strong> • Preset: <strong>${escapeHtml(preset.label)}</strong> • Active Calls: <strong>${connCount}</strong> • Target: <strong>${Math.round(rateBps / 1000)} kbps / ${channels}ch</strong>
              </div>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button type="button" class="dvp-btn primary sm" data-dvp-action="reapply">Re-apply Live</button>
              <button type="button" class="dvp-btn sm" data-dvp-action="reset">Reset Raw Studio</button>
              ${compact ? `<button type="button" class="dvp-btn sm" data-dvp-action="close-modal">Close</button>` : ""}
            </div>
          </div>
          ${warningsHtml}

          <div class="dvp-section">
            <div class="dvp-section-title">Presets & Live Signal Integrity (Frequency • Distortion • Spatial)</div>
            <div class="dvp-pill-row" style="margin-top:0;margin-bottom:12px;">${presetButtons}</div>
            ${integrityHtml}
            <div class="dvp-chips">${riskChips}</div>
          </div>

          <div class="dvp-section">
            <div class="dvp-section-title">Opus Encoder (Hardware Clamp: 6 – 510 kbps)</div>
            <div class="dvp-field">
              <div class="dvp-field-top">
                <span>Bitrate</span>
                <span class="dvp-code" data-dvp-label="connection.audioEncoder.rate">${Math.round(rateBps / 1000)} kbps (${rateBps} bps)</span>
              </div>
              <input class="dvp-range" type="range" min="6000" max="510000" step="1000" value="${rateBps}" data-dvp-range="connection.audioEncoder.rate" />
            </div>
            <div class="dvp-grid-2">
              <div class="dvp-field">
                <div class="dvp-field-top"><span>Frame Size (pacsize @ 48 kHz)</span></div>
                <select class="dvp-select" data-dvp-select="connection.audioEncoder.pacsize" data-dvp-num="1">${pacOptions}</select>
              </div>
              <div class="dvp-field">
                <div class="dvp-field-top"><span>Channels (2 = OPUS_APPLICATION_AUDIO)</span></div>
                <select class="dvp-select" data-dvp-select="connection.audioEncoder.channels" data-dvp-num="1">
                  <option value="1" ${Number(channels) === 1 ? "selected" : ""}>1 — Mono (VOIP mode)</option>
                  <option value="2" ${Number(channels) === 2 ? "selected" : ""}>2 — Stereo (MUSIC / AUDIO mode)</option>
                </select>
              </div>
            </div>
            <div class="dvp-grid-2">
              ${buildSwitchRow("In-Band FEC", "Forward Error Correction", conn.fec, "connection.fec")}
              ${buildSwitchRow("DTX (Discontinuous Tx)", "Suppresses silence packets", conn.dtx, "connection.dtx")}
              ${buildSwitchRow("Strip RED Redundancy", "Removes redPayloadType", enc.stripRedPayloadType, "connection.audioEncoder.stripRedPayloadType")}
              ${buildSwitchRow("Attenuation (Call Ducking)", "Attenuate other audio on speech", conn.attenuation, "connection.attenuation")}
            </div>
          </div>

          <div class="dvp-section">
            <div class="dvp-section-title">Input Capture & Bit-Exact APM Bypass</div>
            <div class="dvp-grid-2">
              ${buildSwitchRow("WASAPI Raw Mode", "bypassSystemProcessing: true", eng.bypassSystemProcessing, "engine.bypassSystemProcessing")}
              ${buildSwitchRow("Echo Cancellation (AEC)", "Triggers 32 kHz + mono downmix", eng.echoCancellation, "engine.echoCancellation")}
              ${buildSwitchRow("Noise Suppression (NS)", "WebRTC RNNoise/spectral NS", eng.noiseSuppression, "engine.noiseSuppression")}
              ${buildSwitchRow("Auto Gain Control (AGC)", "WebRTC analog/digital AGC", eng.automaticGainControl, "engine.automaticGainControl")}
              ${buildSwitchRow("Krisp AI Denoise", "Neural noise cancellation", eng.noiseCancellation, "engine.noiseCancellation")}
              ${buildSwitchRow("Krisp VAD", "Neural voice activity detector", vad.vadUseKrisp, "connection.inputModeOptions.vadUseKrisp")}
              ${buildSwitchRow("VAD Auto-Threshold", "Dynamic voice activity gate", vad.vadAutoThreshold, "connection.inputModeOptions.vadAutoThreshold")}
              ${buildSwitchRow("Output Limiter", "AudioMixer soft-clipper", mixer.limiterEnabled, "engine.audioMixerOptions.limiterEnabled")}
            </div>
          </div>

          ${compact ? "" : `
          <div class="dvp-section">
            <div class="dvp-section-title">Untouched Frequency, Distortion & Spatial Locks</div>
            <div class="dvp-grid-2">
              ${buildSwitchRow("Lock Input Unity Gain (100%)", "Zero input scaling/clipping (0x180014741)", mod.lockInputUnityGain, "module.lockInputUnityGain")}
              ${buildSwitchRow("Prevent Output/Peer Clipping", "Clamps output & peer gain <= 100%", mod.preventOutputClipping, "module.preventOutputClipping")}
              ${buildSwitchRow("Lock Stereo Spatial Pan", "Forces setLocalPan(1.0, 1.0) untouched", mod.lockStereoSpatialIntegrity, "module.lockStereoSpatialIntegrity")}
              ${buildSwitchRow("Lock Output Unity Gain (100%)", "Forces master output volume to 100%", mod.lockOutputUnityGain, "module.lockOutputUnityGain")}
              ${buildSwitchRow("Engine Ducking", "Lowers other audio on speech", eng.ducking, "engine.ducking")}
              ${buildSwitchRow("Sidechain Compression", "Dynamic volume ducking", mod.sidechainCompression, "module.sidechainCompression")}
              ${buildSwitchRow("Spatial Audio (HRTF)", "3D HRTF downmix/filtering", mixer.isSpatial, "engine.audioMixerOptions.isSpatial")}
              ${buildSwitchRow("Idle Jitter Buffer Flush", "Flushes NetEq when idle", eng.idleJitterBufferFlush, "engine.idleJitterBufferFlush")}
            </div>
          </div>

          <div class="dvp-section">
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
              <div class="dvp-section-title" style="margin:0;">Live Interception Log (${state.events.length})</div>
              <button type="button" class="dvp-btn sm" data-dvp-action="clear-log">Clear Log</button>
            </div>
            <div class="dvp-log">${eventLines || "No voice events captured yet."}</div>
          </div>
          `}
        </div>
      `;
    }

    function wireInteractiveContainer(container) {
      if (!container) return;
      container.addEventListener("click", async (e) => {
        const presetBtn = e.target.closest("[data-dvp-preset]");
        if (presetBtn) {
          await applyPreset(presetBtn.getAttribute("data-dvp-preset"));
          return;
        }
        const toggleBtn = e.target.closest("[data-dvp-toggle]");
        if (toggleBtn) {
          const pathKey = toggleBtn.getAttribute("data-dvp-toggle");
          const invert = toggleBtn.getAttribute("data-dvp-invert") === "1";
          const current = toggleBtn.getAttribute("aria-checked") === "true";
          const next = !current;
          const patch = buildNestedPatch(pathKey, invert ? !next : next);
          await updatePatch(patch);
          return;
        }
        const actionBtn = e.target.closest("[data-dvp-action]");
        if (actionBtn) {
          const act = actionBtn.getAttribute("data-dvp-action");
          if (act === "reapply") await reapplyNow();
          else if (act === "reset") await resetConfig();
          else if (act === "refresh") await refresh();
          else if (act === "clear-log") {
            await transport.clearEvents();
            await refresh();
          } else if (act === "close-modal") {
            closeModal();
          } else if (act === "open-tab") {
            const tab = document.getElementById(TAB_ID);
            if (tab) tab.click();
            else openModal();
          }
        }
      });

      container.addEventListener("input", (e) => {
        const range = e.target.closest("[data-dvp-range]");
        if (!range) return;
        const key = range.getAttribute("data-dvp-range");
        const label = container.querySelector(`[data-dvp-label="${key}"]`);
        if (label) {
          const val = Number(range.value);
          label.textContent = key === "connection.audioEncoder.rate"
            ? `${Math.round(val / 1000)} kbps (${val} bps)`
            : `${val}`;
        }
      });

      container.addEventListener("change", async (e) => {
        const range = e.target.closest("[data-dvp-range]");
        if (range) {
          const key = range.getAttribute("data-dvp-range");
          const val = Number(range.value);
          if (key === "connection.audioEncoder.rate") {
            await updatePatch({ connection: { audioEncoder: { rate: val }, encodingVoiceBitRate: val } });
          } else {
            await updatePatch(buildNestedPatch(key, val));
          }
          return;
        }
        const sel = e.target.closest("[data-dvp-select]");
        if (sel) {
          const key = sel.getAttribute("data-dvp-select");
          const isNum = sel.getAttribute("data-dvp-num") === "1";
          await updatePatch(buildNestedPatch(key, isNum ? Number(sel.value) : sel.value));
        }
      });
    }

    function buildNestedPatch(dotPath, value) {
      const parts = dotPath.split(".");
      const rootObj = {};
      let cur = rootObj;
      for (let i = 0; i < parts.length - 1; i++) {
        cur[parts[i]] = {};
        cur = cur[parts[i]];
      }
      cur[parts[parts.length - 1]] = value;
      return rootObj;
    }

    function openModal() {
      if (typeof document === "undefined") return;
      closeContextMenu();
      closeModal();
      const backdrop = document.createElement("div");
      backdrop.id = MODAL_ID;
      backdrop.innerHTML = `<div class="dvp-modal-card">${buildSettingsPanelHtml(true)}</div>`;
      backdrop.addEventListener("click", (e) => {
        if (e.target === backdrop) closeModal();
      });
      wireInteractiveContainer(backdrop);
      document.body.appendChild(backdrop);
    }

    function openFloatingContextMenu(x, y) {
      if (typeof document === "undefined") return;
      closeContextMenu();
      const menu = document.createElement("div");
      menu.id = CTX_ID;
      menu.setAttribute("role", "menu");
      const activePreset = state.config?.preset;
      const apmAllOff = state.config && !state.config.engine?.echoCancellation && !state.config.engine?.noiseSuppression && !state.config.engine?.automaticGainControl;
      const wasapiRaw = !!state.config?.engine?.bypassSystemProcessing;

      menu.innerHTML = `
        <div class="dvp-ctx-header">Voice Proxy Presets</div>
        ${PRESET_META.map(
          (p) => `<button type="button" class="dvp-ctx-item" data-dvp-ctx-preset="${p.id}">
            <span>${escapeHtml(p.label)}</span>
            <span class="dvp-ctx-check">${activePreset === p.id ? "✓" : ""}</span>
          </button>`
        ).join("")}
        <div class="dvp-ctx-sep"></div>
        <div class="dvp-ctx-header">Quick Raw Overrides</div>
        <button type="button" class="dvp-ctx-item" data-dvp-ctx-toggle="wasapi">
          <span>WASAPI Raw Mode</span>
          <span class="dvp-ctx-check">${wasapiRaw ? "✓" : ""}</span>
        </button>
        <button type="button" class="dvp-ctx-item" data-dvp-ctx-toggle="apm-bypass">
          <span>Bit-Exact APM Bypass</span>
          <span class="dvp-ctx-check">${apmAllOff ? "✓" : ""}</span>
        </button>
        <div class="dvp-ctx-sep"></div>
        <button type="button" class="dvp-ctx-item" data-dvp-ctx-action="reapply"><span>Re-apply to Active Call</span></button>
        <button type="button" class="dvp-ctx-item" data-dvp-ctx-action="modal"><span>Open DSP Studio…</span></button>
      `;

      menu.style.left = `${Math.min(x, Math.max(12, window.innerWidth - 240))}px`;
      menu.style.top = `${Math.min(y, Math.max(12, window.innerHeight - 300))}px`;

      menu.addEventListener("click", async (e) => {
        const pBtn = e.target.closest("[data-dvp-ctx-preset]");
        if (pBtn) {
          closeContextMenu();
          await applyPreset(pBtn.getAttribute("data-dvp-ctx-preset"));
          return;
        }
        const tBtn = e.target.closest("[data-dvp-ctx-toggle]");
        if (tBtn) {
          const kind = tBtn.getAttribute("data-dvp-ctx-toggle");
          closeContextMenu();
          if (kind === "wasapi") {
            await updatePatch({ engine: { bypassSystemProcessing: !wasapiRaw } });
          } else if (kind === "apm-bypass") {
            const enable = apmAllOff; // toggle
            await updatePatch({
              engine: {
                echoCancellation: enable,
                builtInEchoCancellation: enable,
                echoCancellationPreEcho: enable,
                noiseSuppression: enable,
                automaticGainControl: enable,
              },
            });
          }
          return;
        }
        const aBtn = e.target.closest("[data-dvp-ctx-action]");
        if (aBtn) {
          const act = aBtn.getAttribute("data-dvp-ctx-action");
          closeContextMenu();
          if (act === "reapply") await reapplyNow();
          else if (act === "modal") openModal();
        }
      });

      document.body.appendChild(menu);
      const dismiss = (ev) => {
        if (!menu.contains(ev.target)) {
          closeContextMenu();
          document.removeEventListener("mousedown", dismiss, true);
        }
      };
      setTimeout(() => document.addEventListener("mousedown", dismiss, true), 0);
    }

    function restoreNativeSettingsView() {
      settingsTabActive = false;
      const tab = document.getElementById(TAB_ID);
      if (tab) tab.setAttribute("aria-selected", "false");
      const panel = document.getElementById(PANEL_ID);
      if (panel) panel.remove();
      for (const node of hiddenNativeNodes) {
        if (node && node.style) node.style.display = "";
      }
      hiddenNativeNodes = [];
    }

    function activateSettingsTab(sidebarTablist) {
      const tab = document.getElementById(TAB_ID);
      if (!tab) return;

      // Deactivate sibling tabs visually
      sidebarTablist.querySelectorAll('[role="tab"]').forEach((el) => {
        if (el !== tab) el.setAttribute("aria-selected", "false");
      });
      tab.setAttribute("aria-selected", "true");
      settingsTabActive = true;

      // Locate Discord's settings content container
      const settingsRoot = sidebarTablist.closest('[role="dialog"], [class*="standardSidebarView"], main') || document.body;
      const contentHost =
        settingsRoot.querySelector('[class*="contentColumn"]') ||
        settingsRoot.querySelector('[class*="contentRegionScroller"] > div') ||
        settingsRoot.querySelector('[class*="contentRegion"]');

      if (!contentHost) {
        openModal();
        return;
      }

      // Hide existing native content children without destroying React's DOM nodes
      hiddenNativeNodes = [];
      for (const child of Array.from(contentHost.children)) {
        if (child.id !== PANEL_ID) {
          hiddenNativeNodes.push(child);
          child.style.display = "none";
        }
      }

      let panel = document.getElementById(PANEL_ID);
      if (!panel) {
        panel = document.createElement("div");
        panel.id = PANEL_ID;
        wireInteractiveContainer(panel);
        contentHost.appendChild(panel);
      }
      panel.innerHTML = buildSettingsPanelHtml(false);
    }

    function injectSettingsSidebarTab() {
      if (typeof document === "undefined") return;
      const tablists = document.querySelectorAll('[role="tablist"]');
      for (const list of tablists) {
        const tabs = Array.from(list.querySelectorAll('[role="tab"]'));
        const voiceTab = tabs.find((t) => /voice\s*&\s*video/i.test(t.textContent || ""));
        if (!voiceTab) continue;

        let ourTab = document.getElementById(TAB_ID);
        if (!ourTab) {
          ourTab = document.createElement("div");
          ourTab.id = TAB_ID;
          ourTab.setAttribute("role", "tab");
          ourTab.setAttribute("tabindex", "0");
          ourTab.setAttribute("aria-selected", "false");
          ourTab.innerHTML = `<span>Voice Proxy DSP</span><span class="dvp-dot ${getDotClass()}"></span>`;

          ourTab.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            activateSettingsTab(list);
          });

          // Restore Discord's native view when clicking any other Settings tab
          list.addEventListener(
            "click",
            (e) => {
              const clickedTab = e.target.closest('[role="tab"]');
              if (clickedTab && clickedTab.id !== TAB_ID && settingsTabActive) {
                restoreNativeSettingsView();
              }
            },
            true
          );

          voiceTab.insertAdjacentElement("afterend", ourTab);
        }
      }
    }

    function injectVoiceAndVideoBanner() {
      if (typeof document === "undefined" || settingsTabActive) return;
      const headings = document.querySelectorAll("h1, h2, [class*='title']");
      for (const h of headings) {
        if (!/^voice\s*&\s*video$/i.test((h.textContent || "").trim())) continue;
        const host = h.parentElement;
        if (!host || host.querySelector(`#${BANNER_ID}`)) continue;

        const banner = document.createElement("div");
        banner.id = BANNER_ID;
        banner.className = "dvp-root";
        wireInteractiveContainer(banner);
        h.insertAdjacentElement("afterend", banner);
        renderBannerContent(banner);
      }
    }

    function renderBannerContent(banner) {
      if (!banner) return;
      const preset = getActivePresetMeta();
      const risks = getRisks();
      const bitrateK = state.config ? Math.round((state.config.connection?.audioEncoder?.rate || 510000) / 1000) : 0;
      const ch = state.config?.connection?.audioEncoder?.channels || 2;
      const integ = state.status?.integrity;
      const integSummary = integ
        ? ` • Freq ${integ.frequencyGraph.score}% • Dist ${integ.distortion.score}% • Spatial ${integ.spatial.score}%`
        : "";
      banner.innerHTML = `
        <div class="dvp-banner-top">
          <div>
            <div class="dvp-banner-title">
              <span class="dvp-dot ${getDotClass()}"></span>
              <span>Voice Proxy Active: ${escapeHtml(preset.label)} (${bitrateK} kbps • ${ch}ch${integSummary})</span>
            </div>
            <div class="dvp-banner-sub">
              ${risks.length === 0 ? "0 non-raw DSP risks — bit-exact pass-through active." : `${risks.length} non-raw DSP risk(s): ${escapeHtml(risks.slice(0, 3).join(", "))}`}
            </div>
          </div>
          <button type="button" class="dvp-btn primary sm" data-dvp-action="open-tab">Open Full Voice Proxy DSP →</button>
        </div>
        <div class="dvp-pill-row">
          ${PRESET_META.map(
            (p) => `<button type="button" class="dvp-btn sm ${state.config?.preset === p.id ? "active" : ""}" data-dvp-preset="${p.id}">${escapeHtml(p.label)}</button>`
          ).join("")}
        </div>
      `;
    }

    function injectUserAreaPill() {
      if (typeof document === "undefined" || document.getElementById(PILL_ID)) return;
      const settingsBtn =
        document.querySelector('button[aria-label="User Settings"]') ||
        document.querySelector('button[aria-label="Mute"]');
      if (!settingsBtn || !settingsBtn.parentElement) return;

      const pill = document.createElement("button");
      pill.id = PILL_ID;
      pill.type = "button";
      pill.title = "Voice Proxy DSP — Left-click: Studio Modal (Ctrl+Shift+V) • Right-click: Quick Presets";
      pill.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        openModal();
      });
      pill.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        openFloatingContextMenu(e.clientX, e.clientY);
      });
      settingsBtn.parentElement.insertBefore(pill, settingsBtn);
      renderPillContent(pill);
    }

    function renderPillContent(pill) {
      if (!pill) return;
      const preset = getActivePresetMeta();
      const risks = getRisks();
      const label = state.connected
        ? (risks.length > 0 ? `${preset.short} (${risks.length})` : preset.short)
        : "PROXY OFF";
      pill.innerHTML = `<span class="dvp-dot ${getDotClass()}"></span><span>${escapeHtml(label)}</span>`;
    }

    function injectNativeAudioContextMenus() {
      if (typeof document === "undefined") return;
      const menus = document.querySelectorAll('[role="menu"]');
      for (const menu of menus) {
        if (menu.id === CTX_ID || menu.getAttribute(MENU_INJECT_ATTR) === "1") continue;
        const text = menu.textContent || "";
        const isAudioMenu = /input\s+device|output\s+device|voice\s+settings|input\s+profile/i.test(text);
        if (!isAudioMenu) continue;

        menu.setAttribute(MENU_INJECT_ATTR, "1");
        const group = document.createElement("div");
        group.setAttribute("role", "group");
        group.className = "dvp-root";
        const activePreset = state.config?.preset;
        group.innerHTML = `
          <div class="dvp-ctx-sep"></div>
          <div class="dvp-ctx-header">Voice Proxy DSP</div>
          ${PRESET_META.map(
            (p) => `<button type="button" role="menuitem" class="dvp-ctx-item" data-dvp-preset="${p.id}">
              <span>${escapeHtml(p.label)}</span>
              <span class="dvp-ctx-check">${activePreset === p.id ? "✓" : ""}</span>
            </button>`
          ).join("")}
          <button type="button" role="menuitem" class="dvp-ctx-item" data-dvp-action="open-modal">
            <span>Open Voice Proxy Studio…</span>
          </button>
        `;
        group.addEventListener("click", async (e) => {
          const pBtn = e.target.closest("[data-dvp-preset]");
          if (pBtn) {
            await applyPreset(pBtn.getAttribute("data-dvp-preset"));
            return;
          }
          if (e.target.closest('[data-dvp-action="open-modal"]')) {
            openModal();
          }
        });
        menu.appendChild(group);
      }
    }

    function renderLiveElements() {
      if (typeof document === "undefined") return;
      const pill = document.getElementById(PILL_ID);
      if (pill) renderPillContent(pill);

      const tab = document.getElementById(TAB_ID);
      if (tab) {
        const dot = tab.querySelector(".dvp-dot");
        if (dot) dot.className = `dvp-dot ${getDotClass()}`;
      }

      const banner = document.getElementById(BANNER_ID);
      if (banner) renderBannerContent(banner);

      const panel = document.getElementById(PANEL_ID);
      if (panel && settingsTabActive) {
        panel.innerHTML = buildSettingsPanelHtml(false);
      }

      const modalCard = document.querySelector(`#${MODAL_ID} .dvp-modal-card`);
      if (modalCard) {
        modalCard.innerHTML = buildSettingsPanelHtml(true);
      }
    }

    function scanDom() {
      injectSettingsSidebarTab();
      injectVoiceAndVideoBanner();
      injectUserAreaPill();
      injectNativeAudioContextMenus();
    }

    function mount() {
      if (mounted || typeof document === "undefined") return;
      mounted = true;
      ensureStyles();
      scanDom();

      observer = new MutationObserver(() => scanDom());
      observer.observe(document.body || document.documentElement, {
        childList: true,
        subtree: true,
      });

      keydownHandler = (e) => {
        if (e.ctrlKey && e.shiftKey && (e.key === "V" || e.key === "v")) {
          e.preventDefault();
          if (document.getElementById(MODAL_ID)) closeModal();
          else openModal();
        } else if (e.key === "Escape") {
          closeContextMenu();
          closeModal();
        }
      };
      document.addEventListener("keydown", keydownHandler);

      refresh();
      pollTimer = setInterval(refresh, options.pollMs || 2500);
    }

    function unmount() {
      mounted = false;
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      if (keydownHandler && typeof document !== "undefined") {
        document.removeEventListener("keydown", keydownHandler);
        keydownHandler = null;
      }
      restoreNativeSettingsView();
      closeContextMenu();
      closeModal();
      for (const id of [TAB_ID, BANNER_ID, PILL_ID, STYLE_ID]) {
        const el = typeof document !== "undefined" && document.getElementById(id);
        if (el) el.remove();
      }
    }

    return {
      mount,
      unmount,
      refresh,
      openModal,
      closeModal,
      openFloatingContextMenu,
      closeContextMenu,
      applyPreset,
      updatePatch,
      resetConfig,
      reapplyNow,
      scanDom,
      getState: () => ({ ...state }),
      transport,
    };
  }

  return {
    createNativeController,
    createTransport,
    PRESET_META,
    NATIVE_CSS,
    mount(options) {
      if (!this._instance) this._instance = createNativeController(options);
      this._instance.mount();
      return this._instance;
    },
    unmount() {
      if (this._instance) {
        this._instance.unmount();
        this._instance = null;
      }
    },
    openModal() {
      if (this._instance) this._instance.openModal();
    },
  };
});
