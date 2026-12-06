# Run by the Vice installer (build/installer.nsh) after it copied the files; shipped as
# resources\setup-hooks.ps1. Never fails the install: every step is best effort.
[CmdletBinding()]
param(
  [ValidateSet('Install')]
  [string]$Action = 'Install',
  [Parameter(Mandatory = $true)]
  [string]$InstallDir
)

$ErrorActionPreference = 'Continue'
$InstallDir = [IO.Path]::GetFullPath($InstallDir).TrimEnd('\')

# 1) `vice` command: put <InstallDir>\bin on the user's PATH (deduplicated)
try {
  $bin = Join-Path $InstallDir 'bin'
  $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  $parts = @($userPath -split ';' | Where-Object { $_ -and $_.Trim().TrimEnd('\') -ne $bin })
  $parts += $bin
  [Environment]::SetEnvironmentVariable('Path', ($parts -join ';'), 'User')
  Write-Output "PATH: $bin"
} catch {
  Write-Output "PATH not updated: $($_.Exception.Message)"
}

# 2) Vice before 0.2 was built from source by install.ps1 into <InstallDir>\app, with the source
# cache in <InstallDir>\src, a script uninstaller and its own Apps & Features entry. Remove that
# layout: its leftover processes, its Windows 11 menu package (its DLL looks for app\Vice.exe),
# its folders and its uninstall entry (only when that entry points at this very folder).
$legacyApp = Join-Path $InstallDir 'app'
if (Test-Path (Join-Path $legacyApp 'Vice.exe')) {
  Write-Output 'Removing the previous (source-built) install...'
  $prefix = $legacyApp + '\'
  Get-Process -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -and $_.Path.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) } |
    Stop-Process -Force -ErrorAction SilentlyContinue

  if (Test-Path (Join-Path $InstallDir 'shell\win11-menu.json')) {
    try {
      Get-AppxPackage -Name 'ViceTerminal.ExplorerMenu' -ErrorAction SilentlyContinue |
        Remove-AppxPackage -ErrorAction SilentlyContinue
    } catch { }
    # The surrogate that hosted the menu DLL keeps it locked until it exits
    Get-Process -Name dllhost -ErrorAction SilentlyContinue | Where-Object {
      try { @($_.Modules | Where-Object { $_.ModuleName -ieq 'ViceExplorerCommand.dll' }).Count -gt 0 } catch { $false }
    } | Stop-Process -Force -ErrorAction SilentlyContinue
  }

  $key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Vice.Terminal'
  $loc = (Get-ItemProperty -Path $key -ErrorAction SilentlyContinue).InstallLocation
  if ($loc -and ($loc.TrimEnd('\') -ieq $legacyApp)) {
    Remove-Item -Path $key -Recurse -Force -ErrorAction SilentlyContinue
  }

  Start-Sleep -Milliseconds 500
  foreach ($dir in 'app', 'src', 'shell') {
    $p = Join-Path $InstallDir $dir
    for ($i = 0; $i -lt 4 -and (Test-Path $p); $i++) {
      Remove-Item -LiteralPath $p -Recurse -Force -ErrorAction SilentlyContinue
      if (Test-Path $p) { Start-Sleep -Milliseconds 700 }
    }
    if (Test-Path $p) { Write-Output "Could not fully remove $p (files in use)." }
  }
  Remove-Item -LiteralPath (Join-Path $InstallDir 'uninstall.ps1') -Force -ErrorAction SilentlyContinue
  Write-Output 'Previous install removed.'
}
exit 0
