"use strict";

const fs = require("fs");
const http = require("http");
const { collectDiagnostics } = require("./diagnostics");
const { DEFAULT_RUNTIME_PATH } = require("./control-server");

function resolveBaseUrl(explicitUrl) {
  if (explicitUrl) return explicitUrl;
  if (process.env.DVP_URL) return process.env.DVP_URL;
  try {
    if (fs.existsSync(DEFAULT_RUNTIME_PATH)) {
      const rt = JSON.parse(fs.readFileSync(DEFAULT_RUNTIME_PATH, "utf8"));
      if (rt && typeof rt.url === "string") return rt.url;
    }
  } catch (_) {}
  return "http://127.0.0.1:47621";
}

function requestJson(baseUrl, pathname, method = "GET", body) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(pathname, baseUrl);
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname + parsed.search,
        method,
        headers: payload
          ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) }
          : undefined,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          try {
            resolve({ status: res.statusCode, data: JSON.parse(text) });
          } catch (_) {
            resolve({ status: res.statusCode, data: text });
          }
        });
      }
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function parseValue(raw) {
  if (raw === "true") return true;
  if (raw === "false") return false;
  if (raw === "null") return null;
  if (/^-?\d+(\.\d+)?$/.test(raw)) return Number(raw);
  return raw;
}

function buildNestedPatch(dotPath, val) {
  const keys = dotPath.split(".");
  const root = {};
  let cur = root;
  for (let i = 0; i < keys.length - 1; i++) {
    cur[keys[i]] = {};
    cur = cur[keys[i]];
  }
  cur[keys[keys.length - 1]] = val;
  return root;
}

async function runCli(argv = process.argv.slice(2), explicitUrl) {
  const baseUrl = resolveBaseUrl(explicitUrl);
  const cmd = argv[0] || "status";

  if (cmd === "diag") {
    return { status: 200, data: collectDiagnostics() };
  }
  if (cmd === "status") {
    return requestJson(baseUrl, "/api/status");
  }
  if (cmd === "events") {
    const since = argv[1] || "0";
    return requestJson(baseUrl, `/api/events?since=${encodeURIComponent(since)}`);
  }
  if (cmd === "preset") {
    const name = argv[1];
    if (!name) throw new Error("Usage: cli preset <raw-studio|raw-low-latency|voice-clean|passthrough>");
    return requestJson(baseUrl, "/api/preset", "POST", { name });
  }
  if (cmd === "reset") {
    return requestJson(baseUrl, "/api/reset", "POST", {});
  }
  if (cmd === "set") {
    const dotPath = argv[1];
    const rawVal = argv[2];
    if (!dotPath || rawVal === undefined) {
      throw new Error("Usage: cli set <dot.path> <value>");
    }
    const patch = buildNestedPatch(dotPath, parseValue(rawVal));
    return requestJson(baseUrl, "/api/config", "POST", patch);
  }
  if (cmd === "reapply") {
    return requestJson(baseUrl, "/api/reapply", "POST", {});
  }
  if (cmd === "clear") {
    return requestJson(baseUrl, "/api/events/clear", "POST", {});
  }

  throw new Error(`Unknown command: ${cmd}. Use: status | diag | preset <name> | set <path> <val> | reapply | reset | events | clear`);
}

if (require.main === module) {
  runCli()
    .then((res) => {
      console.log(JSON.stringify(res.data, null, 2));
      if (res.status >= 400) process.exit(1);
    })
    .catch((err) => {
      console.error("CLI ERROR:", err.message || err);
      process.exit(1);
    });
}

module.exports = { runCli, parseValue, buildNestedPatch, resolveBaseUrl };
