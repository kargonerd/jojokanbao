const { contextBridge, ipcRenderer } = require('electron');

const TRUSTED_PDF_CDN_HOSTS = new Set(['blacknews.jojokanbao.cn']);

function resolveArchivePdfUrl(url, joxObjectKey) {
  if (typeof url !== 'string' || !url) return url;
  try {
    const parsed = new URL(url);
    const isLoopback = ['127.0.0.1', '::1', 'localhost'].includes(parsed.hostname) && parsed.protocol === 'http:';
    const isTrustedHttps = parsed.protocol === 'https:' && TRUSTED_PDF_CDN_HOSTS.has(parsed.hostname);
    if ((!isTrustedHttps && !isLoopback) || !/\.(?:pdf|pdf\.jox)$/i.test(parsed.pathname)) {
      return url;
    }
    const target = new URL(`jojo-archive-pdf://cdn${parsed.pathname}`);
    const revision = parsed.searchParams.get('v');
    if (revision) target.searchParams.set('v', revision);
    if (typeof joxObjectKey === 'string' && joxObjectKey.trim()) {
      target.searchParams.set('joxKey', joxObjectKey.trim());
    }
    return target.href;
  } catch {
    return url;
  }
}

contextBridge.exposeInMainWorld('jojoDesktop', {
  appName: 'jojo-desktop',
  platform: process.platform,
  getAppInfo: () => ipcRenderer.invoke('jojo-desktop:app-info'),
  resolveArchivePdfUrl,
  saveArchivePdf: (payload) => ipcRenderer.invoke('jojo-archive-pdf:save', payload),
  onArchivePdfSaveProgress: (callback) => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on('jojo-archive-pdf:save-progress', listener);
    return () => ipcRenderer.removeListener('jojo-archive-pdf:save-progress', listener);
  },
  setFeatureAvailability: (features) => ipcRenderer.send('jojo-desktop:feature-availability', features),
  onNavigate: (callback) => {
    const listener = (_event, path) => callback(path);
    ipcRenderer.on('jojo-desktop:navigate', listener);
    return () => ipcRenderer.removeListener('jojo-desktop:navigate', listener);
  },
  onCopyRequested: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('jojo-desktop:copy', listener);
    return () => ipcRenderer.removeListener('jojo-desktop:copy', listener);
  },
  writeClipboardText: (text) => ipcRenderer.invoke('jojo-desktop:clipboard-write', text),
  onCloseChoiceRequested: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('jojo-desktop:request-close-choice', listener);
    return () => ipcRenderer.removeListener('jojo-desktop:request-close-choice', listener);
  },
  respondToCloseChoice: (choice) => {
    if (!['tray', 'quit', 'cancel'].includes(choice)) return;
    ipcRenderer.send('jojo-desktop:close-choice', choice);
  },
  search: (payload) => ipcRenderer.invoke('jojo-search:query', payload),
  settings: {
    getCloseBehavior: () => ipcRenderer.invoke('jojo-settings:close-behavior:get'),
    saveCloseBehavior: (behavior) => ipcRenderer.invoke('jojo-settings:close-behavior:save', behavior),
    getLaunchAtLogin: () => ipcRenderer.invoke('jojo-settings:launch-at-login:get'),
    saveLaunchAtLogin: (enabled) => ipcRenderer.invoke('jojo-settings:launch-at-login:save', enabled)
  },
  updates: {
    getState: () => ipcRenderer.invoke('jojo-updater:state:get'),
    check: () => ipcRenderer.invoke('jojo-updater:check'),
    install: () => ipcRenderer.invoke('jojo-updater:install'),
    markRendererHealthy: () => ipcRenderer.invoke('jojo-updater:renderer-healthy'),
    onState: (callback) => {
      const listener = (_event, state) => callback(state);
      ipcRenderer.on('jojo-updater:state', listener);
      return () => ipcRenderer.removeListener('jojo-updater:state', listener);
    }
  }
});
