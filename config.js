/**
 * PNGAvatar — config.js
 * Schema v2: classic images + layered parts + custom states + bindings + filter.
 *
 * Storage: IndexedDB (base64 part images easily exceed the ~5MB localStorage
 * quota). localStorage keeps a slim copy (no images) as a migration fallback.
 *
 * Public API (same names as v1):
 *   saveConfig(cfg)                  → download JSON
 *   loadConfig(file, cb)             → read JSON file → cb(cfg)
 *   autoSaveConfig(cfg)              → debounced persist
 *   autoLoadConfig().then(cfg|null)  → restore  (async in v2)
 *   migrateConfig(cfg)               → ensure v2 shape
 */

(function () {
  'use strict';

  const STORAGE_KEY = 'pngavatar_config';
  const DB_NAME = 'pngavatar';
  const DB_STORE = 'kv';
  const DB_KEY = 'config';
  const DB_INDEX_KEY = 'configs_index';
  const DB_LAST_KEY = 'last_config_id';

  function makeCfgId() {
    return 'cfg_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
  }

  // ── IndexedDB helpers ──────────────────────────────────────────────────────
  let dbPromise = null;
  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!window.indexedDB) { reject(new Error('no IndexedDB')); return; }
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(DB_STORE)) db.createObjectStore(DB_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    // Don't cache failures forever
    dbPromise.catch(() => { dbPromise = null; });
    return dbPromise;
  }

  function idbSet(key, value) {
    return openDB().then(db => new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, 'readwrite');
      tx.objectStore(DB_STORE).put(value, key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    }));
  }

  function idbGet(key) {
    return openDB().then(db => new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, 'readonly');
      const req = tx.objectStore(DB_STORE).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }));
  }

  // ── Schema migration ──────────────────────────────────────────────────────
  function migrateConfig(cfg) {
    if (!cfg || typeof cfg !== 'object') cfg = {};
    cfg.version = 2;
    if (!cfg.id || typeof cfg.id !== 'string') cfg.id = 'default';
    if (!cfg.name || typeof cfg.name !== 'string') cfg.name = 'Default';
    if (!cfg.updatedAt) cfg.updatedAt = Date.now();

    if (!cfg.images) cfg.images = { idle: '', talking: '', blink: '' };
    if (!Array.isArray(cfg.parts)) cfg.parts = [];
    if (!Array.isArray(cfg.states)) cfg.states = [];
    if (!Array.isArray(cfg.bindings)) cfg.bindings = [];

    if (cfg.renderMode !== 'parts' && cfg.renderMode !== 'classic') {
      // Auto-detect: any part with an image → parts mode
      cfg.renderMode = cfg.parts.some(p => p.src || (p.variants && Object.keys(p.variants || {}).length))
        ? 'parts' : 'classic';
    }

    if (!cfg.filter || typeof cfg.filter !== 'object') cfg.filter = {};
    const f = cfg.filter;
    if (typeof f.enabled !== 'boolean') f.enabled = true;
    if (f.strength == null) f.strength = 70;
    if (f.darkAmt == null) f.darkAmt = 45;
    if (f.hueAmt == null) f.hueAmt = 60;
    if (f.smoothing == null) f.smoothing = 350;

    // v1 → v2 scalar defaults
    if (cfg.sensitivity == null) cfg.sensitivity = 15;
    if (cfg.micDeviceId == null) cfg.micDeviceId = '';
    if (cfg.micFilter == null) cfg.micFilter = true;
    if (cfg.micGain == null) cfg.micGain = 1.0;
    if (cfg.micSmoothing == null) cfg.micSmoothing = 65;
    if (cfg.micHysteresis == null) cfg.micHysteresis = 20;
    if (cfg.blinkMin == null) cfg.blinkMin = 3;
    if (cfg.blinkMax == null) cfg.blinkMax = 7;
    if (cfg.blinkDuration == null) cfg.blinkDuration = 150;
    if (cfg.bounce == null) cfg.bounce = true;
    if (!['hop', 'squash', 'jump', 'bob', 'wiggle'].includes(cfg.bounceStyle)) cfg.bounceStyle = 'hop';
    if (cfg.bounceHeight == null) cfg.bounceHeight = 6;
    if (cfg.bounceSpeed == null) cfg.bounceSpeed = 0.35;
    if (cfg.bounceReact == null) cfg.bounceReact = false;
    if (cfg.classicBreathe == null) cfg.classicBreathe = false;
    if (cfg.classicBreatheSpeed == null) cfg.classicBreatheSpeed = 3.5;
    if (cfg.classicBreatheAmp == null) cfg.classicBreatheAmp = 4;
    if (cfg.silenceDebounce == null) cfg.silenceDebounce = 300;

    // Normalize parts
    cfg.parts = cfg.parts.map(p => {
      const part = Object.assign({
        variants: {}, x: 0, y: 0, scale: 1, flip: false, visible: true, showIn: []
      }, p);
      if (!part.anim) part.anim = { preset: 'none', speed: 3, amp: 4 };
      if (!part.id) part.id = 'p' + Math.random().toString(36).slice(2, 9);
      if (!part.name) part.name = 'Part';
      if (!part.slot) part.slot = 'front-hair';
      if (!Array.isArray(part.showIn)) part.showIn = [];
      return part;
    });

    // Normalize bindings
    cfg.bindings = cfg.bindings.filter(b => b && b.input && b.state);
    cfg.bindings.forEach(b => {
      if (b.mode !== 'hold' && b.mode !== 'pulse') b.mode = 'toggle';
      if (b.ms == null) b.ms = 1000;
    });

    // Normalize states (ids must be unique strings)
    const seen = new Set();
    cfg.states = cfg.states.filter(s => s && s.id && !seen.has(s.id) && seen.add(s.id));
    cfg.states.forEach(s => {
      if (!s.name) s.name = s.id;
      if (!s.color) s.color = '#7c5cfc';
    });

    return cfg;
  }

  // ── Export / import ────────────────────────────────────────────────────────
  window.saveConfig = function saveConfig(cfg) {
    if (!cfg) return;
    const migrated = migrateConfig(cfg);
    const json = JSON.stringify(migrated, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const slug = (migrated.name || 'pngavatar-config').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-|-$/g, '') || 'pngavatar-config';
    const a = document.createElement('a');
    a.href = url;
    a.download = slug + '.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  window.loadConfig = function loadConfig(file, callback) {
    if (!file || typeof callback !== 'function') return;
    const reader = new FileReader();
    reader.onload = function (e) {
      try {
        const cfg = JSON.parse(e.target.result);
        if (typeof cfg !== 'object' || cfg === null) throw new Error('Invalid config');
        if (!cfg.id || cfg.id === 'default') cfg.id = makeCfgId();
        if (!cfg.name) cfg.name = file.name.replace(/\.json$/i, '') || 'Imported';
        cfg.updatedAt = Date.now();
        const migrated = migrateConfig(cfg);
        callback(migrated);
        window.saveConfigNow && window.saveConfigNow(migrated);
      } catch (err) {
        alert('Failed to load config: ' + err.message);
      }
    };
    reader.onerror = function () { alert('Failed to read file.'); };
    reader.readAsText(file);
  };

  // ── Multi-config persistence (Electron disk + IndexedDB) ───────────────────
  async function saveToIdb(migrated) {
    try {
      await idbSet('config_' + migrated.id, migrated);
      await idbSet(DB_KEY, migrated);
      await idbSet(DB_LAST_KEY, migrated.id);
      const idx = (await idbGet(DB_INDEX_KEY)) || [];
      const filtered = Array.isArray(idx) ? idx.filter(x => x && x.id !== migrated.id) : [];
      filtered.unshift({ id: migrated.id, name: migrated.name, updatedAt: migrated.updatedAt });
      await idbSet(DB_INDEX_KEY, filtered);
    } catch (e) {
      try {
        const slim = JSON.parse(JSON.stringify(migrated));
        slim.images = { idle: '', talking: '', blink: '' };
        slim.parts.forEach(p => { p.src = ''; p.variants = {}; });
        localStorage.setItem(STORAGE_KEY, JSON.stringify(slim));
      } catch (err) { /* quota */ }
    }
  }

  window.saveConfigNow = async function saveConfigNow(cfg) {
    if (!cfg) return false;
    clearTimeout(saveTimer);
    cfg.updatedAt = Date.now();
    const migrated = migrateConfig(JSON.parse(JSON.stringify(cfg)));
    if (window.pngavatar && window.pngavatar.storage) {
      await window.pngavatar.storage.saveConfig(migrated).catch(() => {});
    }
    await saveToIdb(migrated);
    return true;
  };

  window.listConfigs = async function listConfigs() {
    if (window.pngavatar && window.pngavatar.storage) {
      try {
        const list = await window.pngavatar.storage.listConfigs();
        if (Array.isArray(list)) return list;
      } catch (e) {}
    }
    try {
      const idx = await idbGet(DB_INDEX_KEY);
      if (Array.isArray(idx) && idx.length) return idx;
      const single = await idbGet(DB_KEY);
      if (single && typeof single === 'object') {
        const m = migrateConfig(single);
        return [{ id: m.id, name: m.name, updatedAt: m.updatedAt }];
      }
    } catch (e) {}
    return [];
  };

  window.loadConfigById = async function loadConfigById(id) {
    if (window.pngavatar && window.pngavatar.storage) {
      try {
        const cfg = await window.pngavatar.storage.loadConfig(id);
        if (cfg && typeof cfg === 'object') return migrateConfig(cfg);
      } catch (e) {}
    }
    try {
      const cfg = await idbGet('config_' + id);
      if (cfg && typeof cfg === 'object') {
        await idbSet(DB_LAST_KEY, id);
        return migrateConfig(cfg);
      }
    } catch (e) {}
    return null;
  };

  window.deleteConfigById = async function deleteConfigById(id) {
    if (window.pngavatar && window.pngavatar.storage) {
      try {
        await window.pngavatar.storage.deleteConfig(id);
      } catch (e) {}
    }
    try {
      const idx = (await idbGet(DB_INDEX_KEY)) || [];
      const next = Array.isArray(idx) ? idx.filter(x => x && x.id !== id) : [];
      await idbSet(DB_INDEX_KEY, next);
      const last = await idbGet(DB_LAST_KEY);
      if (last === id) await idbSet(DB_LAST_KEY, next[0] ? next[0].id : '');
    } catch (e) {}
  };

  // ── Autosave (debounced, IndexedDB + dedicated folder) ───────────────────
  let saveTimer = null;
  window.autoSaveConfig = function autoSaveConfig(cfg) {
    if (!cfg) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      window.saveConfigNow(cfg);
    }, 300);
  };

  // ── Autoload (latest config) ───────────────────────────────────────────────
  window.autoLoadConfig = function autoLoadConfig() {
    const loadFromIdb = async () => {
      try {
        const lastId = await idbGet(DB_LAST_KEY);
        if (lastId) {
          const byId = await idbGet('config_' + lastId);
          if (byId && typeof byId === 'object') return migrateConfig(byId);
        }
        const stored = await idbGet(DB_KEY);
        if (stored && typeof stored === 'object') return migrateConfig(stored);
      } catch (e) {}
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return null;
        const cfg = migrateConfig(JSON.parse(raw));
        idbSet(DB_KEY, cfg).catch(() => {});
        return cfg;
      } catch (e) { return null; }
    };

    if (window.pngavatar && window.pngavatar.storage) {
      return window.pngavatar.storage.loadConfig()
        .then(diskCfg => (diskCfg && typeof diskCfg === 'object') ? migrateConfig(diskCfg) : loadFromIdb())
        .catch(() => loadFromIdb());
    }
    return loadFromIdb();
  };

  window.makeCfgId = makeCfgId;
  window.migrateConfig = migrateConfig;
})();
