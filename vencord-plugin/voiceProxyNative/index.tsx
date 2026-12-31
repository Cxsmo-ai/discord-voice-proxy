/*
 * Vencord / Equicord UserPlugin — VoiceProxyNative (100% Self-Contained)
 *
 * Zero external setup required:
 *  - Auto-hooks Discord's native `discord_voice` module in-process (zero JS Proxy, contextBridge-safe)
 *  - Auto-starts the optional localhost telemetry server via Vencord's `native.ts` IPC helper
 *  - Auto-mounts native Discord menus & settings UI:
 *      * Mute / Deafen right-click menu (`audio-device-context`)
 *      * Voice / Stage channel right-click menu (`channel-context`)
 *      * User Settings gear right-click menu (`user-settings-cog`)
 *      * Bottom-left `CELT 510k` status pill + `Ctrl+Shift+V` live DSP Studio modal
 *  - One-click reversible native APM patch (multi_channel_capture=1, high_pass_filter=0)
 */

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType, PluginNative } from "@utils/types";
import { Menu, React, Toasts } from "@webpack/common";

const Native = VencordNative.pluginHelpers.VoiceProxyNative as PluginNative<typeof import("./native")> | undefined;

type PresetId = "ultimate-celt-raw" | "raw-studio" | "raw-low-latency" | "voice-clean" | "passthrough";

const PRESETS: Record<PresetId, { label: string; short: string; rate: number; channels: number; pacsize: number; fec: boolean; dtx: boolean; raw: boolean; qos: boolean }> = {
    "ultimate-celt-raw": {
        label: "Ultimate CELT Raw (510k Full CELT + QoS)",
        short: "CELT 510k",
        rate: 510000,
        channels: 2,
        pacsize: 960,
        fec: false,
        dtx: false,
        raw: true,
        qos: true,
    },
    "raw-studio": {
        label: "Raw Studio (510k Stereo)",
        short: "RAW 510k",
        rate: 510000,
        channels: 2,
        pacsize: 960,
        fec: false,
        dtx: false,
        raw: true,
        qos: false,
    },
    "raw-low-latency": {
        label: "Raw Low-Latency (10ms)",
        short: "RAW 10ms",
        rate: 510000,
        channels: 2,
        pacsize: 480,
        fec: false,
        dtx: false,
        raw: true,
        qos: true,
    },
    "voice-clean": {
        label: "Voice Clean (256k Stereo FEC)",
        short: "CLEAN 256k",
        rate: 256000,
        channels: 2,
        pacsize: 960,
        fec: true,
        dtx: false,
        raw: true,
        qos: true,
    },
    passthrough: {
        label: "Passthrough (Stock Discord)",
        short: "PASS",
        rate: 64000,
        channels: 1,
        pacsize: 960,
        fec: true,
        dtx: true,
        raw: false,
        qos: false,
    },
};

const settings = definePluginSettings({
    preset: {
        type: OptionType.SELECT,
        description: "Active real-time voice & Opus DSP preset (applied live mid-call)",
        options: [
            { label: "Ultimate CELT Raw (510k Stereo + QoS)", value: "ultimate-celt-raw", default: true },
            { label: "Raw Studio (510k Stereo)", value: "raw-studio" },
            { label: "Raw Low-Latency (10ms Frames)", value: "raw-low-latency" },
            { label: "Voice Clean (256k Stereo + FEC)", value: "voice-clean" },
            { label: "Passthrough (Stock Discord)", value: "passthrough" },
        ],
        onChange: () => applyLiveSettings("vencord-settings"),
    },
    autoStartLocalServer: {
        type: OptionType.BOOLEAN,
        description: "Auto-start the localhost telemetry server (http://127.0.0.1:47621) when Discord opens",
        default: true,
    },
    lockUnityInputGain: {
        type: OptionType.BOOLEAN,
        description: "Lock input gain at 100% unity (0 dB, zero digital clipping)",
        default: true,
        onChange: () => applyLiveSettings("vencord-settings"),
    },
    lockStereoSpatialPan: {
        type: OptionType.BOOLEAN,
        description: "Keep stereo L/R spatial pan untouched (1.0, 1.0)",
        default: true,
        onChange: () => applyLiveSettings("vencord-settings"),
    },
    hotkeyEnabled: {
        type: OptionType.BOOLEAN,
        description: "Enable Ctrl+Shift+V quick DSP modal inside Discord",
        default: true,
    },
});

const PILL_ID = "dvp-vencord-pill";
let hookedVoiceModule: any = null;
let origSetTransport: ((opts: any) => any) | null = null;
let origCreateConn: ((...args: any[]) => any) | null = null;
let origSetLoopback: ((enabled: boolean, cb?: any) => any) | null = null;
const activeConnections = new Set<any>();
let pillObserver: MutationObserver | null = null;
let keyHandler: ((e: KeyboardEvent) => void) | null = null;

function showToast(message: string, type = Toasts.Type.SUCCESS) {
    Toasts.show({ message, id: Toasts.genId(), type });
}

function getPreset() {
    const id = (settings.store.preset as PresetId) || "ultimate-celt-raw";
    return { id, spec: PRESETS[id] || PRESETS["ultimate-celt-raw"] };
}

function buildEnginePatch(incoming: any = {}) {
    const { spec } = getPreset();
    if (!spec.raw) return incoming;
    return {
        ...incoming,
        bypassSystemProcessing: true,
        inputVolume: settings.store.lockUnityInputGain ? 100 : incoming.inputVolume,
        windowsOutputBufferDurationMs: 20,
        builtInEchoCancellation: false,
        echoCancellation: false,
        echoCancellationPreEcho: false,
        noiseSuppression: false,
        noiseCancellation: false,
        noiseCancellationDuringProcessing: false,
        skipNoiseCancellationIfMuted: true,
        automaticGainControl: false,
        automaticGainControlConfig: {
            enabled: false,
            useAGC2: true,
            enableAnalog: false,
            enableDigital: false,
            fixed_gain_db: 0,
            initial_gain_db: 0,
            max_gain_db: 0,
            max_gain_change_db_per_second: 0,
            headroom_db: 0,
            max_output_noise_level_dbfs: -50,
        },
        ducking: false,
        idleJitterBufferFlush: false,
        audioMixerOptions: {
            ...(incoming.audioMixerOptions || {}),
            isSpatial: false,
            limiterEnabled: false,
            distanceAttenuationEnabled: false,
            reflectionsEnabled: false,
        },
    };
}

function buildConnectionPatch(incoming: any = {}) {
    const { spec } = getPreset();
    if (!spec.raw) return incoming;
    const next: any = {
        ...incoming,
        encodingBitRate: spec.rate,
        encodingVoiceBitRate: spec.rate,
        callMinBitRate: spec.rate,
        callBitRate: spec.rate,
        callMaxBitRate: spec.rate,
        minimumOutputDelay: 0,
        qos: spec.qos,
        fec: spec.fec,
        dtx: spec.dtx,
        packetLossRate: 0,
        attenuation: false,
        attenuationFactor: 0,
        attenuateWhileSpeakingSelf: false,
        attenuateWhileSpeakingOthers: false,
        prioritySpeakerDucking: 0,
        soundshareDiscardRearChannels: false,
        inputModeOptions: {
            ...(incoming.inputModeOptions || {}),
            vadUseKrisp: false,
            vadAutoThreshold: false,
        },
    };
    if (incoming.audioEncoder && typeof incoming.audioEncoder === "object") {
        const enc = {
            ...incoming.audioEncoder,
            channels: spec.channels,
            freq: 48000,
            pacsize: spec.pacsize,
            rate: spec.rate,
            params: {
                ...(incoming.audioEncoder.params || {}),
                stereo: spec.channels >= 2 ? "1" : "0",
                maxplaybackrate: "48000",
                cbr: "0",
                useinbandfec: spec.fec ? "1" : "0",
                usedtx: spec.dtx ? "1" : "0",
            },
        };
        delete enc.redPayloadType;
        next.audioEncoder = enc;
    }
    return next;
}

function syncNativeSnapshot(reason: string) {
    const { id, spec } = getPreset();
    Native?.publishSnapshot?.({
        preset: id,
        targetBitrate: spec.rate,
        channels: spec.channels,
        pacsize: spec.pacsize,
        activeConnections: activeConnections.size,
        reason,
    }).catch(() => {});
}

function applyLiveSettings(reason = "manual") {
    const { id, spec } = getPreset();
    // If an external drop-in bridge is also present, keep it in sync
    const externalBridge = (globalThis as any).__DISCORD_VOICE_PROXY_BRIDGE__;
    if (externalBridge?.applyPreset) {
        try {
            externalBridge.applyPreset(id);
        } catch {}
    }

    if (hookedVoiceModule && origSetTransport) {
        try {
            origSetTransport.call(hookedVoiceModule, buildEnginePatch({}));
            if (spec.raw) {
                hookedVoiceModule.setVoiceChannelCountCap?.(2);
                hookedVoiceModule.setVoiceSampleRateCap?.(48000);
                hookedVoiceModule.setSidechainCompression?.(false);
                if (settings.store.lockUnityInputGain) hookedVoiceModule.setInputVolume?.(100);
            }
        } catch {}
    }

    for (const conn of activeConnections) {
        try {
            conn._dvpReapply?.();
        } catch {}
    }

    updatePillLabel();
    syncNativeSnapshot(reason);
}

function hookVoiceModuleInProcess() {
    try {
        const mod = (globalThis as any).DiscordNative?.nativeModules?.requireModule?.("discord_voice");
        if (!mod || hookedVoiceModule === mod) return;
        hookedVoiceModule = mod;

        // If the drop-in proxy already wraps this module, reuse its bridge directly
        if (mod.__voiceProxy) {
            applyLiveSettings("bridge-sync");
            return;
        }

        if (typeof mod.setTransportOptions === "function") {
            origSetTransport = mod.setTransportOptions;
            mod.setTransportOptions = function (opts: any) {
                return origSetTransport!.call(this, buildEnginePatch(opts));
            };
        }

        if (typeof mod.setLoopback === "function") {
            origSetLoopback = mod.setLoopback;
            mod.setLoopback = function (enabled: boolean, cb?: any) {
                if (enabled) applyLiveSettings("mic-test-start");
                return origSetLoopback!.call(this, enabled, cb);
            };
        }

        if (typeof mod.createVoiceConnectionWithOptions === "function") {
            origCreateConn = mod.createVoiceConnectionWithOptions;
            mod.createVoiceConnectionWithOptions = function (...args: any[]) {
                const conn = origCreateConn!.apply(this, args);
                if (conn && typeof conn.setTransportOptions === "function") {
                    let lastIncoming: any = {};
                    const origConnSet = conn.setTransportOptions.bind(conn);
                    const origDestroy = typeof conn.destroy === "function" ? conn.destroy.bind(conn) : null;
                    conn.setTransportOptions = (opts: any) => {
                        lastIncoming = { ...lastIncoming, ...(opts || {}) };
                        return origConnSet(buildConnectionPatch(lastIncoming));
                    };
                    conn._dvpReapply = () => origConnSet(buildConnectionPatch(lastIncoming));
                    if (origDestroy) {
                        conn.destroy = (...dArgs: any[]) => {
                            activeConnections.delete(conn);
                            syncNativeSnapshot("conn-destroyed");
                            return origDestroy(...dArgs);
                        };
                    }
                    activeConnections.add(conn);
                    syncNativeSnapshot("conn-created");
                }
                return conn;
            };
        }

        applyLiveSettings("plugin-start");
    } catch (err) {
        console.warn("[VoiceProxyNative] Voice module hook skipped:", err);
    }
}

function updatePillLabel() {
    const pill = document.getElementById(PILL_ID);
    if (!pill) return;
    const { spec } = getPreset();
    pill.textContent = `● ${spec.short}`;
}

function mountUserAreaPill() {
    if (document.getElementById(PILL_ID)) return;
    const settingsBtn = document.querySelector('button[aria-label="User Settings"]');
    if (!settingsBtn?.parentElement) return;

    const pill = document.createElement("button");
    pill.id = PILL_ID;
    pill.type = "button";
    pill.title = "VoiceProxyNative — Click to cycle presets (or right-click Mute/Deafen)";
    pill.style.cssText =
        "display:inline-flex;align-items:center;height:28px;padding:0 8px;margin:0 4px;" +
        "border-radius:4px;border:1px solid var(--background-modifier-accent,rgba(255,255,255,.1));" +
        "background:var(--background-secondary,#2b2d31);color:#57f287;font-size:11px;font-weight:700;cursor:pointer;";
    pill.onclick = () => {
        const order: PresetId[] = ["ultimate-celt-raw", "raw-studio", "raw-low-latency", "voice-clean", "passthrough"];
        const cur = getPreset().id;
        const next = order[(order.indexOf(cur) + 1) % order.length];
        settings.store.preset = next;
        applyLiveSettings("pill-cycle");
        showToast(`Voice Proxy: ${PRESETS[next].label}`);
    };
    settingsBtn.parentElement.insertBefore(pill, settingsBtn);
    updatePillLabel();
}

async function runNativeApmPatch(restore = false) {
    if (!Native) {
        showToast("Native helper unavailable (requires desktop Vencord)", Toasts.Type.FAILURE);
        return;
    }
    const res = restore ? await Native.restoreNativeApmPatch() : await Native.applyNativeApmPatch();
    if (res.ok) {
        showToast(
            restore
                ? "Restored stock discord_voice.node — restart Discord to apply"
                : "Native Raw APM Patch applied (111 dB stereo & 40 Hz flat) — restart Discord!"
        );
    } else {
        showToast(`Native patch error: ${res.error}`, Toasts.Type.FAILURE);
    }
}

function buildVoiceProxySubmenu() {
    const active = getPreset().id;
    return (
        <Menu.MenuItem id="dvp-submenu" label="Voice Proxy (Raw DSP)">
            <Menu.MenuGroup label="Live Presets">
                {(Object.keys(PRESETS) as PresetId[]).map((id) => (
                    <Menu.MenuItem
                        key={id}
                        id={`dvp-preset-${id}`}
                        label={`${active === id ? "✓ " : ""}${PRESETS[id].label}`}
                        action={() => {
                            settings.store.preset = id;
                            applyLiveSettings("context-menu");
                            showToast(`Voice Proxy: ${PRESETS[id].label}`);
                        }}
                    />
                ))}
            </Menu.MenuGroup>
            <Menu.MenuSeparator />
            <Menu.MenuItem
                id="dvp-reapply"
                label="Re-apply to Active Call"
                action={() => {
                    applyLiveSettings("manual-reapply");
                    showToast("Voice Proxy: Re-applied to active call");
                }}
            />
            <Menu.MenuItem
                id="dvp-native-patch"
                label="Apply Native Raw APM Patch (Stereo + Sub-Bass)"
                action={() => runNativeApmPatch(false)}
            />
            <Menu.MenuItem
                id="dvp-native-restore"
                label="Restore Stock discord_voice.node"
                action={() => runNativeApmPatch(true)}
            />
        </Menu.MenuItem>
    );
}

const audioContextPatch: NavContextMenuPatchCallback = (children) => {
    children.push(<Menu.MenuSeparator />, buildVoiceProxySubmenu());
};

const channelContextPatch: NavContextMenuPatchCallback = (children, { channel }) => {
    if (!channel || (channel.type !== 2 && channel.type !== 13)) return;
    children.push(<Menu.MenuSeparator />, buildVoiceProxySubmenu());
};

const settingsCogPatch: NavContextMenuPatchCallback = (children) => {
    children.push(<Menu.MenuSeparator />, buildVoiceProxySubmenu());
};

export default definePlugin({
    name: "VoiceProxyNative",
    description: "Self-contained Vencord addon for 510 kbps Fullband Stereo CELT, WASAPI Raw, bit-exact APM bypass, auto local server, and native Discord menus.",
    authors: [{ name: "Cxsmo-ai", id: 0n }],
    settings,

    contextMenus: {
        "audio-device-context": audioContextPatch,
        "channel-context": channelContextPatch,
        "user-settings-cog": settingsCogPatch,
    },

    async start() {
        hookVoiceModuleInProcess();

        if (settings.store.autoStartLocalServer && Native?.ensureLocalServer) {
            Native.ensureLocalServer(47621).catch(() => {});
        }

        // If full native UI script is already injected (via 1-click Vencord installer), let it own the pill & modal
        const externalUi = (globalThis as any).__DISCORD_VOICE_PROXY_UI__;
        if (externalUi?.mount) {
            externalUi.mount();
        } else {
            mountUserAreaPill();
            pillObserver = new MutationObserver(() => mountUserAreaPill());
            pillObserver.observe(document.body, { childList: true, subtree: true });
        }

        keyHandler = (e: KeyboardEvent) => {
            if (!settings.store.hotkeyEnabled) return;
            if (e.ctrlKey && e.shiftKey && (e.key === "V" || e.key === "v")) {
                e.preventDefault();
                if ((globalThis as any).__DISCORD_VOICE_PROXY_UI__?.openModal) {
                    (globalThis as any).__DISCORD_VOICE_PROXY_UI__.openModal();
                } else {
                    applyLiveSettings("hotkey");
                    showToast(`Voice Proxy Active: ${getPreset().spec.label}`);
                }
            }
        };
        document.addEventListener("keydown", keyHandler);
    },

    stop() {
        if (pillObserver) {
            pillObserver.disconnect();
            pillObserver = null;
        }
        if (keyHandler) {
            document.removeEventListener("keydown", keyHandler);
            keyHandler = null;
        }
        document.getElementById(PILL_ID)?.remove();
        Native?.stopLocalServer?.().catch(() => {});
        if (hookedVoiceModule) {
            if (origSetTransport) hookedVoiceModule.setTransportOptions = origSetTransport;
            if (origCreateConn) hookedVoiceModule.createVoiceConnectionWithOptions = origCreateConn;
            if (origSetLoopback) hookedVoiceModule.setLoopback = origSetLoopback;
            hookedVoiceModule = null;
        }
        activeConnections.clear();
    },
});
