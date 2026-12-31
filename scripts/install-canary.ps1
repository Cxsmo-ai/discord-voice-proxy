param(
    [string]$CanaryVoiceDir = "",
    [switch]$WithNativeMenus = $false,
    [switch]$WithNativePatch = $false,
    [string]$VencordDistDir = ""
)

$ErrorActionPreference = "Stop"

if (-not $CanaryVoiceDir) {
    $canaryRoot = Join-Path $env:LOCALAPPDATA "DiscordCanary"
    $latest = Get-ChildItem -Path $canaryRoot -Directory -Filter "app-*" |
        Sort-Object Name -Descending |
        Select-Object -First 1
    if (-not $latest) {
        throw "Could not find DiscordCanary app-* directory under $canaryRoot"
    }
    $mod = Get-ChildItem -Path (Join-Path $latest.FullName "modules") -Directory -Filter "discord_voice-*" |
        Sort-Object Name -Descending |
        Select-Object -First 1
    if (-not $mod) {
        throw "Could not find discord_voice-* module under $($latest.FullName)\modules"
    }
    $CanaryVoiceDir = Join-Path $mod.FullName "discord_voice"
}

$indexPath = Join-Path $CanaryVoiceDir "index.js"
$backupPath = Join-Path $CanaryVoiceDir "index.original.js"
$proxyLoader = (Resolve-Path (Join-Path $PSScriptRoot "..\src\dropin-index.js")).Path

if (-not (Test-Path $indexPath)) {
    throw "index.js not found at $indexPath"
}

if (-not (Test-Path $backupPath)) {
    Copy-Item -Path $indexPath -Destination $backupPath -Force
    Write-Host "Backed up original index.js -> $backupPath"
} else {
    Write-Host "Backup already exists at $backupPath (preserved)."
}

$escapedLoader = $proxyLoader.Replace('\', '\\')
$shim = @"
"use strict";
// Installed by discord-voice-proxy (reversible via scripts/restore-canary.ps1)
const { loadDropIn } = require("$escapedLoader");
module.exports = loadDropIn(__dirname);
"@

Set-Content -Path $indexPath -Value $shim -Encoding UTF8
Write-Host "Installed drop-in proxy loader into: $indexPath"

if ($WithNativePatch) {
    $nodeBinary = Join-Path $CanaryVoiceDir "discord_voice.node"
    $patcherScript = (Resolve-Path (Join-Path $PSScriptRoot "patch-native-raw.js")).Path
    & node $patcherScript $nodeBinary
    if ($LASTEXITCODE -ne 0) {
        throw "Native raw-audio binary patch failed."
    }
}

if ($WithNativeMenus) {
    if (-not $VencordDistDir) {
        $VencordDistDir = Join-Path $env:APPDATA "Vencord\dist"
    }
    $rendererPath = Join-Path $VencordDistDir "renderer.js"
    $rendererBackup = Join-Path $VencordDistDir "renderer.js.voiceproxy.bak"
    $nativeUiPath = (Resolve-Path (Join-Path $PSScriptRoot "..\src\discord-native-ui.js")).Path

    if (-not (Test-Path $rendererPath)) {
        throw "Vencord renderer.js not found at $rendererPath. Pass -VencordDistDir or use vencord-plugin/voiceProxyNative."
    }

    if (-not (Test-Path $rendererBackup)) {
        Copy-Item -Path $rendererPath -Destination $rendererBackup -Force
        Write-Host "Backed up original Vencord renderer.js -> $rendererBackup"
    } else {
        Write-Host "Vencord renderer backup already exists at $rendererBackup (preserved)."
    }

    $marker = "// === DISCORD_VOICE_PROXY_NATIVE_UI_START ==="
    $baseContent = Get-Content -Path $rendererBackup -Raw -Encoding UTF8
    $uiSource = Get-Content -Path $nativeUiPath -Raw -Encoding UTF8

    $injectedBlock = @"

$marker
;(function(){try{if(globalThis.__DISCORD_VOICE_PROXY_UI_INJECTED__)return;globalThis.__DISCORD_VOICE_PROXY_UI_INJECTED__=true;
$uiSource
}catch(e){console.warn("[discord-voice-proxy] native UI init failed:",e);}})();
// === DISCORD_VOICE_PROXY_NATIVE_UI_END ===
"@

    [System.IO.File]::WriteAllText($rendererPath, $baseContent + $injectedBlock, [System.Text.UTF8Encoding]::new($false))
    Write-Host "Injected native Discord menu & settings UI into: $rendererPath"
}

Write-Host "Restart Discord Canary, then use Discord Settings -> Voice Proxy DSP (Ctrl+Shift+V) or http://127.0.0.1:47621."
