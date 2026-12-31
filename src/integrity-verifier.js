"use strict";

/**
 * Signal Integrity Verifier for discord_voice.node
 *
 * Audits effective real-time DSP, gain, Opus, and mixer state across three acoustic axes:
 *  1. Frequency Graph Integrity (flat 20 Hz - 20 kHz, no HPF / 32 kHz brickwall / APO EQ / Krisp spectral gating)
 *  2. Distortion / THD Integrity (zero clipping, no AGC1/AGC2 nonlinearity, unity input gain, no limiter/ducking)
 *  3. Spatial / Stereo Integrity (untouched L/R imaging & phase, stereo OPUS_APPLICATION_AUDIO, no AEC mono downmix / HRTF / pan skew)
 */

function scoreChecks(checks) {
  if (!checks.length) return 100;
  const passed = checks.filter((c) => c.ok).length;
  return Math.round((passed / checks.length) * 100);
}

function computeSignalIntegrity({
  config = {},
  engineEffective = {},
  connections = [],
  inputVolume = 100,
  outputVolume = 100,
  localPans = {},
  localVolumes = {},
} = {}) {
  const eng = Object.keys(engineEffective || {}).length ? engineEffective : (config.engine || {});
  const primaryConn = connections.length > 0 ? connections[connections.length - 1].lastEffective || {} : (config.connection || {});
  const enc = primaryConn.audioEncoder || config.connection?.audioEncoder || {};
  const agcCfg = eng.automaticGainControlConfig || {};
  const mixer = eng.audioMixerOptions || {};
  const mod = config.module || {};

  // 1. FREQUENCY GRAPH (Flat 20 Hz - 20 kHz)
  const apmActive =
    eng.echoCancellation === true ||
    eng.builtInEchoCancellation === true ||
    eng.echoCancellationPreEcho === true ||
    eng.noiseSuppression === true ||
    eng.automaticGainControl === true ||
    agcCfg.enableAnalog === true ||
    agcCfg.enableDigital === true;

  const rateHz = Number(enc.freq || 48000);
  const maxPlaybackRate = Number(enc.params?.maxplaybackrate || enc.maxPlaybackRate || 48000);
  const channels = Number(enc.channels || 2);
  const sampleRateCap = mod.voiceSampleRateCap == null ? 48000 : Number(mod.voiceSampleRateCap);

  const frequencyChecks = [
    {
      id: "wasapi_raw",
      label: "WASAPI Raw Mode (No OS APO EQ/HPF)",
      ok: eng.bypassSystemProcessing !== false,
      detail: eng.bypassSystemProcessing !== false ? "AUDCLNT_STREAMOPTIONS_RAW active" : "Windows OS APOs may alter frequency response",
      address: "0x180007040",
    },
    {
      id: "apm_passthrough",
      label: "Bit-Exact APM Bypass (No 32 kHz / 16 kHz Brickwall or HPF)",
      ok: !apmActive,
      detail: !apmActive ? "ProcessStream_AudioFrame skips CopyTo (48 kHz untouched)" : "APM active: forces 32 kHz resample (16 kHz cutoff) & HPF",
      address: "0x180467700 / 0x1800f1bb0",
    },
    {
      id: "krisp_off",
      label: "Krisp AI Spectral Denoise Disabled",
      ok: eng.noiseCancellation !== true && primaryConn.inputModeOptions?.vadUseKrisp !== true,
      detail: eng.noiseCancellation !== true ? "No neural spectral gating" : "Krisp alters harmonics & broadband ambience",
      address: "0x180005f90",
    },
    {
      id: "fullband_48k",
      label: "Fullband 48 kHz Sample Rate & Opus MaxPlaybackRate",
      ok: rateHz >= 48000 && maxPlaybackRate >= 48000 && sampleRateCap >= 48000,
      detail: `freq=${rateHz} Hz, maxplaybackrate=${maxPlaybackRate} Hz, cap=${sampleRateCap} Hz`,
      address: "0x180659c70 / 0x18065b010",
    },
    {
      id: "celt_music_mode",
      label: "Opus Fullband CELT Audio Mode (20 Hz – 20 kHz)",
      ok: channels >= 2,
      detail: channels >= 2 ? "OPUS_APPLICATION_AUDIO (0x801, fullband CELT)" : "OPUS_APPLICATION_VOIP (0x800, voice-biased SILK/Hybrid)",
      address: "0x180839120",
    },
  ];

  // 2. DISTORTION / THD (Zero Clipping & Zero Nonlinear Dynamics)
  const bitrate = Number(enc.rate || primaryConn.encodingVoiceBitRate || 510000);
  const cbrOn = enc.cbr === true || enc.params?.cbr === "1";
  const peerVolumes = Object.values(localVolumes || {}).map(Number).filter(Number.isFinite);
  const maxPeerVol = peerVolumes.length ? Math.max(...peerVolumes) : 100;
  const fixedGain = Number(agcCfg.fixed_gain_db || 0);

  const distortionChecks = [
    {
      id: "agc_off",
      label: "AGC1 / AGC2 Nonlinear Dynamics Disabled",
      ok: eng.automaticGainControl !== true && agcCfg.enableAnalog !== true && agcCfg.enableDigital !== true && fixedGain === 0,
      detail: fixedGain === 0 && !eng.automaticGainControl ? "0 dB fixed gain, AGC1/AGC2 off" : "AGC or fixed gain introduces nonlinear compression/THD",
      address: "0x180467700",
    },
    {
      id: "input_unity",
      label: "Input Unity Gain (100% / 0 dB, Zero Digital Clipping)",
      ok: Number(inputVolume) === 100,
      detail: `inputVolume=${Number(inputVolume).toFixed(1)}%`,
      address: "0x180014741",
    },
    {
      id: "output_limiter_off",
      label: "Output Mixer Soft-Clipper / Limiter Disabled",
      ok: mixer.limiterEnabled !== true,
      detail: mixer.limiterEnabled !== true ? "AudioMixer limiter off" : "Limiter soft-clips peaks",
      address: "0x18005afb0",
    },
    {
      id: "no_ducking_sidechain",
      label: "No Sidechain Compression or Attenuation Ducking",
      ok: eng.ducking !== true && primaryConn.attenuation !== true && mod.sidechainCompression !== true,
      detail: "Dynamic gain pumping disabled",
      address: "0x180023700",
    },
    {
      id: "opus_transparency",
      label: "Transparent Opus Bitrate (>= 256 kbps VBR, 510k Optimal)",
      ok: bitrate >= 256000 && !cbrOn,
      detail: `${Math.round(bitrate / 1000)} kbps ${cbrOn ? "CBR" : "VBR"}`,
      address: "0x18065c340",
    },
    {
      id: "no_output_overdrive",
      label: "No Output / Peer Volume Overdrive (<= 100%)",
      ok: Number(outputVolume) <= 100 && maxPeerVol <= 100,
      detail: `outputVolume=${Number(outputVolume).toFixed(1)}%, maxPeer=${maxPeerVol.toFixed(1)}%`,
      address: "0x180014777 / 0x18001afb1",
    },
  ];

  // 3. SPATIAL / STEREO IMAGING (Untouched L/R Phase & Separation)
  const panEntries = Object.values(localPans || {});
  const panNeutral = panEntries.every((p) => Number(p.left) === 1 && Number(p.right) === 1);
  const chanCap = mod.voiceChannelCountCap == null ? 2 : Number(mod.voiceChannelCountCap);

  const spatialChecks = [
    {
      id: "stereo_opus",
      label: "True Stereo Opus Capture & Encode (channels >= 2)",
      ok: channels >= 2 && (enc.params?.stereo === undefined || enc.params?.stereo === "1"),
      detail: `channels=${channels}, stereo=${enc.params?.stereo ?? (channels >= 2 ? "1" : "0")}`,
      address: "0x18014fc10 / 0x180659c70",
    },
    {
      id: "no_aec_mono_downmix",
      label: "No AEC Mono Downmix",
      ok: eng.echoCancellation !== true && eng.builtInEchoCancellation !== true && eng.echoCancellationPreEcho !== true,
      detail: eng.echoCancellation !== true ? "L/R channels preserved independently" : "AEC forces mono downmix (0x180466300)",
      address: "0x180466300",
    },
    {
      id: "channel_cap_stereo",
      label: "Voice Channel Count Cap >= 2",
      ok: chanCap >= 2,
      detail: `voiceChannelCountCap=${chanCap}`,
      address: "0x180014150",
    },
    {
      id: "no_hrtf_spatial",
      label: "No HRTF / Distance Attenuation / Room Reflections",
      ok: mixer.isSpatial !== true && mixer.distanceAttenuationEnabled !== true && mixer.reflectionsEnabled !== true,
      detail: mixer.isSpatial !== true ? "Original stereo phase & soundstage untouched" : "HRTF spatializer alters phase/imaging",
      address: "0x18005afb0",
    },
    {
      id: "no_rear_discard_or_pan_skew",
      label: "No Rear-Channel Discard or Local L/R Pan Skew",
      ok: primaryConn.soundshareDiscardRearChannels !== true && panNeutral,
      detail: panNeutral ? "All local pans neutral (1.0, 1.0)" : "Non-neutral setLocalPan detected",
      address: "0x18001af5d",
    },
  ];

  const frequencyScore = scoreChecks(frequencyChecks);
  const distortionScore = scoreChecks(distortionChecks);
  const spatialScore = scoreChecks(spatialChecks);
  const overallScore = Math.round((frequencyScore + distortionScore + spatialScore) / 3);

  return {
    overallScore,
    untouched: frequencyScore === 100 && distortionScore === 100 && spatialScore === 100,
    frequencyGraph: { score: frequencyScore, untouched: frequencyScore === 100, checks: frequencyChecks },
    distortion: { score: distortionScore, untouched: distortionScore === 100, checks: distortionChecks },
    spatial: { score: spatialScore, untouched: spatialScore === 100, checks: spatialChecks },
  };
}

module.exports = { computeSignalIntegrity };
