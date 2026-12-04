# Vice Terminal - Single-Command Windows Installer
# Local:  .\install.ps1
# Remote: irm https://raw.githubusercontent.com/Heavyworks-Games/vice/main/install.ps1 | iex
# Pinned: .\install.ps1 -Sha <40-hex commit>   (used by the in-app updater)

[CmdletBinding()]
param(
  [string]$RepoUrl = $(if ($env:VICE_REPO_URL) { $env:VICE_REPO_URL } else { 'https://github.com/Heavyworks-Games/vice.git' }),
  [string]$Branch = $(if ($env:VICE_BRANCH) { $env:VICE_BRANCH } else { 'main' }),
  # Exact commit to install. When set, the source is fetched and checked out at this commit
  # (detached) instead of the moving branch tip.
  [string]$Sha = $(if ($env:VICE_SHA) { $env:VICE_SHA } else { '' }),
  [switch]$NoDesktopShortcut,
  [switch]$LaunchAfterInstall = $true
)

$ErrorActionPreference = 'Stop'

$Sha = ([string]$Sha).Trim().ToLowerInvariant()
if ($Sha -and ($Sha -notmatch '^[0-9a-f]{40}$')) {
  throw "Invalid -Sha '$Sha' (expected a full 40-character commit SHA)."
}

function Write-Step([string]$msg) {
  Write-Host "`n==> $msg" -ForegroundColor Cyan
}

function Write-Ok([string]$msg) {
  Write-Host "  [OK] $msg" -ForegroundColor Green
}

function Require-Command([string]$cmd, [string]$hint) {
  if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) {
    throw "'$cmd' not found. $hint"
  }
}

$InstallRoot = Join-Path $env:LOCALAPPDATA 'Programs\Vice'
$AppDir      = Join-Path $InstallRoot 'app'
$BinDir      = Join-Path $InstallRoot 'bin'
$SrcCacheDir = Join-Path $InstallRoot 'src'
$StartMenu   = Join-Path ([Environment]::GetFolderPath('Programs')) 'Vice Terminal.lnk'
$DesktopLnk  = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Vice Terminal.lnk'
$OldStartLnk = Join-Path ([Environment]::GetFolderPath('Programs')) 'Vice.lnk'
$OldDeskLnk  = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Vice.lnk'

Write-Host ""
Write-Host "  VICE - Windows Terminal Setup" -ForegroundColor White
Write-Host "  Claude Code & Antigravity Unified ConPTY Hub" -ForegroundColor DarkGray
Write-Host ""

# 1) Check prerequisites
Require-Command 'node' 'Please install Node.js (v20+): https://nodejs.org'
Require-Command 'npm'  'Please install Node.js / npm: https://nodejs.org'

# node-pty's native build runs `cmd /c "cd shared && GetCommitHash.bat"`. With
# NoDefaultCurrentDirectoryInExePath set (Claude Code sets it for its shells; Vice inherits it
# when started from one, and so does the in-app updater) cmd does not look in the current folder,
# the batch file is "not recognized" and `npm ci` fails. The install never needs it.
Remove-Item Env:NoDefaultCurrentDirectoryInExePath -ErrorAction SilentlyContinue

# 2) Determine whether running inside a local Vice repo or remotely via `irm | iex`
$SourceDir = $null
$CandidateDir = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }
$PkgJson = Join-Path $CandidateDir 'package.json'

# A pinned -Sha always installs from the fetched source cache, never from a local checkout.
if ((-not $Sha) -and (Test-Path $PkgJson)) {
  try {
    $pkg = Get-Content $PkgJson -Raw | ConvertFrom-Json
    if ($pkg.name -eq 'vice') {
      $SourceDir = $CandidateDir
    }
  } catch {}
}

if (-not $SourceDir) {
  Require-Command 'git' 'Git is required for remote install: https://git-scm.com'
  $FetchRef = if ($Sha) { $Sha } else { $Branch }
  Write-Step "Fetching source ($RepoUrl @ $FetchRef)..."
  New-Item -ItemType Directory -Force -Path $InstallRoot | Out-Null
  if (Test-Path (Join-Path $SrcCacheDir '.git')) {
    Push-Location $SrcCacheDir
    try {
      git remote set-url origin $RepoUrl
      if ($LASTEXITCODE -ne 0) { throw "git remote set-url failed." }
      git fetch --depth 1 origin $FetchRef
      if ($LASTEXITCODE -ne 0) { throw "git fetch failed." }
      git reset --hard FETCH_HEAD
      if ($LASTEXITCODE -ne 0) { throw "git reset failed." }
      if ($Sha) {
        git checkout -f --detach FETCH_HEAD
      } else {
        git checkout -f -B $Branch FETCH_HEAD
      }
      if ($LASTEXITCODE -ne 0) { throw "git checkout failed." }
    } finally {
      Pop-Location
    }
  } else {
    if (Test-Path $SrcCacheDir) { Remove-Item -Recurse -Force $SrcCacheDir }
    if ($Sha) {
      git init --quiet $SrcCacheDir
      if ($LASTEXITCODE -ne 0) { throw "git init failed." }
      git -C $SrcCacheDir remote add origin $RepoUrl
      if ($LASTEXITCODE -ne 0) { throw "git remote add failed." }
      git -C $SrcCacheDir fetch --depth 1 origin $Sha
      if ($LASTEXITCODE -ne 0) { throw "git fetch of commit $Sha failed." }
      git -C $SrcCacheDir checkout -f --detach FETCH_HEAD
      if ($LASTEXITCODE -ne 0) { throw "git checkout failed." }
    } else {
      git clone --depth 1 --branch $Branch $RepoUrl $SrcCacheDir
      if ($LASTEXITCODE -ne 0) { throw "git clone failed." }
    }
  }
  $SourceDir = $SrcCacheDir
  if ($Sha) {
    $ActualSha = ''
    try { $ActualSha = ([string](git -C $SourceDir rev-parse HEAD)).Trim().ToLowerInvariant() } catch {}
    if ($ActualSha -ne $Sha) {
      throw "Checked out commit '$ActualSha' does not match the requested commit '$Sha'."
    }
  }
  $HeadSha = ''
  try { $HeadSha = (git -C $SourceDir rev-parse --short HEAD).Trim() } catch {}
  Write-Ok "Source ready: $SourceDir ($HeadSha)"
} else {
  Write-Ok "Using local repository: $SourceDir"
}

# 3) Install dependencies & package native Windows Vice.exe (custom icon)
Push-Location $SourceDir
try {
  $pkgInfo = Get-Content (Join-Path $SourceDir 'package.json') -Raw | ConvertFrom-Json
  $AppVersion = if ($pkgInfo.version) { [string]$pkgInfo.version } else { '0.1.0' }

  $LockFile = Join-Path $SourceDir 'package-lock.json'
  $HashMarker = Join-Path $SourceDir 'node_modules\.vice-deps-hash'
  $ExpectedHash = if (Test-Path $LockFile) { (Get-FileHash $LockFile -Algorithm SHA256).Hash } else { '' }
  $CurrentHash = if (Test-Path $HashMarker) { (Get-Content $HashMarker -Raw).Trim() } else { '' }
  $NeedsInstall = (-not (Test-Path (Join-Path $SourceDir 'node_modules\electron\dist\electron.exe'))) -or ($ExpectedHash -and ($CurrentHash -ne $ExpectedHash))

  if ($NeedsInstall) {
    if (Test-Path $LockFile) {
      # Exact, lockfile-pinned dependency tree (no silent upgrades of transitive deps)
      Write-Step "Installing dependencies (npm ci)..."
      npm ci
      if ($LASTEXITCODE -ne 0) { throw "npm ci failed." }
    } else {
      Write-Step "Installing dependencies (npm install)..."
      npm install
      if ($LASTEXITCODE -ne 0) { throw "npm install failed." }
    }
    if ($ExpectedHash) {
      Set-Content -Path $HashMarker -Value $ExpectedHash -Encoding ASCII
    }
  }

  Write-Step "Packaging Vice (Vice.exe + custom icon)..."
  npm run pack:win
  if ($LASTEXITCODE -ne 0) { throw "npm run pack:win failed." }

  $UnpackedDir = Join-Path $SourceDir 'release\win-unpacked'
  $BuiltExe = Join-Path $UnpackedDir 'Vice.exe'
  if (-not (Test-Path $BuiltExe)) {
    throw "Packaged Vice.exe not found: $BuiltExe"
  }

  # 4) Stop running Vice instance if updating
  # node-pty helpers (OpenConsole.exe, winpty-agent.exe) outlive Vice.exe and keep files in $AppDir locked.
  $appPrefix = [IO.Path]::GetFullPath($AppDir).TrimEnd('\') + '\'
  $running = @(Get-Process -ErrorAction SilentlyContinue | Where-Object {
    $_.Name -eq 'Vice' -or ($_.Path -and $_.Path.StartsWith($appPrefix, [StringComparison]::OrdinalIgnoreCase))
  })
  if ($running.Count -gt 0) {
    if (-not $Sha) {
      # Manual run: the in-app updater (which passes -Sha) already asked the user to confirm.
      Write-Host ""
      Write-Host "  Vice is running. Continuing will close Vice and ALL its open terminal sessions" -ForegroundColor Yellow
      Write-Host "  (Claude / Codex / shell processes in those tabs will be terminated)." -ForegroundColor Yellow
      Write-Host "  Press Ctrl+C within 8 seconds to cancel..." -ForegroundColor Yellow
      Start-Sleep -Seconds 8
    }
    Write-Step "Closing running Vice instance and its terminal sessions for update..."
    $running | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 1100
  }

  # 5) Copy packaged app to %LOCALAPPDATA%\Programs\Vice\app
  Write-Step "Installing application to $AppDir"
  New-Item -ItemType Directory -Force -Path $InstallRoot, $BinDir | Out-Null
  # Only the contents are cleared: shells started from Vice inherit $AppDir as their working
  # directory, which locks the folder itself (not its files) against deletion.
  New-Item -ItemType Directory -Force -Path $AppDir | Out-Null
  for ($try = 0; $try -lt 8; $try++) {
    $left = @(Get-ChildItem -LiteralPath $AppDir -Force -ErrorAction SilentlyContinue)
    if ($left.Count -eq 0) { break }
    $left | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 750
  }
  if (@(Get-ChildItem -LiteralPath $AppDir -Force -ErrorAction SilentlyContinue).Count -gt 0) {
    throw "Could not clear previous install at $AppDir (files in use). Close Vice and re-run the installer."
  }
  # Copying the folder onto an existing $AppDir would nest it as $AppDir\win-unpacked; copy its contents instead.
  Copy-Item -Recurse -Force (Join-Path $UnpackedDir '*') $AppDir

  $InstalledExe = Join-Path $AppDir 'Vice.exe'
  if (-not (Test-Path $InstalledExe)) {
    throw "Install failed: $InstalledExe not found after copy."
  }
  Write-Ok "Vice.exe installed."

  # 5b) Windows 11 right-click menu (sparse MSIX + IExplorerCommand DLL). Optional: needs Rust +
  # Windows SDK; one UAC prompt the first time. On failure the classic menu (Shift+right-click) stays.
  $Win11Menu = Join-Path $SourceDir 'scripts\win11-explorer-menu.ps1'
  if (Test-Path $Win11Menu) {
    Write-Step "Setting up the Windows 11 Explorer menu..."
    try {
      & $Win11Menu -Action Install -SourceDir $SourceDir -InstallRoot $InstallRoot
    } catch {
      Write-Host "  [win11 menu] skipped: $($_.Exception.Message)" -ForegroundColor Yellow
    }
  }

  # 6) Create detached CLI launcher shims (`vice` / `vice .`)
  Write-Step "Registering 'vice' terminal command..."
  # Vice is started with the home folder as its process cwd (so nothing is ever resolved from a
  # project folder); the caller's folder is passed as --launch-cwd for `vice .` / relative args.
  $ViceCmd = Join-Path $BinDir 'vice.cmd'
  @"
@echo off
set ELECTRON_RUN_AS_NODE=
start "" /D "%USERPROFILE%" "$InstalledExe" "--launch-cwd=%CD%\." %*
exit /b 0
"@ | Set-Content -Path $ViceCmd -Encoding ASCII

  $VicePs1 = Join-Path $BinDir 'vice.ps1'
  @"
`$env:ELECTRON_RUN_AS_NODE = `$null
`$launchCwd = (Get-Location -PSProvider FileSystem).ProviderPath
`$psi = New-Object System.Diagnostics.ProcessStartInfo
`$psi.FileName = "$InstalledExe"
`$psi.WorkingDirectory = `$env:USERPROFILE
`$psi.UseShellExecute = `$true
`$parts = @('"--launch-cwd=' + `$launchCwd.TrimEnd('\') + '\."')
if (`$args.Count -gt 0) {
  `$parts += @(`$args | ForEach-Object { if (`$_ -match '\s') { '"' + (`$_ -replace '"','\"') + '"' } else { `$_ } })
}
`$psi.Arguments = (`$parts -join ' ')
[System.Diagnostics.Process]::Start(`$psi) | Out-Null
"@ | Set-Content -Path $VicePs1 -Encoding ASCII

  # Add $BinDir to User PATH (deduplicated) + refresh current session PATH
  $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  $parts = @($userPath -split ';' | Where-Object { $_ -and $_.Trim().TrimEnd('\') -ne $BinDir.TrimEnd('\') })
  $parts += $BinDir
  $newUserPath = ($parts -join ';')
  [Environment]::SetEnvironmentVariable('Path', $newUserPath, 'User')

  if (-not (($env:Path -split ';') -contains $BinDir)) {
    $env:Path = "$env:Path;$BinDir"
  }
  Write-Ok "You can now run 'vice' or 'vice .' from any terminal."

  # 7) Create Windows Start Menu & Desktop Shortcuts (Windows Search -> "Vice Terminal")
  Write-Step "Creating Start Menu and Desktop shortcuts..."
  if (Test-Path $OldStartLnk) { Remove-Item -Force $OldStartLnk -ErrorAction SilentlyContinue }
  if (Test-Path $OldDeskLnk) { Remove-Item -Force $OldDeskLnk -ErrorAction SilentlyContinue }
  $wsh = New-Object -ComObject WScript.Shell

  $sm = $wsh.CreateShortcut($StartMenu)
  $sm.TargetPath = $InstalledExe
  $sm.WorkingDirectory = $env:USERPROFILE
  $sm.IconLocation = "$InstalledExe,0"
  $sm.Description = 'Vice Terminal'
  $sm.Save()
  Write-Ok "Start Menu / Windows Search shortcut created (Vice Terminal)."

  if (-not $NoDesktopShortcut) {
    $dt = $wsh.CreateShortcut($DesktopLnk)
    $dt.TargetPath = $InstalledExe
    $dt.WorkingDirectory = $env:USERPROFILE
    $dt.IconLocation = "$InstalledExe,0"
    $dt.Description = 'Vice Terminal'
    $dt.Save()
    Write-Ok "Desktop shortcut created (Vice Terminal)."
  }

  # 8) Write uninstaller & register in Windows Apps & Features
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
Remove-Item -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Vice.Terminal' -Recurse -Force
# Explorer right-click "Vice" menu (registered by the app)
Remove-Item -Path 'HKCU:\Software\Classes\Directory\shell\Vice' -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item -Path 'HKCU:\Software\Classes\Directory\Background\shell\Vice' -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item -Path 'HKCU:\Software\Classes\Drive\shell\Vice' -Recurse -Force -ErrorAction SilentlyContinue
Get-AppxPackage -Name 'ViceTerminal.ExplorerMenu' -ErrorAction SilentlyContinue | Remove-AppxPackage -ErrorAction SilentlyContinue
Remove-Item -Recurse -Force (Join-Path '$InstallRoot' 'shell') -ErrorAction SilentlyContinue
Remove-Item -Recurse -Force '$AppDir'
Remove-Item -Recurse -Force '$BinDir'
Write-Host 'Vice uninstalled. (~/.vice and ~/.claude user data preserved.)' -ForegroundColor Yellow
"@ | Set-Content -Path $UninstallScript -Encoding ASCII

  $RegPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Vice.Terminal'
  New-Item -Path $RegPath -Force | Out-Null
  Set-ItemProperty -Path $RegPath -Name 'DisplayName' -Value 'Vice Terminal'
  Set-ItemProperty -Path $RegPath -Name 'Publisher' -Value 'Vice Terminal'
  Set-ItemProperty -Path $RegPath -Name 'DisplayVersion' -Value $AppVersion
  Set-ItemProperty -Path $RegPath -Name 'InstallLocation' -Value $AppDir
  Set-ItemProperty -Path $RegPath -Name 'DisplayIcon' -Value "$InstalledExe,0"
  Set-ItemProperty -Path $RegPath -Name 'UninstallString' -Value "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$UninstallScript`""
  Set-ItemProperty -Path $RegPath -Name 'NoModify' -Value 1 -Type DWord
  Set-ItemProperty -Path $RegPath -Name 'NoRepair' -Value 1 -Type DWord
  Write-Ok "Registered in Windows Apps & Features."

  Write-Host ""
  Write-Host "  Installation complete!" -ForegroundColor Green
  Write-Host "  - Open from Windows Search by typing 'Vice'" -ForegroundColor Gray
  Write-Host "  - Or run 'vice' / 'vice .' in any terminal" -ForegroundColor Gray
  Write-Host ""

  if ($LaunchAfterInstall) {
    Start-Process -FilePath $InstalledExe
  }
} finally {
  Pop-Location
}
