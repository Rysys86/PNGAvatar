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
    if (cfg.blinkMin == null) cfg.blinkMin = 3;
    if (cfg.blinkMax == null) cfg.blinkMax = 7;
    if (cfg.blinkDuration == null) cfg.blinkDuration = 150;
    if (cfg.bounce == null) cfg.bounce = true;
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
    const json = JSON.stringify(migrateConfig(cfg), null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'pngavatar-config.json';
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
        const migrated = migrateConfig(cfg);
        callback(migrated);
        window.autoSaveConfig && window.autoSaveConfig(migrated);
      } catch (err) {
        alert('Failed to load config: ' + err.message);
      }
    };
    reader.onerror = function () { alert('Failed to read file.'); };
    reader.readAsText(file);
  };

  // ── Autosave (debounced, IndexedDB + dedicated folder) ───────────────────
  let saveTimer = null;
  window.autoSaveConfig = function autoSaveConfig(cfg) {
    if (!cfg) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const migrated = migrateConfig(JSON.parse(JSON.stringify(cfg)));
      if (window.pngavatar && window.pngavatar.storage) {
        window.pngavatar.storage.saveConfig(migrated).catch(() => {});
      }
      idbSet(DB_KEY, migrated).catch(() => {
        // Fallback: slim localStorage copy (no images)
        try {
          const slim = JSON.parse(JSON.stringify(migrated));
          slim.images = { idle: '', talking: '', blink: '' };
          slim.parts.forEach(p => { p.src = ''; p.variants = {}; });
          localStorage.setItem(STORAGE_KEY, JSON.stringify(slim));
        } catch (e) { /* quota */ }
      });
    }, 300);
  };

  // ── Autoload ───────────────────────────────────────────────────────────────
  window.autoLoadConfig = function autoLoadConfig() {
    const loadFromIdb = () => idbGet(DB_KEY).then(stored => {
      if (stored && typeof stored === 'object') return migrateConfig(stored);
      // v1 migration path: localStorage
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return null;
        const cfg = migrateConfig(JSON.parse(raw));
        idbSet(DB_KEY, cfg).catch(() => {});   // promote to IndexedDB
        return cfg;
      } catch (e) { return null; }
    }).catch(() => {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        return raw ? migrateConfig(JSON.parse(raw)) : null;
      } catch (e) { return null; }
    });

    if (window.pngavatar && window.pngavatar.storage) {
      return window.pngavatar.storage.loadConfig()
        .then(diskCfg => (diskCfg && typeof diskCfg === 'object') ? migrateConfig(diskCfg) : loadFromIdb())
        .catch(() => loadFromIdb());
    }
    return loadFromIdb();
  };

  window.migrateConfig = migrateConfig;
})();
