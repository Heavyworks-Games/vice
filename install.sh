#!/bin/sh
# Installs or updates Vice for your user on Linux (any glibc distribution) and macOS:
#   curl -fsSL https://raw.githubusercontent.com/Heavyworks-Games/vice/main/install.sh | sh
# Remove it again (settings and chats stay): the same command with  | sh -s -- --uninstall
# VICE_ARCHIVE=<file> installs a downloaded .tar.gz (Linux) / .zip (macOS) instead.
set -eu

REPO=https://github.com/Heavyworks-Games/vice/releases/latest/download
say() { printf '%s\n' "$*"; }
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }
fetch() { # url file
  if have curl; then curl -fsSL "$1" -o "$2"
  elif have wget; then wget -qO "$2" "$1"
  else die 'curl or wget is needed.'; fi
}

os=$(uname -s)
case $(uname -m) in
  x86_64 | amd64) arch=x64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) die "Vice needs a 64-bit Intel/AMD or ARM processor (this is $(uname -m))." ;;
esac
# An Intel shell on Apple Silicon (Rosetta) reports x86_64
if [ "$os" = Darwin ] && [ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" = 1 ]; then arch=arm64; fi

data=${XDG_DATA_HOME:-$HOME/.local/share}
bindir=$HOME/.local/bin
case $os in
  Linux)
    dir=$data/vice-terminal; program=$dir/vice; suffix=-linux-$arch.tar.gz ;;
  Darwin)
    if [ -w /Applications ]; then dir=/Applications/Vice.app; else dir=$HOME/Applications/Vice.app; fi
    program=$dir/Contents/MacOS/Vice; suffix=-mac-$arch.zip ;;
  *) die "Vice runs on Windows, macOS and Linux (this is $os)." ;;
esac
desktop=$data/applications/vice.desktop

if have pgrep && pgrep -f "^$program" >/dev/null 2>&1; then die 'Vice is running. Quit it, then run this again.'; fi

if [ "${1:-}" = --uninstall ]; then
  rm -rf "$dir"
  if [ -L "$bindir/vice" ]; then rm -f "$bindir/vice"; fi
  if [ "$os" = Linux ]; then rm -f "$desktop" "${XDG_CONFIG_HOME:-$HOME/.config}/autostart/vice.desktop"; fi
  say 'Vice is removed. Your settings and chats were kept.'
  exit 0
fi

if [ "$os" = Linux ]; then
  # Electron exists for glibc only
  if ls /lib/ld-musl-* >/dev/null 2>&1 && ! ls /lib64/ld-linux-* /lib/ld-linux-* >/dev/null 2>&1; then
    die 'This distribution uses musl (Alpine and similar); Electron, which Vice is built on, needs glibc. Run Vice in a glibc container there, for example with Distrobox.'
  fi
  if [ -e /etc/NIXOS ] && ! ls /lib64/ld-linux-* >/dev/null 2>&1; then
    die 'NixOS needs programs.nix-ld.enable = true, or run the AppImage from the releases page with appimage-run.'
  fi
fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
trap 'exit 1' INT TERM

if [ -n "${VICE_ARCHIVE:-}" ]; then
  archive=$VICE_ARCHIVE
  [ -f "$archive" ] || die "Not found: $archive"
else
  say 'Looking up the latest release...'
  fetch "$REPO/SHA256SUMS.txt" "$tmp/sums" || die 'Could not reach the releases page.'
  line=$(tr -d '\r' <"$tmp/sums" | grep -F -- "$suffix" | head -n 1) || true
  [ -n "$line" ] || die "The latest release has no download for this computer (*$suffix)."
  want=${line%% *}
  name=${line##* }
  say "Downloading $name..."
  fetch "$REPO/$name" "$tmp/$name" || die 'Download failed.'
  if have sha256sum; then got=$(sha256sum "$tmp/$name"); else got=$(shasum -a 256 "$tmp/$name"); fi
  [ "${got%% *}" = "$want" ] || die 'The download is damaged (checksum mismatch). Nothing was changed.'
  archive=$tmp/$name
fi

# Unpack beside the old copy, then swap: a failure leaves the old one working
mkdir -p "$(dirname "$dir")" "$bindir"
new=$dir.new
rm -rf "$new"
trap 'rm -rf "$tmp" "$new"' EXIT
if [ "$os" = Darwin ]; then
  ditto -x -k "$archive" "$tmp/app"
  mv "$tmp/app/Vice.app" "$new"
else
  mkdir "$new"
  tar -xzf "$archive" -C "$new" --strip-components=1
  [ -f "$new/vice" ] || die 'The archive is not a Vice build.'
  chmod +x "$new/vice" "$new/resources/bin/vice"
fi
rm -rf "$dir"
mv "$new" "$dir"

if [ "$os" = Darwin ]; then
  ln -sf "$dir/Contents/Resources/bin/vice" "$bindir/vice"
else
  ln -sf "$dir/resources/bin/vice" "$bindir/vice"
  mkdir -p "$(dirname "$desktop")"
  cat >"$desktop" <<END
[Desktop Entry]
Type=Application
Name=Vice Terminal
Comment=Terminal for AI coding agents
Exec="$dir/vice" %U
Icon=$dir/resources/icon.png
Terminal=false
Categories=Development;
StartupWMClass=Vice
END
  if have update-desktop-database; then update-desktop-database "$(dirname "$desktop")" 2>/dev/null || true; fi

  if have ldd; then
    missing=$(ldd "$dir/vice" 2>/dev/null | grep 'not found' | sort -u || true)
    if [ -n "$missing" ]; then
      say ''; say 'Vice needs these system libraries; install them with your package manager:'; say "$missing"
      say '(usually the packages for GTK 3, NSS, ALSA and GBM)'
    fi
  fi

  # Chromium's sandbox needs unprivileged user namespaces, which some distributions restrict
  # (Ubuntu 23.10+, some Debian and hardened kernels), or else its setuid helper.
  value() { cat "/proc/sys/$1" 2>/dev/null || echo "$2"; }
  if [ "$(value kernel/apparmor_restrict_unprivileged_userns 0)" = 1 ] ||
    [ "$(value kernel/unprivileged_userns_clone 1)" = 0 ] ||
    [ "$(value user/max_user_namespaces 1)" = 0 ]; then
    helper=$dir/chrome-sandbox
    say ''; say "This system lets only root set up the browser sandbox Vice uses, so its helper must belong to root:"
    say "  sudo chown root:root \"$helper\" && sudo chmod 4755 \"$helper\""
    done=
    if [ "$(id -u)" = 0 ]; then
      chown root:root "$helper" && chmod 4755 "$helper" && done=1
    elif have sudo && (: </dev/tty) 2>/dev/null; then
      printf 'Run this now? [Y/n] '
      read -r answer </dev/tty || answer=n
      case $answer in
        [Nn]*) ;;
        *) if sudo chown root:root "$helper" </dev/tty && sudo chmod 4755 "$helper" </dev/tty; then done=1; fi ;;
      esac
    fi
    [ -n "$done" ] || say 'Vice will not start until you run that command.'
  fi
fi

say ''; say "Vice is installed in $dir."
case ":$PATH:" in
  *":$bindir:"*) say 'Start it from your app menu, or with: vice' ;;
  *) say "Start it from your app menu. For the vice command, add $bindir to your PATH." ;;
esac
