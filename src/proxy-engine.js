"use strict";

const { deepMerge, deepClone } = require("./config");
const { computeSignalIntegrity } = require("./integrity-verifier");

const MAX_EVENTS = 500;

/**
 * Inspects an effective engine or connection options object and flags every setting
 * observed in discord_voice.node that degrades raw audio or engages hidden DSP.
 */
function analyzeNonRawRisks(scope, options) {
  const risks = [];
  if (!options || typeof options !== "object") return risks;

  if (scope === "engine") {
    if (options.bypassSystemProcessing === false) {
      risks.push("WASAPI_APOS_ACTIVE: bypassSystemProcessing=false allows Windows OS APOs");
    }
    const apmActive =
      options.echoCancellation === true ||
      options.echoCancellationPreEcho === true ||
      options.builtInEchoCancellation === true ||
      options.noiseSuppression === true ||
      options.automaticGainControl === true ||
      options.automaticGainControlConfig?.enableAnalog === true ||
      options.automaticGainControlConfig?.enableDigital === true;

    if (apmActive) {
      risks.push("APM_ENGAGED_32KHZ: At least one WebRTC APM submodule is ON (exits 0x180467700 pass-through; 32 kHz internal rate)");
    }
    if (options.echoCancellation === true) {
      risks.push("AEC_FORCES_HPF_AND_MONO: echoCancellation=true forces high_pass_filter (+0x30=1) and mono downmix (0x180466300)");
    }
    if (options.noiseCancellation === true || options.noiseCancellationDuringProcessing === true) {
      risks.push("KRISP_NC_ACTIVE: Krisp neural noise cancellation strips non-speech audio");
    }
    if (options.audioMixerOptions?.limiterEnabled === true) {
      risks.push("OUTPUT_LIMITER_ACTIVE: FrameCombiner limiter compresses loud incoming audio");
    }
    if (options.audioMixerOptions?.isSpatial === true) {
      risks.push("SPATIAL_AUDIO_ACTIVE: Steam Audio binaural/HRTF processing enabled");
    }
    if (options.ducking === true) {
      risks.push("OS_DUCKING_ACTIVE: Windows communications ducking enabled");
    }
  }

  if (scope === "connection") {
    if (options.audioEncoder) {
      const ch = options.audioEncoder.channels;
      if (typeof ch === "number" && ch < 2) {
        risks.push("OPUS_VOIP_MONO_MODE: channels<2 sets stereo=0 -> OPUS_APPLICATION_VOIP (0x800) + SILK FIR");
      }
      if (typeof options.audioEncoder.rate === "number" && options.audioEncoder.rate < 128000) {
        risks.push(`LOW_OPUS_BITRATE: audioEncoder.rate=${options.audioEncoder.rate} bps`);
      }
      if (options.audioEncoder.redPayloadType != null) {
        risks.push("OPUS_RED_OVERHEAD: redPayloadType duplicates packet payload");
      }
    }
    if (options.fec === true) {
      risks.push("OPUS_INBAND_FEC: fec=true reserves bitrate for redundant low-bitrate copies");
    }
    if (options.dtx === true) {
      risks.push("OPUS_DTX_ACTIVE: dtx=true replaces quiet audio with silence/CNG");
    }
    if (options.attenuation === true || (typeof options.prioritySpeakerDucking === "number" && options.prioritySpeakerDucking > 0)) {
      risks.push("ATTENUATION_ACTIVE: Speaking attenuation / priority ducking enabled");
    }
    if (options.inputModeOptions?.vadUseKrisp === true) {
      risks.push("KRISP_VAD_ACTIVE: Krisp VAD gating enabled");
    }
  }

  return risks;
}

function buildEngineOptions(incoming, cfg) {
  const base = incoming && typeof incoming === "object" ? deepClone(incoming) : {};
  if (!cfg.enabled || !cfg.engine) return base;
  return deepMerge(base, cfg.engine);
}

function buildConnectionOptions(incoming, cfg) {
  const base = incoming && typeof incoming === "object" ? deepClone(incoming) : {};
  if (!cfg.enabled || !cfg.connection) return base;

  const connOverrides = deepClone(cfg.connection);
  const encOverride = connOverrides.audioEncoder;
  delete connOverrides.audioEncoder;

  const merged = deepMerge(base, connOverrides);

  if (encOverride && typeof encOverride === "object") {
    const stripRed = encOverride.stripRedPayloadType === true;
    const maxPlaybackRate = encOverride.maxPlaybackRate;
    const cbrFlag = encOverride.cbr;
    const cleanEncOverride = { ...encOverride };
    delete cleanEncOverride.stripRedPayloadType;
    delete cleanEncOverride.maxPlaybackRate;
    delete cleanEncOverride.cbr;

    if (merged.audioEncoder && typeof merged.audioEncoder === "object") {
      merged.audioEncoder = deepMerge(merged.audioEncoder, cleanEncOverride);
      if (stripRed) {
        delete merged.audioEncoder.redPayloadType;
      }
    } else if (base._forceAudioEncoder) {
      merged.audioEncoder = {
        type: 120,
        name: "opus",
        freq: 48000,
        pacsize: 960,
        channels: 2,
        rate: 510000,
        ...cleanEncOverride,
      };
    }

    // Explicitly populate SDP fmtp params for AudioEncoderOpus::SdpToConfig (0x180659c70)
    if (merged.audioEncoder && typeof merged.audioEncoder === "object") {
      const params = { ...(merged.audioEncoder.params || {}) };
      if (typeof merged.audioEncoder.channels === "number") {
        params.stereo = merged.audioEncoder.channels >= 2 ? "1" : "0";
      }
      if (typeof maxPlaybackRate === "number" && maxPlaybackRate > 0) {
        params.maxplaybackrate = String(Math.trunc(maxPlaybackRate));
      }
      if (typeof cbrFlag === "boolean") {
        params.cbr = cbrFlag ? "1" : "0";
      }
      if (typeof merged.fec === "boolean") {
        params.useinbandfec = merged.fec ? "1" : "0";
      }
      if (typeof merged.dtx === "boolean") {
        params.usedtx = merged.dtx ? "1" : "0";
      }
      merged.audioEncoder.params = params;
    }
  }

  return merged;
}

class VoiceProxyController {
  constructor(nativeAddon, configStore) {
    this.native = nativeAddon;
    this.configStore = configStore;
    this.events = [];
    this.eventSeq = 0;
    this.startedAt = new Date().toISOString();
    this.lastEngineIncoming = {};
    this.accumulatedEngineIncoming = {};
    this.lastEngineEffective = {};
    this.activeConnections = new Map();
    this.nextConnId = 1;
    this.failOpenCount = 0;
    this.lastInputVolume = 100;
    this.lastOutputVolume = 100;
    this.localPans = {};
    this.localVolumes = {};
    this.loopbackActive = false;
    this._lastLoopbackCallback = null;

    this.proxy = this._createAddonProxy();
    this.configStore.onChange((_cfg, source) => {
      this.reapplyAll(`config-${source || "update"}`);
    });
  }

  recordEvent(type, details) {
    try {
      if (!this.configStore.get().logCalls) return;
      const entry = {
        id: ++this.eventSeq,
        ts: new Date().toISOString(),
        type,
        ...details,
      };
      this.events.push(entry);
      if (this.events.length > MAX_EVENTS) {
        this.events.shift();
      }
    } catch (_) {
      // Never let telemetry crash Discord voice
    }
  }

  getStatus() {
    const cfg = this.configStore.get();
    const conns = [];
    for (const [id, info] of this.activeConnections.entries()) {
      conns.push({
        id,
        kind: info.kind,
        createdAt: info.createdAt,
        lastIncoming: info.lastIncoming,
        lastEffective: info.lastEffective,
        risks: analyzeNonRawRisks("connection", info.lastEffective),
      });
    }
    return {
      startedAt: this.startedAt,
      preset: cfg.preset,
      enabled: cfg.enabled,
      activeConnectionCount: this.activeConnections.size,
      connections: conns,
      lastEngineIncoming: this.lastEngineIncoming,
      lastEngineEffective: this.lastEngineEffective,
      engineRisks: analyzeNonRawRisks("engine", this.lastEngineEffective),
      inputVolume: this.lastInputVolume,
      outputVolume: this.lastOutputVolume,
      loopbackActive: this.loopbackActive,
      integrity: computeSignalIntegrity({
        config: cfg,
        engineEffective: this.lastEngineEffective,
        connections: conns,
        inputVolume: this.lastInputVolume,
        outputVolume: this.lastOutputVolume,
        localPans: this.localPans,
        localVolumes: this.localVolumes,
      }),
      totalEvents: this.eventSeq,
      failOpenCount: this.failOpenCount,
    };
  }

  getEvents(sinceId = 0) {
    return this.events.filter((e) => e.id > sinceId);
  }

  clearEvents() {
    this.events = [];
  }

  reapplyAll(reason = "manual") {
    const cfg = this.configStore.get();
    const results = { reason, engineApplied: false, connectionsApplied: 0, moduleApplied: [] };

    if (typeof this.native.setTransportOptions === "function") {
      try {
        const effective = buildEngineOptions(this.accumulatedEngineIncoming, cfg);
        this.lastEngineEffective = effective;
        const risks = analyzeNonRawRisks("engine", effective);
        this.native.setTransportOptions(effective);
        results.engineApplied = true;
        this.recordEvent("engine.setTransportOptions", {
          reason,
          incoming: this.accumulatedEngineIncoming,
          effective,
          risks,
        });
      } catch (err) {
        this.recordEvent("engine.setTransportOptions.error", { reason, error: String(err) });
      }
    }

    if (cfg.enabled && cfg.module) {
      if (typeof cfg.module.voiceChannelCountCap === "number" && typeof this.native.setVoiceChannelCountCap === "function") {
        try {
          this.native.setVoiceChannelCountCap(cfg.module.voiceChannelCountCap);
          results.moduleApplied.push(`setVoiceChannelCountCap(${cfg.module.voiceChannelCountCap})`);
        } catch (_) {}
      }
      if (typeof cfg.module.voiceSampleRateCap === "number" && typeof this.native.setVoiceSampleRateCap === "function") {
        try {
          this.native.setVoiceSampleRateCap(cfg.module.voiceSampleRateCap);
          results.moduleApplied.push(`setVoiceSampleRateCap(${cfg.module.voiceSampleRateCap})`);
        } catch (_) {}
      }
      if (typeof cfg.module.sidechainCompression === "boolean" && typeof this.native.setSidechainCompression === "function") {
        try {
          this.native.setSidechainCompression(cfg.module.sidechainCompression);
          results.moduleApplied.push(`setSidechainCompression(${cfg.module.sidechainCompression})`);
        } catch (_) {}
      }
      if (cfg.module.lockInputUnityGain === true && typeof this.native.setInputVolume === "function") {
        try {
          this.lastInputVolume = 100;
          this.native.setInputVolume(100);
          results.moduleApplied.push("setInputVolume(100)");
        } catch (_) {}
      }
      if (cfg.module.lockOutputUnityGain === true && typeof this.native.setOutputVolume === "function") {
        try {
          this.lastOutputVolume = 100;
          this.native.setOutputVolume(100);
          results.moduleApplied.push("setOutputVolume(100)");
        } catch (_) {}
      } else if (cfg.module.preventOutputClipping === true && this.lastOutputVolume > 100 && typeof this.native.setOutputVolume === "function") {
        try {
          this.lastOutputVolume = 100;
          this.native.setOutputVolume(100);
          results.moduleApplied.push("setOutputVolume(100-clamped)");
        } catch (_) {}
      }
    }

    for (const [id, info] of this.activeConnections.entries()) {
      if (typeof info.raw.setTransportOptions === "function") {
        try {
          const effective = buildConnectionOptions(info.accumulatedIncoming, cfg);
          info.lastEffective = effective;
          const risks = analyzeNonRawRisks("connection", effective);
          info.raw.setTransportOptions(effective);
          results.connectionsApplied++;
          this.recordEvent("connection.setTransportOptions", {
            connId: id,
            reason,
            incoming: info.accumulatedIncoming,
            effective,
            risks,
          });
        } catch (err) {
          this.recordEvent("connection.setTransportOptions.error", { connId: id, reason, error: String(err) });
        }
      }
    }

    return results;
  }

  _wrapConnection(rawInstance, kind = "VoiceConnection") {
    const connId = this.nextConnId++;
    const info = {
      raw: rawInstance,
      kind,
      lastIncoming: {},
      accumulatedIncoming: {},
      lastEffective: {},
      createdAt: new Date().toISOString(),
    };
    this.activeConnections.set(connId, info);
    this.recordEvent("connection.created", { connId, kind });

    const self = this;

    // Build a plain JS wrapper object (Electron contextBridge-safe: NO JS Proxy!)
    const wrapped = {};
    const seen = new Set();
    let cur = rawInstance;
    while (cur && cur !== Object.prototype) {
      for (const key of Object.getOwnPropertyNames(cur)) {
        if (key === "constructor" || seen.has(key)) continue;
        seen.add(key);
        const val = rawInstance[key];
        if (typeof val === "function") {
          wrapped[key] = val.bind(rawInstance);
        } else {
          Object.defineProperty(wrapped, key, {
            enumerable: true,
            configurable: true,
            get() { return rawInstance[key]; },
            set(v) { rawInstance[key] = v; },
          });
        }
      }
      cur = Object.getPrototypeOf(cur);
    }

    wrapped.setTransportOptions = function (opts) {
      let effective = opts;
      try {
        const cfg = self.configStore.get();
        const incomingCopy = opts && typeof opts === "object" ? deepClone(opts) : {};
        info.lastIncoming = incomingCopy;
        info.accumulatedIncoming = deepMerge(info.accumulatedIncoming, incomingCopy);
        const baseForCall =
          incomingCopy.audioEncoder || !info.accumulatedIncoming.audioEncoder
            ? incomingCopy
            : { ...incomingCopy, audioEncoder: deepClone(info.accumulatedIncoming.audioEncoder) };
        effective = buildConnectionOptions(baseForCall, cfg);
        info.lastEffective = effective;
        const risks = analyzeNonRawRisks("connection", effective);
        self.recordEvent("connection.setTransportOptions", {
          connId,
          reason: "discord-call",
          incoming: incomingCopy,
          effective,
          risks,
        });
      } catch (err) {
        self.failOpenCount++;
        self.recordEvent("connection.failOpen", { connId, error: String(err) });
        effective = opts;
      }
      return rawInstance.setTransportOptions(effective);
    };

    if (typeof rawInstance.setLocalPan === "function") {
      wrapped.setLocalPan = function (userId, left, right) {
        let effLeft = left;
        let effRight = right;
        try {
          const cfg = self.configStore.get();
          if (cfg.enabled && cfg.module?.lockStereoSpatialIntegrity === true) {
            effLeft = 1.0;
            effRight = 1.0;
          }
          self.localPans[String(userId)] = { left: effLeft, right: effRight };
          self.recordEvent("connection.setLocalPan", { connId, userId, incoming: { left, right }, effective: { left: effLeft, right: effRight } });
        } catch (_) {
          self.failOpenCount++;
        }
        return rawInstance.setLocalPan(userId, effLeft, effRight);
      };
    }

    if (typeof rawInstance.setLocalVolume === "function") {
      wrapped.setLocalVolume = function (userId, volume) {
        let effVol = volume;
        try {
          const cfg = self.configStore.get();
          if (cfg.enabled && cfg.module?.preventOutputClipping === true && typeof volume === "number" && volume > 100) {
            effVol = 100;
          }
          self.localVolumes[String(userId)] = effVol;
          self.recordEvent("connection.setLocalVolume", { connId, userId, incoming: volume, effective: effVol });
        } catch (_) {
          self.failOpenCount++;
        }
        return rawInstance.setLocalVolume(userId, effVol);
      };
    }

    if (typeof rawInstance.destroy === "function") {
      wrapped.destroy = function (...args) {
        self.activeConnections.delete(connId);
        self.recordEvent("connection.destroyed", { connId });
        return rawInstance.destroy(...args);
      };
    }

    return wrapped;
  }

  _createAddonProxy() {
    const self = this;
    const native = this.native;

    // Prefer wrapping directly in-place on the real native N-API exports object (zero JS Proxy,
    // 100% Electron contextBridge clone-safe, preserves all dynamic/lazy properties).
    // Fall back to a plain JS object only if the native exports object is frozen/sealed.
    const canMutateInPlace =
      native &&
      typeof native === "object" &&
      Object.isExtensible(native) &&
      ["setTransportOptions", "VoiceConnection", "VoiceReplayConnection", "setLoopback"].every((k) => {
        const d = Object.getOwnPropertyDescriptor(native, k);
        return !d || d.writable || d.configurable;
      });

    const orig = {
      setTransportOptions: typeof native.setTransportOptions === "function" ? native.setTransportOptions.bind(native) : null,
      VoiceConnection: typeof native.VoiceConnection === "function" ? native.VoiceConnection : null,
      VoiceReplayConnection: typeof native.VoiceReplayConnection === "function" ? native.VoiceReplayConnection : null,
      createVoiceConnectionWithOptions:
        typeof native.createVoiceConnectionWithOptions === "function"
          ? native.createVoiceConnectionWithOptions.bind(native)
          : null,
      setVoiceChannelCountCap:
        typeof native.setVoiceChannelCountCap === "function" ? native.setVoiceChannelCountCap.bind(native) : null,
      setVoiceSampleRateCap:
        typeof native.setVoiceSampleRateCap === "function" ? native.setVoiceSampleRateCap.bind(native) : null,
      setSidechainCompression:
        typeof native.setSidechainCompression === "function" ? native.setSidechainCompression.bind(native) : null,
      setInputVolume: typeof native.setInputVolume === "function" ? native.setInputVolume.bind(native) : null,
      setOutputVolume: typeof native.setOutputVolume === "function" ? native.setOutputVolume.bind(native) : null,
      setLoopback: typeof native.setLoopback === "function" ? native.setLoopback.bind(native) : null,
    };

    // Keep bound originals for reapplyAll() so reapplyAll never recurses through our wrappers
    this.native = orig;

    let wrapper;
    if (canMutateInPlace) {
      wrapper = native;
    } else {
      wrapper = {};
      for (const key of Object.getOwnPropertyNames(native)) {
        const desc = Object.getOwnPropertyDescriptor(native, key);
        if (!desc) continue;
        if (typeof desc.value === "function") {
          wrapper[key] = desc.value.bind(native);
        } else if ("value" in desc) {
          Object.defineProperty(wrapper, key, {
            enumerable: desc.enumerable,
            configurable: true,
            get() { return native[key]; },
            set(v) { native[key] = v; },
          });
        } else {
          Object.defineProperty(wrapper, key, {
            enumerable: desc.enumerable,
            configurable: true,
            get: desc.get ? desc.get.bind(native) : undefined,
            set: desc.set ? desc.set.bind(native) : undefined,
          });
        }
      }
    }

    // Keep internal controller reference non-enumerable so contextBridge never tries to clone it
    Object.defineProperty(wrapper, "__voiceProxyController", {
      value: self,
      enumerable: false,
      configurable: true,
      writable: false,
    });

    if (orig.setTransportOptions) {
      wrapper.setTransportOptions = function (opts) {
        let effective = opts;
        try {
          const cfg = self.configStore.get();
          const incomingCopy = opts && typeof opts === "object" ? deepClone(opts) : {};
          self.lastEngineIncoming = incomingCopy;
          self.accumulatedEngineIncoming = deepMerge(self.accumulatedEngineIncoming, incomingCopy);
          effective = buildEngineOptions(incomingCopy, cfg);
          self.lastEngineEffective = effective;
          const risks = analyzeNonRawRisks("engine", effective);
          self.recordEvent("engine.setTransportOptions", {
            reason: "discord-call",
            incoming: incomingCopy,
            effective,
            risks,
          });
        } catch (err) {
          self.failOpenCount++;
          self.recordEvent("engine.failOpen", { error: String(err) });
          effective = opts;
        }
        return orig.setTransportOptions(effective);
      };
    }

    for (const ctorName of ["VoiceConnection", "VoiceReplayConnection"]) {
      if (orig[ctorName]) {
        const OrigCtor = orig[ctorName];
        wrapper[ctorName] = function (...args) {
          const raw = new OrigCtor(...args);
          return self._wrapConnection(raw, ctorName);
        };
      }
    }

    if (orig.createVoiceConnectionWithOptions) {
      wrapper.createVoiceConnectionWithOptions = function (...args) {
        const raw = orig.createVoiceConnectionWithOptions(...args);
        return raw ? self._wrapConnection(raw, "createVoiceConnectionWithOptions") : raw;
      };
    }

    if (orig.setVoiceChannelCountCap) {
      wrapper.setVoiceChannelCountCap = function (cap) {
        let effective = cap;
        try {
          const cfg = self.configStore.get();
          if (cfg.enabled && typeof cfg.module?.voiceChannelCountCap === "number") {
            effective = cfg.module.voiceChannelCountCap;
          }
          self.recordEvent("module.setVoiceChannelCountCap", { incoming: cap, effective });
        } catch (_) {
          self.failOpenCount++;
        }
        return orig.setVoiceChannelCountCap(effective);
      };
    }

    if (orig.setVoiceSampleRateCap) {
      wrapper.setVoiceSampleRateCap = function (cap) {
        let effective = cap;
        try {
          const cfg = self.configStore.get();
          if (cfg.enabled && typeof cfg.module?.voiceSampleRateCap === "number") {
            effective = cfg.module.voiceSampleRateCap;
          }
          self.recordEvent("module.setVoiceSampleRateCap", { incoming: cap, effective });
        } catch (_) {
          self.failOpenCount++;
        }
        return orig.setVoiceSampleRateCap(effective);
      };
    }

    if (orig.setSidechainCompression) {
      wrapper.setSidechainCompression = function (enabled) {
        let effective = enabled;
        try {
          const cfg = self.configStore.get();
          if (cfg.enabled && typeof cfg.module?.sidechainCompression === "boolean") {
            effective = cfg.module.sidechainCompression;
          }
          self.recordEvent("module.setSidechainCompression", { incoming: enabled, effective });
        } catch (_) {
          self.failOpenCount++;
        }
        return orig.setSidechainCompression(effective);
      };
    }

    if (orig.setInputVolume) {
      wrapper.setInputVolume = function (volume) {
        let effective = volume;
        try {
          const cfg = self.configStore.get();
          if (cfg.enabled && cfg.module?.lockInputUnityGain === true) {
            effective = 100;
          }
          self.lastInputVolume = effective;
          self.recordEvent("module.setInputVolume", { incoming: volume, effective });
        } catch (_) {
          self.failOpenCount++;
        }
        return orig.setInputVolume(effective);
      };
    }

    if (orig.setOutputVolume) {
      wrapper.setOutputVolume = function (volume) {
        let effective = volume;
        try {
          const cfg = self.configStore.get();
          if (cfg.enabled && cfg.module?.lockOutputUnityGain === true) {
            effective = 100;
          } else if (cfg.enabled && cfg.module?.preventOutputClipping === true && typeof volume === "number" && volume > 100) {
            effective = 100;
          }
          self.lastOutputVolume = effective;
          self.recordEvent("module.setOutputVolume", { incoming: volume, effective });
        } catch (_) {
          self.failOpenCount++;
        }
        return orig.setOutputVolume(effective);
      };
    }

    if (orig.setLoopback) {
      wrapper.setLoopback = function (enabled, callback) {
        const isOn = !!enabled;
        self.loopbackActive = isOn;
        self._lastLoopbackCallback = isOn ? callback : null;
        try {
          if (isOn) {
            self.reapplyAll("mic-test-start");
          }
          self.recordEvent("module.setLoopback", { enabled: isOn });
        } catch (_) {
          self.failOpenCount++;
        }
        return orig.setLoopback(enabled, callback);
      };
    }

    return wrapper;
  }
}

module.exports = {
  VoiceProxyController,
  analyzeNonRawRisks,
  buildEngineOptions,
  buildConnectionOptions,
};
