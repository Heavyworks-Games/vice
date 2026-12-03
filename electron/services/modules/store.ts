import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomicSync } from '../fsUtil';
import { isValidModuleId } from './manifest';
import type { ViceModulePermission } from '../../../src/shared/types';

/** One module's persisted record in userData/modules/state.json. */
export interface ModuleStateEntry {
  id: string;
  source: 'git' | 'local';
  /** Local ("Load unpacked") modules only: the live dev folder. Git modules live in modules/<id>. */
  dir?: string;
  repo?: string;
  ref?: string;
  commit?: string;
  enabled: boolean;
  installedAt: number;
  updatedAt?: number;
  /** Permissions the user accepted at install / last update. */
  grantedPermissions?: ViceModulePermission[];
  /** User hid the module's title-bar button. */
  titlebarHidden?: boolean;
}

interface StateFile {
  version: 1;
  modules: Record<string, ModuleStateEntry>;
}

export class ModuleStateStore {
  private data: StateFile = { version: 1, modules: {} };

  constructor(private readonly filePath: string) {
    this.load();
  }

  private load(): void {
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<StateFile>;
      const modules: Record<string, ModuleStateEntry> = {};
      for (const [id, e] of Object.entries(raw?.modules || {})) {
        if (!isValidModuleId(id) || !e || typeof e !== 'object') continue;
        const source = e.source === 'local' ? 'local' : 'git';
        if (source === 'local' && (typeof e.dir !== 'string' || !path.isAbsolute(e.dir))) continue;
        modules[id] = {
          id,
          source,
          dir: source === 'local' ? path.resolve(String(e.dir)) : undefined,
          repo: typeof e.repo === 'string' ? e.repo : undefined,
          ref: typeof e.ref === 'string' ? e.ref : undefined,
          commit: typeof e.commit === 'string' ? e.commit : undefined,
          enabled: e.enabled !== false,
          installedAt: Number(e.installedAt) || Date.now(),
          updatedAt: Number(e.updatedAt) || undefined,
          grantedPermissions: Array.isArray(e.grantedPermissions)
            ? (e.grantedPermissions.filter((p) => typeof p === 'string') as ViceModulePermission[])
            : undefined,
          titlebarHidden: typeof e.titlebarHidden === 'boolean' ? e.titlebarHidden : undefined,
        };
      }
      this.data = { version: 1, modules };
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        // Keep the unreadable file for inspection instead of silently overwriting it.
        try {
          fs.renameSync(this.filePath, `${this.filePath}.corrupt-${Date.now()}`);
        } catch {
          /* ignore */
        }
      }
      this.data = { version: 1, modules: {} };
    }
  }

  private save(): void {
    writeFileAtomicSync(this.filePath, JSON.stringify(this.data, null, 2));
  }

  list(): ModuleStateEntry[] {
    return Object.values(this.data.modules).sort((a, b) => a.installedAt - b.installedAt);
  }

  get(id: string): ModuleStateEntry | undefined {
    return this.data.modules[id];
  }

  set(entry: ModuleStateEntry): void {
    this.data.modules[entry.id] = { ...entry };
    this.save();
  }

  patch(id: string, patch: Partial<ModuleStateEntry>): ModuleStateEntry | undefined {
    const cur = this.data.modules[id];
    if (!cur) return undefined;
    this.data.modules[id] = { ...cur, ...patch, id };
    this.save();
    return this.data.modules[id];
  }

  remove(id: string): void {
    if (!this.data.modules[id]) return;
    delete this.data.modules[id];
    this.save();
  }
}
