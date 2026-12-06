# Build Vice from this checkout and install it exactly like a release (for developers).
#
#   npm run install:dev
#   .\scripts\install-dev.ps1 [-SkipWin11Menu] [-NoLaunch]
#
# Needs Node.js 20+ (npm). node-pty ships prebuilt binaries, so Python and the C++ build tools
# are not needed. Steps: npm ci (when package-lock.json changed), npm run dist (NSIS installer in
# release\), run it silently, then (Windows 11, optional) build the packaged Explorer menu, which
# needs Rust and the Windows SDK and falls back to the classic menu without them.

[CmdletBinding()]
param(
  [switch]$SkipWin11Menu,
  [switch]$NoLaunch
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$InstallDir = Join-Path $env:LOCALAPPDATA 'Programs\Vice'

function Write-Step([string]$msg) { Write-Host "`n==> $msg" -ForegroundColor Cyan }

if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { throw 'npm not found: install Node.js 20+ (https://nodejs.org).' }
# node-pty's install script runs `cmd /c "cd shared && GetCommitHash.bat"`; with this variable set
# (Claude Code sets it for its shells, Vice inherits it) cmd won't run batch files from the cwd.
Remove-Item Env:NoDefaultCurrentDirectoryInExePath -ErrorAction SilentlyContinue

Push-Location $Root
try {
  $version = (Get-Content (Join-Path $Root 'package.json') -Raw | ConvertFrom-Json).version

  # 1) Dependencies, only when the lockfile changed since the last install
  $lock = Join-Path $Root 'package-lock.json'
  $marker = Join-Path $Root 'node_modules\.vice-deps-hash'
  $want = (Get-FileHash $lock -Algorithm SHA256).Hash
  $have = if (Test-Path $marker) { (Get-Content $marker -Raw).Trim() } else { '' }
  if ($have -ne $want -or -not (Test-Path (Join-Path $Root 'node_modules\electron\dist\electron.exe'))) {
    Write-Step 'Installing dependencies (npm ci)...'
    npm ci
    if ($LASTEXITCODE -ne 0) { throw 'npm ci failed.' }
    Set-Content -Path $marker -Value $want -Encoding ASCII
  }

  # 2) Installer
  Write-Step "Building Vice $version (npm run dist)..."
  npm run dist
  if ($LASTEXITCODE -ne 0) { throw 'npm run dist failed.' }
  $setup = Join-Path $Root "release\Vice-Setup-$version.exe"
  if (-not (Test-Path $setup)) { throw "Installer not found: $setup" }

  # 3) Close Vice and whatever still runs from its folder (terminal helpers keep files locked)
  $prefix = $InstallDir.TrimEnd('\') + '\'
  $running = @(Get-Process -ErrorAction SilentlyContinue | Where-Object {
    $_.Path -and $_.Path.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)
  })
  if ($running.Count -gt 0) {
    Write-Host ''
    Write-Host '  Vice is running. Continuing closes Vice and ALL its terminal sessions.' -ForegroundColor Yellow
    Write-Host '  Press Ctrl+C within 8 seconds to cancel...' -ForegroundColor Yellow
    Start-Sleep -Seconds 8
    $running | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 1200
  }
  if (Test-Path (Join-Path $InstallDir 'shell')) {
    # The Windows 11 menu DLL is loaded by a dllhost surrogate: release it so the update can replace the folder.
    Get-AppxPackage -Name 'ViceTerminal.ExplorerMenu' -ErrorAction SilentlyContinue | Remove-AppxPackage -ErrorAction SilentlyContinue
    Get-Process -Name dllhost -ErrorAction SilentlyContinue | Where-Object {
      try { @($_.Modules | Where-Object { $_.ModuleName -ieq 'ViceExplorerCommand.dll' }).Count -gt 0 } catch { $false }
    } | Stop-Process -Force -ErrorAction SilentlyContinue
  }

  # 4) Install silently (same per-user layout as a release)
  Write-Step "Installing to $InstallDir..."
  $p = Start-Process -FilePath $setup -ArgumentList @('/S') -Wait -PassThru
  if ($p.ExitCode -ne 0) { throw "The installer failed (exit code $($p.ExitCode))." }
  $exe = Join-Path $InstallDir 'Vice.exe'
  if (-not (Test-Path $exe)) { throw "Vice.exe not found in $InstallDir after installing." }

  # 5) Windows 11 packaged Explorer menu (optional; needs Rust + Windows SDK)
  if (-not $SkipWin11Menu) {
    Write-Step 'Windows 11 Explorer menu...'
    try {
      & (Join-Path $PSScriptRoot 'win11-explorer-menu.ps1') -Action Install -SourceDir $Root -InstallRoot $InstallDir
    } catch {
      Write-Host "  [win11 menu] skipped: $($_.Exception.Message)" -ForegroundColor Yellow
    }
  }

  Write-Host "`n  Vice $version installed from source." -ForegroundColor Green
  if (-not $NoLaunch) { Start-Process -FilePath $exe -WorkingDirectory $env:USERPROFILE }
} finally {
  Pop-Location
}
