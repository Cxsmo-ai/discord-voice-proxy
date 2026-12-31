param(
    [string]$CanaryVoiceDir = "",
    [string]$VencordDistDir = ""
)

$ErrorActionPreference = "Stop"
$installScript = Join-Path $PSScriptRoot "install-canary.ps1"
$argsList = @("-WithNativeMenus", "-WithNativePatch")
if ($CanaryVoiceDir) { $argsList += @("-CanaryVoiceDir", $CanaryVoiceDir) }
if ($VencordDistDir) { $argsList += @("-VencordDistDir", $VencordDistDir) }

Write-Host "Installing VoiceProxyNative for Vencord (auto-server + native Discord menus + raw stereo APM patch)..." -ForegroundColor Cyan
& $installScript @argsList
