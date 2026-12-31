"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const { PRESETS } = require("./presets");
const { collectDiagnostics } = require("./diagnostics");

const DASHBOARD_HTML_PATH = path.join(__dirname, "dashboard.html");
const NATIVE_UI_JS_PATH = path.join(__dirname, "discord-native-ui.js");
const DEFAULT_RUNTIME_PATH = path.join(__dirname, "..", "proxy-runtime.json");

const ALLOWED_DISCORD_ORIGINS = new Set([
  "https://canary.discord.com",
  "https://discord.com",
  "https://ptb.discord.com",
]);

function isAllowedOrigin(originHeader) {
  if (!originHeader) return true; // Non-browser clients (curl/CLI) omit Origin
  if (ALLOWED_DISCORD_ORIGINS.has(originHeader)) return true;
  try {
    const u = new URL(originHeader);
    return u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "::1";
  } catch (_) {
    return false;
  }
}

function buildCorsHeaders(originHeader) {
  if (!originHeader || !isAllowedOrigin(originHeader)) return {};
  return {
    "Access-Control-Allow-Origin": originHeader,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Private-Network": "true",
    Vary: "Origin",
  };
}

function sendJson(res, status, data, originHeader) {
  const body = JSON.stringify(data, null, 2);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...buildCorsHeaders(originHeader),
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 262144) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function listenOnPort(server, port) {
  return new Promise((resolve, reject) => {
    const onErr = (err) => {
      server.removeListener("listening", onListen);
      reject(err);
    };
    const onListen = () => {
      server.removeListener("error", onErr);
      resolve(server.address());
    };
    server.once("error", onErr);
    server.once("listening", onListen);
    server.listen(port, "127.0.0.1");
  });
}

async function startControlServer(controller, configStore, port = 47621, options = {}) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const pathname = url.pathname;
    const origin = req.headers.origin;

    // Handle CORS / Chrome Private Network Access preflight for Discord desktop renderer
    if (req.method === "OPTIONS") {
      if (!isAllowedOrigin(origin)) {
        sendJson(res, 403, { error: "Forbidden cross-origin preflight" });
        return;
      }
      res.writeHead(204, {
        "Cache-Control": "no-store",
        ...buildCorsHeaders(origin),
      });
      res.end();
      return;
    }

    // CSRF protection: block cross-origin POST requests from arbitrary websites
    if (req.method === "POST" && !isAllowedOrigin(origin)) {
      sendJson(res, 403, { error: "Forbidden cross-origin POST request" });
      return;
    }

    try {
      if (req.method === "GET" && pathname === "/") {
        const html = fs.readFileSync(DASHBOARD_HTML_PATH, "utf8");
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "X-Content-Type-Options": "nosniff",
        });
        res.end(html);
        return;
      }

      if (req.method === "GET" && pathname === "/discord-native-ui.js") {
        const js = fs.readFileSync(NATIVE_UI_JS_PATH, "utf8");
        res.writeHead(200, {
          "Content-Type": "application/javascript; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          ...buildCorsHeaders(origin),
        });
        res.end(js);
        return;
      }

      if (req.method === "GET" && pathname === "/api/status") {
        sendJson(res, 200, {
          status: controller.getStatus(),
          config: configStore.get(),
          presets: Object.fromEntries(
            Object.entries(PRESETS).map(([k, v]) => [k, { description: v.description }])
          ),
        }, origin);
        return;
      }

      if (req.method === "GET" && pathname === "/api/events") {
        const since = parseInt(url.searchParams.get("since") || "0", 10) || 0;
        sendJson(res, 200, { events: controller.getEvents(since) }, origin);
        return;
      }

      if (req.method === "GET" && pathname === "/api/diagnostics") {
        sendJson(res, 200, collectDiagnostics({ includeHash: false }), origin);
        return;
      }

      if (req.method === "GET" && pathname === "/api/export") {
        const body = JSON.stringify(configStore.get(), null, 2);
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Disposition": 'attachment; filename="proxy-config.json"',
          ...buildCorsHeaders(origin),
        });
        res.end(body);
        return;
      }

      if (req.method === "POST" && pathname === "/api/config") {
        const body = await readJsonBody(req);
        const { config, warnings } = configStore.update(body);
        sendJson(res, 200, { ok: true, config, warnings, status: controller.getStatus() }, origin);
        return;
      }

      if (req.method === "POST" && pathname === "/api/preset") {
        const body = await readJsonBody(req);
        const { config } = configStore.applyPreset(body.name);
        sendJson(res, 200, { ok: true, config, status: controller.getStatus() }, origin);
        return;
      }

      if (req.method === "POST" && pathname === "/api/reset") {
        const { config } = configStore.applyPreset("raw-studio");
        sendJson(res, 200, { ok: true, config, status: controller.getStatus() }, origin);
        return;
      }

      if (req.method === "POST" && pathname === "/api/events/clear") {
        controller.clearEvents();
        sendJson(res, 200, { ok: true }, origin);
        return;
      }

      if (req.method === "POST" && pathname === "/api/reapply") {
        const result = controller.reapplyAll("api-manual");
        sendJson(res, 200, { ok: true, result, status: controller.getStatus() }, origin);
        return;
      }

      sendJson(res, 404, { error: "Not found" }, origin);
    } catch (err) {
      sendJson(res, 400, { error: err.message || String(err) }, origin);
    }
  });

  const maxAttempts = options.fallbackPorts && port > 0 ? 10 : 1;
  let addr = null;
  let lastErr = null;
  for (let i = 0; i < maxAttempts; i++) {
    try {
      addr = await listenOnPort(server, port === 0 ? 0 : port + i);
      break;
    } catch (err) {
      lastErr = err;
      if (err.code !== "EADDRINUSE") throw err;
    }
  }
  if (!addr) throw lastErr;

  if (options.unref) {
    server.unref();
  }

  const result = { server, port: addr.port, url: `http://127.0.0.1:${addr.port}` };
  if (options.writeRuntime !== false && options.runtimePath !== false && port !== 0) {
    const rtPath = typeof options.runtimePath === "string" ? options.runtimePath : DEFAULT_RUNTIME_PATH;
    try {
      fs.writeFileSync(
        rtPath,
        JSON.stringify({ pid: process.pid, port: addr.port, url: result.url, startedAt: new Date().toISOString() }, null, 2),
        "utf8"
      );
    } catch (_) {}
  }

  return result;
}

module.exports = { startControlServer, isAllowedOrigin, DEFAULT_RUNTIME_PATH };
