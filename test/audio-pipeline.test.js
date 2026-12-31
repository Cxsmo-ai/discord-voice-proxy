"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const { execFileSync } = require("child_process");

const { ConfigStore, LIMITS, clampConfig } = require("../src/config");
const { VoiceProxyController, analyzeNonRawRisks } = require("../src/proxy-engine");
const { startControlServer } = require("../src/control-server");
const { loadDropIn } = require("../src/dropin-index");
const { collectDiagnostics } = require("../src/diagnostics");
const { runCli } = require("../src/cli");

function httpJson(url, method = "GET", body, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const payload = body ? JSON.stringify(body) : null;
    const headers = { ...extraHeaders };
    if (payload) {
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = Buffer.byteLength(payload);
    }
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname + parsed.search,
        method,
        headers: Object.keys(headers).length ? headers : undefined,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          try {
            resolve({ status: res.statusCode, json: JSON.parse(text) });
          } catch (_) {
            resolve({ status: res.statusCode, text });
          }
        });
      }
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function generateStereo48kWav(filePath, durationSec = 0.5) {
  const sampleRate = 48000;
  const numChannels = 2;
  const bitsPerSample = 16;
  const numSamples = Math.floor(sampleRate * durationSec);
  const dataSize = numSamples * numChannels * (bitsPerSample / 8);
  const buf = Buffer.alloc(44 + dataSize);

  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * numChannels * 2, 28);
  buf.writeUInt16LE(numChannels * 2, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const left = Math.round(Math.sin(2 * Math.PI * 440 * t) * 16000);
    const right = Math.round(Math.sin(2 * Math.PI * 880 * t) * 16000);
    const off = 44 + i * 4;
    buf.writeInt16LE(left, off);
    buf.writeInt16LE(right, off + 2);
  }
  fs.writeFileSync(filePath, buf);
  return { sampleRate, numChannels, numSamples, bytes: buf.length };
}

async function runTests() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dvp-test-"));
  let passed = 0;

  function test(name, fn) {
    return Promise.resolve()
      .then(fn)
      .then(() => {
        passed++;
        console.log(`PASS: ${name}`);
      });
  }

  // 1. Config clamp limits test
  await test("Clamps Opus bitrate to observed [6000, 510000] and channels to [1, 24]", () => {
    const { config, warnings } = clampConfig({
      connection: {
        audioEncoder: { rate: 999999, channels: 40 },
        encodingVoiceBitRate: 1000,
      },
    });
    assert.strictEqual(config.connection.audioEncoder.rate, LIMITS.OPUS_MAX_BITRATE);
    assert.strictEqual(config.connection.audioEncoder.channels, LIMITS.MAX_AUDIO_CHANNELS);
    assert.strictEqual(config.connection.encodingVoiceBitRate, LIMITS.OPUS_MIN_BITRATE);
    assert.ok(warnings.length >= 3);
  });

  // 2. Proxy interception & zero non-raw risk under raw-studio
  await test("raw-studio preset eliminates all non-raw engine & connection risks", () => {
    const store = new ConfigStore(path.join(tmpDir, "cfg1.json"));
    const calls = { engine: [], conn: [], capCh: [], capSr: [], sc: [] };

    class FakeConn {
      setTransportOptions(o) { calls.conn.push(o); }
      destroy() {}
    }
    const fakeNative = {
      VoiceConnection: FakeConn,
      setTransportOptions(o) { calls.engine.push(o); },
      setVoiceChannelCountCap(v) { calls.capCh.push(v); },
      setVoiceSampleRateCap(v) { calls.capSr.push(v); },
      setSidechainCompression(v) { calls.sc.push(v); },
    };

    const ctrl = new VoiceProxyController(fakeNative, store);

    // Simulate Discord Canary sending non-raw defaults
    ctrl.proxy.setTransportOptions({
      bypassSystemProcessing: false,
      echoCancellation: true,
      noiseSuppression: true,
      noiseCancellation: true,
      automaticGainControl: true,
      ducking: true,
      audioMixerOptions: { limiterEnabled: true, isSpatial: false },
    });

    const conn = new ctrl.proxy.VoiceConnection("u1", {});
    conn.setTransportOptions({
      audioEncoder: { type: 120, name: "opus", freq: 48000, pacsize: 960, channels: 1, rate: 64000, redPayloadType: 121 },
      fec: true,
      dtx: true,
      packetLossRate: 0.1,
      attenuation: true,
      prioritySpeakerDucking: 0.5,
      inputModeOptions: { vadUseKrisp: true },
    });

    const effEngine = calls.engine[calls.engine.length - 1];
    const effConn = calls.conn[calls.conn.length - 1];

    assert.strictEqual(effEngine.bypassSystemProcessing, true);
    assert.strictEqual(effEngine.echoCancellation, false);
    assert.strictEqual(effEngine.noiseSuppression, false);
    assert.strictEqual(effEngine.noiseCancellation, false);
    assert.strictEqual(effEngine.automaticGainControl, false);
    assert.strictEqual(effEngine.audioMixerOptions.limiterEnabled, false);
    assert.deepStrictEqual(analyzeNonRawRisks("engine", effEngine), []);

    assert.strictEqual(effConn.audioEncoder.channels, 2);
    assert.strictEqual(effConn.audioEncoder.rate, 510000);
    assert.strictEqual(effConn.audioEncoder.redPayloadType, undefined);
    assert.strictEqual(effConn.fec, false);
    assert.strictEqual(effConn.dtx, false);
    assert.strictEqual(effConn.attenuation, false);
    assert.deepStrictEqual(analyzeNonRawRisks("connection", effConn), []);
  });

  // 3. Passthrough mode & risk detector
  await test("passthrough preset preserves incoming Discord options and flags non-raw risks", () => {
    const store = new ConfigStore(path.join(tmpDir, "cfg2.json"));
    store.applyPreset("passthrough");

    const received = { engine: null, conn: null };
    class FakeConn {
      setTransportOptions(o) { received.conn = o; }
      destroy() {}
    }
    const fakeNative = {
      VoiceConnection: FakeConn,
      setTransportOptions(o) { received.engine = o; },
    };

    const ctrl = new VoiceProxyController(fakeNative, store);
    ctrl.proxy.setTransportOptions({
      bypassSystemProcessing: false,
      echoCancellation: true,
      audioMixerOptions: { limiterEnabled: true },
    });
    const c = new ctrl.proxy.VoiceConnection("u2", {});
    c.setTransportOptions({
      audioEncoder: { type: 120, name: "opus", freq: 48000, pacsize: 960, channels: 1, rate: 64000, redPayloadType: 121 },
      fec: true,
      dtx: true,
    });

    assert.strictEqual(received.engine.echoCancellation, true);
    assert.strictEqual(received.conn.audioEncoder.channels, 1);

    const status = ctrl.getStatus();
    assert.ok(status.engineRisks.some((r) => r.startsWith("APM_ENGAGED_32KHZ")));
    assert.ok(status.engineRisks.some((r) => r.startsWith("AEC_FORCES_HPF_AND_MONO")));
    assert.ok(status.engineRisks.some((r) => r.startsWith("OUTPUT_LIMITER_ACTIVE")));
    assert.ok(status.connections[0].risks.some((r) => r.startsWith("OPUS_VOIP_MONO_MODE")));
    assert.ok(status.connections[0].risks.some((r) => r.startsWith("OPUS_RED_OVERHEAD")));
  });

  // 4. Live HTTP control server real-time mid-call override
  await test("Live HTTP Control Server updates active VoiceConnection mid-call", async () => {
    const store = new ConfigStore(path.join(tmpDir, "cfg3.json"));
    const connLog = [];
    class FakeConn {
      setTransportOptions(o) { connLog.push(o); }
      destroy() {}
    }
    const fakeNative = {
      VoiceConnection: FakeConn,
      setTransportOptions() {},
    };
    const ctrl = new VoiceProxyController(fakeNative, store);
    const conn = new ctrl.proxy.VoiceConnection("live-user", {});
    conn.setTransportOptions({
      audioEncoder: { type: 120, name: "opus", freq: 48000, pacsize: 960, channels: 1, rate: 64000 },
    });

    const { server, url } = await startControlServer(ctrl, store, 0);
    try {
      const htmlRes = await httpJson(`${url}/`);
      assert.strictEqual(htmlRes.status, 200);
      assert.ok(htmlRes.text.includes("Discord Voice Proxy"));

      const presetRes = await httpJson(`${url}/api/preset`, "POST", { name: "raw-low-latency" });
      assert.strictEqual(presetRes.status, 200);
      assert.strictEqual(presetRes.json.config.preset, "raw-low-latency");
      // Verify live re-apply pushed pacsize 480 (10ms) to the active connection
      assert.strictEqual(connLog[connLog.length - 1].audioEncoder.pacsize, 480);

      const patchRes = await httpJson(`${url}/api/config`, "POST", {
        connection: { fec: true, audioEncoder: { rate: 384000 } },
      });
      assert.strictEqual(patchRes.status, 200);
      assert.strictEqual(connLog[connLog.length - 1].fec, true);
      assert.strictEqual(connLog[connLog.length - 1].audioEncoder.rate, 384000);

      const evRes = await httpJson(`${url}/api/events`);
      assert.strictEqual(evRes.status, 200);
      assert.ok(evRes.json.events.length >= 3);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  // 5. Module._load drop-in interception test (simulated Canary folder)
  await test("loadDropIn intercepts ./discord_voice.node before index.original.js initializes", () => {
    const fakeCanaryDir = path.join(tmpDir, "fake_discord_voice");
    fs.mkdirSync(fakeCanaryDir, { recursive: true });
    fs.writeFileSync(
      path.join(fakeCanaryDir, "discord_voice.node"),
      `module.exports = {
        initialized: false,
        initialize(o) { this.initialized = true; this.initOpts = o; },
        setTransportOptions(o) { this.lastEngine = o; }
      };`
    );
    fs.writeFileSync(
      path.join(fakeCanaryDir, "index.original.js"),
      `const VE = require('./discord_voice.node');
       VE.initialize({ audioSubsystem: 'experimental' });
       module.exports = VE;`
    );

    // Register .node loader temporarily as JS just for this isolated mock test
    const origNodeExt = require.extensions[".node"];
    require.extensions[".node"] = require.extensions[".js"];
    let loaded;
    try {
      loaded = loadDropIn(fakeCanaryDir, {
        configPath: path.join(tmpDir, "cfg5.json"),
        startServer: false,
        watch: false,
      });
    } finally {
      require.extensions[".node"] = origNodeExt;
    }

    assert.ok(loaded.__voiceProxyController, "Addon should be wrapped by VoiceProxyController");
    assert.strictEqual(loaded.initialized, true);
    loaded.setTransportOptions({ echoCancellation: true, bypassSystemProcessing: false });
    assert.strictEqual(loaded.lastEngine.echoCancellation, false);
    assert.strictEqual(loaded.lastEngine.bypassSystemProcessing, true);
  });

  // 6. Real audio WAV + FFmpeg libopus 510 kbps stereo roundtrip verification
  await test("Real 48 kHz stereo PCM -> libopus 510 kbps (audio mode) FFmpeg/FFprobe verification", () => {
    const wavPath = path.join(tmpDir, "test_48k_stereo.wav");
    const opusPath = path.join(tmpDir, "test_510k_stereo.ogg");
    const info = generateStereo48kWav(wavPath, 0.5);
    assert.strictEqual(info.sampleRate, 48000);
    assert.strictEqual(info.numChannels, 2);

    const ffmpeg = "C:\\ffmpeg\\ffmpeg.exe";
    const ffprobe = "C:\\ffmpeg\\ffprobe.exe";
    if (fs.existsSync(ffmpeg) && fs.existsSync(ffprobe)) {
      execFileSync(
        ffmpeg,
        [
          "-y",
          "-i", wavPath,
          "-c:a", "libopus",
          "-b:a", "510k",
          "-application", "audio",
          "-vbr", "on",
          "-frame_duration", "20",
          opusPath,
        ],
        { stdio: "pipe" }
      );
      const probeOut = execFileSync(
        ffprobe,
        ["-v", "error", "-show_streams", "-of", "json", opusPath],
        { encoding: "utf8" }
      );
      const parsed = JSON.parse(probeOut);
      const stream = parsed.streams[0];
      assert.strictEqual(stream.codec_name, "opus");
      assert.strictEqual(Number(stream.sample_rate), 48000);
      assert.strictEqual(Number(stream.channels), 2);
      console.log(`  Verified real Opus stream: ${stream.codec_name} ${stream.sample_rate}Hz ${stream.channels}ch`);
    } else {
      console.log("  Skipped FFmpeg encode (C:\\ffmpeg\\ffmpeg.exe not found); WAV PCM verified.");
    }
  });

  // 7. Fail-open safety guarantee
  await test("Fail-open: throwing configStore never breaks native setTransportOptions", () => {
    const received = [];
    const brokenStore = {
      get() { throw new Error("simulated config corruption"); },
      onChange() { return () => {}; },
    };
    const fakeNative = {
      setTransportOptions(o) { received.push(o); return "ok"; },
    };
    const ctrl = new VoiceProxyController(fakeNative, brokenStore);
    const res = ctrl.proxy.setTransportOptions({ echoCancellation: true });
    assert.strictEqual(res, "ok");
    assert.strictEqual(received.length, 1);
    assert.strictEqual(received[0].echoCancellation, true);
    assert.strictEqual(ctrl.failOpenCount, 1);
  });

  // 8. Disk hot-reload re-applies to active connections
  await test("Disk hot-reload updates config and pushes to active connections", () => {
    const cfgPath = path.join(tmpDir, "cfg_reload.json");
    const store = new ConfigStore(cfgPath);
    const connLog = [];
    class FakeConn {
      setTransportOptions(o) { connLog.push(o); }
      destroy() {}
    }
    const ctrl = new VoiceProxyController({ VoiceConnection: FakeConn, setTransportOptions() {} }, store);
    const conn = new ctrl.proxy.VoiceConnection("u-reload", {});
    conn.setTransportOptions({
      audioEncoder: { type: 120, name: "opus", freq: 48000, pacsize: 960, channels: 1, rate: 64000 },
    });

    const onDisk = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    onDisk.connection.audioEncoder.rate = 320000;
    onDisk.connection.audioEncoder.pacsize = 480;
    fs.writeFileSync(cfgPath, JSON.stringify(onDisk, null, 2), "utf8");

    const changed = store.reloadFromDisk();
    assert.strictEqual(changed, true);
    assert.strictEqual(connLog[connLog.length - 1].audioEncoder.rate, 320000);
    assert.strictEqual(connLog[connLog.length - 1].audioEncoder.pacsize, 480);
  });

  // 9. Multi-connection + VoiceReplayConnection lifecycle & zero-leak cleanup
  await test("Multi-connection & VoiceReplayConnection lifecycle updates all and cleans up on destroy", () => {
    const store = new ConfigStore(path.join(tmpDir, "cfg_multi.json"));
    const logs = [];
    class FakeConn {
      setTransportOptions(o) { logs.push(o); }
      destroy() {}
    }
    const ctrl = new VoiceProxyController(
      { VoiceConnection: FakeConn, VoiceReplayConnection: FakeConn, setTransportOptions() {} },
      store
    );
    const c1 = new ctrl.proxy.VoiceConnection("u1", {});
    const c2 = new ctrl.proxy.VoiceConnection("u2", {});
    const c3 = new ctrl.proxy.VoiceReplayConnection("log", "eng", () => {});
    assert.strictEqual(ctrl.getStatus().activeConnectionCount, 3);

    store.applyPreset("voice-clean");
    assert.strictEqual(logs.length, 3);

    c1.destroy();
    c2.destroy();
    c3.destroy();
    assert.strictEqual(ctrl.getStatus().activeConnectionCount, 0);
  });

  // 10. Full CLI end-to-end against live HTTP Control Server
  await test("CLI commands (status, preset, set, reapply, clear, diag) work end-to-end", async () => {
    const store = new ConfigStore(path.join(tmpDir, "cfg_cli.json"));
    const ctrl = new VoiceProxyController({ setTransportOptions() {} }, store);
    const { server, url } = await startControlServer(ctrl, store, 0);
    try {
      const st = await runCli(["status"], url);
      assert.strictEqual(st.status, 200);
      assert.strictEqual(st.data.config.preset, "raw-studio");

      const pr = await runCli(["preset", "voice-clean"], url);
      assert.strictEqual(pr.status, 200);
      assert.strictEqual(pr.data.config.preset, "voice-clean");

      const setRes = await runCli(["set", "connection.audioEncoder.pacsize", "500"], url);
      assert.strictEqual(setRes.status, 200);
      // 500 snaps to 480 (10ms valid Opus frame size)
      assert.strictEqual(setRes.data.config.connection.audioEncoder.pacsize, 480);

      const re = await runCli(["reapply"], url);
      assert.strictEqual(re.status, 200);
      assert.strictEqual(re.data.ok, true);

      const cl = await runCli(["clear"], url);
      assert.strictEqual(cl.status, 200);

      const diag = await runCli(["diag"], url);
      assert.strictEqual(diag.status, 200);
      assert.strictEqual(diag.data.platform, "win32");
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  // 11. Real local Discord Canary read-only diagnostics verification
  await test("Read-only diagnostics detects local Discord Canary discord_voice binaries & SHA-256", () => {
    const diag = collectDiagnostics();
    if (process.env.CI && !diag.canaryFound) {
      console.log("  SKIP (CI runner without local Discord Canary installation)");
      return;
    }
    assert.strictEqual(diag.canaryFound, true, "Expected local Discord Canary installation");
    assert.strictEqual(diag.canary.binaries["discord_voice.node"].exists, true);
    assert.strictEqual(diag.canary.binaries["audio_effects_helper.exe"].exists, true);
    assert.strictEqual(diag.canary.binaries["gpu_encoder_helper.exe"].exists, true);
    assert.strictEqual(diag.canary.binaries["vfx_helper.exe"].exists, true);
    assert.strictEqual(diag.canary.binaries["mediapipe.dll"].exists, true);
    assert.ok(
      [
        "03e6a85ea2eba2ee694eaaba294a7753ad3d7c1136dc041b9828fbfd5bd9b372",
        "53fd0753054654561f65c48460087728d00f78190ca34267434558cedbea1af0",
      ].includes(diag.canary.discordVoiceNodeSha256),
      `Unexpected discord_voice.node SHA-256: ${diag.canary.discordVoiceNodeSha256}`
    );
  });

  // 12. install-canary.ps1 & restore-canary.ps1 dry-run against temporary fake Canary dir
  await test("install-canary.ps1 and restore-canary.ps1 backup, shim, and byte-identically restore", () => {
    const fakeDir = path.join(tmpDir, "fake_canary_install");
    fs.mkdirSync(fakeDir, { recursive: true });
    const origContent = '"use strict";\n// Stock Discord Canary index.js\nmodule.exports = { stock: true };\n';
    const indexPath = path.join(fakeDir, "index.js");
    const backupPath = path.join(fakeDir, "index.original.js");
    fs.writeFileSync(indexPath, origContent, "utf8");

    const installScript = path.join(__dirname, "..", "scripts", "install-canary.ps1");
    const restoreScript = path.join(__dirname, "..", "scripts", "restore-canary.ps1");

    execFileSync(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", installScript, "-CanaryVoiceDir", fakeDir],
      { stdio: "pipe" }
    );
    assert.strictEqual(fs.existsSync(backupPath), true);
    assert.strictEqual(fs.readFileSync(backupPath, "utf8"), origContent);
    const shimmed = fs.readFileSync(indexPath, "utf8");
    assert.ok(shimmed.includes("loadDropIn(__dirname)"));

    execFileSync(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", restoreScript, "-CanaryVoiceDir", fakeDir],
      { stdio: "pipe" }
    );
    assert.strictEqual(fs.existsSync(backupPath), false);
    assert.strictEqual(fs.readFileSync(indexPath, "utf8"), origContent);
  });

  // 13. Real Discord Canary index.js end-to-end compatibility test
  await test("Real Discord Canary 492-line index.js loads cleanly through loadDropIn and intercepts calls", () => {
    const canaryDir =
      "C:\\Users\\picky\\AppData\\Local\\DiscordCanary\\app-1.0.1445\\modules\\discord_voice-1\\discord_voice";
    const origBackup = path.join(canaryDir, "index.original.js");
    const stockIndex = path.join(canaryDir, "index.js");
    const realIndex = fs.existsSync(origBackup) ? origBackup : stockIndex;
    if (process.env.CI && !fs.existsSync(realIndex)) {
      console.log("  SKIP (CI runner without local Discord Canary index.js)");
      return;
    }
    assert.strictEqual(fs.existsSync(realIndex), true, "Real Canary index.js must exist");

    const simDir = path.join(tmpDir, "real_canary_sim");
    fs.mkdirSync(simDir, { recursive: true });
    fs.copyFileSync(realIndex, path.join(simDir, "index.original.js"));
    fs.writeFileSync(
      path.join(simDir, "discord_voice.node"),
      `const connCalls = [];
      class VoiceConnection {
        constructor(uid, opts, cb) { this.uid = uid; }
        setTransportOptions(o) { connCalls.push(o); }
        destroy() {}
      }
      class VoiceReplayConnection extends VoiceConnection {}
      module.exports = {
        VoiceConnection,
        VoiceReplayConnection,
        _connCalls: connCalls,
        _createTransport() {},
        initialize(o) { this._init = o; },
        setTransportOptions(o) { this._engineOpts = o; },
        setVideoOutputSink() {},
        signalVideoOutputSinkReady() {},
        addDirectVideoOutputSink() {},
        removeDirectVideoOutputSink() {},
        consoleLog() {},
        isSpatialAudioEnabled() { return true; },
        isVaapiEnabled() { return false; },
      };`
    );

    const prevFeatures = global.features;
    const prevAppSettings = global.appSettings;
    const declaredFeatures = [];
    global.features = { declareSupported(f) { declaredFeatures.push(f); } };
    global.appSettings = { getSync(_k, def) { return def; }, set() {} };

    const origNodeExt = require.extensions[".node"];
    require.extensions[".node"] = require.extensions[".js"];
    let ve;
    try {
      ve = loadDropIn(simDir, {
        configPath: path.join(tmpDir, "cfg_real_canary.json"),
        startServer: false,
        watch: false,
      });
    } finally {
      require.extensions[".node"] = origNodeExt;
      global.features = prevFeatures;
      global.appSettings = prevAppSettings;
    }

    assert.ok(declaredFeatures.includes("voice_bypass_system_audio_input_processing"));
    assert.ok(declaredFeatures.includes("spatial_audio"));
    assert.strictEqual(ve._init.audioSubsystem, "experimental");

    const boundConn = ve.createVoiceConnectionWithOptions("user-42", {}, () => {});
    boundConn.setTransportOptions({
      audioEncoder: { type: 120, name: "opus", freq: 48000, pacsize: 960, channels: 1, rate: 64000, redPayloadType: 121 },
      fec: true,
      dtx: true,
    });
    assert.strictEqual(ve._connCalls.length, 1);
    assert.strictEqual(ve._connCalls[0].audioEncoder.channels, 2);
    assert.strictEqual(ve._connCalls[0].audioEncoder.rate, 510000);
    assert.strictEqual(ve._connCalls[0].fec, false);
    assert.strictEqual(ve._connCalls[0].dtx, false);
  });

  // 14. Accumulated partial setTransportOptions preserves audioEncoder across mid-call updates
  await test("Partial connection updates preserve accumulated audioEncoder for live preset re-apply", () => {
    const store = new ConfigStore(path.join(tmpDir, "cfg_partial.json"));
    const connLog = [];
    class FakeConn {
      setTransportOptions(o) { connLog.push(o); }
      destroy() {}
    }
    const ctrl = new VoiceProxyController({ VoiceConnection: FakeConn, setTransportOptions() {} }, store);
    const conn = new ctrl.proxy.VoiceConnection("u-partial", {});
    conn.setTransportOptions({
      audioEncoder: { type: 120, name: "opus", freq: 48000, pacsize: 960, channels: 1, rate: 64000 },
    });
    // Subsequent partial update from Discord without audioEncoder
    conn.setTransportOptions({ selfMute: true });
    assert.strictEqual(connLog[connLog.length - 1].selfMute, true);
    assert.strictEqual(connLog[connLog.length - 1].audioEncoder.channels, 2);

    // Mid-call preset switch must STILL push audioEncoder with new pacsize 480
    store.applyPreset("raw-low-latency");
    assert.strictEqual(connLog[connLog.length - 1].audioEncoder.pacsize, 480);
    assert.strictEqual(connLog[connLog.length - 1].selfMute, true);
  });

  // 15. CSRF / Cross-Origin POST protection
  await test("Control server blocks cross-origin POST (403) and allows localhost Origin (200)", async () => {
    const store = new ConfigStore(path.join(tmpDir, "cfg_csrf.json"));
    const ctrl = new VoiceProxyController({ setTransportOptions() {} }, store);
    const { server, url } = await startControlServer(ctrl, store, 0, { writeRuntime: false });
    try {
      const blocked = await httpJson(`${url}/api/config`, "POST", { enabled: false }, { Origin: "https://evil.example" });
      assert.strictEqual(blocked.status, 403);

      const allowed = await httpJson(`${url}/api/config`, "POST", { enabled: false }, { Origin: url });
      assert.strictEqual(allowed.status, 200);
      assert.strictEqual(allowed.json.config.enabled, false);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  // 16. Port fallback, /api/export, and /api/reset
  await test("Control server falls back cleanly on EADDRINUSE and serves /api/export & /api/reset", async () => {
    const store = new ConfigStore(path.join(tmpDir, "cfg_port.json"));
    const ctrl = new VoiceProxyController({ setTransportOptions() {} }, store);
    const blocker = http.createServer((_req, res) => res.end("busy"));
    await new Promise((r) => blocker.listen(0, "127.0.0.1", r));
    const busyPort = blocker.address().port;

    let started;
    try {
      started = await startControlServer(ctrl, store, busyPort, {
        fallbackPorts: true,
        runtimePath: path.join(tmpDir, "runtime.json"),
      });
      assert.strictEqual(started.port, busyPort + 1);

      const exp = await httpJson(`${started.url}/api/export`);
      assert.strictEqual(exp.status, 200);
      assert.strictEqual(exp.json.preset, "raw-studio");

      await httpJson(`${started.url}/api/preset`, "POST", { name: "passthrough" });
      const rst = await httpJson(`${started.url}/api/reset`, "POST", {});
      assert.strictEqual(rst.status, 200);
      assert.strictEqual(rst.json.config.preset, "raw-studio");
    } finally {
      if (started) await new Promise((r) => started.server.close(r));
      await new Promise((r) => blocker.close(r));
    }
  });

  // 17. Direct in-process __voiceProxy bridge exposed by loadDropIn (zero-CSP path for Discord menus)
  await test("loadDropIn exposes in-process __voiceProxy bridge for zero-CSP native Discord menus", () => {
    const simDir = path.join(tmpDir, "bridge_sim");
    fs.mkdirSync(simDir, { recursive: true });
    fs.writeFileSync(
      path.join(simDir, "discord_voice.node"),
      `const log = [];
      class VoiceConnection {
        setTransportOptions(o) { log.push(o); }
        destroy() {}
      }
      module.exports = { VoiceConnection, _log: log, setTransportOptions() {} };`
    );
    fs.writeFileSync(
      path.join(simDir, "index.original.js"),
      `const native = require("./discord_voice.node"); module.exports = native;`
    );

    const origNodeExt = require.extensions[".node"];
    require.extensions[".node"] = require.extensions[".js"];
    let mod;
    try {
      mod = loadDropIn(simDir, {
        configPath: path.join(tmpDir, "cfg_bridge.json"),
        startServer: false,
        watch: false,
      });
    } finally {
      require.extensions[".node"] = origNodeExt;
    }

    assert.ok(mod.__voiceProxy, "__voiceProxy bridge should be attached to exported module");
    const conn = new mod.VoiceConnection();
    conn.setTransportOptions({
      audioEncoder: { type: 120, name: "opus", freq: 48000, pacsize: 960, channels: 1, rate: 64000 },
    });
    assert.strictEqual(mod._log[0].audioEncoder.rate, 510000);

    const st = mod.__voiceProxy.getStatus();
    assert.strictEqual(st.config.preset, "raw-studio");
    assert.strictEqual(st.status.activeConnectionCount, 1);

    mod.__voiceProxy.applyPreset("raw-low-latency");
    assert.strictEqual(mod._log[mod._log.length - 1].audioEncoder.pacsize, 480);

    mod.__voiceProxy.updateConfig({ connection: { audioEncoder: { rate: 320000 }, encodingVoiceBitRate: 320000 } });
    assert.strictEqual(mod._log[mod._log.length - 1].audioEncoder.rate, 320000);

    mod.__voiceProxy.reset();
    assert.strictEqual(mod.__voiceProxy.getConfig().preset, "raw-studio");
  });

  // 18. Discord Origin CORS, Chrome Private Network Access preflight, and /discord-native-ui.js endpoint
  await test("Control server supports Discord Origin CORS, Private Network Access, and serves /discord-native-ui.js", async () => {
    const store = new ConfigStore(path.join(tmpDir, "cfg_cors.json"));
    const ctrl = new VoiceProxyController({ setTransportOptions() {} }, store);
    const { server, url } = await startControlServer(ctrl, store, 0, { writeRuntime: false });
    try {
      const preflight = await new Promise((resolve, reject) => {
        const req = http.request(
          `${url}/api/preset`,
          {
            method: "OPTIONS",
            headers: {
              Origin: "https://canary.discord.com",
              "Access-Control-Request-Method": "POST",
              "Access-Control-Request-Private-Network": "true",
            },
          },
          (res) => resolve({ status: res.statusCode, headers: res.headers })
        );
        req.on("error", reject);
        req.end();
      });
      assert.strictEqual(preflight.status, 204);
      assert.strictEqual(preflight.headers["access-control-allow-origin"], "https://canary.discord.com");
      assert.strictEqual(preflight.headers["access-control-allow-private-network"], "true");

      const allowedPost = await httpJson(
        `${url}/api/preset`,
        "POST",
        { name: "voice-clean" },
        { Origin: "https://canary.discord.com" }
      );
      assert.strictEqual(allowedPost.status, 200);
      assert.strictEqual(allowedPost.json.config.preset, "voice-clean");

      const blockedPreflight = await new Promise((resolve, reject) => {
        const req = http.request(
          `${url}/api/preset`,
          { method: "OPTIONS", headers: { Origin: "https://untrusted.example" } },
          (res) => resolve({ status: res.statusCode })
        );
        req.on("error", reject);
        req.end();
      });
      assert.strictEqual(blockedPreflight.status, 403);

      const uiScript = await new Promise((resolve, reject) => {
        http.get(`${url}/discord-native-ui.js`, (res) => {
          let body = "";
          res.on("data", (c) => (body += c));
          res.on("end", () => resolve({ status: res.statusCode, contentType: res.headers["content-type"], body }));
        }).on("error", reject);
      });
      assert.strictEqual(uiScript.status, 200);
      assert.ok(uiScript.contentType.includes("javascript"));
      assert.ok(uiScript.body.includes("createNativeController"));
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  // 19. discord-native-ui.js controller in both in-process bridge and HTTP fallback modes
  await test("discord-native-ui.js controller operates over both in-process bridge and HTTP fallback", async () => {
    const { createNativeController } = require("../src/discord-native-ui");
    const { createVoiceProxyBridge } = require("../src/dropin-index");

    const store = new ConfigStore(path.join(tmpDir, "cfg_native_ui.json"));
    const ctrl = new VoiceProxyController({ setTransportOptions() {} }, store);
    const bridge = createVoiceProxyBridge(ctrl, store, () => "http://127.0.0.1:47621");

    // In-process mode
    const uiInProc = createNativeController({ bridge });
    assert.strictEqual(uiInProc.transport.getMode(), "in-process");
    const st1 = await uiInProc.refresh();
    assert.strictEqual(st1.connected, true);
    assert.strictEqual(st1.config.preset, "raw-studio");
    await uiInProc.applyPreset("raw-low-latency");
    assert.strictEqual(uiInProc.getState().config.preset, "raw-low-latency");

    // HTTP fallback mode
    const { server, url } = await startControlServer(ctrl, store, 0, { writeRuntime: false });
    try {
      const uiHttp = createNativeController({ baseUrl: url });
      const st2 = await uiHttp.refresh();
      assert.strictEqual(st2.connected, true);
      assert.strictEqual(st2.config.preset, "raw-low-latency");
      await uiHttp.updatePatch({ connection: { audioEncoder: { rate: 256000 }, encodingVoiceBitRate: 256000 } });
      assert.strictEqual(uiHttp.getState().config.connection.audioEncoder.rate, 256000);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  // 20. install-canary.ps1 -WithNativeMenus & restore-canary.ps1 -WithNativeMenus byte-identical roundtrip
  await test("install-canary.ps1 -WithNativeMenus injects native UI into Vencord renderer.js and restores byte-identically", () => {
    const fakeVoiceDir = path.join(tmpDir, "fake_voice_native");
    const fakeVencordDir = path.join(tmpDir, "fake_vencord_dist");
    fs.mkdirSync(fakeVoiceDir, { recursive: true });
    fs.mkdirSync(fakeVencordDir, { recursive: true });

    const origIndex = '"use strict";\nmodule.exports = { voice: true };\n';
    const origRenderer = '/* stock Vencord renderer */\nconsole.log("vencord");\n';
    const indexPath = path.join(fakeVoiceDir, "index.js");
    const rendererPath = path.join(fakeVencordDir, "renderer.js");
    const rendererBak = path.join(fakeVencordDir, "renderer.js.voiceproxy.bak");
    fs.writeFileSync(indexPath, origIndex, "utf8");
    fs.writeFileSync(rendererPath, origRenderer, "utf8");

    const installScript = path.join(__dirname, "..", "scripts", "install-canary.ps1");
    const restoreScript = path.join(__dirname, "..", "scripts", "restore-canary.ps1");

    execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        installScript,
        "-CanaryVoiceDir",
        fakeVoiceDir,
        "-WithNativeMenus",
        "-VencordDistDir",
        fakeVencordDir,
      ],
      { stdio: "pipe" }
    );

    assert.strictEqual(fs.existsSync(rendererBak), true);
    assert.strictEqual(fs.readFileSync(rendererBak, "utf8"), origRenderer);
    const injectedRenderer = fs.readFileSync(rendererPath, "utf8");
    assert.ok(injectedRenderer.includes("DISCORD_VOICE_PROXY_NATIVE_UI_START"));
    assert.ok(injectedRenderer.includes("createNativeController"));
    // Verify injected renderer.js is valid JavaScript syntax
    new Function(injectedRenderer);

    execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        restoreScript,
        "-CanaryVoiceDir",
        fakeVoiceDir,
        "-WithNativeMenus",
        "-VencordDistDir",
        fakeVencordDir,
      ],
      { stdio: "pipe" }
    );

    assert.strictEqual(fs.existsSync(rendererBak), false);
    assert.strictEqual(fs.readFileSync(rendererPath, "utf8"), origRenderer);
    assert.strictEqual(fs.readFileSync(indexPath, "utf8"), origIndex);
  });

  // 21. 100% Real-time gain/pan traps, Opus SDP params, and 3-axis Signal Integrity verifier
  await test("Signal integrity verifier & real-time traps enforce 100% untouched Frequency, Distortion & Spatial", () => {
    const store = new ConfigStore(path.join(tmpDir, "cfg_integrity.json"));
    const calls = { inputVol: [], outputVol: [], localVol: [], localPan: [], connOpts: [] };
    class FakeConn {
      setTransportOptions(o) { calls.connOpts.push(o); }
      setLocalVolume(uid, v) { calls.localVol.push({ uid, v }); }
      setLocalPan(uid, l, r) { calls.localPan.push({ uid, l, r }); }
      destroy() {}
    }
    const fakeNative = {
      VoiceConnection: FakeConn,
      setTransportOptions() {},
      setInputVolume(v) { calls.inputVol.push(v); },
      setOutputVolume(v) { calls.outputVol.push(v); },
      setSidechainCompression() {},
      setVoiceChannelCountCap() {},
      setVoiceSampleRateCap() {},
    };

    const ctrl = new VoiceProxyController(fakeNative, store);
    ctrl.proxy.setTransportOptions({
      bypassSystemProcessing: false,
      echoCancellation: true,
      noiseSuppression: true,
      noiseCancellation: true,
      automaticGainControl: true,
      ducking: true,
      audioMixerOptions: { isSpatial: true, limiterEnabled: true },
    });
    const conn = new ctrl.proxy.VoiceConnection("user-1", {});
    conn.setTransportOptions({
      audioEncoder: { type: 120, name: "opus", freq: 48000, pacsize: 960, channels: 1, rate: 64000, redPayloadType: 121 },
      fec: true,
      dtx: true,
    });

    // Attempt distorting/clipping gains and skewed stereo pan
    ctrl.proxy.setInputVolume(185);
    ctrl.proxy.setOutputVolume(160);
    conn.setLocalVolume("peer-1", 200);
    conn.setLocalPan("peer-1", 0.2, 1.0);

    assert.strictEqual(calls.inputVol[calls.inputVol.length - 1], 100);
    assert.strictEqual(calls.outputVol[calls.outputVol.length - 1], 100);
    assert.strictEqual(calls.localVol[calls.localVol.length - 1].v, 100);
    assert.deepStrictEqual(calls.localPan[calls.localPan.length - 1], { uid: "peer-1", l: 1.0, r: 1.0 });

    const lastEnc = calls.connOpts[calls.connOpts.length - 1].audioEncoder;
    assert.strictEqual(lastEnc.params.stereo, "1");
    assert.strictEqual(lastEnc.params.maxplaybackrate, "48000");
    assert.strictEqual(lastEnc.params.cbr, "0");

    const stRaw = ctrl.getStatus();
    assert.strictEqual(stRaw.integrity.untouched, true);
    assert.strictEqual(stRaw.integrity.frequencyGraph.score, 100);
    assert.strictEqual(stRaw.integrity.distortion.score, 100);
    assert.strictEqual(stRaw.integrity.spatial.score, 100);

    // Switch to passthrough + distorting/mono/AEC settings -> all 3 integrity axes must drop
    store.applyPreset("passthrough");
    ctrl.proxy.setInputVolume(185);
    conn.setLocalPan("peer-1", 0.1, 1.0);
    const stDirty = ctrl.getStatus();
    assert.strictEqual(stDirty.integrity.untouched, false);
    assert.ok(stDirty.integrity.frequencyGraph.score < 100);
    assert.ok(stDirty.integrity.distortion.score < 100);
    assert.ok(stDirty.integrity.spatial.score < 100);
  });

  // 22. Real FFmpeg acoustic verification: flat 40 Hz - 18.5 kHz frequency graph, zero clipping, >40 dB stereo separation
  await test("Real FFmpeg acoustic test: 510 kbps Stereo Opus preserves 40Hz-18.5kHz frequency graph, zero clipping, >40dB spatial separation", () => {
    const ffmpeg = "C:\\ffmpeg\\ffmpeg.exe";
    if (process.env.CI && !fs.existsSync(ffmpeg)) {
      console.log("  SKIP (CI runner without C:\\ffmpeg\\ffmpeg.exe)");
      return;
    }
    assert.strictEqual(fs.existsSync(ffmpeg), true, "C:\\ffmpeg\\ffmpeg.exe must exist");

    const sr = 48000;
    const durationSec = 1;
    const totalFrames = sr * durationSec;
    const srcPcmPath = path.join(tmpDir, "acoustic_in.f32le");
    const opusPath = path.join(tmpDir, "acoustic_510k.ogg");
    const decPcmPath = path.join(tmpDir, "acoustic_out.f32le");

    // Generate 48 kHz stereo float32: Left = 40 Hz + 1 kHz + 18.5 kHz (each 0.25 amp, peak 0.75 < 1.0); Right = 0.0 (silence)
    const srcBuf = Buffer.alloc(totalFrames * 2 * 4);
    for (let i = 0; i < totalFrames; i++) {
      const t = i / sr;
      const left =
        0.25 * Math.sin(2 * Math.PI * 40 * t) +
        0.25 * Math.sin(2 * Math.PI * 1000 * t) +
        0.25 * Math.sin(2 * Math.PI * 18500 * t);
      srcBuf.writeFloatLE(left, i * 8);
      srcBuf.writeFloatLE(0.0, i * 8 + 4);
    }
    fs.writeFileSync(srcPcmPath, srcBuf);

    // Encode at exact raw-studio Opus settings (48kHz, 2ch, 510k, application=audio, VBR)
    execFileSync(
      ffmpeg,
      [
        "-y", "-f", "f32le", "-ar", "48000", "-ac", "2", "-i", srcPcmPath,
        "-c:a", "libopus", "-b:a", "510k", "-vbr", "on", "-application", "audio", "-frame_duration", "20",
        opusPath,
      ],
      { stdio: "pipe" }
    );
    // Decode back to 48 kHz stereo float32
    execFileSync(
      ffmpeg,
      ["-y", "-i", opusPath, "-f", "f32le", "-ar", "48000", "-ac", "2", decPcmPath],
      { stdio: "pipe" }
    );

    const decBuf = fs.readFileSync(decPcmPath);
    const decFrames = Math.floor(decBuf.length / 8);
    // Analyze steady-state middle 0.5s window (skip Opus encoder pre-skip / tail)
    const start = Math.floor(decFrames * 0.25);
    const len = Math.floor(decFrames * 0.5);

    function goertzelMag(buf, offset, count, targetFreq) {
      const omega = (2 * Math.PI * targetFreq) / sr;
      const coeff = 2 * Math.cos(omega);
      let q0 = 0, q1 = 0, q2 = 0;
      for (let i = 0; i < count; i++) {
        const sample = buf.readFloatLE((offset + i) * 8);
        q0 = coeff * q1 - q2 + sample;
        q2 = q1;
        q1 = q0;
      }
      return (2 / count) * Math.sqrt(q1 * q1 + q2 * q2 - q1 * q2 * coeff);
    }

    let peakL = 0, sumSqL = 0, sumSqR = 0;
    for (let i = 0; i < len; i++) {
      const l = decBuf.readFloatLE((start + i) * 8);
      const r = decBuf.readFloatLE((start + i) * 8 + 4);
      if (Math.abs(l) > peakL) peakL = Math.abs(l);
      sumSqL += l * l;
      sumSqR += r * r;
    }
    const rmsL = Math.sqrt(sumSqL / len);
    const rmsR = Math.sqrt(sumSqR / len);
    const separationDb = 20 * Math.log10(rmsL / Math.max(rmsR, 1e-9));

    const mag40 = goertzelMag(decBuf, start, len, 40);
    const mag1k = goertzelMag(decBuf, start, len, 1000);
    const mag18k5 = goertzelMag(decBuf, start, len, 18500);
    const db40 = 20 * Math.log10(mag40 / 0.25);
    const db1k = 20 * Math.log10(mag1k / 0.25);
    const db18k5 = 20 * Math.log10(mag18k5 / 0.25);

    console.log(
      `  Acoustic 510k Stereo Opus: 40Hz=${db40.toFixed(2)}dB, 1kHz=${db1k.toFixed(2)}dB, 18.5kHz=${db18k5.toFixed(2)}dB, peak=${peakL.toFixed(3)}, L/R sep=${separationDb.toFixed(1)}dB`
    );

    assert.ok(Math.abs(db40) < 1.0, `40 Hz sub-bass must stay flat (<1 dB dev), got ${db40.toFixed(2)} dB`);
    assert.ok(Math.abs(db1k) < 1.0, `1 kHz mid must stay flat (<1 dB dev), got ${db1k.toFixed(2)} dB`);
    assert.ok(Math.abs(db18k5) < 1.5, `18.5 kHz fullband must stay flat (<1.5 dB dev), got ${db18k5.toFixed(2)} dB`);
    assert.ok(peakL < 0.95, `Peak must remain unclipped (<0.95), got ${peakL.toFixed(3)}`);
    assert.ok(separationDb > 40, `Stereo L/R spatial separation must exceed 40 dB, got ${separationDb.toFixed(1)} dB`);
  });

  // 23. Exhaustive ultimate-celt-raw preset verification (all native engine & connection locks)
  await test("ultimate-celt-raw preset applies all native purity locks (QoS, callMin/Max=510k, minOutputDelay=0, inputVolume=100) with 100% integrity", () => {
    const store = new ConfigStore(path.join(tmpDir, "cfg_ultimate.json"));
    store.applyPreset("ultimate-celt-raw");
    const engLog = [];
    const connLog = [];
    class FakeConn {
      setTransportOptions(o) { connLog.push(o); }
      destroy() {}
    }
    const ctrl = new VoiceProxyController(
      { VoiceConnection: FakeConn, setTransportOptions(o) { engLog.push(o); } },
      store
    );
    ctrl.proxy.setTransportOptions({ bypassSystemProcessing: false, echoCancellation: true, inputVolume: 175 });
    const conn = new ctrl.proxy.VoiceConnection("u-ult", {});
    conn.setTransportOptions({
      audioEncoder: { type: 120, name: "opus", freq: 48000, pacsize: 960, channels: 1, rate: 64000, redPayloadType: 121 },
      qos: false,
      minimumOutputDelay: 80,
      callMinBitRate: 16000,
    });

    const effEng = engLog[engLog.length - 1];
    const effConn = connLog[connLog.length - 1];
    assert.strictEqual(effEng.bypassSystemProcessing, true);
    assert.strictEqual(effEng.inputVolume, 100);
    assert.strictEqual(effEng.windowsOutputBufferDurationMs, 20);
    assert.strictEqual(effConn.encodingBitRate, 510000);
    assert.strictEqual(effConn.encodingVoiceBitRate, 510000);
    assert.strictEqual(effConn.callMinBitRate, 510000);
    assert.strictEqual(effConn.callBitRate, 510000);
    assert.strictEqual(effConn.callMaxBitRate, 510000);
    assert.strictEqual(effConn.minimumOutputDelay, 0);
    assert.strictEqual(effConn.qos, true);
    assert.strictEqual(effConn.audioEncoder.channels, 2);
    assert.strictEqual(effConn.audioEncoder.rate, 510000);

    const st = ctrl.getStatus();
    assert.strictEqual(st.integrity.untouched, true);
    assert.strictEqual(st.integrity.overallScore, 100);
  });

  // 24. Built-in Discord Mic Test (setLoopback) automatically syncs engine/WASAPI/APM/stereo overrides
  await test("Built-in Discord Mic Test (setLoopback) syncs engine, WASAPI raw, APM bypass, and stereo cap before starting", () => {
    const store = new ConfigStore(path.join(tmpDir, "cfg_loopback.json"));
    store.applyPreset("ultimate-celt-raw");
    const order = [];
    const fakeNative = {
      setTransportOptions(o) { order.push({ fn: "setTransportOptions", bypass: o.bypassSystemProcessing, aec: o.echoCancellation, vol: o.inputVolume }); },
      setVoiceChannelCountCap(c) { order.push({ fn: "setVoiceChannelCountCap", cap: c }); },
      setVoiceSampleRateCap(r) { order.push({ fn: "setVoiceSampleRateCap", rate: r }); },
      setInputVolume(v) { order.push({ fn: "setInputVolume", vol: v }); },
      setLoopback(on) { order.push({ fn: "setLoopback", on }); },
    };
    const ctrl = new VoiceProxyController(fakeNative, store);
    ctrl.proxy.setLoopback(true, () => {});

    assert.strictEqual(ctrl.getStatus().loopbackActive, true);
    const lbIdx = order.findIndex((e) => e.fn === "setLoopback" && e.on === true);
    const engIdx = order.findIndex((e) => e.fn === "setTransportOptions");
    const capIdx = order.findIndex((e) => e.fn === "setVoiceChannelCountCap" && e.cap === 2);
    assert.ok(engIdx >= 0 && engIdx < lbIdx, "Engine DSP overrides must apply BEFORE setLoopback(true)");
    assert.ok(capIdx >= 0 && capIdx < lbIdx, "Stereo channel cap (2) must apply BEFORE setLoopback(true)");

    ctrl.proxy.setLoopback(false);
    assert.strictEqual(ctrl.getStatus().loopbackActive, false);
  });

  // 25. Electron contextBridge clone-safety check (zero JS Proxy objects or non-cloneable enumerable props)
  await test("Electron contextBridge safety: zero JS Proxy objects on addon or connection exports", () => {
    const util = require("util");
    const store = new ConfigStore(path.join(tmpDir, "cfg_bridge_safe.json"));
    class FakeConn {
      setTransportOptions() {}
      destroy() {}
    }
    const ctrl = new VoiceProxyController(
      { VoiceConnection: FakeConn, setTransportOptions() {}, getCodecSurvey() { return "{}"; } },
      store
    );
    assert.strictEqual(util.types.isProxy(ctrl.proxy), false, "Addon export must NOT be a JS Proxy");
    assert.strictEqual(util.types.isProxy(ctrl.proxy.VoiceConnection), false, "VoiceConnection ctor must NOT be a JS Proxy");
    assert.strictEqual(Object.keys(ctrl.proxy).includes("__voiceProxyController"), false, "__voiceProxyController must be non-enumerable");
    assert.strictEqual(typeof ctrl.proxy.getCodecSurvey, "function");

    const conn = new ctrl.proxy.VoiceConnection();
    assert.strictEqual(util.types.isProxy(conn), false, "Wrapped VoiceConnection must NOT be a JS Proxy");
    assert.strictEqual(typeof conn.setTransportOptions, "function");
  });

  // 26. Reversible native binary patcher (multi_channel_capture=1, high_pass_filter=0)
  await test("Native raw-audio binary patcher matches exact signatures, patches cleanly, and restores byte-identically", () => {
    const { patchNativeBinary, restoreNativeBinary, PATCHES } = require("../scripts/patch-native-raw");
    const fakeBin = path.join(tmpDir, "fake_discord_voice.node");
    const padding = Buffer.alloc(64, 0x90);
    const origBuf = Buffer.concat(PATCHES.flatMap((p) => [padding, p.find, padding]));
    fs.writeFileSync(fakeBin, origBuf);

    const patched = patchNativeBinary(fakeBin);
    assert.strictEqual(patched.patched, true);
    assert.strictEqual(patched.applied.length, PATCHES.length);
    const afterBuf = fs.readFileSync(fakeBin);
    for (const p of PATCHES) {
      assert.ok(afterBuf.includes(p.replace), `Patched binary must contain replacement for ${p.name}`);
      assert.ok(!afterBuf.includes(p.find), `Patched binary must not contain old bytes for ${p.name}`);
    }

    const restored = restoreNativeBinary(fakeBin);
    assert.strictEqual(restored.restored, true);
    assert.strictEqual(Buffer.compare(fs.readFileSync(fakeBin), origBuf), 0, "Restored binary must be byte-identical");
  });

  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log(`\nALL ${passed} TESTS PASSED.`);
}

runTests().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
