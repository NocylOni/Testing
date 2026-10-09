'use strict';
// Penumbra — Electron main process. Deliberately small: all the interesting work happens in the
// sandboxed renderer (src/). This file owns the window, the menu, and "open with" file handling.

const { app, BrowserWindow, Menu, shell, ipcMain, dialog, session } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const IMAGE_EXT = /\.(png|jpe?g|webp|gif|bmp)$/i;
const isDev = !app.isPackaged;
let win = null;
let pendingFile = null;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
app.on('second-instance', (_e, argv) => {
  const f = findImageArg(argv);
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
    if (f) sendFile(f);
  }
});

function findImageArg(argv) {
  return argv.slice(1).find((a) => IMAGE_EXT.test(a) && fs.existsSync(a));
}

function sendFile(file) {
  try {
    const bytes = fs.readFileSync(file);
    if (bytes.length > 200 * 1024 * 1024) throw new Error('file is larger than 200 MB');
    win.webContents.send('open-file', { name: path.basename(file), bytes });
  } catch (e) {
    dialog.showErrorBox('Could not open image', `${file}\n\n${e.message}`);
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1480, height: 920, minWidth: 1120, minHeight: 700,
    backgroundColor: '#121317',
    title: 'Penumbra',
    show: false,
    autoHideMenuBar: true,
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(__dirname, '..', 'src', 'index.html'));

  // Only our own page may live in this window; links go to the real browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('file://')) e.preventDefault(); });

  const first = pendingFile || findImageArg(process.argv);
  if (first) win.webContents.once('did-finish-load', () => setTimeout(() => sendFile(first), 150));
  win.on('closed', () => { win = null; });
}

function buildMenu() {
  const send = (cmd) => () => win && win.webContents.send('menu', cmd);
  const template = [
    { label: '&File', submenu: [
      { label: 'Open image…', accelerator: 'CmdOrCtrl+O', registerAccelerator: false, click: send('open') },
      { label: 'Save pencil study…', accelerator: 'CmdOrCtrl+S', registerAccelerator: false, click: send('export') },
      { type: 'separator' },
      { role: 'quit' },
    ] },
    { label: '&View', submenu: [
      { role: 'togglefullscreen' },
      ...(isDev ? [{ type: 'separator' }, { role: 'reload' }, { role: 'toggleDevTools' }] : []),
    ] },
    { label: '&Help', submenu: [
      { label: 'Shortcuts && tips', click: send('help') },
      { label: 'About Penumbra', click: () => dialog.showMessageBox(win, {
        type: 'info', title: 'About Penumbra', message: `Penumbra ${app.getVersion()}`,
        detail: 'A pencil-study assistant: reads light, shadow, edges and shape in a reference photo and shows how to build them with a mechanical pencil.\n\nYour images stay on this computer.',
      }) },
    ] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

if (gotLock) app.whenReady().then(() => {
  // The renderer needs the clipboard (paste an image) and nothing else.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'clipboard-read' || permission === 'clipboard-sanitized-write'));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === 'clipboard-read' || permission === 'clipboard-sanitized-write');
  buildMenu();
  createWindow();
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('open-file', (e, file) => { e.preventDefault(); if (win) sendFile(file); else pendingFile = file; });
ipcMain.on('ping', (e) => { e.returnValue = 'pong'; }); // used by the Electron smoke test
