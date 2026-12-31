import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app, safeStorage } from 'electron';
import { writeFileAtomicSync } from '../fsUtil';

/**
 * Module backends run in utility processes, which have no Electron safeStorage. On Windows they use
 * DPAPI themselves; on macOS and Linux each gets its own key, derived from one master key that is
 * stored encrypted by the OS key store (Keychain, libsecret, KWallet). '' = no key store.
 */
let master: Buffer | null | undefined;

function masterKey(): Buffer | null {
  if (master !== undefined) return master;
  master = null;
  try {
    if (!safeStorage.isEncryptionAvailable()) return master;
    // "basic_text" is a fixed password in Chromium's source, not protection
    if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text') return master;
    const file = path.join(app.getPath('userData'), 'module-key.bin');
    if (fs.existsSync(file)) {
      // Unreadable (key store locked or replaced): keep the file, the secrets may come back
      master = Buffer.from(safeStorage.decryptString(fs.readFileSync(file)), 'base64');
    } else {
      const fresh = crypto.randomBytes(32);
      writeFileAtomicSync(file, safeStorage.encryptString(fresh.toString('base64')));
      master = fresh;
    }
  } catch {
    master = null;
  }
  return master;
}

export function moduleSecretKey(moduleId: string): string {
  if (process.platform === 'win32') return '';
  const key = masterKey();
  return key ? crypto.createHmac('sha256', key).update(`module:${moduleId}`).digest('base64') : '';
}
