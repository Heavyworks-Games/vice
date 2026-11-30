import { EventEmitter } from 'node:events';
import { utilityProcess, type UtilityProcess } from 'electron';
import type { ViceModuleRuntimeState } from '../../../src/shared/types';
import type { HostInitPayload, HostRequestMethod, HostToMain, MainToHost, ModuleCallErrorCode } from './hostProtocol';

const INVOKE_TIMEOUT_MS = 120_000;
const READY_TIMEOUT_MS = 20_000;
const STOP_GRACE_MS = 2_500;
const MAX_AUTO_RESTARTS = 3;
const RESTART_BACKOFF_MS = [1_000, 3_000, 9_000];
const STABLE_RESET_MS = 60_000;
const LOG_LINES = 500;

/** Error with a machine-readable `code` (vice.modules.call errors). */
export class ModuleCallError extends Error {
  constructor(message: string, readonly code: ModuleCallErrorCode | string) {
    super(message);
  }
}

export interface RuntimeLaunch {
  hostPath: string;
  cwd: string;
  env: Record<string, string>;
  init: HostInitPayload;
}

export interface RuntimeDeps {
  id: string;
  /** Fresh launch spec (re-reads the manifest); null = cannot start (error explains). */
  prepare: () => { launch: RuntimeLaunch | null; error?: string };
  onRequest: (method: HostRequestMethod, params: Record<string, unknown>) => Promise<unknown>;
  onUiSend: (channel: string, args: unknown[], target?: number) => void;
  onLog: (line: string, stream: 'stdout' | 'stderr') => void;
  onStateChange: () => void;
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * One module backend = one Electron utilityProcess running dist-electron/moduleHost.js.
 * Handles start/stop, crash detection with bounded auto-restart, request/response routing and
 * a stdout/stderr ring buffer.
 */
export class ModuleRuntime extends EventEmitter {
  state: ViceModuleRuntimeState = 'stopped';
  error?: string;
  readonly logs: Array<{ ts: number; stream: 'stdout' | 'stderr'; line: string }> = [];

  private child: UtilityProcess | null = null;
  private ready = false;
  private readyWaiters: Array<{ resolve: () => void; reject: (e: Error) => void }> = [];
  private pending = new Map<number, Pending>();
  /** vice.modules.call -> this module's exports (rejected with MODULE_UNAVAILABLE on exit). */
  private exportPending = new Map<number, Pending>();
  private uninstallWaiters = new Map<number, (handled: boolean) => void>();
  private seq = 1;
  private intentionalStop = false;
  private autoRestarts = 0;
  private restartTimer: NodeJS.Timeout | null = null;
  private stableTimer: NodeJS.Timeout | null = null;
  private stderrTail: string[] = [];
  private partial: Record<'stdout' | 'stderr', string> = { stdout: '', stderr: '' };
  private exitWaiters: Array<() => void> = [];
  private notifyQueue: MainToHost[] = [];

  constructor(private readonly deps: RuntimeDeps) {
    super();
  }

  get running(): boolean {
    return Boolean(this.child);
  }

  private setState(state: ViceModuleRuntimeState, error?: string): void {
    this.state = state;
    this.error = error;
    this.deps.onStateChange();
  }

  /** Start if not already running. Resolves when the backend posted 'ready'. */
  start(): Promise<void> {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.child) return this.ready ? Promise.resolve() : this.waitReady();
    const { launch, error } = this.deps.prepare();
    if (!launch) {
      this.setState('crashed', error || 'Module cannot start.');
      return Promise.reject(new Error(error || 'Module cannot start.'));
    }
    this.intentionalStop = false;
    this.ready = false;
    this.stderrTail = [];
    this.setState('starting');
    let child: UtilityProcess;
    try {
      child = utilityProcess.fork(launch.hostPath, [], {
        serviceName: `vice-module-${this.deps.id}`,
        cwd: launch.cwd,
        env: launch.env,
        stdio: 'pipe',
      });
    } catch (err) {
      this.setState('crashed', `Failed to start backend: ${(err as Error).message}`);
      return Promise.reject(err);
    }
    this.child = child;
    child.stdout?.on('data', (d: Buffer) => this.onOutput('stdout', d));
    child.stderr?.on('data', (d: Buffer) => this.onOutput('stderr', d));
    child.on('message', (msg: HostToMain) => this.onMessage(msg));
    child.on('exit', (code: number) => this.onExit(child, code));
    child.postMessage({ t: 'init', payload: launch.init } satisfies MainToHost);
    const p = this.waitReady();
    p.catch(() => {});
    return p;
  }

  private waitReady(): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.readyWaiters = this.readyWaiters.filter((w) => w.resolve !== done);
        reject(new Error('Module backend did not become ready in time.'));
      }, READY_TIMEOUT_MS);
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      this.readyWaiters.push({
        resolve: done,
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
    });
  }

  private onOutput(stream: 'stdout' | 'stderr', data: Buffer): void {
    const text = this.partial[stream] + data.toString('utf8');
    const lines = text.split(/\r?\n/);
    this.partial[stream] = lines.pop() ?? '';
    if (this.partial[stream].length > 8192) {
      lines.push(this.partial[stream]);
      this.partial[stream] = '';
    }
    for (const raw of lines) {
      const line = raw.length > 4000 ? `${raw.slice(0, 4000)}…` : raw;
      this.logs.push({ ts: Date.now(), stream, line });
      if (this.logs.length > LOG_LINES) this.logs.splice(0, this.logs.length - LOG_LINES);
      if (stream === 'stderr') {
        this.stderrTail.push(line);
        if (this.stderrTail.length > 20) this.stderrTail.shift();
      }
      this.deps.onLog(line, stream);
    }
  }

  private post(msg: MainToHost): boolean {
    if (!this.child) return false;
    try {
      this.child.postMessage(msg);
      return true;
    } catch {
      return false;
    }
  }

  /** Fire-and-forget notification to the backend: queued while starting, dropped when stopped. */
  notify(msg: MainToHost): void {
    if (this.ready) this.post(msg);
    else if (this.child) this.notifyQueue.push(msg);
  }

  private onMessage(msg: HostToMain): void {
    if (!msg || typeof msg !== 'object') return;
    switch (msg.t) {
      case 'ready': {
        this.ready = true;
        for (const q of this.notifyQueue.splice(0)) this.post(q);
        this.setState('running');
        const waiters = this.readyWaiters.splice(0);
        for (const w of waiters) w.resolve();
        if (this.stableTimer) clearTimeout(this.stableTimer);
        this.stableTimer = setTimeout(() => {
          this.autoRestarts = 0;
        }, STABLE_RESET_MS);
        break;
      }
      case 'invoke-result': {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.ok) p.resolve(msg.result);
        else p.reject(new Error(msg.error || 'Module handler failed.'));
        break;
      }
      case 'export-result': {
        const p = this.exportPending.get(msg.id);
        if (!p) return;
        this.exportPending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.ok) p.resolve(msg.result);
        else p.reject(new ModuleCallError(msg.error || 'Module export failed.', typeof msg.code === 'string' ? msg.code : ''));
        break;
      }
      case 'uninstall-done': {
        const w = this.uninstallWaiters.get(msg.id);
        if (w) {
          this.uninstallWaiters.delete(msg.id);
          w(msg.handled === true);
        }
        break;
      }
      case 'ui-send':
        if (typeof msg.channel === 'string') {
          this.deps.onUiSend(msg.channel, Array.isArray(msg.args) ? msg.args : [], typeof msg.target === 'number' ? msg.target : undefined);
        }
        break;
      case 'request': {
        const id = msg.id;
        this.deps
          .onRequest(msg.method, msg.params || {})
          .then((result) => this.post({ t: 'host-result', id, ok: true, result }))
          .catch((err: Error & { code?: unknown }) =>
            this.post({
              t: 'host-result',
              id,
              ok: false,
              error: err?.message || String(err),
              code: typeof err?.code === 'string' ? err.code : undefined,
            })
          );
        break;
      }
      default:
        break;
    }
  }

  private onExit(child: UtilityProcess, code: number): void {
    if (this.child !== child) return;
    this.child = null;
    this.ready = false;
    this.notifyQueue = [];
    for (const k of ['stdout', 'stderr'] as const) {
      if (this.partial[k]) {
        this.onOutput(k, Buffer.from('\n'));
      }
    }
    if (this.stableTimer) {
      clearTimeout(this.stableTimer);
      this.stableTimer = null;
    }
    const stopErr = new Error(this.intentionalStop ? 'Module backend stopped.' : `Module backend exited (code ${code}).`);
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(stopErr);
    }
    this.pending.clear();
    for (const [, p] of this.exportPending) {
      clearTimeout(p.timer);
      p.reject(new ModuleCallError(`Module "${this.deps.id}" ${this.intentionalStop ? 'was stopped' : 'crashed'} during the call.`, 'MODULE_UNAVAILABLE'));
    }
    this.exportPending.clear();
    for (const [, w] of this.uninstallWaiters) w(false);
    this.uninstallWaiters.clear();
    for (const w of this.readyWaiters.splice(0)) w.reject(stopErr);
    const exitWaiters = this.exitWaiters.splice(0);
    for (const w of exitWaiters) w();

    if (this.intentionalStop) {
      this.setState('stopped');
      return;
    }
    const tail = this.stderrTail.slice(-12).join('\n');
    const error = `Backend exited with code ${code}.${tail ? `\n${tail}` : ''}`;
    this.setState('crashed', error);
    if (this.autoRestarts < MAX_AUTO_RESTARTS) {
      const delay = RESTART_BACKOFF_MS[this.autoRestarts] ?? 10_000;
      this.autoRestarts += 1;
      this.deps.onLog(`[vice] backend crashed; restarting in ${delay / 1000}s (attempt ${this.autoRestarts}/${MAX_AUTO_RESTARTS})`, 'stderr');
      this.restartTimer = setTimeout(() => {
        this.restartTimer = null;
        if (this.state === 'crashed' && !this.child) {
          this.start().catch(() => {});
        }
      }, delay);
    } else {
      this.deps.onLog('[vice] backend crashed too often; not restarting automatically (use Reload).', 'stderr');
    }
  }

  /** Graceful stop: ask the host to shut down, then kill after a grace period. */
  stop(): Promise<void> {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    const child = this.child;
    if (!child) {
      if (this.state !== 'stopped') this.setState('stopped');
      return Promise.resolve();
    }
    this.intentionalStop = true;
    return new Promise((resolve) => {
      this.exitWaiters.push(resolve);
      this.post({ t: 'shutdown' });
      setTimeout(() => {
        if (this.child === child) {
          try {
            child.kill();
          } catch {
            /* already gone */
          }
        }
      }, STOP_GRACE_MS);
    });
  }

  /** Manual restart (Reload): resets the crash counter. */
  async restart(): Promise<void> {
    this.autoRestarts = 0;
    await this.stop();
    await this.start();
  }

  /** Synchronous best-effort kill for app quit. */
  killNow(): void {
    this.intentionalStop = true;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    const child = this.child;
    if (!child) return;
    this.post({ t: 'shutdown' });
    try {
      child.kill();
    } catch {
      /* ignore */
    }
  }

  async invoke(channel: string, args: unknown[], guestId: number, url: string): Promise<unknown> {
    if (!this.ready) await this.start();
    return new Promise((resolve, reject) => {
      const id = this.seq++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Module handler '${channel}' timed out.`));
      }, INVOKE_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      if (!this.post({ t: 'invoke', id, channel, args, guestId, url })) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error('Module backend is not running.'));
      }
    });
  }

  /**
   * Call a vice.exports handler of this (already ready) backend for module `from`.
   * Rejects with ModuleCallError (MODULE_UNAVAILABLE / NO_EXPORT / TIMEOUT / handler code).
   */
  callExport(name: string, args: unknown[], from: string, timeoutMs: number): Promise<unknown> {
    if (!this.ready) {
      return Promise.reject(new ModuleCallError(`Module "${this.deps.id}" is not running.`, 'MODULE_UNAVAILABLE'));
    }
    return new Promise((resolve, reject) => {
      const id = this.seq++;
      const timer = setTimeout(() => {
        this.exportPending.delete(id);
        reject(new ModuleCallError(`${this.deps.id}.${name}() timed out.`, 'TIMEOUT'));
      }, Math.max(1, timeoutMs));
      this.exportPending.set(id, { resolve, reject, timer });
      if (!this.post({ t: 'export-call', id, name, args, from })) {
        clearTimeout(timer);
        this.exportPending.delete(id);
        reject(new ModuleCallError(`Module "${this.deps.id}" is not running.`, 'MODULE_UNAVAILABLE'));
      }
    });
  }

  /**
   * Run the backend's vice.on('uninstall') handlers (backend must be ready). Resolves true when
   * handlers ran, false when there were none / the backend is gone; never rejects.
   */
  runUninstallHook(timeoutMs: number): Promise<boolean> {
    if (!this.ready) return Promise.resolve(false);
    return new Promise((resolve) => {
      const id = this.seq++;
      const timer = setTimeout(() => {
        this.uninstallWaiters.delete(id);
        resolve(false);
      }, timeoutMs);
      this.uninstallWaiters.set(id, (handled) => {
        clearTimeout(timer);
        resolve(handled);
      });
      if (!this.post({ t: 'uninstall', id })) {
        clearTimeout(timer);
        this.uninstallWaiters.delete(id);
        resolve(false);
      }
    });
  }

  async send(channel: string, args: unknown[], guestId: number, url: string): Promise<void> {
    if (!this.ready) await this.start();
    this.post({ t: 'send', channel, args, guestId, url });
  }
}
