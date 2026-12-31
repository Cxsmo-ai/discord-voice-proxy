param(
    [string]$CanaryVoiceDir = "",
    [string]$VencordDistDir = ""
)

$ErrorActionPreference = "Stop"
$restoreScript = Join-Path $PSScriptRoot "restore-canary.ps1"
$argsList = @("-WithNativeMenus", "-WithNativePatch")
if ($CanaryVoiceDir) { $argsList += @("-CanaryVoiceDir", $CanaryVoiceDir) }
if ($VencordDistDir) { $argsList += @("-VencordDistDir", $VencordDistDir) }

Write-Host "Restoring Vencord & Discord back to stock (byte-identical backups)..." -ForegroundColor Yellow
& $restoreScript @argsList
