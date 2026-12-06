# Vice Terminal - Windows 11 File Explorer context menu (sparse MSIX + IExplorerCommand DLL)
#
#   .\win11-explorer-menu.ps1 -Action Install   -SourceDir <repo> [-InstallRoot <dir>]
#   .\win11-explorer-menu.ps1 -Action Uninstall [-InstallRoot <dir>]
#
# Windows 11's new right-click menu only shows packaged extensions, so the classic registry verbs
# Vice writes appear only under "Show more options". This script:
#   1. builds native\explorer-command (Rust cdylib) -> ViceExplorerCommand.dll
#   2. copies it to <InstallRoot>\shell\<hash>\ (versioned: Explorer keeps the DLL loaded/locked)
#   3. generates a sparse package manifest (external location = <InstallRoot>), packs + signs it
#      with a per-user self-signed certificate whose private key never leaves Cert:\CurrentUser\My
#   4. trusts that certificate in LocalMachine\TrustedPeople (one UAC prompt, first time only)
#   5. registers the package for the current user (Add-AppxPackage -ExternalLocation)
# Every step degrades gracefully: on failure the classic (Shift+right-click) menu keeps working.

[CmdletBinding()]
param(
  [ValidateSet('Install', 'Uninstall')]
  [string]$Action = 'Install',
  [string]$SourceDir = (Split-Path -Parent $PSScriptRoot),
  [string]$InstallRoot = (Join-Path $env:LOCALAPPDATA 'Programs\Vice'),
  [string]$DllPath = ''
)

$ErrorActionPreference = 'Stop'

$PackageName  = 'ViceTerminal.ExplorerMenu'
$Publisher    = 'CN=Vice Terminal Local'
$Clsid        = '7B3E9A54-2C1D-4F8A-9E6B-5D0C3A1F8E27'   # must match native\explorer-command\src\lib.rs
$ShellDir     = Join-Path $InstallRoot 'shell'
$MsixPath     = Join-Path $ShellDir 'ViceExplorerMenu.msix'
$MarkerPath   = Join-Path $ShellDir 'win11-menu.json'

function Info([string]$m) { Write-Host "  [win11 menu] $m" -ForegroundColor DarkCyan }
function Warn([string]$m) { Write-Host "  [win11 menu] $m" -ForegroundColor Yellow }

function Remove-ClassicMenu {
  foreach ($k in 'Directory\shell\Vice', 'Directory\Background\shell\Vice', 'Drive\shell\Vice') {
    Remove-Item -Path "HKCU:\Software\Classes\$k" -Recurse -Force -ErrorAction SilentlyContinue
  }
}

if ($Action -eq 'Uninstall') {
  Get-AppxPackage -Name $PackageName -ErrorAction SilentlyContinue | Remove-AppxPackage -ErrorAction SilentlyContinue
  Remove-Item -Recurse -Force $ShellDir -ErrorAction SilentlyContinue
  Info 'Explorer menu package removed.'
  return
}

if ([Environment]::OSVersion.Version.Build -lt 22000) {
  Info 'Windows 10 detected: the classic right-click menu is used (no package needed).'
  return
}

# ---------------------------------------------------------------- tools
function Find-SdkTool([string]$name) {
  $kits = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10'
  $hit = Get-ChildItem (Join-Path $kits 'bin') -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -match '^\d+\.\d+\.\d+\.\d+$' } |
    Sort-Object { [version]$_.Name } -Descending |
    ForEach-Object { Join-Path $_.FullName "x64\$name" } |
    Where-Object { Test-Path $_ } | Select-Object -First 1
  if (-not $hit) {
    $ack = Join-Path $kits "App Certification Kit\$name"
    if (Test-Path $ack) { $hit = $ack }
  }
  return $hit
}

$MakeAppx = Find-SdkTool 'makeappx.exe'
$SignTool = Find-SdkTool 'signtool.exe'
if (-not $MakeAppx -or -not $SignTool) {
  Warn 'Windows SDK (makeappx/signtool) not found - keeping the classic menu (Shift+right-click).'
  Warn 'Install it with: winget install Microsoft.WindowsSDK.10.0.26100'
  return
}

# ---------------------------------------------------------------- 1) build the DLL
if (-not $DllPath) {
  $crate = Join-Path $SourceDir 'native\explorer-command'
  if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
    Warn 'Rust (cargo) not found - keeping the classic menu. Install from https://rustup.rs'
    return
  }
  Info 'Building ViceExplorerCommand.dll...'
  Push-Location $crate
  try {
    cargo build --release --quiet
    if ($LASTEXITCODE -ne 0) { throw 'cargo build failed' }
  } finally { Pop-Location }
  $targetDir = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { Join-Path $crate 'target' }
  $DllPath = Join-Path $targetDir 'release\ViceExplorerCommand.dll'
}
if (-not (Test-Path $DllPath)) { throw "DLL not found: $DllPath" }

# ---------------------------------------------------------------- 2) versioned copy
$hash = (Get-FileHash $DllPath -Algorithm SHA256).Hash.Substring(0, 12).ToLowerInvariant()
$dllDir = Join-Path $ShellDir $hash
New-Item -ItemType Directory -Force -Path $dllDir | Out-Null
$dllDest = Join-Path $dllDir 'ViceExplorerCommand.dll'
if (-not (Test-Path $dllDest)) { Copy-Item -Force $DllPath $dllDest }

# Already registered with this exact DLL? Nothing to do (no UAC, no Explorer churn).
$registered = Get-AppxPackage -Name $PackageName -ErrorAction SilentlyContinue
if ($registered -and (Test-Path $MarkerPath)) {
  try {
    $marker = Get-Content $MarkerPath -Raw | ConvertFrom-Json
    if ($marker.hash -eq $hash -and $marker.root -eq $InstallRoot) {
      Remove-ClassicMenu
      Info 'Already up to date.'
      return
    }
  } catch { }
}

# ---------------------------------------------------------------- 3) manifest + pack
$stage = Join-Path ([IO.Path]::GetTempPath()) ("vice-msix-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path (Join-Path $stage 'Assets') | Out-Null
try {
  $logo = Join-Path $SourceDir 'assets\icon.png'
  foreach ($n in 'StoreLogo.png', 'Square150x150Logo.png', 'Square44x44Logo.png') {
    Copy-Item -Force $logo (Join-Path $stage "Assets\$n")
  }

  # Monotonic version (each part must fit in 16 bits)
  $now = Get-Date
  $days = [int]($now - [datetime]'2024-01-01').TotalDays
  $mins = $now.Hour * 60 + $now.Minute
  $version = "1.0.$days.$mins"
  # Installer layout: <InstallRoot>\Vice.exe; source installs before 0.2: <InstallRoot>\app\Vice.exe
  $exeRel = if (Test-Path (Join-Path $InstallRoot 'Vice.exe')) { 'Vice.exe' } else { 'app\Vice.exe' }
  $dllRel = "shell\$hash\ViceExplorerCommand.dll"

  # The packaged schema allows only files, Directory and Directory\Background (no Drive);
  # right-clicking inside a drive root is Directory\Background, so that still works.
  $verbs = ''
  foreach ($t in 'Directory', 'Directory\Background') {
    $verbs += "            <desktop5:ItemType Type=`"$t`"><desktop5:Verb Id=`"ViceMenu`" Clsid=`"$Clsid`" /></desktop5:ItemType>`r`n"
  }

  @"
<?xml version="1.0" encoding="utf-8"?>
<Package
  xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
  xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
  xmlns:uap10="http://schemas.microsoft.com/appx/manifest/uap/windows10/10"
  xmlns:desktop4="http://schemas.microsoft.com/appx/manifest/desktop/windows10/4"
  xmlns:desktop5="http://schemas.microsoft.com/appx/manifest/desktop/windows10/5"
  xmlns:com="http://schemas.microsoft.com/appx/manifest/com/windows10"
  xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
  IgnorableNamespaces="uap uap10 desktop4 desktop5 com rescap">
  <Identity Name="$PackageName" Publisher="$Publisher" Version="$version" ProcessorArchitecture="x64" />
  <Properties>
    <DisplayName>Vice Terminal Explorer Menu</DisplayName>
    <PublisherDisplayName>Vice Terminal</PublisherDisplayName>
    <Logo>Assets\StoreLogo.png</Logo>
    <uap10:AllowExternalContent>true</uap10:AllowExternalContent>
  </Properties>
  <Resources>
    <Resource Language="en-us" />
  </Resources>
  <Dependencies>
    <TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.22000.0" MaxVersionTested="10.0.26300.0" />
  </Dependencies>
  <Capabilities>
    <rescap:Capability Name="runFullTrust" />
    <rescap:Capability Name="unvirtualizedResources" />
  </Capabilities>
  <Applications>
    <Application Id="Vice" Executable="$exeRel" uap10:TrustLevel="mediumIL" uap10:RuntimeBehavior="win32App">
      <uap:VisualElements AppListEntry="none" DisplayName="Vice Terminal" Description="Vice Terminal Explorer menu"
        BackgroundColor="transparent" Square150x150Logo="Assets\Square150x150Logo.png" Square44x44Logo="Assets\Square44x44Logo.png" />
      <Extensions>
        <desktop4:Extension Category="windows.fileExplorerContextMenus">
          <desktop4:FileExplorerContextMenus>
$verbs          </desktop4:FileExplorerContextMenus>
        </desktop4:Extension>
        <com:Extension Category="windows.comServer">
          <com:ComServer>
            <com:SurrogateServer DisplayName="Vice Explorer Menu">
              <com:Class Id="$Clsid" Path="$dllRel" ThreadingModel="STA" />
            </com:SurrogateServer>
          </com:ComServer>
        </com:Extension>
      </Extensions>
    </Application>
  </Applications>
</Package>
"@ | Set-Content -Path (Join-Path $stage 'AppxManifest.xml') -Encoding UTF8

  Info "Packing $PackageName $version..."
  # /nv: sparse packages reference files outside the package (Vice.exe, the DLL), which
  # semantic validation would reject; schema validation still runs.
  $out = & $MakeAppx pack /o /nv /d $stage /p $MsixPath 2>&1
  if ($LASTEXITCODE -ne 0) { throw "makeappx failed:`n$($out | Out-String)" }
} finally {
  Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue
}

# ---------------------------------------------------------------- 4) sign (key stays in the user store)
$cert = Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert -ErrorAction SilentlyContinue |
  Where-Object { $_.Subject -eq $Publisher -and $_.NotAfter -gt (Get-Date).AddDays(30) -and $_.HasPrivateKey } |
  Sort-Object NotAfter -Descending | Select-Object -First 1
if (-not $cert) {
  Info 'Creating a local signing certificate...'
  $cert = New-SelfSignedCertificate -Type Custom -Subject $Publisher -KeyUsage DigitalSignature `
    -FriendlyName 'Vice Terminal Explorer Menu (local)' -CertStoreLocation 'Cert:\CurrentUser\My' `
    -KeyExportPolicy NonExportable -NotAfter (Get-Date).AddYears(10) `
    -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3', '2.5.29.19={text}')
}
$out = & $SignTool sign /q /fd SHA256 /sha1 $cert.Thumbprint /s My $MsixPath 2>&1
if ($LASTEXITCODE -ne 0) { throw "signtool failed:`n$($out | Out-String)" }

# ---------------------------------------------------------------- 5) trust (one-time UAC)
$trusted = Get-ChildItem Cert:\LocalMachine\TrustedPeople -ErrorAction SilentlyContinue |
  Where-Object { $_.Thumbprint -eq $cert.Thumbprint }
if (-not $trusted) {
  Info 'Trusting the local certificate for the Explorer menu (Windows will ask for permission once)...'
  $cer = Join-Path ([IO.Path]::GetTempPath()) "vice-explorer-menu-$($cert.Thumbprint).cer"
  Export-Certificate -Cert $cert -FilePath $cer -Force | Out-Null
  try {
    $ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $cmd = "Import-Certificate -FilePath '$cer' -CertStoreLocation Cert:\LocalMachine\TrustedPeople | Out-Null"
    $p = Start-Process -FilePath $ps -Verb RunAs -Wait -PassThru -WindowStyle Hidden `
      -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', $cmd)
    if ($p.ExitCode -ne 0) { throw "exit $($p.ExitCode)" }
  } catch {
    Warn 'Certificate was not trusted (permission declined?) - keeping the classic menu.'
    return
  } finally {
    Remove-Item -Force $cer -ErrorAction SilentlyContinue
  }
}

# ---------------------------------------------------------------- 6) register for this user
Get-AppxPackage -Name $PackageName -ErrorAction SilentlyContinue | Remove-AppxPackage -ErrorAction SilentlyContinue
Add-AppxPackage -Path $MsixPath -ExternalLocation $InstallRoot
@{ hash = $hash; root = $InstallRoot; version = $version } | ConvertTo-Json | Set-Content -Path $MarkerPath -Encoding UTF8

# The packaged verb replaces the classic one (otherwise "Show more options" lists Vice twice)
Remove-ClassicMenu

# Old DLL builds: delete the ones Explorer no longer holds
Get-ChildItem $ShellDir -Directory -ErrorAction SilentlyContinue | Where-Object { $_.Name -ne $hash } | ForEach-Object {
  Remove-Item -Recurse -Force $_.FullName -ErrorAction SilentlyContinue
}
Info 'Registered: right-click a folder -> Vice (Windows 11 menu).'
