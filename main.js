'use strict';

/**
 * PNGAvatar — main.js
 *
 * Electron main process + local relay server.
 *
 * The relay (HTTP + WebSocket on 127.0.0.1:8787) is what makes OBS work:
 * the OBS Browser Source is a separate browser process, so it cannot see the
 * app's BroadcastChannel. Instead it connects to ws://127.0.0.1:8787/ws and
 * gets live states, layered parts and the screen-filter color. It also bootstraps
 * from GET /state.
 */

const { app, BrowserWindow, Menu, dialog, ipcMain, shell, session,
        desktopCapturer, globalShortcut } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');

const PORT = 8787;
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js':   'text/javascript; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png':  'image/png', '.gif': 'image/gif', '.webp': 'image/webp',
  '.apng': 'image/apng', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.woff2':'font/woff2', '.map': 'application/json'
};

// Ensure mic/WebRTC works in Electron
app.commandLine.appendSwitch('enable-features', 'WebRTC');
app.commandLine.appendSwitch('use-fake-ui-for-media-stream', 'false');
app.commandLine.appendSwitch('enable-usermedia-screen-capturing');

let mainWindow = null;
let isTransparent = false;
let relayPort = 0;

// ═══════════════════════════════════════════════════════════════════════════
//  Relay server (HTTP static + WebSocket hub)
// ═══════════════════════════════════════════════════════════════════════════

function startRelay(rootDir, onReady) {
  const clients = new Set();
  const last = { cfg: null, st: null, fx: null };
  let notified = false;
  const notify = () => {
    if (notified) return;
    notified = true;
    if (onReady) onReady(relayPort);
  };

  function writeFrame(sock, payload, opcode) {
    if (sock.destroyed) return;
    const len = payload.length;
    let header;
    if (len < 126) {
      header = Buffer.from([0x80 | opcode, len]);
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode;
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode;
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    try { sock.write(Buffer.concat([header, payload])); } catch (e) {}
  }

  function broadcast(raw, except) {
    const payload = Buffer.from(raw, 'utf8');
    clients.forEach(c => {
      if (c !== except && !c.destroyed) writeFrame(c, payload, 0x1);
    });
  }

  function handleMessage(sock, text) {
    let msg;
    try { msg = JSON.parse(text); } catch (e) { return; }
    if (!msg || typeof msg !== 'object' || !msg.t) return;

    if (msg.t === 'cfg' || msg.t === 'st' || msg.t === 'fx') last[msg.t] = msg;
    broadcast(text, sock);
  }

  function setupSocket(sock) {
    let buf = Buffer.alloc(0);
    let fragments = [];

    sock.on('data', chunk => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        if (buf.length < 2) return;
        const b0 = buf[0], b1 = buf[1];
        const fin = (b0 & 0x80) !== 0;
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let len = b1 & 0x7f;
        let off = 2;

        if (len === 126) {
          if (buf.length < off + 2) return;
          len = buf.readUInt16BE(off); off += 2;
        } else if (len === 127) {
          if (buf.length < off + 8) return;
          const big = buf.readBigUInt64BE(off); off += 8;
          if (big > 32 * 1024 * 1024) { sock.destroy(); return; }  // 32MB cap
          len = Number(big);
        }

        let mask = null;
        if (masked) {
          if (buf.length < off + 4) return;
          mask = buf.slice(off, off + 4); off += 4;
        }
        if (buf.length < off + len) return;

        let payload = buf.slice(off, off + len);
        if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
        buf = buf.slice(off + len);

        if (opcode === 0x8) { try { sock.end(); } catch (e) {} return; }
        if (opcode === 0x9) { writeFrame(sock, payload, 0xA); continue; }   // ping → pong
        if (opcode === 0xA) continue;                                      // pong

        if (opcode === 0x1 || opcode === 0x2 || opcode === 0x0) {
          fragments.push(payload);
          if (fin) {
            const data = Buffer.concat(fragments);
            fragments = [];
            if (opcode === 0x1 || opcode === 0x0) {
              handleMessage(sock, data.toString('utf8'));
            }
          }
        }
      }
    });

    sock.on('error', () => { clients.delete(sock); });
    sock.on('close', () => { clients.delete(sock); });
  }

  const server = http.createServer((req, res) => {
    let url;
    try { url = decodeURIComponent((req.url || '/').split('?')[0]); }
    catch (e) { res.writeHead(400); res.end(); return; }

    // State bootstrap endpoint (OBS source reads this on load)
    if (url === '/state') {
      if (req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(last));
        return;
      }
      if (req.method === 'POST') {
        let body = '';
        req.on('data', c => { body += c; if (body.length > 32e6) req.destroy(); });
        req.on('end', () => {
          try {
            const msg = JSON.parse(body);
            if (msg && (msg.t === 'cfg' || msg.t === 'st' || msg.t === 'fx')) {
              last[msg.t] = msg;
              broadcast(body, null);
            }
          } catch (e) { /* ignore */ }
          res.writeHead(204); res.end();
        });
        return;
      }
      res.writeHead(405); res.end();
      return;
    }

    // Static files
    const rel = url === '/' ? 'index.html' : url.slice(1);
    const root = path.normalize(rootDir);
    const full = path.normalize(path.join(root, rel));
    if (!full.startsWith(root)) { res.writeHead(403); res.end(); return; }

    fs.stat(full, (err, st) => {
      if (err || !st.isFile()) { res.writeHead(404); res.end('Not found'); return; }
      const type = MIME[path.extname(full).toLowerCase()] || 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
      fs.createReadStream(full).pipe(res);
    });
  });

  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    if (!key) { socket.destroy(); return; }
    const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n'
    );
    socket.setNoDelay(true);
    clients.add(socket);
    setupSocket(socket);
  });

  server.on('error', err => {
    if (err.code === 'EADDRINUSE') {
      console.warn('[PNGAvatar] relay port ' + PORT + ' already in use — relay disabled (another instance?).');
    } else {
      console.warn('[PNGAvatar] relay error:', err.message);
    }
    notify();
  });

  server.listen(PORT, '127.0.0.1', () => {
    relayPort = PORT;
    console.log('[PNGAvatar] relay running at http://127.0.0.1:' + PORT + '/  (OBS source: /obs-source.html)');
    notify();
  });

  return server;
}

// ═══════════════════════════════════════════════════════════════════════════
//  Dedicated Data Folder (config + images)
// ═══════════════════════════════════════════════════════════════════════════

const IMAGE_EXT = {
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/apng': '.apng',
  'image/jpeg': '.jpg',
  'image/svg+xml': '.svg'
};

const EXT_MIME = {
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.apng': 'image/apng',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml'
};

function getSettingsPath() {
  return path.join(app.getPath('userData'), 'app-settings.json');
}

function readAppSettings() {
  try {
    const raw = fs.readFileSync(getSettingsPath(), 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') return parsed;
  } catch (e) {}
  return {};
}

function writeAppSettings(patch) {
  const sPath = getSettingsPath();
  const next = Object.assign({}, readAppSettings(), patch);
  fs.mkdirSync(path.dirname(sPath), { recursive: true });
  fs.writeFileSync(sPath, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function getDefaultDataDir() {
  return path.join(app.getPath('userData'), 'PNGAvatarData');
}

function getDataDir() {
  const s = readAppSettings();
  return (typeof s.dataDir === 'string' && s.dataDir.trim()) ? s.dataDir : getDefaultDataDir();
}

function getDefaultConfigsDir() {
  return path.join(getDefaultDataDir(), 'configs');
}

function getConfigsDir() {
  const s = readAppSettings();
  if (typeof s.configsDir === 'string' && s.configsDir.trim()) return s.configsDir.trim();
  if (typeof s.dataDir === 'string' && s.dataDir.trim()) return path.join(s.dataDir.trim(), 'configs');
  return getDefaultConfigsDir();
}

function getDefaultImagesDir(dataDir) {
  return path.join(dataDir || getDefaultDataDir(), 'images');
}

function getImagesDir() {
  const s = readAppSettings();
  return (typeof s.imagesDir === 'string' && s.imagesDir.trim()) ? s.imagesDir.trim() : getDefaultImagesDir();
}

function ensureDataDir(configsDir, imgDir) {
  fs.mkdirSync(configsDir || getConfigsDir(), { recursive: true });
  fs.mkdirSync(imgDir || getImagesDir(), { recursive: true });
}

function migrateLegacyConfigFile(configsDir) {
  const legacy = path.join(path.dirname(configsDir), 'config.json');
  if (!fs.existsSync(legacy)) return;
  try {
    fs.mkdirSync(configsDir, { recursive: true });
    const existing = fs.readdirSync(configsDir).filter(f => f.endsWith('.json'));
    if (existing.length === 0) {
      const cfg = JSON.parse(fs.readFileSync(legacy, 'utf8'));
      const id = cfg.id || 'default';
      cfg.id = id;
      if (!cfg.name) cfg.name = 'Default';
      if (!cfg.updatedAt) cfg.updatedAt = Date.now();
      fs.writeFileSync(path.join(configsDir, id + '.json'), JSON.stringify(cfg, null, 2), 'utf8');
    }
  } catch (e) {}
}

function listConfigsInDir(configsDir) {
  ensureDataDir(configsDir);
  migrateLegacyConfigFile(configsDir);
  let files = [];
  try { files = fs.readdirSync(configsDir).filter(f => f.endsWith('.json')); } catch (e) {}
  const list = [];
  files.forEach(f => {
    try {
      const cfg = JSON.parse(fs.readFileSync(path.join(configsDir, f), 'utf8'));
      const id = cfg.id || path.basename(f, '.json');
      list.push({
        id,
        name: cfg.name || 'Default',
        updatedAt: Number(cfg.updatedAt || 0)
      });
    } catch (e) {}
  });
  list.sort((a, b) => b.updatedAt - a.updatedAt);
  return list;
}

function saveConfigToDir(configsDir, imgDir, cfg) {
  ensureDataDir(configsDir, imgDir);
  const out = JSON.parse(JSON.stringify(cfg));
  const id = String(out.id || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');
  out.id = id;
  if (!out.name) out.name = 'Default';
  out.updatedAt = Date.now();

  function extractImage(src, baseName) {
    if (typeof src !== 'string' || !src.startsWith('data:image/')) return src;
    const m = src.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
    if (!m) return src;
    const ext = IMAGE_EXT[m[1].toLowerCase()] || '.png';
    const fileName = baseName + ext;
    const dest = path.join(imgDir, fileName);
    fs.writeFileSync(dest, Buffer.from(m[2], 'base64'));
    return 'img://' + fileName;
  }

  if (out.images && typeof out.images === 'object') {
    ['idle', 'talking', 'blink'].forEach(k => {
      if (out.images[k]) out.images[k] = extractImage(out.images[k], id + '-classic-' + k);
    });
  }

  if (Array.isArray(out.parts)) {
    out.parts.forEach(p => {
      if (!p || !p.id) return;
      const safeId = String(p.id).replace(/[^a-zA-Z0-9_-]/g, '_');
      if (p.src) p.src = extractImage(p.src, id + '-part-' + safeId);
      if (p.variants && typeof p.variants === 'object') {
        Object.keys(p.variants).forEach(st => {
          if (p.variants[st]) {
            const safeSt = String(st).replace(/[^a-zA-Z0-9_-]/g, '_');
            p.variants[st] = extractImage(p.variants[st], id + '-part-' + safeId + '-' + safeSt);
          }
        });
      }
    });
  }

  fs.writeFileSync(path.join(configsDir, id + '.json'), JSON.stringify(out, null, 2), 'utf8');
  writeAppSettings({ lastConfigId: id });
  return { id, updatedAt: out.updatedAt };
}

function loadConfigFromDir(configsDir, imgDir, targetId) {
  ensureDataDir(configsDir, imgDir);
  migrateLegacyConfigFile(configsDir);
  let id = targetId || readAppSettings().lastConfigId;
  let cfgPath = id ? path.join(configsDir, String(id).replace(/[^a-zA-Z0-9_-]/g, '_') + '.json') : '';

  if (!cfgPath || !fs.existsSync(cfgPath)) {
    const list = listConfigsInDir(configsDir);
    if (!list.length) return null;
    id = list[0].id;
    cfgPath = path.join(configsDir, String(id).replace(/[^a-zA-Z0-9_-]/g, '_') + '.json');
  }

  if (!fs.existsSync(cfgPath)) return null;
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  const dataRoot = path.normalize(path.dirname(configsDir));
  const imgRoot = path.normalize(imgDir);

  function resolveImage(src) {
    if (typeof src !== 'string') return src;
    let full = null;
    if (src.startsWith('img://')) {
      const name = path.basename(src.slice(6));
      full = path.normalize(path.join(imgRoot, name));
      if (!full.startsWith(imgRoot)) return '';
    } else if (src.startsWith('images/')) {
      // Backwards compatibility with v1.0.1 relative paths
      const inImg = path.normalize(path.join(imgRoot, path.basename(src)));
      const inData = path.normalize(path.join(dataRoot, src));
      full = fs.existsSync(inImg) ? inImg : inData;
    } else {
      return src;
    }
    if (!full || !fs.existsSync(full)) return '';
    const ext = path.extname(full).toLowerCase();
    const mime = EXT_MIME[ext] || 'image/png';
    const b64 = fs.readFileSync(full).toString('base64');
    return `data:${mime};base64,${b64}`;
  }

  if (cfg.images && typeof cfg.images === 'object') {
    ['idle', 'talking', 'blink'].forEach(k => {
      if (cfg.images[k]) cfg.images[k] = resolveImage(cfg.images[k]);
    });
  }

  if (Array.isArray(cfg.parts)) {
    cfg.parts.forEach(p => {
      if (!p) return;
      if (p.src) p.src = resolveImage(p.src);
      if (p.variants && typeof p.variants === 'object') {
        Object.keys(p.variants).forEach(st => {
          if (p.variants[st]) p.variants[st] = resolveImage(p.variants[st]);
        });
      }
    });
  }

  writeAppSettings({ lastConfigId: cfg.id || id });
  return cfg;
}

// ═══════════════════════════════════════════════════════════════════════════
//  IPC: screen sampling + global hotkeys + storage
// ═══════════════════════════════════════════════════════════════════════════

function registerIpc() {
  // Average screen color from a tiny desktopCapturer thumbnail (fallback path
  // when getDisplayMedia isn't available in the renderer).
  ipcMain.handle('screen:color', async () => {
    try {
      const sources = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width: 64, height: 36 }
      });
      const src = sources[0];
      if (!src) return null;
      const size = src.thumbnail.getSize();
      const bmp = src.thumbnail.toBitmap();
      const n = Math.min(bmp.length / 4, size.width * size.height);
      if (!n) return null;
      let r = 0, g = 0, b = 0, count = 0;
      for (let i = 0; i < n; i++) {
        const o = i * 4;
        const a = bmp[o + 3];
        if (a < 8) continue;
        b += bmp[o]; g += bmp[o + 1]; r += bmp[o + 2];
        count++;
      }
      if (!count) return null;
      r /= count; g /= count; b /= count;
      const luma = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      return { r, g, b, luma };
    } catch (e) {
      return null;
    }
  });

  // Global hotkeys: [{ accel: 'Ctrl+Alt+1', code: 'Digit1' }]
  ipcMain.handle('globalkeys:set', (event, list) => {
    const ok = [], fail = [];
    const wc = event.sender;
    try { globalShortcut.unregisterAll(); } catch (e) {}
    (Array.isArray(list) ? list : []).forEach(item => {
      try {
        const registered = globalShortcut.register(item.accel, () => {
          if (!wc.isDestroyed()) wc.send('globalkey', item.code);
        });
        (registered ? ok : fail).push(item.accel);
      } catch (e) {
        fail.push(item.accel);
      }
    });
    return { ok, fail };
  });

  // Storage: dedicated folders for configs + images
  ipcMain.handle('storage:getDir', () => {
    const dir = getConfigsDir();
    const defaultDir = getDefaultConfigsDir();
    const imagesDir = getImagesDir();
    const defaultImagesDir = getDefaultImagesDir();
    return {
      dir,
      defaultDir,
      isDefault: dir === defaultDir,
      imagesDir,
      defaultImagesDir,
      isImagesDefault: imagesDir === defaultImagesDir,
      lastConfigId: readAppSettings().lastConfigId || null
    };
  });

  ipcMain.handle('storage:chooseDir', async () => {
    const cur = getConfigsDir();
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose PNGAvatar Configs Folder',
      defaultPath: fs.existsSync(cur) ? cur : app.getPath('documents'),
      properties: ['openDirectory', 'createDirectory']
    });
    if (res.canceled || !res.filePaths || !res.filePaths[0]) return null;
    const dir = res.filePaths[0];
    writeAppSettings({ configsDir: dir });
    ensureDataDir(dir, getImagesDir());
    const list = listConfigsInDir(dir);
    return { dir, hasConfig: list.length > 0 };
  });

  ipcMain.handle('storage:setDir', (event, customDir) => {
    const dir = typeof customDir === 'string' ? customDir.trim() : '';
    if (!dir) return null;
    writeAppSettings({ configsDir: dir });
    ensureDataDir(dir, getImagesDir());
    const list = listConfigsInDir(dir);
    return { dir, hasConfig: list.length > 0 };
  });

  ipcMain.handle('storage:resetDir', () => {
    const dir = getDefaultConfigsDir();
    writeAppSettings({ configsDir: '', dataDir: '' });
    ensureDataDir(dir, getImagesDir());
    const list = listConfigsInDir(dir);
    return { dir, hasConfig: list.length > 0 };
  });

  ipcMain.handle('storage:openDir', () => {
    const dir = getConfigsDir();
    ensureDataDir(dir, getImagesDir());
    return shell.openPath(dir);
  });

  ipcMain.handle('storage:chooseImagesDir', async () => {
    const cur = getImagesDir();
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose PNGAvatar Images Folder',
      defaultPath: fs.existsSync(cur) ? cur : app.getPath('pictures'),
      properties: ['openDirectory', 'createDirectory']
    });
    if (res.canceled || !res.filePaths || !res.filePaths[0]) return null;
    const imagesDir = res.filePaths[0];
    writeAppSettings({ imagesDir });
    fs.mkdirSync(imagesDir, { recursive: true });
    return { imagesDir };
  });

  ipcMain.handle('storage:setImagesDir', (event, customDir) => {
    const imagesDir = typeof customDir === 'string' ? customDir.trim() : '';
    if (!imagesDir) return null;
    writeAppSettings({ imagesDir });
    fs.mkdirSync(imagesDir, { recursive: true });
    return { imagesDir };
  });

  ipcMain.handle('storage:resetImagesDir', () => {
    const imagesDir = getDefaultImagesDir();
    writeAppSettings({ imagesDir: '' });
    fs.mkdirSync(imagesDir, { recursive: true });
    return { imagesDir };
  });

  ipcMain.handle('storage:openImagesDir', () => {
    const imagesDir = getImagesDir();
    fs.mkdirSync(imagesDir, { recursive: true });
    return shell.openPath(imagesDir);
  });

  ipcMain.handle('storage:listConfigs', () => {
    try {
      return listConfigsInDir(getConfigsDir());
    } catch (e) {
      return [];
    }
  });

  ipcMain.handle('storage:saveConfig', (event, cfg) => {
    try {
      const res = saveConfigToDir(getConfigsDir(), getImagesDir(), cfg);
      return { ok: true, id: res.id, updatedAt: res.updatedAt };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('storage:loadConfig', (event, id) => {
    try {
      return loadConfigFromDir(getConfigsDir(), getImagesDir(), id);
    } catch (e) {
      return null;
    }
  });

  ipcMain.handle('storage:deleteConfig', (event, id) => {
    try {
      const safeId = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '_');
      const configsDir = getConfigsDir();
      const p = path.join(configsDir, safeId + '.json');
      if (fs.existsSync(p)) fs.unlinkSync(p);
      const list = listConfigsInDir(configsDir);
      if (readAppSettings().lastConfigId === safeId) {
        writeAppSettings({ lastConfigId: list[0] ? list[0].id : '' });
      }
      return { ok: true, list };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });
}

// ═══════════════════════════════════════════════════════════════════════════
//  Window
// ═══════════════════════════════════════════════════════════════════════════

function createWindow(transparent) {
  const win = new BrowserWindow({
    width:           940,
    height:          660,
    minWidth:        540,
    minHeight:       400,
    backgroundColor: transparent ? '#00000000' : '#1a1a1f',
    transparent:     transparent,
    frame:           !transparent,
    alwaysOnTop:     transparent,
    hasShadow:       !transparent,
    webPreferences: {
      preload:          path.join(__dirname, 'preload.js'),
      nodeIntegration:  false,
      contextIsolation: true,
      webSecurity:      false,
      allowRunningInsecureContent: false,
    },
    icon: path.join(__dirname, 'assets', 'icon.png'),
    title: 'PNGAvatar',
  });

  // Serve from the local relay when it's up (same-origin + OBS parity);
  // fall back to file:// if the port was unavailable.
  if (relayPort) win.loadURL('http://127.0.0.1:' + relayPort + '/index.html');
  else win.loadFile('index.html');

  win.on('closed', () => {
    if (win === mainWindow) mainWindow = null;
  });

  win.webContents.session.setPermissionRequestHandler((webContents, permission, callback) => {
    const allow = ['media', 'microphone', 'audioCapture', 'display-capture', 'fullscreen'];
    callback(allow.includes(permission));
  });

  return win;
}

function buildMenu(win) {
  const isMac = process.platform === 'darwin';
  const obsUrl = relayPort
    ? 'http://127.0.0.1:' + PORT + '/obs-source.html'
    : 'file://' + path.join(__dirname, 'obs-source.html').replace(/\\/g, '/');

  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        {
          label: 'Save Config',
          accelerator: 'CmdOrCtrl+S',
          click() {
            win.webContents.executeJavaScript(
              'window.avatarApp && window.saveConfig && window.saveConfig(window.avatarApp.cfg)'
            ).catch(() => {});
          }
        },
        {
          label: 'Load Config',
          accelerator: 'CmdOrCtrl+O',
          click() {
            win.webContents.executeJavaScript(
              'document.getElementById("btn-load-config").click()'
            ).catch(() => {});
          }
        },
        { type: 'separator' },
        {
          label: 'Open OBS Source (preview)',
          click() { shell.openExternal(obsUrl); }
        },
        { type: 'separator' },
        { role: isMac ? 'close' : 'quit' }
      ]
    },
    {
      label: 'View',
      submenu: [
        { label: 'Toggle DevTools', accelerator: 'CmdOrCtrl+Shift+I',
          click() { win.webContents.toggleDevTools(); } },
        { label: 'Reload', accelerator: 'CmdOrCtrl+R',
          click() { win.reload(); } },
        { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    },
    {
      label: 'Window',
      submenu: [
        {
          label: 'Toggle Transparency (OBS Window Capture)',
          accelerator: 'CmdOrCtrl+T',
          click() {
            const prevBounds = win.getBounds();
            isTransparent = !isTransparent;
            win.close();
            mainWindow = createWindow(isTransparent);
            mainWindow.setBounds(prevBounds);
            Menu.setApplicationMenu(Menu.buildFromTemplate(template));
          }
        },
        { type: 'separator' },
        { role: 'minimize' },
        ...(isMac ? [{ role: 'zoom' }] : [{ role: 'restore' }]),
      ]
    },
    {
      label: 'Help',
      submenu: [
        {
          label: 'OBS Setup Guide',
          click() {
            dialog.showMessageBox(win, {
              type: 'info',
              title: 'PNGAvatar + OBS',
              message: 'Add obs-source.html as an OBS Browser Source',
              detail:
                '1. In OBS: Sources → + → Browser\n' +
                '2. URL: ' + obsUrl + '\n' +
                '   (or Local File → obs-source.html)\n' +
                '3. Width 800, Height 800, check "Shutdown source when not visible" OFF\n' +
                '4. OBS → Settings → Privacy → enable "Control audio via OBS" / mic access\n' +
                '5. Keep the PNGAvatar app running — it relays states, parts and the\n' +
                '   screen filter to the source over ws://127.0.0.1:' + PORT + '\n\n' +
                'Without the app, the source still works standalone with its own mic.',
              buttons: ['OK']
            });
          }
        },
        {
          label: 'About PNGAvatar',
          click() {
            dialog.showMessageBox(win, {
              type: 'info',
              title: 'About PNGAvatar',
              message: 'PNGAvatar v1.0.3',
              detail:
                'PNGtuber avatar software for OBS and streaming.\n\n' +
                '• Layered character parts & props with animations\n' +
                '• Custom states bound to keyboard / mouse / controller input\n' +
                '• Screen-reactive color filter\n' +
                '• Local relay for OBS Browser Sources\n\n' +
                'Built with Electron + vanilla JS.',
              buttons: ['OK']
            });
          }
        }
      ]
    }
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ═══════════════════════════════════════════════════════════════════════════
//  Startup
// ═══════════════════════════════════════════════════════════════════════════

app.whenReady().then(() => {
  const args = process.argv.slice(2);
  if (args.includes('--transparent')) isTransparent = true;

  // Auto-approve getDisplayMedia (screen filter) without a picker
  try {
    session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
      desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
        .then(sources => {
          const src = sources.find(s => s.id.startsWith('screen:')) || sources[0];
          if (src) callback({ video: src });
          else callback({});
        })
        .catch(() => callback({}));
    });
  } catch (e) {
    console.warn('[PNGAvatar] display-media handler unavailable:', e.message);
  }

  registerIpc();

  // Relay first, then open the window from the relay URL (same origin as the
  // OBS source). If the port is busy, fall back to loading files directly.
  startRelay(__dirname, () => {
    const win = createWindow(isTransparent);
    mainWindow = win;
    buildMenu(win);
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createWindow(isTransparent);
      buildMenu(mainWindow);
    }
  });
});

app.on('will-quit', () => {
  try { globalShortcut.unregisterAll(); } catch (e) {}
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// Exported for tests / tooling (Electron ignores this).
module.exports = { startRelay, PORT };
