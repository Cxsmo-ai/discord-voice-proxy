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

if (Test-Path $backupPath) {
    Copy-Item -Path $backupPath -Destination $indexPath -Force
    Remove-Item -Path $backupPath -Force
    Write-Host "Restored original index.js at $indexPath and removed backup."
} elseif (-not $WithNativeMenus -and -not $WithNativePatch) {
    throw "Backup index.original.js not found at $backupPath — nothing to restore."
}

$nodeBackup = Join-Path $CanaryVoiceDir "discord_voice.node.original"
if (Test-Path $nodeBackup) {
    $nodeBinary = Join-Path $CanaryVoiceDir "discord_voice.node"
    $patcherScript = (Resolve-Path (Join-Path $PSScriptRoot "patch-native-raw.js")).Path
    & node $patcherScript $nodeBinary --restore
}

if ($WithNativeMenus -or $VencordDistDir) {
    if (-not $VencordDistDir) {
        $VencordDistDir = Join-Path $env:APPDATA "Vencord\dist"
    }
    $rendererPath = Join-Path $VencordDistDir "renderer.js"
    $rendererBackup = Join-Path $VencordDistDir "renderer.js.voiceproxy.bak"

    if (Test-Path $rendererBackup) {
        Copy-Item -Path $rendererBackup -Destination $rendererPath -Force
        Remove-Item -Path $rendererBackup -Force
        Write-Host "Restored original Vencord renderer.js at $rendererPath and removed backup."
    } else {
        Write-Host "No Vencord renderer backup found at $rendererBackup (skipped)."
    }
}
