# VICE - Windows Terminal Setup
# Installs the latest Vice release: downloads Vice-Setup-<version>.exe from GitHub Releases,
# checks its SHA-256 and runs it silently. Nothing is built on your PC, so Node.js, Git, Python
# and compilers are not needed.
#
#   irm https://raw.githubusercontent.com/Heavyworks-Games/vice/main/install.ps1 | iex
#   .\install.ps1 -Version 0.2.0      # a specific release
#   .\install.ps1 -NoLaunch           # do not start Vice afterwards
#
# Vice builds before 0.2 run this script from their Update button (with -RepoUrl/-Branch/-Sha):
# it moves them from the old source-built layout to the installer. Keep this header line and
# the [string]$Sha parameter: those builds check for both before running the script.

[CmdletBinding()]
param(
  [string]$Version = $(if ($env:VICE_VERSION) { $env:VICE_VERSION } else { '' }),
  [string]$Repo = 'Heavyworks-Games/vice',
  [switch]$NoLaunch,
  # Passed by the pre-0.2 in-app updater; a non-empty -Sha means "the user already confirmed".
  [string]$RepoUrl = '',
  [string]$Branch = '',
  [string]$Sha = ''
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # Invoke-WebRequest is many times faster without it

function Write-Step([string]$msg) { Write-Host "`n==> $msg" -ForegroundColor Cyan }
function Write-Ok([string]$msg) { Write-Host "  [OK] $msg" -ForegroundColor Green }

Write-Host ''
Write-Host '  VICE - Windows Terminal Setup' -ForegroundColor White
Write-Host '  A desktop terminal for Claude Code, Codex and Antigravity' -ForegroundColor DarkGray
Write-Host ''

if ([Environment]::OSVersion.Version.Major -lt 10) { throw 'Vice needs Windows 10 or 11.' }
if (-not [Environment]::Is64BitOperatingSystem) { throw 'Vice needs 64-bit Windows.' }
# Windows PowerShell 5.1 may still default to TLS 1.0, which GitHub refuses.
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

$headers = @{ 'User-Agent' = 'Vice-Installer'; 'Accept' = 'application/vnd.github+json' }
$InstallDir = Join-Path $env:LOCALAPPDATA 'Programs\Vice'

# 1) Find the release
$tag = $Version.Trim().TrimStart('v')
$api = if ($tag) { "https://api.github.com/repos/$Repo/releases/tags/v$tag" } else { "https://api.github.com/repos/$Repo/releases/latest" }
Write-Step 'Looking up the latest release...'
try {
  $release = Invoke-RestMethod -Uri $api -Headers $headers -UseBasicParsing
} catch {
  $code = $null
  try { $code = [int]$_.Exception.Response.StatusCode } catch { }
  if ($code -eq 404) { throw "No Vice release found$(if ($tag) { " for version $tag" }). See https://github.com/$Repo/releases" }
  if ($code -eq 403 -or $code -eq 429) { throw 'GitHub rate limit reached. Wait a few minutes and try again.' }
  throw "Could not reach GitHub: $($_.Exception.Message)"
}
$asset = @($release.assets | Where-Object { $_.name -match '^Vice-Setup-[0-9][0-9A-Za-z.\-]*\.exe$' }) | Select-Object -First 1
if (-not $asset) { throw "Release $($release.tag_name) has no Windows installer." }
Write-Ok "$($release.tag_name): $($asset.name) ($([math]::Round($asset.size / 1MB)) MB)"

# 2) Expected checksum: GitHub's asset digest, else the release's SHA256SUMS.txt
$expected = ''
if ($asset.digest -and ([string]$asset.digest).StartsWith('sha256:')) {
  $expected = ([string]$asset.digest).Substring(7).ToLowerInvariant()
} else {
  $sums = @($release.assets | Where-Object { $_.name -eq 'SHA256SUMS.txt' }) | Select-Object -First 1
  if ($sums) {
    $text = (Invoke-WebRequest -Uri $sums.browser_download_url -Headers @{ 'User-Agent' = 'Vice-Installer' } -UseBasicParsing).Content
    if ($text -is [byte[]]) { $text = [Text.Encoding]::ASCII.GetString($text) }
    foreach ($line in ($text -split "`r?`n")) {
      if ($line -match '^([0-9a-fA-F]{64})\s+\*?(.+)$' -and $Matches[2].Trim() -eq $asset.name) { $expected = $Matches[1].ToLowerInvariant() }
    }
  }
}
if ($expected -notmatch '^[0-9a-f]{64}$') { throw "Release $($release.tag_name) has no checksum for $($asset.name)." }

# 3) Download and verify
$work = Join-Path ([IO.Path]::GetTempPath()) ('vice-setup-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $work | Out-Null
$setup = Join-Path $work $asset.name
try {
  Write-Step 'Downloading...'
  Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $setup -Headers @{ 'User-Agent' = 'Vice-Installer' } -UseBasicParsing
  $actual = (Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($actual -ne $expected) { throw "Checksum mismatch for $($asset.name): the download is damaged or was altered." }
  Write-Ok 'Checksum verified.'

  # 4) Close a running Vice (and what still runs from its folder: terminal helpers keep files locked)
  $prefix = $InstallDir.TrimEnd('\') + '\'
  $running = @(Get-Process -ErrorAction SilentlyContinue | Where-Object {
    $_.Path -and $_.Path.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)
  })
  if ($running.Count -gt 0) {
    if (-not $Sha) {
      Write-Host ''
      Write-Host '  Vice is running. Continuing closes Vice and ALL its terminal sessions' -ForegroundColor Yellow
      Write-Host '  (Claude / Codex / shell processes in those tabs are terminated).' -ForegroundColor Yellow
      Write-Host '  Press Ctrl+C within 8 seconds to cancel...' -ForegroundColor Yellow
      Start-Sleep -Seconds 8
    }
    Write-Step 'Closing Vice...'
    $running | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 1200
  }
  # A source install's Windows 11 menu DLL lives in the install folder: release it first.
  if (Test-Path (Join-Path $InstallDir 'shell')) {
    Get-AppxPackage -Name 'ViceTerminal.ExplorerMenu' -ErrorAction SilentlyContinue | Remove-AppxPackage -ErrorAction SilentlyContinue
    Get-Process -Name dllhost -ErrorAction SilentlyContinue | Where-Object {
      try { @($_.Modules | Where-Object { $_.ModuleName -ieq 'ViceExplorerCommand.dll' }).Count -gt 0 } catch { $false }
    } | Stop-Process -Force -ErrorAction SilentlyContinue
  }

  # 5) Install (per user, no admin rights; the installer also moves pre-0.2 installs over)
  Write-Step "Installing Vice $($release.tag_name)..."
  # No --force-run: the installer would start Vice through an NSIS plugin (StdUtils.ExecShellAsUser)
  # that crashes (0xC0000005) when this runs from an elevated PowerShell. Vice is started below.
  $p = Start-Process -FilePath $setup -ArgumentList @('/S') -Wait -PassThru
  if ($p.ExitCode -ne 0) { throw "The installer failed (exit code $($p.ExitCode))." }
  $viceExe = Join-Path $InstallDir 'Vice.exe'
  if (-not (Test-Path $viceExe)) { throw "Vice.exe was not found in $InstallDir after installing." }
  Write-Ok "Installed to $InstallDir"
  if (-not $NoLaunch) {
    # Through Explorer, so Vice runs as the normal user even from an Administrator PowerShell
    # (and with the PATH the installer just updated).
    Start-Process -FilePath (Join-Path $env:WINDIR 'explorer.exe') -ArgumentList "`"$viceExe`""
  }
} finally {
  Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}

# `vice` works in this window right away (the installer updated the user PATH for new ones)
$bin = Join-Path $InstallDir 'bin'
if (-not (($env:Path -split ';') -contains $bin)) { $env:Path = "$env:Path;$bin" }

Write-Host ''
Write-Host '  Vice is installed.' -ForegroundColor Green
Write-Host "  - Start it from the Start menu ('Vice Terminal'), or run 'vice' / 'vice .' in a terminal" -ForegroundColor Gray
Write-Host '  - Updates: the Update button in Vice''s title bar' -ForegroundColor Gray
Write-Host '  - Uninstall: Settings > Apps > Installed apps > Vice' -ForegroundColor Gray
Write-Host ''
