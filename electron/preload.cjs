"use strict";

const { contextBridge, ipcRenderer } = require("electron");

const commandListeners = new Set();
ipcRenderer.on("ngd:command", (_event, command) => {
  for (const cb of commandListeners) {
    try { cb(String(command)); } catch { /* ignore */ }
  }
});

contextBridge.exposeInMainWorld("ngd", {
  isDesktop: true,
  platform: process.platform,
  saveTextFile: (defaultName, content) => ipcRenderer.invoke("ngd:save-text", { defaultName, content }),
  openPath: (kind) => ipcRenderer.invoke("ngd:open-path", kind),
  pickAvatarFromDataDir: () => ipcRenderer.invoke("ngd:pick-avatar"),
  saveBuiltinKey: (envName, value) => ipcRenderer.invoke("ngd:save-builtin-key", { envName, value }),
  onCommand: (cb) => {
    commandListeners.add(cb);
    return () => commandListeners.delete(cb);
  },
});
