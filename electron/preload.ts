import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { TermDeskAPI } from '../src/shared/types';

const api: TermDeskAPI = {
  // Settings & Profiles
  getSettings: () => ipcRenderer.invoke('settings:get'),
  updateSettings: (patch) => ipcRenderer.invoke('settings:update', patch),
  addProfile: (input) => ipcRenderer.invoke('profiles:add', input),
  updateProfile: (id, patch) => ipcRenderer.invoke('profiles:update', id, patch),
  deleteProfile: (id, removeFiles) => ipcRenderer.invoke('profiles:delete', id, removeFiles),
  syncProfileConfig: (id) => ipcRenderer.invoke('profiles:sync', id),
  setActiveProfile: (id) => ipcRenderer.invoke('profiles:setActive', id),

  // Workspaces, Git & History
  pickFolder: () => ipcRenderer.invoke('workspace:pickFolder'),
  pickFile: () => ipcRenderer.invoke('workspace:pickFile'),
  pinFolder: (folderPath) => ipcRenderer.invoke('workspace:pinFolder', folderPath),
  unpinFolder: (folderPath) => ipcRenderer.invoke('workspace:unpinFolder', folderPath),
  scanHistory: () => ipcRenderer.invoke('history:scan'),
  openInExplorer: (folderPath) => ipcRenderer.invoke('workspace:openInExplorer', folderPath),
  openLocalPath: (targetPath, reveal, baseCwd) =>
    ipcRenderer.invoke('workspace:openLocalPath', targetPath, Boolean(reveal), baseCwd),
  inspectLocalFile: (targetPath, baseCwd) =>
    ipcRenderer.invoke('workspace:inspectFile', targetPath, baseCwd),
  openExternal: (url) => ipcRenderer.invoke('workspace:openExternal', url),
  getGitStatus: (cwd, force) => ipcRenderer.invoke('git:status', cwd, force),
  checkTools: () => ipcRenderer.invoke('tools:check'),
  getToolInstallInfo: (tool) => ipcRenderer.invoke('tools:installInfo', tool),
  platform: process.platform,
  saveTranscript: (defaultFilename, content) =>
    ipcRenderer.invoke('transcript:save', defaultFilename, content),

  // PTY Sessions
  createSession: (req) => ipcRenderer.invoke('pty:create', req),
  listSessions: () => ipcRenderer.invoke('pty:list'),
  writeSession: (sessionId, data) => ipcRenderer.send('pty:write', { sessionId, data }),
  resizeSession: (sessionId, cols, rows) =>
    ipcRenderer.send('pty:resize', { sessionId, cols, rows }),
  renameSession: (sessionId, title) => ipcRenderer.invoke('pty:rename', sessionId, title),
  killSession: (sessionId) => ipcRenderer.invoke('pty:kill', sessionId),
  restartSession: (sessionId) => ipcRenderer.invoke('pty:restart', sessionId),
  getSessionBuffer: (sessionId) => ipcRenderer.invoke('pty:getBuffer', sessionId),
  getCleanTranscript: (sessionId) => ipcRenderer.invoke('pty:getCleanTranscript', sessionId),
  getSessionFeed: (sessionId) => ipcRenderer.invoke('pty:getFeed', sessionId),

  // Window controls
  minimizeWindow: () => ipcRenderer.send('window:minimize'),
  maximizeWindow: () => ipcRenderer.send('window:maximize'),
  closeWindow: () => ipcRenderer.send('window:close'),
  openNewWindow: () => ipcRenderer.send('window:newInstance'),
  quitApp: () => ipcRenderer.send('window:quitApp'),
  getPathForFile: (file: File) => {
    try {
      const p = webUtils.getPathForFile(file);
      // A real dropped/picked File: let main allow previewing it (path policy root)
      if (p) ipcRenderer.send('workspace:registerDroppedPath', p);
      return p;
    } catch {
      return '';
    }
  },

  // Remote Access
  getRemoteStatus: () => ipcRenderer.invoke('remote:status'),
  updateRemoteSettings: (patch) => ipcRenderer.invoke('remote:updateSettings', patch),
  startRemoteAccess: () => ipcRenderer.invoke('remote:start'),
  stopRemoteAccess: () => ipcRenderer.invoke('remote:stop'),
  rotateRemoteToken: () => ipcRenderer.invoke('remote:rotateToken'),
  refreshRemotePairingCode: () => ipcRenderer.invoke('remote:refreshPairingCode'),
  disconnectRemoteDevice: (deviceId) => ipcRenderer.invoke('remote:disconnectDevice', deviceId),
  installCloudflared: () => ipcRenderer.invoke('remote:installCloudflared'),
  retryRemoteTunnel: () => ipcRenderer.invoke('remote:retryTunnel'),
  onRemoteStatus: (cb) => {
    const handler = (_e: Electron.IpcRendererEvent, status: Parameters<typeof cb>[0]) =>
      cb(status);
    ipcRenderer.on('remote:status', handler);
    return () => ipcRenderer.removeListener('remote:status', handler);
  },

  // Self-Updater
  checkForUpdates: () => ipcRenderer.invoke('updater:check'),
  applyUpdate: (version) => ipcRenderer.invoke('updater:apply', version),

  // Clipboard image paste
  saveClipboardImage: () => ipcRenderer.invoke('clipboard:saveImage'),

  // Git Diff & Worktree Manager
  getGitDiffSummary: (cwd) => ipcRenderer.invoke('git:diffSummary', cwd),
  getGitFileDiff: (cwd, filePath, staged) =>
    ipcRenderer.invoke('git:fileDiff', cwd, filePath, Boolean(staged)),
  gitStageFile: (cwd, filePath) => ipcRenderer.invoke('git:stage', cwd, filePath),
  gitUnstageFile: (cwd, filePath) => ipcRenderer.invoke('git:unstage', cwd, filePath),
  gitDiscardFile: (cwd, filePath) => ipcRenderer.invoke('git:discard', cwd, filePath),
  gitCommit: (cwd, message) => ipcRenderer.invoke('git:commit', cwd, message),
  gitPush: (cwd) => ipcRenderer.invoke('git:push', cwd),
  gitListWorktrees: (cwd) => ipcRenderer.invoke('git:listWorktrees', cwd),
  gitCreateWorktree: (cwd, branchName) => ipcRenderer.invoke('git:createWorktree', cwd, branchName),
  gitRemoveWorktree: (cwd, worktreePath, force) =>
    ipcRenderer.invoke('git:removeWorktree', cwd, worktreePath, Boolean(force)),

  // Live Context Meter & Daily Usage
  getSessionContextUsage: (sessionId) => ipcRenderer.invoke('usage:sessionContext', sessionId),
  getSessionChatId: (sessionId) => ipcRenderer.invoke('session:chatId', sessionId),
  getDailyUsageSummary: (force) => ipcRenderer.invoke('usage:dailySummary', Boolean(force)),

  // Project File Explorer & Quick Open
  listProjectDir: (dirPath, rootPath) => ipcRenderer.invoke('files:listDir', dirPath, rootPath),
  searchProjectFiles: (rootPath, query) => ipcRenderer.invoke('files:search', rootPath, query),

  // Full-Text History Search & Trash / Permanent Deletion
  searchHistoryFullText: (query, folderFilter) =>
    ipcRenderer.invoke('history:searchFullText', query, folderFilter ?? null),
  permanentlyDeleteHistoryItem: (target) =>
    ipcRenderer.invoke('history:deletePermanent', target),
  purgeExpiredTrash: () => ipcRenderer.invoke('history:purgeTrash'),

  // Webhook Test
  testWebhook: (url) => ipcRenderer.invoke('notify:testWebhook', url),

  // Events
  onSessionData: (cb) => {
    const handler = (
      _e: Electron.IpcRendererEvent,
      payload: { sessionId: string; data: string; seq: number }
    ) => cb(payload);
    ipcRenderer.on('pty:data', handler);
    return () => ipcRenderer.removeListener('pty:data', handler);
  },
  onSessionStatus: (cb) => {
    const handler = (_e: Electron.IpcRendererEvent, session: Parameters<typeof cb>[0]) => cb(session);
    ipcRenderer.on('pty:status', handler);
    return () => ipcRenderer.removeListener('pty:status', handler);
  },
  onSessionExit: (cb) => {
    const handler = (
      _e: Electron.IpcRendererEvent,
      payload: { sessionId: string; exitCode: number; signal?: number }
    ) => cb(payload);
    ipcRenderer.on('pty:exit', handler);
    return () => ipcRenderer.removeListener('pty:exit', handler);
  },
  onSessionNotification: (cb) => {
    const handler = (
      _e: Electron.IpcRendererEvent,
      payload: { sessionId: string; kind: 'waiting' | 'done'; title: string; body: string }
    ) => cb(payload);
    ipcRenderer.on('pty:notification', handler);
    return () => ipcRenderer.removeListener('pty:notification', handler);
  },
  consumeLaunchRequests: () => ipcRenderer.invoke('workspace:consumeLaunchRequests'),
  onLaunchRequest: (cb) => {
    const handler = () => cb();
    ipcRenderer.on('workspace:launchRequest', handler);
    return () => ipcRenderer.removeListener('workspace:launchRequest', handler);
  },
  onOpenFolder: (cb) => {
    const handler = (_e: Electron.IpcRendererEvent, folderPath: string) => cb(folderPath);
    ipcRenderer.on('workspace:openFolder', handler);
    return () => ipcRenderer.removeListener('workspace:openFolder', handler);
  },

  // Vice Modules (extensions)
  modules: {
    list: () => ipcRenderer.invoke('modules:list'),
    registry: (force) => ipcRenderer.invoke('modules:registry', Boolean(force)),
    planInstall: (repoUrl, ref) => ipcRenderer.invoke('modules:planInstall', repoUrl, ref),
    installFromGit: (repoUrl, ref, options) => ipcRenderer.invoke('modules:installFromGit', repoUrl, ref, options),
    addLocal: () => ipcRenderer.invoke('modules:addLocal'),
    create: () => ipcRenderer.invoke('modules:create'),
    uninstall: (id, options) => ipcRenderer.invoke('modules:uninstall', id, options),
    setEnabled: (id, enabled, options) => ipcRenderer.invoke('modules:setEnabled', id, Boolean(enabled), options),
    dependents: (id) => ipcRenderer.invoke('modules:dependents', id),
    setTitlebarHidden: (id, hidden) => ipcRenderer.invoke('modules:setTitlebarHidden', id, Boolean(hidden)),
    checkUpdates: () => ipcRenderer.invoke('modules:checkUpdates'),
    update: (id, options) => ipcRenderer.invoke('modules:update', id, options),
    reload: (id) => ipcRenderer.invoke('modules:reload', id),
    getViewInfo: (id) => ipcRenderer.invoke('modules:getViewInfo', id),
    openFolder: (id) => ipcRenderer.invoke('modules:openFolder', id),
    onChanged: (cb) => {
      const handler = (_e: Electron.IpcRendererEvent, list: Parameters<typeof cb>[0]) => cb(list);
      ipcRenderer.on('modules:changed', handler);
      return () => ipcRenderer.removeListener('modules:changed', handler);
    },
    onOpenRequest: (cb) => {
      const handler = (_e: Electron.IpcRendererEvent, payload: { id: string }) => cb(payload);
      ipcRenderer.on('modules:openRequest', handler);
      return () => ipcRenderer.removeListener('modules:openRequest', handler);
    },
    onCloseRequest: (cb) => {
      const handler = (_e: Electron.IpcRendererEvent, payload: { id: string }) => cb(payload);
      ipcRenderer.on('modules:closeRequest', handler);
      return () => ipcRenderer.removeListener('modules:closeRequest', handler);
    },
    onWorkspaceRequest: (cb) => {
      const handler = (_e: Electron.IpcRendererEvent, req: Parameters<typeof cb>[0]) => cb(req);
      ipcRenderer.on('modules:workspaceRequest', handler);
      return () => ipcRenderer.removeListener('modules:workspaceRequest', handler);
    },
    activityList: () => ipcRenderer.invoke('modules:activityList'),
    onActivity: (cb) => {
      const handler = (_e: Electron.IpcRendererEvent, ev: Parameters<typeof cb>[0]) => cb(ev);
      ipcRenderer.on('modules:activity', handler);
      return () => ipcRenderer.removeListener('modules:activity', handler);
    },
    activityAction: (cardKey, payload) => ipcRenderer.invoke('modules:activityAction', cardKey, payload),
    launch: (id, ctx) => ipcRenderer.invoke('modules:launch', id, ctx),
  },
};

contextBridge.exposeInMainWorld('termdesk', api);
