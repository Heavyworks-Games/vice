/**
 * worker_threads entry for history scanning / full-text search (bundled to dist-electron/historyWorker.js).
 * Keeps all heavy transcript I/O + JSON parsing off the Electron main process.
 * Must stay electron-free (see historyCore.ts).
 */
import { parentPort, workerData } from 'node:worker_threads';
import {
  collectHistoryItems,
  configureHistoryCachePersistence,
  searchHistoryCore,
  type HistorySettingsLite,
} from './historyCore';

interface WorkerRequest {
  id: number;
  op: 'collect' | 'search';
  settings: HistorySettingsLite;
  query?: string;
  folderFilter?: string | null;
}

const port = parentPort;
if (port) {
  const data = (workerData || {}) as { cacheFile?: string | null };
  configureHistoryCachePersistence(data.cacheFile || null);

  let searchGen = 0;

  port.on('message', async (req: WorkerRequest) => {
    try {
      if (req.op === 'collect') {
        const result = await collectHistoryItems(req.settings.profiles);
        port.postMessage({ id: req.id, ok: true, result });
        return;
      }
      if (req.op === 'search') {
        const myGen = ++searchGen;
        const result = await searchHistoryCore(
          req.settings,
          req.query || '',
          req.folderFilter,
          () => myGen !== searchGen
        );
        port.postMessage({ id: req.id, ok: true, result });
        return;
      }
      port.postMessage({ id: req.id, ok: false, error: `Unknown op ${String((req as WorkerRequest).op)}` });
    } catch (err) {
      port.postMessage({ id: req.id, ok: false, error: (err as Error)?.message || String(err) });
    }
  });
}
