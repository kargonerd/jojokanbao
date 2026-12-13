const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('jojoDesktop', {
  appName: 'jojo-desktop',
  platform: process.platform,
  getAppInfo: () => ipcRenderer.invoke('jojo-desktop:app-info'),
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
