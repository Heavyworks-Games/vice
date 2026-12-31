#!/bin/sh
# electron-builder's own script decides about the sandbox by testing user namespaces as root, which
# succeeds on Ubuntu 23.10+ although AppArmor denies them to users: Vice would not start there.
# The setuid helper works everywhere, so it is always enabled.
ln -sf '/opt/${sanitizedProductName}/${executable}' '/usr/bin/${executable}'
chown root:root '/opt/${sanitizedProductName}/chrome-sandbox' || true
chmod 4755 '/opt/${sanitizedProductName}/chrome-sandbox' || true
if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database /usr/share/applications || true
fi
exit 0
