# Capture the Vice window for the README / docs:  npm run screenshot -- <name>
# Saves docs/images/<name>.png (scaled to 1920 px wide). Works even when other windows cover
# Vice (PrintWindow with full Chromium content); Vice must not be minimized.
# Check every capture for private chats, paths and account details before committing it.
param([Parameter(Mandatory = $true)][string]$Name)

$ErrorActionPreference = 'Stop'
if ($Name -notmatch '^[A-Za-z0-9._-]+$') { throw 'Use a simple file name like "main" or "board".' }
$outDir = Join-Path (Split-Path -Parent $PSScriptRoot) 'docs\images'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$out = Join-Path $outDir ($Name -replace '\.png$', '')
$out = "$out.png"

Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class ViceShot {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int a, out RECT r, int size);
}
'@
[void][ViceShot]::SetProcessDPIAware()   # window sizes in real pixels on scaled (4K) screens
$p = Get-Process -Name Vice -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $p) { throw 'No Vice window found.' }
$h = $p.MainWindowHandle
if ([ViceShot]::IsIconic($h)) { throw 'Vice is minimized.' }

$frame = New-Object ViceShot+RECT   # visible frame (without the invisible resize border)
[void][ViceShot]::DwmGetWindowAttribute($h, 9, [ref]$frame, 16)
$win = New-Object ViceShot+RECT
[void][ViceShot]::GetWindowRect($h, [ref]$win)

$full = New-Object System.Drawing.Bitmap ($win.R - $win.L), ($win.B - $win.T)
$g = [System.Drawing.Graphics]::FromImage($full)
$hdc = $g.GetHdc()
[void][ViceShot]::PrintWindow($h, $hdc, 2)   # PW_RENDERFULLCONTENT
$g.ReleaseHdc($hdc); $g.Dispose()

$cw = $frame.R - $frame.L; $ch = $frame.B - $frame.T
$scale = [Math]::Min(1.0, 1920.0 / $cw)
$tw = [int][Math]::Round($cw * $scale); $th = [int][Math]::Round($ch * $scale)
$img = New-Object System.Drawing.Bitmap $tw, $th
$g = [System.Drawing.Graphics]::FromImage($img)
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
$src = New-Object System.Drawing.Rectangle ($frame.L - $win.L), ($frame.T - $win.T), $cw, $ch
$g.DrawImage($full, (New-Object System.Drawing.Rectangle 0, 0, $tw, $th), $src, [System.Drawing.GraphicsUnit]::Pixel)
$g.Dispose(); $full.Dispose()
$img.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
$img.Dispose()
Write-Host "Saved $out (${tw}x${th})"
