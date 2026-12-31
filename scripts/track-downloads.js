#!/usr/bin/env node
"use strict";

/**
 * GitHub Release Download Tracker for discord-voice-proxy.
 * Fetches total and per-asset download counts from the GitHub Releases API.
 *
 * Usage:
 *   node scripts/track-downloads.js
 *   node scripts/track-downloads.js --repo Cxsmo-ai/discord-voice-proxy --write stats/downloads.json
 */

const fs = require("fs");
const path = require("path");
const https = require("https");

function parseArgs(argv) {
  const out = { repo: process.env.GITHUB_REPO || "Cxsmo-ai/discord-voice-proxy", writePath: null };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === "--repo" && argv[i + 1]) out.repo = argv[++i];
    else if (argv[i] === "--write" && argv[i + 1]) out.writePath = argv[++i];
  }
  return out;
}

function fetchJson(url, token) {
  return new Promise((resolve, reject) => {
    const headers = {
      "User-Agent": "discord-voice-proxy-download-tracker",
      Accept: "application/vnd.github+json",
    };
    if (token) headers.Authorization = `Bearer ${token}`;

    https
      .get(url, { headers }, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          if (res.statusCode < 200 || res.statusCode >= 300) {
            return reject(new Error(`GitHub API ${res.statusCode}: ${data.slice(0, 300)}`));
          }
          try {
            resolve(JSON.parse(data));
          } catch (err) {
            reject(err);
          }
        });
      })
      .on("error", reject);
  });
}

async function main() {
  const { repo, writePath } = parseArgs(process.argv);
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";
  const releases = await fetchJson(`https://api.github.com/repos/${repo}/releases?per_page=100`, token);

  let totalDownloads = 0;
  const breakdown = releases.map((rel) => {
    const assets = (rel.assets || []).map((a) => ({
      name: a.name,
      downloads: a.download_count || 0,
      sizeBytes: a.size || 0,
      url: a.browser_download_url,
    }));
    const releaseTotal = assets.reduce((sum, a) => sum + a.downloads, 0);
    totalDownloads += releaseTotal;
    return {
      tag: rel.tag_name,
      name: rel.name,
      publishedAt: rel.published_at,
      totalDownloads: releaseTotal,
      assets,
    };
  });

  const report = {
    repo,
    updatedAt: new Date().toISOString(),
    totalDownloads,
    releaseCount: breakdown.length,
    releases: breakdown,
  };

  if (writePath) {
    const abs = path.resolve(writePath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, JSON.stringify(report, null, 2) + "\n", "utf8");
  }

  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
