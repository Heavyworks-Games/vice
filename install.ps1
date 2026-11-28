<#
.SYNOPSIS
  Vice Terminal — Single-Command Windows Installer (Heavyworks)

.DESCRIPTION
  Installs Vice as a native Windows application (with custom icon, Start Menu
  search entry, Heavyworks publisher metadata, and global `vice` CLI command).

  Works both:
    1) Locally inside the cloned repo:
         .\install.ps1
    2) Remotely from GitHub via one-liner:
         irm https://raw.githubusercontent.com/OxygenButBeta/vice/main/install.ps1 | iex
       (or override repo URL with: $env:VICE_REPO_URL="https://github.com/<OWNER>/<REPO>.git"; irm ... | iex)
#>

[CmdletBinding()]
param(
  [string]$RepoUrl = $(if ($env:VICE_REPO_URL) { $env:VICE_REPO_URL } else { 'https://github.com/OxygenButBeta/vice.git' }),
  [string]$Branch = $(if ($env:VICE_BRANCH) { $env:VICE_BRANCH } else { 'main' }),
  [switch]$NoDesktopShortcut,
  [switch]$LaunchAfterInstall = $true
)

$ErrorActionPreference = 'Stop'

function Write-Step([string]$msg) {
  Write-Host "`n==> $msg" -ForegroundColor Cyan
}

function Write-Ok([string]$msg) {
  Write-Host "  [OK] $msg" -ForegroundColor Green
}

function Require-Command([string]$cmd, [string]$hint) {
  if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) {
    throw "'$cmd' bulunamadi. $hint"
  }
}

$InstallRoot = Join-Path $env:LOCALAPPDATA 'Programs\Vice'
$AppDir      = Join-Path $InstallRoot 'app'
$BinDir      = Join-Path $InstallRoot 'bin'
$SrcCacheDir = Join-Path $InstallRoot 'src'
$StartMenu   = Join-Path ([Environment]::GetFolderPath('Programs')) 'Vice.lnk'
$DesktopLnk  = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Vice.lnk'

Write-Host ""
Write-Host "  VICE — Heavyworks Terminal Setup" -ForegroundColor White
Write-Host "  Claude Code & Antigravity Unified ConPTY Hub" -ForegroundColor DarkGray
Write-Host ""

# 1) Check prerequisites
Require-Command 'node' 'Lutfen Node.js (v20+) yukleyin: https://nodejs.org'
Require-Command 'npm'  'Lutfen Node.js / npm yukleyin: https://nodejs.org'

# 2) Determine whether running inside a local Vice repo or remotely via `irm | iex`
$SourceDir = $null
$CandidateDir = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }
$PkgJson = Join-Path $CandidateDir 'package.json'

if (Test-Path $PkgJson) {
  try {
    $pkg = Get-Content $PkgJson -Raw | ConvertFrom-Json
    if ($pkg.name -eq 'vice') {
      $SourceDir = $CandidateDir
    }
  } catch {}
}

if (-not $SourceDir) {
  Require-Command 'git' 'Uzak kurulum icin Git gerekli: https://git-scm.com'
  Write-Step "Kaynak kod indiriliyor ($RepoUrl)..."
  New-Item -ItemType Directory -Force -Path $InstallRoot | Out-Null
  if (Test-Path (Join-Path $SrcCacheDir '.git')) {
    Push-Location $SrcCacheDir
    try {
      git fetch origin $Branch
      git checkout $Branch
      git pull --ff-only origin $Branch
    } finally {
      Pop-Location
    }
  } else {
    if (Test-Path $SrcCacheDir) { Remove-Item -Recurse -Force $SrcCacheDir }
    git clone --depth 1 --branch $Branch $RepoUrl $SrcCacheDir
  }
  $SourceDir = $SrcCacheDir
  Write-Ok "Kaynak hazir: $SourceDir"
} else {
  Write-Ok "Yerel proje klasoru kullaniliyor: $SourceDir"
}

# 3) Install dependencies & package native Windows Vice.exe (with custom icon + Heavyworks metadata)
Push-Location $SourceDir
try {
  $pkgInfo = Get-Content (Join-Path $SourceDir 'package.json') -Raw | ConvertFrom-Json
  $AppVersion = if ($pkgInfo.version) { [string]$pkgInfo.version } else { '0.1.0' }

  if (-not (Test-Path (Join-Path $SourceDir 'node_modules\electron\dist\electron.exe'))) {
    Write-Step "Bagimliliklar kuruluyor (npm install)..."
    npm install
    if ($LASTEXITCODE -ne 0) { throw "npm install basarisiz oldu." }
  }

  Write-Step "Vice uygulamasi paketleniyor (Vice.exe + ozel ikon)..."
  npm run pack:win
  if ($LASTEXITCODE -ne 0) { throw "npm run pack:win basarisiz oldu." }

  $UnpackedDir = Join-Path $SourceDir 'release\win-unpacked'
  $BuiltExe = Join-Path $UnpackedDir 'Vice.exe'
  if (-not (Test-Path $BuiltExe)) {
    throw "Paketlenen Vice.exe bulunamadi: $BuiltExe"
  }

  # 4) Stop running Vice instance if updating
  $running = Get-Process -Name 'Vice' -ErrorAction SilentlyContinue
  if ($running) {
    Write-Step "Acik Vice penceresi guncelleme icin kapatiliyor..."
    $running | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 600
  }

  # 5) Copy packaged app to %LOCALAPPDATA%\Programs\Vice\app
  Write-Step "Uygulama kuruluyor: $AppDir"
  New-Item -ItemType Directory -Force -Path $InstallRoot, $BinDir | Out-Null
  if (Test-Path $AppDir) { Remove-Item -Recurse -Force $AppDir }
  Copy-Item -Recurse -Force $UnpackedDir $AppDir

  $InstalledExe = Join-Path $AppDir 'Vice.exe'
  Write-Ok "Vice.exe kuruldu."

  # 6) Create CLI launcher shims (`vice` / `vice .`)
  Write-Step "Terminal komutu ('vice') kaydediliyor..."
  $ViceCmd = Join-Path $BinDir 'vice.cmd'
  @"
@echo off
set ELECTRON_RUN_AS_NODE=
start "" "$InstalledExe" %*
"@ | Set-Content -Path $ViceCmd -Encoding ASCII

  $VicePs1 = Join-Path $BinDir 'vice.ps1'
  @"
`$env:ELECTRON_RUN_AS_NODE = `$null
Start-Process -FilePath "$InstalledExe" -ArgumentList `$args
"@ | Set-Content -Path $VicePs1 -Encoding UTF8

  # Add $BinDir to User PATH (deduplicated) + refresh current session PATH
  $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  $parts = @($userPath -split ';' | Where-Object { $_ -and $_.Trim().TrimEnd('\') -ne $BinDir.TrimEnd('\') })
  $parts += $BinDir
  $newUserPath = ($parts -join ';')
  [Environment]::SetEnvironmentVariable('Path', $newUserPath, 'User')

  if (-not (($env:Path -split ';') -contains $BinDir)) {
    $env:Path = "$env:Path;$BinDir"
  }
  Write-Ok "Artik herhangi bir terminalde 'vice' veya 'vice .' yazabilirsin."

  # 7) Create Windows Start Menu & Desktop Shortcuts (Windows Search -> "vice")
  Write-Step "Baslat Menusu ve kisayollar olusturuluyor..."
  $wsh = New-Object -ComObject WScript.Shell

  $sm = $wsh.CreateShortcut($StartMenu)
  $sm.TargetPath = $InstalledExe
  $sm.WorkingDirectory = $AppDir
  $sm.IconLocation = "$InstalledExe,0"
  $sm.Description = 'Vice — Unified AI Terminal by Heavyworks'
  $sm.Save()
  Write-Ok "Baslat Menusu / Windows Arama kisayolu olusturuldu."

  if (-not $NoDesktopShortcut) {
    $dt = $wsh.CreateShortcut($DesktopLnk)
    $dt.TargetPath = $InstalledExe
    $dt.WorkingDirectory = $AppDir
    $dt.IconLocation = "$InstalledExe,0"
    $dt.Description = 'Vice — Unified AI Terminal by Heavyworks'
    $dt.Save()
    Write-Ok "Masaustu kisayolu olusturuldu."
  }

  # 8) Write uninstaller & register in Windows Apps & Features (Publisher: Heavyworks)
  $UninstallScript = Join-Path $InstallRoot 'uninstall.ps1'
  @"
`$ErrorActionPreference = 'SilentlyContinue'
Get-Process -Name 'Vice' | Stop-Process -Force
Start-Sleep -Milliseconds 500

`$binDir = '$BinDir'
`$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
`$parts = @(`$userPath -split ';' | Where-Object { `$_ -and `$_.Trim().TrimEnd('\') -ne `$binDir.TrimEnd('\') })
[Environment]::SetEnvironmentVariable('Path', (`$parts -join ';'), 'User')

Remove-Item -Force '$StartMenu'
Remove-Item -Force '$DesktopLnk'
Remove-Item -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Heavyworks.Vice' -Recurse -Force
Remove-Item -Recurse -Force '$AppDir'
Remove-Item -Recurse -Force '$BinDir'
Write-Host 'Vice kaldirildi. (~/.vice ve ~/.claude kullanici verileri korundu.)' -ForegroundColor Yellow
"@ | Set-Content -Path $UninstallScript -Encoding UTF8

  $RegPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Heavyworks.Vice'
  New-Item -Path $RegPath -Force | Out-Null
  Set-ItemProperty -Path $RegPath -Name 'DisplayName' -Value 'Vice'
  Set-ItemProperty -Path $RegPath -Name 'Publisher' -Value 'Heavyworks'
  Set-ItemProperty -Path $RegPath -Name 'DisplayVersion' -Value $AppVersion
  Set-ItemProperty -Path $RegPath -Name 'InstallLocation' -Value $AppDir
  Set-ItemProperty -Path $RegPath -Name 'DisplayIcon' -Value "$InstalledExe,0"
  Set-ItemProperty -Path $RegPath -Name 'UninstallString' -Value "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$UninstallScript`""
  Set-ItemProperty -Path $RegPath -Name 'NoModify' -Value 1 -Type DWord
  Set-ItemProperty -Path $RegPath -Name 'NoRepair' -Value 1 -Type DWord
  Write-Ok "Windows Uygulamalar & Ozellikler kaydi eklendi (Gelistirici: Heavyworks)."

  Write-Host ""
  Write-Host "  Kurulum tamamlandi!" -ForegroundColor Green
  Write-Host "  • Windows Arama'da 'Vice' yazarak acabilirsin" -ForegroundColor Gray
  Write-Host "  • Herhangi bir terminalde 'vice' veya 'vice .' yazabilirsin" -ForegroundColor Gray
  Write-Host ""

  if ($LaunchAfterInstall) {
    Start-Process -FilePath $InstalledExe
  }
} finally {
  Pop-Location
}
