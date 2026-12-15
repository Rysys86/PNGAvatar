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
});
