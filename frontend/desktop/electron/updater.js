import { app, ipcMain } from 'electron';
import electronUpdater from 'electron-updater';

const { autoUpdater } = electronUpdater;
const initialCheckDelay = 15_000;
const checkInterval = 6 * 60 * 60 * 1_000;

let state = {
  supported: false,
  phase: 'idle',
  currentVersion: '',
  message: '自动更新只在正式安装版本中启用。',
};
let getMainWindow = () => undefined;
let beforeInstall = () => undefined;
let rendererOta;
let onReloadRenderer = () => undefined;
let checkTimer;
let intervalTimer;
let handlersRegistered = false;
let eventsRegistered = false;
let nativeUpdateDetected = false;

function updaterSupported() {
  return app.isPackaged
    && process.platform !== 'darwin'
    && (process.platform !== 'linux' || Boolean(process.env.APPIMAGE));
}

function anyUpdaterSupported() {
  return updaterSupported() || Boolean(rendererOta?.isConfigured());
}

function packagedUpdateMessage() {
  if (process.platform === 'darwin') return '请前往官网下载并安装最新版本。';
  return '请前往官网下载并安装最新版本。AppImage 版支持自动更新。';
}

function currentVersionLabel() {
  return rendererOta?.getCurrentRendererVersion?.() || app.getVersion();
}

function publicError(error) {
  const message = error instanceof Error ? error.message : String(error || '未知错误');
  return message.replace(/([A-Za-z]:)?[\\/][^\s]+/g, '[本机路径]').slice(0, 240);
}

function publish(patch) {
  state = { ...state, ...patch };
  const window = getMainWindow();
  if (window && !window.isDestroyed()) window.webContents.send('jojo-updater:state', state);
  return state;
}

async function runRendererOtaCheck() {
  if (!rendererOta?.isConfigured()) {
    return publish({
      supported: updaterSupported(),
      kind: 'native',
      phase: 'not-available',
      progress: undefined,
      currentVersion: currentVersionLabel(),
      message: '当前已是最新版本。',
      checkedAt: new Date().toISOString(),
    });
  }

  const result = await rendererOta.checkAndStage({
    onAvailable: (version) => {
      publish({
        supported: true,
        kind: 'renderer',
        phase: 'available',
        availableVersion: version,
        message: `发现新版前端 ${version}，准备下载…`,
      });
    },
    onProgress: (percent) => {
      publish({
        supported: true,
        kind: 'renderer',
        phase: 'downloading',
        progress: percent,
        message: `正在下载前端更新 ${percent}%`,
      });
    },
  });

  const checkedAt = new Date().toISOString();
  if (result.status === 'staged') {
    return publish({
      supported: true,
      kind: 'renderer',
      phase: 'downloaded',
      progress: 100,
      currentVersion: currentVersionLabel(),
      availableVersion: result.version,
      message: `前端更新 ${result.version} 已就绪，重新载入后生效。`,
      checkedAt,
    });
  }

  if (result.status === 'incompatible-shell') {
    return publish({
      supported: true,
      kind: 'renderer',
      phase: 'not-available',
      progress: undefined,
      currentVersion: currentVersionLabel(),
      availableVersion: undefined,
      message: updaterSupported()
        ? '发现新版本前端，等待客户端完整更新…'
        : `发现新版前端（需升级客户端至 ${result.minShellVersion}），请前往官网下载最新版。`,
      checkedAt,
    });
  }

  return publish({
    supported: true,
    kind: updaterSupported() ? 'native' : 'renderer',
    phase: 'not-available',
    progress: undefined,
    currentVersion: currentVersionLabel(),
    availableVersion: undefined,
    message: updaterSupported()
      ? '当前已是最新版本。'
      : '当前前端已是最新版本；桌面底座更新请从官网下载。',
    checkedAt,
  });
}

async function checkForUpdates(manual = false) {
  if (!anyUpdaterSupported()) {
    return publish({
      supported: false,
      phase: 'idle',
      message: manual && app.isPackaged
        ? packagedUpdateMessage()
        : manual ? '开发预览不连接正式更新通道。' : state.message,
    });
  }
  if (state.phase === 'checking' || state.phase === 'downloading') return state;
  if (state.phase === 'downloaded' && state.kind === 'native') return state;

  nativeUpdateDetected = false;
  publish({ supported: true, phase: 'checking', progress: undefined, message: '正在检查新版本…' });
  try {
    if (updaterSupported()) {
      await autoUpdater.checkForUpdates();
    }
    if (!nativeUpdateDetected) {
      await runRendererOtaCheck();
    }
  } catch (error) {
    publish({ supported: true, phase: 'error', progress: undefined, message: `检查失败：${publicError(error)}` });
  }
  return state;
}

function registerUpdaterEvents() {
  if (eventsRegistered) return;
  eventsRegistered = true;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowDowngrade = false;
  autoUpdater.allowPrerelease = false;
  autoUpdater.on('checking-for-update', () => {
    publish({ supported: true, kind: 'native', phase: 'checking', message: '正在检查新版本…' });
  });
  autoUpdater.on('update-available', (info) => {
    nativeUpdateDetected = true;
    publish({ supported: true, kind: 'native', phase: 'available', availableVersion: info.version, message: `发现新版本 ${info.version}，准备下载…` });
  });
  autoUpdater.on('download-progress', (progress) => {
    publish({
      supported: true,
      kind: 'native',
      phase: 'downloading',
      progress: Math.max(0, Math.min(100, Math.round(progress.percent))),
      message: `正在下载 ${Math.round(progress.percent)}%`,
    });
  });
  autoUpdater.on('update-not-available', () => {
    // Handled after checkForUpdates resolves so renderer OTA can run before reporting up-to-date.
  });
  autoUpdater.on('update-downloaded', (info) => {
    nativeUpdateDetected = true;
    publish({
      supported: true,
      kind: 'native',
      phase: 'downloaded',
      progress: 100,
      availableVersion: info.version,
      message: `${info.version} 已下载，重启后完成安装。`,
      checkedAt: new Date().toISOString(),
    });
  });
  autoUpdater.on('error', (error) => {
    publish({ supported: true, kind: 'native', phase: 'error', message: `更新失败：${publicError(error)}` });
  });
}

function registerUpdaterIpc() {
  if (handlersRegistered) return;
  handlersRegistered = true;
  const authorize = (event) => {
    const window = getMainWindow();
    if (!window || window.isDestroyed() || event.sender !== window.webContents) throw new Error('unauthorized');
  };
  ipcMain.handle('jojo-updater:state:get', (event) => {
    authorize(event);
    return state;
  });
  ipcMain.handle('jojo-updater:check', async (event) => {
    authorize(event);
    return checkForUpdates(true);
  });
  ipcMain.handle('jojo-updater:install', async (event) => {
    authorize(event);
    if (state.phase !== 'downloaded') throw new Error('update-not-downloaded');
    if (state.kind === 'renderer' && rendererOta) {
      const activated = await rendererOta.activatePending();
      publish({
        supported: true,
        kind: 'renderer',
        phase: 'not-available',
        progress: undefined,
        currentVersion: activated.bundle.id,
        availableVersion: undefined,
        message: `已应用前端更新 ${activated.bundle.id}。`,
        checkedAt: new Date().toISOString(),
      });
      await onReloadRenderer(activated.indexPath);
      return;
    }
    beforeInstall();
    autoUpdater.quitAndInstall(false, true);
  });
  ipcMain.handle('jojo-updater:renderer-healthy', async (event) => {
    authorize(event);
    return rendererOta ? rendererOta.markHealthy() : { cleared: false };
  });
}

export function setupDesktopUpdater(options) {
  getMainWindow = options.getMainWindow;
  beforeInstall = options.beforeInstall;
  rendererOta = options.rendererOta;
  onReloadRenderer = options.onReloadRenderer ?? (() => undefined);

  const supported = anyUpdaterSupported();
  state = {
    ...state,
    supported,
    currentVersion: currentVersionLabel(),
    message: supported
      ? '将在后台定期检查更新。'
      : app.isPackaged ? packagedUpdateMessage() : state.message,
  };
  registerUpdaterIpc();
  if (!supported) return;
  if (updaterSupported()) registerUpdaterEvents();
  checkTimer = setTimeout(() => void checkForUpdates(), initialCheckDelay);
  intervalTimer = setInterval(() => void checkForUpdates(), checkInterval);
}

export function stopDesktopUpdater() {
  clearTimeout(checkTimer);
  clearInterval(intervalTimer);
}
