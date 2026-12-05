<#
.SYNOPSIS
  Installs a UXP .ccx plugin package into Photoshop without Creative Cloud.

.DESCRIPTION
  A .ccx is a ZIP archive. This script extracts it into the per-user UXP
  plugin folder (%APPDATA%\Adobe\UXP\Plugins\External\<plugin-id>), where
  Photoshop discovers it on next launch. Re-running updates an existing
  install in place.

.PARAMETER CcxPath
  Path to the .ccx file. Defaults to the first .ccx found next to this script.

.EXAMPLE
  .\install-plugin.ps1
  .\install-plugin.ps1 -CcxPath "C:\path\to\plugin.ccx"
#>
param(
    [string]$CcxPath
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem

# --- Locate the .ccx ---------------------------------------------------------
if (-not $CcxPath) {
    $found = Get-ChildItem -Path $PSScriptRoot -Filter *.ccx |
        Sort-Object LastWriteTime -Descending |
        Select-Object -First 1
    if (-not $found) {
        throw "No .ccx file found next to the script. Pass one with -CcxPath."
    }
    $CcxPath = $found.FullName
}
if (-not (Test-Path -LiteralPath $CcxPath -PathType Leaf)) {
    throw "CCX package not found: '$CcxPath'"
}
$CcxPath = (Resolve-Path $CcxPath).Path
Write-Host "Package: $CcxPath"

# --- Read manifest.json from inside the archive ------------------------------
$zip = [System.IO.Compression.ZipFile]::OpenRead($CcxPath)
try {
    $entry = $zip.Entries |
        Where-Object { $_.FullName -replace '\\', '/' -eq 'manifest.json' } |
        Select-Object -First 1
    if (-not $entry) {
        throw "manifest.json not found at the root of the archive - not a valid UXP package."
    }
    $reader = New-Object System.IO.StreamReader($entry.Open())
    try {
        $manifest = $reader.ReadToEnd() | ConvertFrom-Json
    }
    finally {
        $reader.Dispose()
    }

    $missingFields = @('id', 'name', 'main', 'version') |
        Where-Object { -not $manifest.PSObject.Properties[$_] -or -not $manifest.$_ }
    if ($missingFields.Count) {
        throw "manifest.json is missing required fields: $($missingFields -join ', ')."
    }
    if ($manifest.id -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]*$') {
        throw "Manifest id '$($manifest.id)' is not safe for use as an install folder name."
    }

    $mainPath = ($manifest.main -replace '\\', '/').TrimStart('/')
    $mainEntry = $zip.Entries |
        Where-Object { $_.FullName -replace '\\', '/' -eq $mainPath } |
        Select-Object -First 1
    if (-not $mainEntry) {
        throw "Manifest main entry '$($manifest.main)' was not found in the archive."
    }
}
finally {
    $zip.Dispose()
}

$pluginId = $manifest.id
$pluginName = $manifest.name
$pluginVersion = $manifest.version
if (-not $pluginId) { throw "Manifest has no 'id' field." }
Write-Host "Plugin:  $pluginName ($pluginId) v$pluginVersion"

# --- Warn if Photoshop is running --------------------------------------------
if (Get-Process -Name Photoshop -ErrorAction SilentlyContinue) {
    Write-Warning "Photoshop is running. The plugin will only appear after you restart Photoshop."
}

# --- Extract into the per-user UXP plugin folder ------------------------------
$destRoot = Join-Path $env:APPDATA 'Adobe\UXP\Plugins\External'
$dest = Join-Path $destRoot $pluginId
New-Item -ItemType Directory -Path $destRoot -Force | Out-Null

$staging = Join-Path $destRoot ('.$' + $pluginId + '-' + [guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $staging -Force | Out-Null
try {
    [System.IO.Compression.ZipFile]::ExtractToDirectory($CcxPath, $staging)

    if (Test-Path -LiteralPath $dest) {
        Write-Host "Removing previous install at $dest"
        Remove-Item -LiteralPath $dest -Recurse -Force
    }
    Move-Item -LiteralPath $staging -Destination $dest
}
finally {
    if (Test-Path -LiteralPath $staging) {
        Remove-Item -LiteralPath $staging -Recurse -Force
    }
}

Write-Host ""
Write-Host "Installed to: $dest" -ForegroundColor Green
Write-Host "Restart Photoshop, then look for '$pluginName' under the Plugins menu."
pause