# `vice`, `vice .`, `vice <folder>` from PowerShell (it runs .ps1 before .cmd from the same folder).
# Vice runs with the home folder as its process cwd, so nothing is ever resolved from a project
# folder; the caller's folder is passed as --launch-cwd for `vice .` and relative folder args.
$env:ELECTRON_RUN_AS_NODE = $null
$exe = Join-Path (Split-Path -Parent $PSScriptRoot) 'Vice.exe'
$launchCwd = (Get-Location -PSProvider FileSystem).ProviderPath
$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = $exe
$psi.WorkingDirectory = $env:USERPROFILE
$psi.UseShellExecute = $true
$parts = @('"--launch-cwd=' + $launchCwd.TrimEnd('\') + '\."')
if ($args.Count -gt 0) {
  $parts += @($args | ForEach-Object { if ($_ -match '\s') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ } })
}
$psi.Arguments = ($parts -join ' ')
[System.Diagnostics.Process]::Start($psi) | Out-Null
