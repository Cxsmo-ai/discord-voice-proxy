param(
    [string]$Version = "v1.0.0"
)

$ErrorActionPreference = "Stop"

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$distDir = Join-Path $repoRoot "dist"
$stageFull = Join-Path $distDir "stage-full"
$stageVencord = Join-Path $distDir "stage-vencord"

if (Test-Path $distDir) {
    Remove-Item -Path $distDir -Recurse -Force
}
New-Item -ItemType Directory -Path $stageFull -Force | Out-Null
New-Item -ItemType Directory -Path $stageVencord -Force | Out-Null

# 1. Full Windows drop-in proxy + native Discord menu bundle
$fullItems = @(
    "src",
    "scripts",
    "vencord-plugin",
    "package.json",
    "proxy-config.json",
    "README.md",
    "LICENSE",
    "CHANGELOG.md"
)
foreach ($item in $fullItems) {
    $srcPath = Join-Path $repoRoot $item
    if (Test-Path $srcPath) {
        Copy-Item -Path $srcPath -Destination (Join-Path $stageFull $item) -Recurse -Force
    }
}

$fullZip = Join-Path $distDir "discord-voice-proxy-$Version-windows.zip"
Compress-Archive -Path (Join-Path $stageFull "*") -DestinationPath $fullZip -Force

# 2. Standalone Vencord / Equicord userplugin bundle
$pluginSrc = Join-Path $repoRoot "vencord-plugin\voiceProxyNative"
Copy-Item -Path $pluginSrc -Destination (Join-Path $stageVencord "voiceProxyNative") -Recurse -Force
$vencordZip = Join-Path $distDir "voiceProxyNative-vencord-plugin-$Version.zip"
Compress-Archive -Path (Join-Path $stageVencord "*") -DestinationPath $vencordZip -Force

# Cleanup staging dirs
Remove-Item -Path $stageFull -Recurse -Force
Remove-Item -Path $stageVencord -Recurse -Force

# 3. Generate SHA256SUMS.txt
$sums = @()
foreach ($file in @($fullZip, $vencordZip)) {
    $hash = (Get-FileHash -Path $file -Algorithm SHA256).Hash.ToLower()
    $name = Split-Path -Path $file -Leaf
    $sums += "$hash  $name"
}
$sumsPath = Join-Path $distDir "SHA256SUMS.txt"
[System.IO.File]::WriteAllText($sumsPath, ($sums -join "`n") + "`n", [System.Text.UTF8Encoding]::new($false))

Write-Host "Built release assets in ${distDir}:"
Get-ChildItem -Path $distDir | ForEach-Object { Write-Host "  - $($_.Name) ($($_.Length) bytes)" }
