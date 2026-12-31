"use strict";

/**
 * Audio & DSP presets grounded in static analysis of Discord Canary discord_voice.node.
 *
 * Key observed binary behaviors:
 * - APM pass-through (0x180467700): ProcessStream_AudioFrame skips CopyTo(dest) only when ALL
 *   APM submodules (AEC, NS, AGC1/2, HPF, PreAmp) are disabled. Otherwise APM processes at 32 kHz
 *   (0x7d00) and downmixes to mono when AEC is active (0x1800f1bb0 / 0x180466300).
 * - Opus music mode (0x18014fc10 -> 0x180659c70 -> 0x180839120): audioEncoder.channels >= 2 sets
 *   stereo="1", which flips ApplicationMode from kVoip (0x800) to kAudio (0x801, fullband CELT).
 * - Opus hard bitrate clamp (0x18065c340): [6000, 510000] bps.
 * - Output mixer limiter (0x18005afb0 / 0x180348cd0): audioMixerOptions.limiterEnabled.
 */

const PRESETS = {
  "ultimate-celt-raw": {
    description:
      "Exhaustive binary-verified flagship: WASAPI raw + 20ms buffer, bit-exact APM bypass, Krisp off, 100% Fullband Stereo CELT (510 kbps, callMin/call/callMax=510k, encodingBitRate=510k, DSCP QoS, minOutputDelay=0), input/output unity gain & anti-clipping locks, untouched L/R spatial pan, output limiter/ducking/sidechain/HRTF all off.",
    enabled: true,
    engine: {
      bypassSystemProcessing: true,
      inputVolume: 100,
      windowsOutputBufferDurationMs: 20,
      builtInEchoCancellation: false,
      echoCancellation: false,
      echoCancellationPreEcho: false,
      echoReferenceMode: "auto",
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
        isSpatial: false,
        limiterEnabled: false,
        distanceAttenuationEnabled: false,
        reflectionsEnabled: false,
      },
    },
    connection: {
      audioEncoder: {
        channels: 2,
        freq: 48000,
        pacsize: 960,
        rate: 510000,
        maxPlaybackRate: 48000,
        cbr: false,
        stripRedPayloadType: true,
      },
      encodingBitRate: 510000,
      encodingVoiceBitRate: 510000,
      callMinBitRate: 510000,
      callBitRate: 510000,
      callMaxBitRate: 510000,
      minimumOutputDelay: 0,
      qos: true,
      fec: false,
      dtx: false,
      packetLossRate: 0,
      attenuation: false,
      attenuationFactor: 0,
      attenuateWhileSpeakingSelf: false,
      attenuateWhileSpeakingOthers: false,
      prioritySpeakerDucking: 0,
      soundshareDiscardRearChannels: false,
      audioLatencyMeasurement: false,
      inputModeOptions: {
        vadUseKrisp: false,
        vadAutoThreshold: false,
      },
    },
    module: {
      sidechainCompression: false,
      voiceChannelCountCap: 2,
      voiceSampleRateCap: 48000,
      lockInputUnityGain: true,
      lockOutputUnityGain: false,
      preventOutputClipping: true,
      lockStereoSpatialIntegrity: true,
    },
  },

  "raw-studio": {
    description:
      "Closest-to-raw input & output: WASAPI raw mode, bit-exact APM pass-through, Krisp off, stereo OPUS_APPLICATION_AUDIO (510 kbps VBR, FEC/DTX off), output limiter & ducking off.",
    enabled: true,
    engine: {
      bypassSystemProcessing: true,
      builtInEchoCancellation: false,
      echoCancellation: false,
      echoCancellationPreEcho: false,
      echoReferenceMode: "auto",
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
        isSpatial: false,
        limiterEnabled: false,
        distanceAttenuationEnabled: false,
        reflectionsEnabled: false,
      },
    },
    connection: {
      audioEncoder: {
        channels: 2,
        freq: 48000,
        pacsize: 960,
        rate: 510000,
        maxPlaybackRate: 48000,
        cbr: false,
        stripRedPayloadType: true,
      },
      encodingVoiceBitRate: 510000,
      callMinBitRate: 510000,
      callBitRate: 510000,
      callMaxBitRate: 510000,
      fec: false,
      dtx: false,
      packetLossRate: 0,
      attenuation: false,
      attenuationFactor: 0,
      attenuateWhileSpeakingSelf: false,
      attenuateWhileSpeakingOthers: false,
      prioritySpeakerDucking: 0,
      soundshareDiscardRearChannels: false,
      audioLatencyMeasurement: false,
      inputModeOptions: {
        vadUseKrisp: false,
        vadAutoThreshold: false,
      },
    },
    module: {
      sidechainCompression: false,
      voiceChannelCountCap: 2,
      voiceSampleRateCap: 48000,
      lockInputUnityGain: true,
      lockOutputUnityGain: false,
      preventOutputClipping: true,
      lockStereoSpatialIntegrity: true,
    },
  },

  "raw-low-latency": {
    description:
      "Raw studio profile tuned for minimum latency: 10 ms Opus frames (pacsize 480) and minimal NetEq buffering.",
    enabled: true,
    engine: {
      bypassSystemProcessing: true,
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
      },
      ducking: false,
      windowsOutputBufferDurationMs: 10,
      audioMixerOptions: {
        isSpatial: false,
        limiterEnabled: false,
        distanceAttenuationEnabled: false,
        reflectionsEnabled: false,
      },
    },
    connection: {
      audioEncoder: {
        channels: 2,
        freq: 48000,
        pacsize: 480,
        rate: 510000,
        stripRedPayloadType: true,
      },
      encodingVoiceBitRate: 510000,
      callMinBitRate: 510000,
      callBitRate: 510000,
      callMaxBitRate: 510000,
      fec: false,
      dtx: false,
      packetLossRate: 0,
      attenuation: false,
      attenuationFactor: 0,
      attenuateWhileSpeakingSelf: false,
      attenuateWhileSpeakingOthers: false,
      prioritySpeakerDucking: 0,
      soundshareDiscardRearChannels: false,
      minimumJitterBufferLevel: 0,
      minimumOutputDelay: 0,
      postponeDecodeLevel: 0,
      inputModeOptions: {
        vadUseKrisp: false,
        vadAutoThreshold: false,
      },
    },
    module: {
      sidechainCompression: false,
      voiceChannelCountCap: 2,
      voiceSampleRateCap: 48000,
      lockInputUnityGain: true,
      lockOutputUnityGain: false,
      preventOutputClipping: true,
      lockStereoSpatialIntegrity: true,
    },
  },

  "voice-clean": {
    description:
      "Clean stereo voice for noisy connections: raw WASAPI + APM pass-through, 256 kbps stereo Opus with in-band FEC enabled.",
    enabled: true,
    engine: {
      bypassSystemProcessing: true,
      builtInEchoCancellation: false,
      echoCancellation: false,
      echoCancellationPreEcho: false,
      noiseSuppression: false,
      noiseCancellation: false,
      automaticGainControl: false,
      ducking: false,
      audioMixerOptions: {
        isSpatial: false,
        limiterEnabled: false,
      },
    },
    connection: {
      audioEncoder: {
        channels: 2,
        freq: 48000,
        pacsize: 960,
        rate: 256000,
        stripRedPayloadType: false,
      },
      encodingVoiceBitRate: 256000,
      fec: true,
      dtx: false,
      packetLossRate: 0.05,
      attenuation: false,
      prioritySpeakerDucking: 0,
      inputModeOptions: {
        vadUseKrisp: false,
      },
    },
    module: {
      sidechainCompression: false,
      voiceChannelCountCap: 2,
      voiceSampleRateCap: 48000,
      lockInputUnityGain: true,
      lockOutputUnityGain: false,
      preventOutputClipping: true,
      lockStereoSpatialIntegrity: true,
    },
  },

  passthrough: {
    description:
      "Zero overrides — passes every call straight through to discord_voice.node while recording live telemetry and non-raw warnings.",
    enabled: false,
    engine: {},
    connection: {},
    module: {},
  },
};

module.exports = { PRESETS };
