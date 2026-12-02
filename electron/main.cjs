const { app, BrowserWindow, Menu, ipcMain } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createPeerSync } = require('./peer-sync.cjs');

const devUrl = !app.isPackaged && process.env.NAVIGATOR_DEV_URL;
const entry = path.join(__dirname, '..', 'dist', 'index.html');
const allowedUrl = devUrl || pathToFileURL(entry).href;
const allowedScheduleUrl = new URL('./duty-schedule.html', allowedUrl).href;
let window;
let peerSync;

function matchesUrl(url, approved) {
  try {
    const candidate = new URL(url);
    candidate.hash = '';
    return candidate.href === approved;
  } catch {
    return false;
  }
}

function restrictNavigation(details) {
  const approved = details.isMainFrame ? allowedUrl : allowedScheduleUrl;
  if (!matchesUrl(details.url, approved)) details.preventDefault();
}

function sendToWindow(channel, payload) {
  if (window && !window.isDestroyed()) window.webContents.send('duty-sync:' + channel, payload);
}

function installPeerSync() {
  peerSync = createPeerSync({
    directory: app.getPath('userData'),
    onStatus: status => sendToWindow('status', status),
    onDocument: document => sendToWindow('document', document),
  });
  const methods = {
    'get-status': peerSync.getStatus,
    'get-document': peerSync.getDocument,
    'create-invite': peerSync.createInvite,
    join: peerSync.join,
    search: peerSync.search,
    disconnect: peerSync.disconnect,
    publish: peerSync.publish,
  };
  for (const [channel, handler] of Object.entries(methods)) {
    ipcMain.handle('duty-sync:' + channel, (event, ...args) => {
      if (!window || window.isDestroyed() || event.sender !== window.webContents ||
          event.senderFrame !== event.sender.mainFrame || !matchesUrl(event.senderFrame?.url, allowedUrl)) {
        throw new Error('Недоступная операция синхронизации.');
      }
      return handler(...args);
    });
  }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1440, height: 980, minWidth: 380, minHeight: 600,
    title: 'ДЦ Навигатор', backgroundColor: '#f5f5ef', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true },
  });
  window = win;
  win.on('closed', () => { if (window === win) window = null; });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-frame-navigate', restrictNavigation);
  win.webContents.on('will-redirect', restrictNavigation);
  win.webContents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  win.webContents.session.setPermissionCheckHandler(() => false);
  if (devUrl) win.loadURL(devUrl); else win.loadFile(entry);
}

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', () => {
    if (!window || window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    installPeerSync();
    createWindow();
    app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
  });
  app.on('before-quit', () => peerSync?.close());
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
} else {
  app.quit();
}
