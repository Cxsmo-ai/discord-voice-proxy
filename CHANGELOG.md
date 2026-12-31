# Changelog

## v1.0.0 (2026-12-31)

### Added
- **Self-Contained Vencord / Equicord Addon (`vencord-plugin/voiceProxyNative/index.tsx` + `native.ts`):**
  - Automatically hooks `discord_voice` in-process (zero JS `Proxy`, Electron `contextBridge`-safe) and auto-starts the local server (`http://127.0.0.1:47621`) when Discord opens.
  - Native Discord menus: **User Settings → Voice Proxy DSP** tab, **Voice & Video** inline banner, bottom-left **`CELT 510k`** status pill, **`Ctrl+Shift+V`** studio modal, and **Mute / Deafen**, **Voice Channel**, and **Settings gear** right-click menus.
  - One-click **Apply Native Raw APM Patch** & **Restore Stock `discord_voice.node`** directly from the right-click menu.
- **Native Raw APM Patch (`scripts/patch-native-raw.js`):**
  - Signature-verified, fail-closed, 100% reversible patch (`discord_voice.node.original` backup) enabling `pipeline.multi_channel_capture = 1` and `high_pass_filter.enabled = 0`.
  - Live end-to-end verified through Discord Canary → Discord SFU (DAVE E2EE) → Receiver: **`105.1–111.1 dB` stereo L/R separation**, **`0.0007% THD` (`-103 dB`)**, **`+68.3 dB` sub-bass restored at 40 Hz**, and **`-0.24 dB` at 18.5 kHz**.
- **Flagship `Ultimate CELT Raw` Preset:** WASAPI Raw + 20 ms output buffer, bit-exact APM bypass, Krisp off, 100% Fullband Stereo CELT (`510 kbps`, `callMin/call/callMax = 510000`, DSCP `qos: true`, `minimumOutputDelay: 0`), unity `100%` input gain, anti-clipping caps, and neutral L/R spatial pan.
- **Built-In Discord Mic Test Hook (`setLoopback`):** Syncs all engine/WASAPI/APM/stereo overrides before Discord's built-in "Let's Check" Mic Test starts and shows a live `● MIC TEST LIVE` badge.
- **1-Click Prebuilt Vencord Installer (`scripts/install-vencord.ps1` / `scripts/uninstall-vencord.ps1`)** & **26-Test Automated Suite**.
