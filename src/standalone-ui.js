"use strict";

const { ConfigStore } = require("./config");
const { VoiceProxyController } = require("./proxy-engine");
const { startControlServer } = require("./control-server");

// Standalone sandbox mock so you can test the UI & API without touching Discord Canary
class MockVoiceConnection {
  constructor(userId, opts) {
    this.userId = userId;
    this.opts = opts;
    this.lastTransport = null;
  }
  setTransportOptions(o) {
    this.lastTransport = o;
  }
  destroy() {}
}

const mockNative = {
  VoiceConnection: MockVoiceConnection,
  setTransportOptions() {},
  setVoiceChannelCountCap() {},
  setVoiceSampleRateCap() {},
  setSidechainCompression() {},
};

async function main() {
  const configStore = new ConfigStore();
  const controller = new VoiceProxyController(mockNative, configStore);
  const port = Number(process.env.DISCORD_VOICE_PROXY_PORT) || configStore.get().port || 47621;
  const { url } = await startControlServer(controller, configStore, port, { fallbackPorts: true });

  // Seed one simulated Discord call so the dashboard immediately shows live telemetry
  controller.proxy.setTransportOptions({
    bypassSystemProcessing: false,
    echoCancellation: true,
    noiseSuppression: true,
    noiseCancellation: true,
    automaticGainControl: true,
    ducking: true,
    audioMixerOptions: { limiterEnabled: true, isSpatial: false },
  });
  const conn = new controller.proxy.VoiceConnection("test-user", {});
  conn.setTransportOptions({
    audioEncoder: { type: 120, name: "opus", freq: 48000, pacsize: 960, channels: 1, rate: 64000, redPayloadType: 121 },
    fec: true,
    dtx: true,
    packetLossRate: 0.1,
    attenuation: true,
  });

  console.log(`Standalone Discord Voice Proxy UI running at ${url}`);
  console.log("Press Ctrl+C to stop.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
