'use strict';
// The only bridge between the sandboxed page and the main process: two one-way event feeds.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('penumbra', {
  platform: process.platform,
  onOpenFile: (cb) => ipcRenderer.on('open-file', (_e, { name, bytes }) => cb(name, bytes)),
  onMenu: (cb) => ipcRenderer.on('menu', (_e, cmd) => cb(cmd)),
});
