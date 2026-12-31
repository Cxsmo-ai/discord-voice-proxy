# VoiceProxyNative (Vencord / Equicord UserPlugin)

Self-contained Vencord plugin (`index.tsx` + `native.ts`) — automatically hooks `discord_voice`, starts the local server (`http://127.0.0.1:47621`), injects native Discord menus, and provides 1-click reversible native APM patching (true stereo + flat 40 Hz sub-bass).

## Install
- **Prebuilt Vencord (no rebuild):** Run `.\scripts\install-vencord.ps1` from the repo root.
- **Vencord / Equicord source:** Copy this folder to `src/userplugins/voiceProxyNative`, run `pnpm build`, restart Discord, and enable **VoiceProxyNative** in **User Settings → Vencord → Plugins**.
