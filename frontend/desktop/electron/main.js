import { BrowserWindow, Menu, Tray, app, clipboard, dialog, ipcMain, nativeImage, net, protocol, screen, session, shell, webContents } from 'electron';
import { readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeBehaviors, normalizeCloseBehavior } from './preferences.js';
import {
  DESKTOP_AGENT_SCHEME,
  handleDesktopAgentRequest,
  registerDesktopAgentScheme,
  resolveDesktopAgentOrigin,
  resolveDesktopReaderOrigin,
} from './agent-gateway.js';
import {
  DESKTOP_ARCHIVE_PDF_PROGRESS_CHANNEL,
  DESKTOP_ARCHIVE_PDF_SAVE_CHANNEL,
  DESKTOP_ARCHIVE_PDF_SCHEME,
  DesktopArchivePdfCache,
  registerDesktopArchivePdfScheme,
  registerDesktopPrivilegedSchemes,
  resolveDesktopArchiveCdnOrigin,
  sanitizePdfFilename,
} from './archive-pdf-gateway.js';
import {
  DESKTOP_SEARCH_CHANNEL,
  handleDesktopSearchRequest,
  resolveDesktopSearchOrigin,
} from './search-gateway.js';
import { getDefaultWindowBounds, getRestorableWindowBounds } from './window-state.js';
import { DesktopRendererOtaManager } from './renderer-ota.js';
import { setupDesktopUpdater, stopDesktopUpdater } from './updater.js';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const resolveShellVersion = () => {
  const electronVersion = app.getVersion();
  if (app.isPackaged && /^\d+\.\d+\.\d+$/.test(electronVersion)) return electronVersion;
  try {
    const pkg = JSON.parse(readFileSync(path.join(currentDir, '../package.json'), 'utf8'));
    if (typeof pkg.version === 'string' && /^\d+\.\d+\.\d+$/.test(pkg.version)) return pkg.version;
  } catch {
    // Fall back to Electron's reported version when package metadata is absent.
  }
  return electronVersion;
};
const brandIconPath = path.join(currentDir, '../dist/brand/jojo-kanbao-mark.png');
const windowsIconPath = path.join(currentDir, 'assets/icon.ico');
const appIconPath = process.platform === 'win32' ? windowsIconPath : brandIconPath;
const rendererUrl = process.env.JOJO_DESKTOP_RENDERER_URL;
const remoteDebuggingPort = process.env.JOJO_DESKTOP_REMOTE_DEBUGGING_PORT;
// Packaged builds load the renderer from file://, whose origin serializes as
// "null" and never matches the search service's browser-origin allowlist, so
// searches go through the main process instead of the renderer's fetch().
const searchOrigin = resolveDesktopSearchOrigin(
  process.env.JOJO_DESKTOP_SEARCH_ORIGIN,
  app.isPackaged,
);
let mainWindow;
let tray;
let isQuitting = false;
let pendingCloseWindow;
let rendererOtaManager;
let activeRendererEntry;
let archivePdfCache;
let closeBehavior = 'ask';
let ragWorkspaceEnabled = false;
let timesWorkspaceEnabled = false;
const windowStatePath = () => path.join(app.getPath('userData'), 'window-state.json');
const preferencesPath = () => path.join(app.getPath('userData'), 'desktop-preferences.json');

app.setName('JOJO看报');
if (process.platform === 'win32') app.setAppUserModelId('cn.jojokanbao.desktop');
registerDesktopPrivilegedSchemes(
  protocol,
  registerDesktopAgentScheme,
  registerDesktopArchivePdfScheme,
);

function isWindowBounds(value) {
  return value
    && Number.isInteger(value.x)
    && Number.isInteger(value.y)
    && Number.isInteger(value.width)
    && Number.isInteger(value.height)
    && value.width >= 1024
    && value.height >= 720;
}

function isVisibleOnCurrentDisplays(bounds) {
  return screen.getAllDisplays().some(({ workArea }) => {
    const overlapWidth = Math.max(0, Math.min(bounds.x + bounds.width, workArea.x + workArea.width) - Math.max(bounds.x, workArea.x));
    const overlapHeight = Math.max(0, Math.min(bounds.y + bounds.height, workArea.y + workArea.height) - Math.max(bounds.y, workArea.y));
    return overlapWidth >= 160 && overlapHeight >= 80;
  });
}

async function readWindowState() {
  try {
    const state = JSON.parse(await readFile(windowStatePath(), 'utf8'));
    if (!isWindowBounds(state.bounds) || !isVisibleOnCurrentDisplays(state.bounds)) return {};
    const maximized = state.maximized === true;
    const workArea = screen.getDisplayMatching(state.bounds).workArea;
    return {
      bounds: getRestorableWindowBounds(state.bounds, workArea, maximized),
      maximized,
    };
  } catch {
    return {};
  }
}

async function readCloseBehavior() {
  try {
    const preferences = JSON.parse(await readFile(preferencesPath(), 'utf8'));
    return normalizeCloseBehavior(preferences.closeBehavior);
  } catch {
    return 'ask';
  }
}

async function saveCloseBehavior(value) {
  const normalized = normalizeCloseBehavior(value);
  closeBehavior = normalized;
  await writeFile(preferencesPath(), JSON.stringify({ closeBehavior: normalized }));
  return normalized;
}

function attachWindowStatePersistence(window) {
  let saveTimer;
  const save = () => {
    if (window.isDestroyed()) return;
    const state = {
      bounds: window.getNormalBounds(),
      maximized: window.isMaximized()
    };
    void writeFile(windowStatePath(), JSON.stringify(state)).catch(() => undefined);
  };
  const scheduleSave = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 300);
  };
  window.on('move', scheduleSave);
  window.on('resize', scheduleSave);
  window.on('maximize', scheduleSave);
  window.on('unmaximize', scheduleSave);
  window.on('close', () => {
    clearTimeout(saveTimer);
    save();
  });
}

function attachNativeContextMenu(window) {
  window.webContents.on('context-menu', (_event, params) => {
    const template = params.isEditable
      ? [
          { role: 'undo', enabled: params.editFlags.canUndo },
          { role: 'redo', enabled: params.editFlags.canRedo },
          { type: 'separator' },
          { role: 'cut', enabled: params.editFlags.canCut },
          { role: 'copy', enabled: params.editFlags.canCopy },
          { role: 'paste', enabled: params.editFlags.canPaste },
          { type: 'separator' },
          { role: 'selectAll', enabled: params.editFlags.canSelectAll }
        ]
      : params.selectionText
        ? [{ role: 'copy' }, { role: 'selectAll' }]
        : [];
    if (template.length > 0) Menu.buildFromTemplate(template).popup({ window });
  });
}

function showMainWindow() {
  if (!mainWindow) {
    void createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function setupTray() {
  if (tray) return;
  const sourceIcon = nativeImage.createFromPath(appIconPath);
  const trayIcon = process.platform === 'win32'
    ? sourceIcon
    : sourceIcon.resize({ width: 16, height: 16, quality: 'best' });
  if (process.platform === 'darwin') trayIcon.setTemplateImage(true);
  tray = new Tray(trayIcon);
  tray.setToolTip('JOJO看报');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开 JOJO看报', click: showMainWindow },
    { label: '设置', click: openSettings },
    { type: 'separator' },
    { label: '退出', click: () => app.quit() },
  ]));
  tray.on('click', showMainWindow);
}

function attachCloseChoice(window) {
  window.on('close', (event) => {
    if (isQuitting) return;
    if (closeBehavior === 'quit') {
      isQuitting = true;
      return;
    }
    event.preventDefault();
    if (closeBehavior === 'tray') {
      window.hide();
      return;
    }
    if (pendingCloseWindow === window) return;
    pendingCloseWindow = window;
    window.webContents.send('jojo-desktop:request-close-choice');
  });
}

ipcMain.on('jojo-desktop:close-choice', async (event, choice) => {
  const window = pendingCloseWindow;
  if (!window || window.isDestroyed() || event.sender !== window.webContents) return;
  if (!['tray', 'quit', 'cancel'].includes(choice)) return;
  pendingCloseWindow = undefined;
  if (choice === 'cancel') return;
  await saveCloseBehavior(choice).catch(() => undefined);
  if (choice === 'tray') {
    window.hide();
  } else if (choice === 'quit') {
    isQuitting = true;
    app.quit();
  }
});

if (remoteDebuggingPort) app.commandLine.appendSwitch('remote-debugging-port', remoteDebuggingPort);

function navigateTo(pathname) {
  mainWindow?.webContents.send('jojo-desktop:navigate', pathname);
}

function openSettings() {
  showMainWindow();
  navigateTo('/settings');
}

function setupApplicationMenu() {
  const template = [
    {
      label: '文件',
      submenu: [
        { label: '设置', accelerator: 'CmdOrCtrl+,', click: openSettings },
        { type: 'separator' },
        { role: process.platform === 'darwin' ? 'close' : 'quit' }
      ]
    },
    {
      label: '前往',
      submenu: [
        { label: '今日阅读', accelerator: 'CmdOrCtrl+1', click: () => navigateTo('/') },
        { label: '资料库', accelerator: 'CmdOrCtrl+2', click: () => navigateTo('/library') },
        { label: '搜索', accelerator: 'CmdOrCtrl+3', click: () => navigateTo('/search') },
        ...(ragWorkspaceEnabled
          ? [{ label: 'AI（Beta）', accelerator: 'CmdOrCtrl+4', click: () => navigateTo('/rag') }]
          : []),
        ...(timesWorkspaceEnabled
          ? [{ label: '时事（Beta）', accelerator: 'CmdOrCtrl+5', click: () => navigateTo('/times') }]
          : [])
      ]
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo' }, { role: 'redo' }, { type: 'separator' },
        { role: 'cut' },
        {
          label: '复制',
          accelerator: 'CmdOrCtrl+C',
          click: () => {
            const focused = webContents.getFocusedWebContents();
            if (!focused) return;
            focused.copy();
            if (mainWindow && focused === mainWindow.webContents) {
              focused.send('jojo-desktop:copy');
            }
          }
        },
        { role: 'paste' }, { role: 'selectAll' }
      ]
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload' }, { role: 'forceReload' }, { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
        ...(app.isPackaged ? [] : [{ type: 'separator' }, { role: 'toggleDevTools' }])
      ]
    },
    { label: '窗口', submenu: [{ role: 'minimize' }, { role: 'togglefullscreen' }] }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function createWindow() {
  const savedState = await readWindowState();
  const initialBounds = savedState.bounds ?? getDefaultWindowBounds(screen.getPrimaryDisplay().workArea);
  const window = new BrowserWindow({
    ...initialBounds,
    minWidth: 1024,
    minHeight: 720,
    show: false,
    title: 'JOJO看报',
    icon: appIconPath,
    backgroundColor: '#f4f4f2',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    ...(process.platform === 'darwin' ? {} : {
      titleBarOverlay: {
        color: '#ffffff',
        symbolColor: '#202020',
        height: 64
      }
    }),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(currentDir, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  mainWindow = window;
  window.setMenuBarVisibility(false);
  attachWindowStatePersistence(window);
  attachNativeContextMenu(window);
  attachCloseChoice(window);
  window.once('ready-to-show', () => {
    if (savedState.maximized) window.maximize();
    window.show();
  });
  window.on('closed', () => {
    if (pendingCloseWindow === window) pendingCloseWindow = undefined;
    if (mainWindow === window) mainWindow = undefined;
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('mailto:')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    const allowedOrigin = rendererUrl ? new URL(rendererUrl).origin : 'file://';
    const targetOrigin = new URL(url).origin;
    if (targetOrigin === allowedOrigin || (allowedOrigin === 'file://' && url.startsWith('file://'))) return;
    event.preventDefault();
    if (url.startsWith('https://') || url.startsWith('mailto:')) void shell.openExternal(url);
  });

  const handleProbationFailure = async () => {
    if (!rendererOtaManager?.probationActive || window.isDestroyed()) return;
    const recovery = await rendererOtaManager.rollbackActiveProbation().catch(() => null);
    if (recovery?.rolledBack && !window.isDestroyed()) {
      activeRendererEntry = { indexPath: recovery.indexPath, usingOta: Boolean(recovery.activeBundle) };
      await window.loadFile(recovery.indexPath);
    }
  };
  window.webContents.on('did-fail-load', (_event, errorCode, _desc, _url, isMainFrame) => {
    if (isMainFrame && errorCode !== -3) void handleProbationFailure();
  });
  window.webContents.on('render-process-gone', () => {
    void handleProbationFailure();
  });

  if (rendererUrl) {
    void window.loadURL(rendererUrl);
  } else if (activeRendererEntry?.usingOta) {
    void window.loadFile(activeRendererEntry.indexPath);
  } else {
    void window.loadFile(path.join(currentDir, '../dist/index.html'));
  }

}

ipcMain.handle('jojo-desktop:app-info', () => ({
  version: resolveShellVersion(),
  rendererVersion: rendererOtaManager?.getCurrentRendererVersion?.() ?? resolveShellVersion(),
  platform: process.platform,
  arch: process.arch
}));

ipcMain.handle(DESKTOP_SEARCH_CHANNEL, async (event, payload) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('unauthorized');
  return handleDesktopSearchRequest(payload, {
    fetch: (target, init) => net.fetch(target, init),
    searchOrigin,
  });
});

ipcMain.handle(DESKTOP_ARCHIVE_PDF_SAVE_CHANNEL, async (event, payload) => {
  if (!mainWindow || event.sender !== mainWindow.webContents || !archivePdfCache) {
    throw new Error('unauthorized');
  }
  const saveId = typeof payload?.saveId === 'string' ? payload.saveId.slice(0, 64) : '';
  const { upstreamUrl, joxObjectKey } = archivePdfCache.resolveTargetFromSourceUrl(
    String(payload?.url ?? ''),
    typeof payload?.joxObjectKey === 'string' ? payload.joxObjectKey : undefined,
  );
  const defaultPath = sanitizePdfFilename(payload?.filename);
  const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
    title: '保存 PDF',
    defaultPath,
    filters: [{ name: 'PDF 文档', extensions: ['pdf'] }],
  });
  if (canceled || !filePath) {
    return { canceled: true };
  }
  const { bytesWritten } = await archivePdfCache.exportFullPdf(
    upstreamUrl,
    joxObjectKey,
    filePath,
    (loadedBytes, totalBytes) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send(DESKTOP_ARCHIVE_PDF_PROGRESS_CHANNEL, {
          saveId,
          loadedBytes,
          totalBytes,
        });
      }
    },
  );
  return { canceled: false, bytesWritten };
});

ipcMain.handle('jojo-desktop:clipboard-write', (event, text) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('unauthorized');
  if (typeof text !== 'string' || text.length === 0 || text.length > 1_000_000) return false;
  clipboard.writeText(text);
  return true;
});

ipcMain.handle('jojo-settings:close-behavior:get', (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('unauthorized');
  return closeBehavior;
});

ipcMain.handle('jojo-settings:close-behavior:save', async (event, value) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('unauthorized');
  if (!closeBehaviors.includes(value)) throw new Error('关闭行为设置无效');
  return saveCloseBehavior(value);
});

ipcMain.handle('jojo-settings:launch-at-login:get', (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('unauthorized');
  if (process.platform === 'linux') return false;
  return app.getLoginItemSettings().openAtLogin;
});

ipcMain.handle('jojo-settings:launch-at-login:save', (event, value) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('unauthorized');
  if (typeof value !== 'boolean') throw new Error('开机启动设置无效');
  if (process.platform === 'linux') return false;
  app.setLoginItemSettings({ openAtLogin: value });
  return app.getLoginItemSettings().openAtLogin;
});

ipcMain.on('jojo-desktop:feature-availability', (event, features) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return;
  const nextRagWorkspaceEnabled = features?.rag === true;
  const nextTimesWorkspaceEnabled = features?.times === true;
  if (
    ragWorkspaceEnabled === nextRagWorkspaceEnabled
    && timesWorkspaceEnabled === nextTimesWorkspaceEnabled
  ) return;
  ragWorkspaceEnabled = nextRagWorkspaceEnabled;
  timesWorkspaceEnabled = nextTimesWorkspaceEnabled;
  setupApplicationMenu();
});

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showMainWindow();
  });
  app.whenReady().then(async () => {
    session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
    const readerOrigin = resolveDesktopReaderOrigin(
      process.env.JOJO_DESKTOP_READER_ORIGIN,
      app.isPackaged,
    );
    const agentOrigin = resolveDesktopAgentOrigin(
      process.env.JOJO_DESKTOP_AGENT_ORIGIN,
      app.isPackaged,
    );
    protocol.handle(DESKTOP_AGENT_SCHEME, (request) => handleDesktopAgentRequest(request, {
      fetch: (target, init) => net.fetch(target, init),
      readerOrigin,
      agentOrigin,
    }));
    const archiveCdnOrigin = resolveDesktopArchiveCdnOrigin(
      process.env.JOJO_DESKTOP_ARCHIVE_CDN_ORIGIN,
      app.isPackaged,
    );
    archivePdfCache = new DesktopArchivePdfCache({
      cacheDir: path.join(app.getPath('userData'), 'archive-pdf-cache'),
      fetch: (target, init) => net.fetch(target, init),
      cdnOrigin: archiveCdnOrigin,
    });
    protocol.handle(DESKTOP_ARCHIVE_PDF_SCHEME, (request) => archivePdfCache.handleProtocolRequest(request));
    rendererOtaManager = new DesktopRendererOtaManager({
      userDataDir: app.getPath('userData'),
      builtinIndexPath: path.join(currentDir, '../dist/index.html'),
      shellVersion: resolveShellVersion(),
      isPackaged: app.isPackaged,
      configuredBaseUrl: process.env.JOJO_DESKTOP_OTA_BASE_URL,
      publicKeyPem: !app.isPackaged ? process.env.JOJO_DESKTOP_OTA_PUBLIC_KEY : undefined,
      fetch: (target, init) => net.fetch(target, init),
    });
    activeRendererEntry = await rendererOtaManager.resolveStartupEntry();
    closeBehavior = await readCloseBehavior();
    setupApplicationMenu();
    setupTray();
    await createWindow();
    setupDesktopUpdater({
      getMainWindow: () => mainWindow,
      beforeInstall: () => { isQuitting = true; },
      rendererOta: rendererOtaManager,
      onReloadRenderer: async (indexPath) => {
        activeRendererEntry = { indexPath, usingOta: true };
        if (mainWindow && !mainWindow.isDestroyed()) {
          await mainWindow.loadFile(indexPath);
        }
      },
    });

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) void createWindow();
    });
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  isQuitting = true;
  stopDesktopUpdater();
  tray?.destroy();
  tray = undefined;
});
