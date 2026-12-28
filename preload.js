'use strict';

/**
 * PNGAvatar — preload.js
 * Minimal, context-isolated bridge between the renderer and Electron main.
 */

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pngavatar', {
  isElectron: true,

  /** Average screen color from a main-process desktopCapturer thumbnail. */
  screenColor: () => ipcRenderer.invoke('screen:color'),

  /**
   * Register global hotkeys: [{ accel:'Ctrl+Alt+1', code:'Digit1' }].
   * Returns { ok: [...], fail: [...] }.
   */
  globalKeys: (list) => ipcRenderer.invoke('globalkeys:set', list),

  /** cb(code) — fires when a registered global hotkey is pressed. */
  onGlobalKey: (cb) => {
    ipcRenderer.on('globalkey', (event, code) => cb(code));
  },

  /** Dedicated folder storage for config & images */
  storage: {
    getDir:          ()    => ipcRenderer.invoke('storage:getDir'),
    chooseDir:       ()    => ipcRenderer.invoke('storage:chooseDir'),
    setDir:          (dir) => ipcRenderer.invoke('storage:setDir', dir),
    resetDir:        ()    => ipcRenderer.invoke('storage:resetDir'),
    openDir:         ()    => ipcRenderer.invoke('storage:openDir'),
    chooseImagesDir: ()    => ipcRenderer.invoke('storage:chooseImagesDir'),
    setImagesDir:    (dir) => ipcRenderer.invoke('storage:setImagesDir', dir),
    resetImagesDir:  ()    => ipcRenderer.invoke('storage:resetImagesDir'),
    openImagesDir:   ()    => ipcRenderer.invoke('storage:openImagesDir'),
    listConfigs:     ()    => ipcRenderer.invoke('storage:listConfigs'),
    saveConfig:      (cfg) => ipcRenderer.invoke('storage:saveConfig', cfg),
    loadConfig:      (id)  => ipcRenderer.invoke('storage:loadConfig', id),
    deleteConfig:    (id)  => ipcRenderer.invoke('storage:deleteConfig', id),
  },
});
