# VoiceProxyNative — Vencord / Equicord Addon

[![Total Downloads](https://img.shields.io/github/downloads/Cxsmo-ai/discord-voice-proxy/total?style=for-the-badge&logo=github&color=5865F2)](https://github.com/Cxsmo-ai/discord-voice-proxy/releases)
[![Latest Release Downloads](https://img.shields.io/github/downloads/Cxsmo-ai/discord-voice-proxy/latest/total?style=for-the-badge&color=23A55A)](https://github.com/Cxsmo-ai/discord-voice-proxy/releases/latest)
[![Latest Release](https://img.shields.io/github/v/release/Cxsmo-ai/discord-voice-proxy?style=for-the-badge&color=5865F2)](https://github.com/Cxsmo-ai/discord-voice-proxy/releases/latest)
[![CI](https://img.shields.io/github/actions/workflow/status/Cxsmo-ai/discord-voice-proxy/ci.yml?style=for-the-badge&label=CI)](https://github.com/Cxsmo-ai/discord-voice-proxy/actions)
[![License: MIT](https://img.shields.io/github/license/Cxsmo-ai/discord-voice-proxy?style=for-the-badge)](LICENSE)

**100% Vencord-native raw audio & DSP addon for Discord (Windows).**
Automatically starts everything inside Discord when Discord launches — **no manual server to run** — unlocking **510 kbps Fullband Stereo CELT**, **WASAPI Raw mode**, **bit-exact APM bypass**, **zero 80 Hz HPF / 16 kHz brickwall**, and **111 dB true stereo L/R separation** directly from Discord's own menus.

---

## Verified Live Audio Results (Discord Canary → Discord SFU → Receiver)

| Metric | Stock Discord | **With VoiceProxyNative (`Ultimate CELT Raw`)** |
| --- | --- | --- |
| **Frequency Graph (`40 Hz – 18.5 kHz`)** | `-70 dB @ 40 Hz` HPF · `-24 to -90 dB` brickwall above 16 kHz | **Flat to `18.5 kHz` (`-0.24 dB`) · `+68.3 dB` sub-bass restored** |
| **Stereo L/R Separation** | `0.0 dB` (mono downmix) | **`105.1 – 111.1 dB`** true stereo |
| **Distortion (`3 kHz` THD)** | AGC + limiter + ducking | **`0.0007% THD` (`-103 dB`)**, `0 dB` unity gain |
| **Opus Codec Mode** | 64 kbps Mono VOIP (SILK/Hybrid) | **`510 kbps` 100% Fullband Stereo CELT** (DAVE E2EE) |

---

## Install (Vencord Only — Pick One)

### Method 1 — 1-Click Install for Prebuilt Vencord (No Build Tools Needed)
1. Download **`discord-voice-proxy-v1.0.0-windows.zip`** from **[Releases](https://github.com/Cxsmo-ai/discord-voice-proxy/releases/latest)** and unzip it.
2. Close Discord, right-click inside the unzipped folder → **Open in Terminal**, and run:
   ```powershell
   .\scripts\install-vencord.ps1
   ```
3. Launch Discord. Everything (in-process DSP engine, local server, native menus, and stereo/sub-bass APM patch) starts automatically!

> **Uninstall anytime (100% reversible, byte-identical restore):**
> ```powershell
> .\scripts\uninstall-vencord.ps1
> ```

### Method 2 — Vencord / Equicord Source UserPlugin
1. Download **`voiceProxyNative-vencord-plugin-v1.0.0.zip`** from **[Releases](https://github.com/Cxsmo-ai/discord-voice-proxy/releases/latest)** (or copy [`vencord-plugin/voiceProxyNative`](vencord-plugin/voiceProxyNative)).
2. Place the `voiceProxyNative` folder into `Vencord/src/userplugins/voiceProxyNative`.
3. Run `pnpm build`, restart Discord, and enable **VoiceProxyNative** in **User Settings → Vencord → Plugins**.
4. *(Optional, for 111 dB stereo & flat 40 Hz sub-bass)* Right-click **Mute** → **Voice Proxy (Raw DSP)** → **Apply Native Raw APM Patch** and restart Discord.

---

## How to Open & Use the UI Inside Discord

Once Discord is running, you can control everything live mid-call from **5 native places**:

1. **Hotkey:** Press **`Ctrl + Shift + V`** anywhere in Discord to open/close the **Voice Proxy (Raw DSP)** studio modal.
2. **Bottom-Left Status Pill:** Click the green **`CELT 510k`** pill next to the **User Settings (⚙)** gear:
   - **Left-click** → opens the DSP Studio modal.
   - **Right-click** → quick preset switcher & raw toggles.
3. **Discord User Settings:** Open **User Settings (⚙)** → click **`Voice Proxy DSP`** right underneath **Voice & Video** (or click the status banner at the top of **Voice & Video**).
4. **Right-Click Menus:** Right-click **Mute / Deafen**, any **Voice Channel**, or the **Settings gear** → **Voice Proxy (Raw DSP)** to switch presets mid-call.
5. **Auto Local Dashboard:** Automatically running at **`http://127.0.0.1:47621`** whenever Discord is open.

---

## Built-In Presets

| Preset | Best For | What It Locks Live |
| --- | --- | --- |
| **`Ultimate CELT Raw`** *(Default)* | Maximum audiophile fidelity | WASAPI Raw + 20 ms buffer, bit-exact APM bypass, Krisp off, `510 kbps` Fullband Stereo CELT (`callMin/call/callMax = 510k`), DSCP `qos: true`, `0 ms` min output delay, `100%` unity input gain, anti-clipping, untouched L/R spatial pan. |
| **`Raw Studio`** | Clean 510k stereo pass-through | WASAPI Raw, APM bypass, `510 kbps` Stereo `OPUS_APPLICATION_AUDIO`, limiter & ducking off. |
| **`Raw Low-Latency`** | Minimum voice delay | Same raw pipeline with `10 ms` Opus frames (`pacsize: 480`). |
| **`Voice Clean`** | Lossy Wi-Fi / high packet loss | `256 kbps` Stereo `OPUS_APPLICATION_AUDIO` with in-band FEC enabled. |
| **`Passthrough`** | A/B comparison | Zero overrides — stock Discord audio + live non-raw risk auditing. |

---

## Built-In Mic Test & Diagnostics

- **Built-in Mic Test ("Let's Check"):** Automatically syncs WASAPI Raw, APM bypass, stereo channel cap (`2`), `48 kHz` rate cap, and unity gain before Discord's Mic Test begins, and shows a live **`● MIC TEST LIVE`** badge in the UI.
- **Automated Test Suite (26 Tests):** Run `npm test` to verify presets, clamping, `contextBridge` safety, native patcher round-trip, and real `libopus` acoustic measurements.
- **Release Download Tracking:** Powered automatically by GitHub Releases + daily metrics in [`.github/workflows/downloads-tracker.yml`](.github/workflows/downloads-tracker.yml) (`npm run stats`).

---

## License
[MIT](LICENSE)
