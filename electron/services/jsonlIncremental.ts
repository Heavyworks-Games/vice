import fs from 'node:fs';

/**
 * Incremental JSONL reader with a per-file (mtime,size,offset) cache.
 *
 * Append-only transcripts (Claude / Codex .jsonl) are re-read only from the last consumed
 * byte offset, so polling a 30 MB live session costs only the newly appended bytes.
 * Truncation / rotation / rewrite (size shrank below the offset, or the file head changed)
 * triggers a full re-read with fresh state.
 *
 * NOTE: pure Node (no electron imports) — also bundled into the history worker.
 */
export interface IncrementalJsonlOptions<S> {
  /** Fresh per-file aggregate state. */
  init: () => S;
  /** Called for every complete, non-empty line (without the trailing newline). Must not throw. */
  onLine: (line: string, state: S) => void;
  /**
   * On a fresh (re)read, start this many bytes before EOF instead of at byte 0
   * (the first, possibly partial, line is skipped). Appends are then read incrementally.
   */
  initialTailBytes?: number;
  /** Max number of cached files (LRU). */
  maxEntries?: number;
}

interface Entry<S> {
  mtimeMs: number;
  size: number;
  offset: number;
  headSig: string;
  state: S;
}

const CHUNK_BYTES = 1024 * 1024;
const HEAD_SIG_BYTES = 256;

interface ReadPlan<S> {
  entry: Entry<S>;
  start: number;
  skipFirstLine: boolean;
}

export class IncrementalJsonlReader<S> {
  private entries = new Map<string, Entry<S>>();
  private inflight = new Map<string, Promise<S | null>>();
  private readonly maxEntries: number;
  /** Bumped whenever the cache content changes (used to decide when to persist). */
  revision = 0;

  constructor(private readonly opts: IncrementalJsonlOptions<S>) {
    this.maxEntries = opts.maxEntries ?? 4000;
  }

  /** Cached state for a file without touching the disk (may be stale). */
  peek(filePath: string): S | undefined {
    return this.entries.get(filePath)?.state;
  }

  delete(filePath: string): void {
    this.entries.delete(filePath);
  }

  clear(): void {
    this.entries.clear();
  }

  /** Serializable snapshot of the cache (state must be JSON-safe) for persistence across launches. */
  exportEntries(): Array<[string, Entry<S>]> {
    return Array.from(this.entries.entries());
  }

  importEntries(list: unknown): void {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (!Array.isArray(item) || typeof item[0] !== 'string') continue;
      const e = item[1] as Entry<S> | undefined;
      if (
        !e ||
        typeof e.mtimeMs !== 'number' ||
        typeof e.size !== 'number' ||
        typeof e.offset !== 'number' ||
        typeof e.headSig !== 'string' ||
        !e.state ||
        typeof e.state !== 'object'
      ) {
        continue;
      }
      this.entries.set(item[0], { ...e, state: { ...this.opts.init(), ...e.state } });
    }
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  /** Drops cache entries for files that no longer exist (not in `seen`). */
  prune(seen: Set<string>): void {
    for (const key of Array.from(this.entries.keys())) {
      if (!seen.has(key)) {
        this.entries.delete(key);
        this.revision++;
      }
    }
  }

  private plan(filePath: string, st: { mtimeMs: number; size: number }, headSig: string): ReadPlan<S> | 'hit' {
    const prev = this.entries.get(filePath);
    if (prev && prev.mtimeMs === st.mtimeMs && prev.size === st.size) {
      this.touch(filePath, prev);
      return 'hit';
    }
    if (prev && st.size >= prev.offset) {
      const n = Math.min(prev.headSig.length, headSig.length);
      if (prev.headSig.slice(0, n) === headSig.slice(0, n)) {
        prev.headSig = headSig.length > prev.headSig.length ? headSig : prev.headSig;
        return { entry: prev, start: prev.offset, skipFirstLine: false };
      }
    }
    // Fresh read (new file, truncated, rotated or rewritten)
    const tail = this.opts.initialTailBytes;
    const start = tail && st.size > tail ? st.size - tail : 0;
    return {
      entry: { mtimeMs: 0, size: 0, offset: start, headSig, state: this.opts.init() },
      start,
      skipFirstLine: start > 0,
    };
  }

  private touch(filePath: string, entry: Entry<S>): void {
    this.entries.delete(filePath);
    this.entries.set(filePath, entry);
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  private emitLines(text: string, state: S): void {
    for (const raw of text.split('\n')) {
      const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
      if (!line) continue;
      try {
        this.opts.onLine(line, state);
      } catch {
        // a consumer bug must never poison the cache
      }
    }
  }

  /**
   * Consumes one chunk. Returns the new pending (incomplete trailing line) buffer
   * and whether the first partial line still has to be skipped.
   */
  private consume(
    pending: Buffer,
    chunk: Buffer,
    skipFirstLine: boolean,
    state: S
  ): { pending: Buffer; skipFirstLine: boolean } {
    let data = pending.length > 0 ? Buffer.concat([pending, chunk]) : chunk;
    if (skipFirstLine) {
      const nl = data.indexOf(10);
      if (nl === -1) return { pending: data, skipFirstLine: true };
      data = data.subarray(nl + 1);
    }
    const lastNl = data.lastIndexOf(10);
    if (lastNl === -1) return { pending: data, skipFirstLine: false };
    this.emitLines(data.toString('utf8', 0, lastNl), state);
    return { pending: Buffer.from(data.subarray(lastNl + 1)), skipFirstLine: false };
  }

  /** Handles a trailing line without newline: consumed only if it is already complete JSON. */
  private finish(pending: Buffer, skipFirstLine: boolean, state: S): number {
    if (skipFirstLine || pending.length === 0) return pending.length;
    const text = pending.toString('utf8').trim();
    if (!text.startsWith('{')) return pending.length;
    try {
      JSON.parse(text);
    } catch {
      return pending.length; // still being written
    }
    this.emitLines(text, state);
    return 0;
  }

  private commit(filePath: string, plan: ReadPlan<S>, st: { mtimeMs: number; size: number }, leftover: number): S {
    const { entry } = plan;
    entry.offset = st.size - leftover;
    entry.mtimeMs = st.mtimeMs;
    entry.size = st.size;
    this.revision++;
    this.touch(filePath, entry);
    return entry.state;
  }

  readSync(filePath: string): S | null {
    let fd: number | undefined;
    try {
      fd = fs.openSync(filePath, 'r');
      const st = fs.fstatSync(fd);
      const sigBuf = Buffer.alloc(Math.min(HEAD_SIG_BYTES, st.size));
      if (sigBuf.length > 0) fs.readSync(fd, sigBuf, 0, sigBuf.length, 0);
      const plan = this.plan(filePath, st, sigBuf.toString('latin1'));
      if (plan === 'hit') return this.entries.get(filePath)!.state;

      let pos = plan.start;
      let pending: Buffer = Buffer.alloc(0);
      let skip = plan.skipFirstLine;
      const buf = Buffer.alloc(Math.min(CHUNK_BYTES, Math.max(1, st.size - pos)));
      while (pos < st.size) {
        const want = Math.min(buf.length, st.size - pos);
        const n = fs.readSync(fd, buf, 0, want, pos);
        if (n <= 0) break;
        pos += n;
        ({ pending, skipFirstLine: skip } = this.consume(pending, Buffer.from(buf.subarray(0, n)), skip, plan.entry.state));
      }
      const leftover = this.finish(pending, skip, plan.entry.state) + (st.size - pos);
      return this.commit(filePath, plan, st, leftover);
    } catch {
      this.entries.delete(filePath);
      return null;
    } finally {
      if (fd !== undefined) {
        try {
          fs.closeSync(fd);
        } catch {
          /* ignore */
        }
      }
    }
  }

  /** Async variant (yields between 1 MB chunks). Concurrent calls for the same file share one read. */
  read(filePath: string): Promise<S | null> {
    const running = this.inflight.get(filePath);
    if (running) return running;
    const p = this.readAsyncInternal(filePath).finally(() => {
      this.inflight.delete(filePath);
    });
    this.inflight.set(filePath, p);
    return p;
  }

  private async readAsyncInternal(filePath: string): Promise<S | null> {
    let fh: fs.promises.FileHandle | undefined;
    try {
      fh = await fs.promises.open(filePath, 'r');
      const st = await fh.stat();
      const sigBuf = Buffer.alloc(Math.min(HEAD_SIG_BYTES, st.size));
      if (sigBuf.length > 0) await fh.read(sigBuf, 0, sigBuf.length, 0);
      const plan = this.plan(filePath, st, sigBuf.toString('latin1'));
      if (plan === 'hit') return this.entries.get(filePath)!.state;

      let pos = plan.start;
      let pending: Buffer = Buffer.alloc(0);
      let skip = plan.skipFirstLine;
      const buf = Buffer.alloc(Math.min(CHUNK_BYTES, Math.max(1, st.size - pos)));
      while (pos < st.size) {
        const want = Math.min(buf.length, st.size - pos);
        const { bytesRead } = await fh.read(buf, 0, want, pos);
        if (bytesRead <= 0) break;
        pos += bytesRead;
        ({ pending, skipFirstLine: skip } = this.consume(
          pending,
          Buffer.from(buf.subarray(0, bytesRead)),
          skip,
          plan.entry.state
        ));
      }
      const leftover = this.finish(pending, skip, plan.entry.state) + (st.size - pos);
      return this.commit(filePath, plan, st, leftover);
    } catch {
      this.entries.delete(filePath);
      return null;
    } finally {
      if (fh) {
        try {
          await fh.close();
        } catch {
          /* ignore */
        }
      }
    }
  }
}
