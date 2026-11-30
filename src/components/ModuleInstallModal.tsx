import React, { useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  Bell,
  Check,
  CircleAlert,
  Cpu,
  Download,
  Globe,
  HardDrive,
  Loader2,
  Power,
  RefreshCw,
  ShieldAlert,
  SquareTerminal,
  TriangleAlert,
  X,
} from 'lucide-react';
import type {
  InstallPlan,
  InstallPlanOptional,
  InstallPlanRequirement,
  InstalledModule,
  ViceModulePermission,
} from '../shared/types';
import { describeRange, satisfies } from '../shared/semver';
import { ModuleIcon } from './ModulePane';

/* ---------------------------------------------------------------------------- */
/* Shared bits (also used by the Module Library)                                 */
/* ---------------------------------------------------------------------------- */

export const PERMISSION_INFO: Record<
  ViceModulePermission,
  { label: string; desc: string; Icon: React.FC<{ size?: number }> }
> = {
  terminal: {
    label: 'Terminals',
    desc: 'Can open terminals and CLI sessions (Claude, Codex, AGY, shells) inside Vice.',
    Icon: SquareTerminal,
  },
  notifications: {
    label: 'Notifications',
    desc: 'Can show Windows notifications.',
    Icon: Bell,
  },
  network: {
    label: 'Network',
    desc: 'Can connect to the internet and to services on your network.',
    Icon: Globe,
  },
  filesystem: {
    label: 'Files',
    desc: 'Can read and change files on your computer.',
    Icon: HardDrive,
  },
  shell: {
    label: 'Run programs',
    desc: 'Can start other programs and run commands.',
    Icon: Cpu,
  },
};

export const TRUST_NOTE =
  "Modules run with your Windows user's permissions — install only from people you trust.";

/** Compact permission icons for a card / row. */
export const PermissionIcons: React.FC<{ permissions?: ViceModulePermission[] }> = ({ permissions }) => {
  const list = (permissions || []).filter((p) => PERMISSION_INFO[p]);
  if (list.length === 0) return null;
  return (
    <span
      className="modlib-perm-icons"
      title={`Asks for: ${list.map((p) => PERMISSION_INFO[p].label).join(', ')}`}
      aria-label={`Permissions: ${list.map((p) => PERMISSION_INFO[p].label).join(', ')}`}
    >
      {list.map((p) => {
        const Icon = PERMISSION_INFO[p].Icon;
        return (
          <span key={p} className="modlib-perm-mini">
            <Icon size={10} />
          </span>
        );
      })}
    </span>
  );
};

export const PermissionList: React.FC<{
  permissions?: ViceModulePermission[];
  /** permission -> names of the modules asking for it (shown under the description). */
  sources?: Partial<Record<ViceModulePermission, string[]>>;
}> = ({ permissions, sources }) => {
  const list = (permissions || []).filter((p) => PERMISSION_INFO[p]);
  if (list.length === 0) {
    return <div className="modlib-muted">No special permissions requested.</div>;
  }
  return (
    <ul className="modlib-perms">
      {list.map((p) => {
        const info = PERMISSION_INFO[p];
        const from = sources?.[p];
        return (
          <li key={p}>
            <span className="modlib-perm-icon">
              <info.Icon size={13} />
            </span>
            <span className="modlib-perm-text">
              <span className="modlib-perm-label">{info.label}</span>
              <span className="modlib-perm-desc">{info.desc}</span>
              {from && from.length > 0 && <span className="modlib-perm-from">Asked by {from.join(', ')}</span>}
            </span>
          </li>
        );
      })}
    </ul>
  );
};

export const TrustChip: React.FC<{ trusted?: boolean }> = ({ trusted }) =>
  trusted ? (
    <span className="mod-chip origin-listed" title="Reviewed and on the trusted Vice module list">
      ✓ Trusted
    </span>
  ) : (
    <span className="mod-chip origin-community" title="Not on the reviewed Vice module list (community / Git URL)">
      Not reviewed
    </span>
  );

/* ---------------------------------------------------------------------------- */
/* Dependency helpers                                                            */
/* ---------------------------------------------------------------------------- */

export type RequireStatus = 'ok' | 'missing' | 'disabled' | 'version' | 'broken';

export function requireStatus(
  installed: InstalledModule | undefined,
  range: string
): { status: RequireStatus; label: string } {
  if (!installed) return { status: 'missing', label: 'not installed' };
  if (installed.error && installed.manifest.version === '?') return { status: 'broken', label: 'broken install' };
  const v = installed.manifest.version;
  if (!satisfies(v, range)) return { status: 'version', label: `v${v} installed — needs ${range}` };
  if (!installed.enabled) return { status: 'disabled', label: `v${v} — turned off` };
  return { status: 'ok', label: `v${v}` };
}

/** Installed modules that require `id`, directly or indirectly (BFS order). */
export function localDependents(
  id: string,
  modules: InstalledModule[]
): Array<{ id: string; name: string; enabled: boolean }> {
  const out: Array<{ id: string; name: string; enabled: boolean }> = [];
  const seen = new Set([id]);
  let frontier = [id];
  while (frontier.length) {
    const next: string[] = [];
    for (const target of frontier) {
      for (const m of modules) {
        if (seen.has(m.id) || m.manifest.requires?.[target] === undefined) continue;
        seen.add(m.id);
        out.push({ id: m.id, name: m.manifest.name, enabled: m.enabled });
        next.push(m.id);
      }
    }
    frontier = next;
  }
  return out;
}

/* ---------------------------------------------------------------------------- */
/* Install review modal                                                          */
/* ---------------------------------------------------------------------------- */

export interface InstallModalState {
  status: 'loading' | 'ready' | 'installing';
  mode: 'install' | 'update';
  repo: string;
  ref?: string;
  /** Shown while the plan loads. */
  title: string;
  iconUrl?: string;
  /** Installed id (update mode). */
  updateId?: string;
  plan?: InstallPlan;
  error?: string;
  /** Opted-in optional add-on ids. */
  optional: string[];
  /** Error code of `error` (PLAN_EXPIRED shows "Review again"). */
  errorCode?: string | null;
}

const ACTION_LABEL: Record<InstallPlanRequirement['action'], string> = {
  install: 'Will install',
  update: 'Will update',
  enable: 'Will turn on',
  none: 'Installed',
};

const RequirementRow: React.FC<{ row: InstallPlanRequirement; requiredByName: string }> = ({ row, requiredByName }) => {
  const blocked = Boolean(row.error);
  return (
    <li className={`modinst-dep ${blocked ? 'is-blocked' : ''}`}>
      <ModuleIcon id={row.id} iconUrl={row.iconUrl} size={28} />
      <div className="modinst-dep-main">
        <div className="modinst-dep-title">
          <span className="modinst-dep-name">{row.name || row.id}</span>
          {row.version && <span className="modlib-version">v{row.version}</span>}
          {(row.action === 'install' || row.action === 'update') && <TrustChip trusted={row.trusted} />}
          {(row.action === 'install' || row.action === 'update') && <PermissionIcons permissions={row.permissions} />}
        </div>
        <div className="modinst-dep-sub">
          {row.action === 'update' && row.installedVersion
            ? `Updates v${row.installedVersion} → v${row.version} · `
            : row.action === 'enable'
              ? 'Installed but turned off · '
              : ''}
          Required by {requiredByName} ({describeRange(row.range)})
        </div>
        {row.description && !blocked && <div className="modinst-dep-desc">{row.description}</div>}
        {blocked && (
          <div className="modinst-dep-error">
            <CircleAlert size={11} /> {row.error}
          </div>
        )}
      </div>
      <span className={`modinst-dep-action is-${blocked ? 'blocked' : row.action}`}>
        {blocked ? 'Blocked' : row.action === 'enable' ? (
          <>
            <Power size={10} /> {ACTION_LABEL[row.action]}
          </>
        ) : (
          ACTION_LABEL[row.action]
        )}
      </span>
    </li>
  );
};

const OptionalRow: React.FC<{
  opt: InstallPlanOptional;
  checked: boolean;
  disabled: boolean;
  onToggle: () => void;
}> = ({ opt, checked, disabled, onToggle }) => {
  const canPick = opt.available && !opt.installed;
  const name = opt.name || opt.id;
  return (
    <li className={`modinst-opt ${canPick ? '' : 'is-unavailable'} ${checked ? 'is-checked' : ''}`}>
      <label>
        <input
          type="checkbox"
          checked={opt.installed || checked}
          disabled={!canPick || disabled}
          onChange={onToggle}
          aria-describedby={`modinst-opt-${opt.id}`}
        />
        <ModuleIcon id={opt.id} iconUrl={opt.iconUrl} size={28} />
        <span className="modinst-dep-main">
          <span className="modinst-dep-title">
            <span className="modinst-dep-name">{opt.installed ? name : `Also install ${name}`}</span>
            {opt.version && <span className="modlib-version">v{opt.version}</span>}
            {canPick && <TrustChip trusted={opt.trusted} />}
            {canPick && <PermissionIcons permissions={opt.permissions} />}
            {opt.installed && (
              <span className="mod-chip is-installed-sm">
                <Check size={9} /> {opt.enabled === false ? 'Installed (off)' : 'Installed'}
              </span>
            )}
          </span>
          <span className="modinst-dep-desc" id={`modinst-opt-${opt.id}`}>
            {opt.description || (opt.installed ? 'Already installed.' : 'No description.')}
          </span>
          {canPick && (opt.alsoInstalls?.length || 0) > 0 && (
            <span className="modinst-dep-sub">
              Also installs (required by {name}):{' '}
              {opt.alsoInstalls!.map((d) => `${d.name}${d.version ? ` v${d.version}` : ''}`).join(', ')}
            </span>
          )}
          {!canPick && !opt.installed && opt.reason && (
            <span className="modinst-dep-sub is-reason">
              <CircleAlert size={10} /> {opt.reason}
            </span>
          )}
        </span>
      </label>
    </li>
  );
};

export const ModuleInstallModal: React.FC<{
  state: InstallModalState;
  onToggleOptional: (id: string) => void;
  onInstall: () => void;
  onCancel: () => void;
  onRetry: () => void;
}> = ({ state, onToggleOptional, onInstall, onCancel, onRetry }) => {
  const { plan, status } = state;
  const installing = status === 'installing';
  const installBtnRef = useRef<HTMLButtonElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (status === 'ready') installBtnRef.current?.focus({ preventScroll: true });
    else cardRef.current?.focus({ preventScroll: true });
  }, [status]);

  const nameOf = useMemo(() => {
    const map = new Map<string, string>();
    if (plan) {
      map.set(plan.module.id, plan.module.name);
      for (const r of plan.requires) map.set(r.id, r.name || r.id);
    }
    return (id: string) => map.get(id) || id;
  }, [plan]);

  const willChange = plan ? plan.requires.filter((r) => r.action !== 'none' || r.error) : [];
  const alreadyOk = plan ? plan.requires.filter((r) => r.action === 'none' && !r.error) : [];

  // Combined permissions: the module, required modules being installed / updated, opted-in add-ons.
  const { permissions, sources } = useMemo(() => {
    const src: Partial<Record<ViceModulePermission, string[]>> = {};
    const add = (perms: ViceModulePermission[] | undefined, who: string) => {
      for (const p of perms || []) {
        const list = (src[p] ||= []);
        if (!list.includes(who)) list.push(who);
      }
    };
    if (plan) {
      add(plan.module.permissions, plan.module.name);
      for (const r of plan.requires) if (r.action === 'install' || r.action === 'update') add(r.permissions, r.name || r.id);
      for (const o of plan.uses) {
        if (!state.optional.includes(o.id)) continue;
        add(o.permissions, o.name || o.id);
        for (const d of o.alsoInstalls || []) if (d.action === 'install' || d.action === 'update') add(d.permissions, d.name);
      }
    }
    const order: ViceModulePermission[] = ['terminal', 'notifications', 'network', 'filesystem', 'shell'];
    return { permissions: order.filter((p) => src[p]), sources: src };
  }, [plan, state.optional]);
  const multiSource = Object.values(sources).some((l) => (l?.length || 0) > 1 || (l && l[0] !== plan?.module.name));

  const extraCount =
    willChange.filter((r) => r.action === 'install' || r.action === 'update').length +
    (plan?.uses.filter((o) => state.optional.includes(o.id)).reduce((n, o) => n + 1 + (o.alsoInstalls?.filter((d) => d.action !== 'enable').length || 0), 0) || 0);
  const verb = state.mode === 'update' ? 'Update' : 'Install';
  const anyUntrusted =
    plan &&
    (!plan.module.trusted ||
      plan.requires.some((r) => (r.action === 'install' || r.action === 'update') && !r.trusted) ||
      plan.uses.some((o) => state.optional.includes(o.id) && !o.trusted));

  const close = () => {
    if (!installing) onCancel();
  };

  const modal = (
    <div className="modal-backdrop modinst-backdrop" onMouseDown={close}>
      <div
        ref={cardRef}
        className="modal-card modinst-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="modinst-title"
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            close();
          }
        }}
      >
        <div className="modal-header">
          <h3 id="modinst-title">
            {state.mode === 'update' ? 'Update module' : 'Install module'}
          </h3>
          <button type="button" className="icon-btn" aria-label="Close" disabled={installing} onClick={close}>
            <X size={15} />
          </button>
        </div>

        <div className="modal-body modinst-body">
          {/* Module header */}
          <div className="modinst-head">
            <ModuleIcon id={plan?.module.id || state.title} iconUrl={plan?.module.iconUrl || state.iconUrl} size={46} />
            <div className="modinst-head-text">
              <div className="modinst-head-name">{plan?.module.name || state.title}</div>
              {plan ? (
                <div className="modinst-head-meta">
                  <span>
                    {plan.module.update && plan.module.installedVersion && plan.module.installedVersion !== plan.module.version
                      ? `v${plan.module.installedVersion} → v${plan.module.version}`
                      : `v${plan.module.version}`}
                  </span>
                  {plan.module.author && <span>by {plan.module.author}</span>}
                  <TrustChip trusted={plan.module.trusted} />
                </div>
              ) : (
                <div className="modinst-head-meta">
                  <span className="modlib-muted">{state.repo.replace(/^https?:\/\//i, '')}</span>
                </div>
              )}
              {plan?.module.description && <div className="modinst-head-desc">{plan.module.description}</div>}
            </div>
          </div>

          {status === 'loading' && (
            <div className="modinst-loading">
              <Loader2 size={14} className="spin" /> Reading the module and checking its dependencies…
            </div>
          )}

          {state.error && (
            <div className="modlib-inline-error modinst-error" role="alert">
              <CircleAlert size={12} />
              <span>{state.error}</span>
              {(state.errorCode === 'PLAN_EXPIRED' || !plan) && status !== 'loading' && (
                <button type="button" className="btn sm" onClick={onRetry}>
                  <RefreshCw size={11} /> Review again
                </button>
              )}
            </div>
          )}

          {plan && plan.blocked && (
            <div className="modinst-blocked" role="alert">
              <div className="modinst-blocked-title">
                <CircleAlert size={13} /> {plan.module.name} can't be {state.mode === 'update' ? 'updated' : 'installed'} yet
              </div>
              <ul>
                {[...plan.errors, ...plan.requires.map((r) => r.error).filter((e): e is string => Boolean(e))].map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            </div>
          )}

          {plan && plan.warnings.length > 0 && (
            <div className="modinst-warn">
              <TriangleAlert size={12} />
              <div>
                {plan.warnings.map((w) => (
                  <div key={w}>{w}</div>
                ))}
              </div>
            </div>
          )}

          {plan && willChange.length > 0 && (
            <section className="modinst-section">
              <div className="modlib-detail-label">Will also install (required)</div>
              <ul className="modinst-list">
                {willChange.map((r) => (
                  <RequirementRow key={r.id} row={r} requiredByName={nameOf(r.requiredBy)} />
                ))}
              </ul>
            </section>
          )}
          {plan && alreadyOk.length > 0 && (
            <div className="modinst-already">
              <Check size={11} /> Requires {alreadyOk.map((r) => `${r.name || r.id} v${r.version}`).join(', ')} — already
              installed.
            </div>
          )}

          {plan && plan.uses.length > 0 && (
            <section className="modinst-section">
              <div className="modlib-detail-label">Optional add-ons</div>
              <ul className="modinst-list">
                {plan.uses.map((o) => (
                  <OptionalRow
                    key={o.id}
                    opt={o}
                    checked={state.optional.includes(o.id)}
                    disabled={installing || plan.blocked}
                    onToggle={() => onToggleOptional(o.id)}
                  />
                ))}
              </ul>
              <div className="modlib-muted">
                {plan.module.name} works without them; their features stay off until they are installed.
              </div>
            </section>
          )}

          {plan && (
            <section className="modinst-section">
              <div className="modlib-detail-label">Permissions{multiSource ? ' (all modules)' : ''}</div>
              <PermissionList permissions={permissions} sources={multiSource ? sources : undefined} />
            </section>
          )}

          {plan && (
            <div className="modlib-trust">
              <ShieldAlert size={13} />
              <span>
                {TRUST_NOTE}
                {anyUntrusted ? ' Some of these modules are not reviewed by the Vice maintainers.' : ''}
                {plan.module.hasNpmDependencies ? ' npm install scripts of its dependencies will run.' : ''}
              </span>
            </div>
          )}
        </div>

        <div className="modal-footer modinst-footer">
          <span className="modinst-footer-note">
            {installing
              ? 'Cloning and installing — this can take a minute…'
              : plan
                ? `${plan.module.repo.replace(/^https?:\/\//i, '')}${plan.module.ref ? ` (${plan.module.ref})` : ''} · ${plan.module.commit.slice(0, 7)}`
                : ''}
          </span>
          <div className="modinst-footer-btns">
            <button type="button" className="btn sm" disabled={installing} onClick={close}>
              Cancel
            </button>
            <button
              ref={installBtnRef}
              type="button"
              className="btn sm primary"
              disabled={!plan || plan.blocked || status !== 'ready'}
              onClick={onInstall}
            >
              {installing ? <Loader2 size={12} className="spin" /> : <Download size={12} />}
              {installing ? `${verb === 'Update' ? 'Updating' : 'Installing'}…` : extraCount > 0 ? `${verb} (+${extraCount})` : verb}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
  return createPortal(modal, document.body);
};
