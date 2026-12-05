<#
.SYNOPSIS
  Packages the Badge Badger UXP plugin folder into a distributable .ccx file.

.DESCRIPTION
  A .ccx is simply a ZIP archive with manifest.json at its root. This script
  zips the plugin folder's contents and renames the result to .ccx. Re-running
  overwrites the previous package.

.PARAMETER PluginFolder
  The plugin source folder (must contain manifest.json).
  Defaults to the folder containing this script.

.PARAMETER OutputPath
  Where to write the .ccx. Defaults to "<name>-<version>.ccx" next to this
  script, using the name/version from manifest.json.

.EXAMPLE
  .\compile-plugin.ps1
  .\compile-plugin.ps1 -PluginFolder C:\path\to\plugin -OutputPath C:\out\plugin.ccx
#>
param(
    [string]$PluginFolder = $PSScriptRoot,
    [string]$OutputPath
)

$ErrorActionPreference = 'Stop'

$manifestPath = Join-Path $PluginFolder 'manifest.json'
if (-not (Test-Path $manifestPath)) {
    throw "No manifest.json in '$PluginFolder' - is that the right plugin folder?"
}
$manifest = Get-Content $manifestPath -Raw | ConvertFrom-Json
if (-not $manifest.id -or -not $manifest.name -or -not $manifest.main -or -not $manifest.version) {
    throw "manifest.json is missing one of the required fields: id, name, main, version."
}
Write-Host "Plugin: $($manifest.name) ($($manifest.id)) v$($manifest.version)"

if (-not $OutputPath) {
    $safeName = ($manifest.name -replace '[^\w\-]', '-').ToLower()
    $OutputPath = Join-Path $PSScriptRoot "$safeName-$($manifest.version).ccx"
}

# Exclude dev-only files so the package contains just the plugin itself
# (and never swallows a previously built .ccx).
$excludeDirs = @('tests', 'sample', 'node_modules', '.git', '.vscode')
$excludeExts = @('.ps1', '.ccx', '.md')
$items = Get-ChildItem -Path $PluginFolder | Where-Object {
    $excludeDirs -notcontains $_.Name -and $excludeExts -notcontains $_.Extension
}
if (-not $items) {
    throw "Nothing to package in '$PluginFolder'."
}

# Compress-Archive insists on a .zip extension, so build a temp zip first.
$tempZip = Join-Path $env:TEMP ("ccx-pack-" + [guid]::NewGuid().ToString() + ".zip")
try {
    Compress-Archive -Path $items.FullName -DestinationPath $tempZip -Force
    Move-Item $tempZip $OutputPath -Force
}
finally {
    if (Test-Path $tempZip) { Remove-Item $tempZip -Force }
}

$size = [math]::Round((Get-Item $OutputPath).Length / 1KB, 1)
Write-Host ""
Write-Host "Packaged to: $OutputPath ($size KB)" -ForegroundColor Green
Write-Host "Install it with install-plugin.ps1, or double-click it on a machine with Creative Cloud."
pause