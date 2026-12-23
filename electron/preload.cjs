const { contextBridge } = require('electron');

// Minimal preload surface; add explicit, allow-listed IPC methods here if desktop features need them.
contextBridge.exposeInMainWorld('electron', {
  platform: process.platform,
});
