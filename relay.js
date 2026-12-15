/**
 * PNGAvatar — relay.js
 *
 * Message relay between the app and obs-source.html.
 *
 * Channels (both used simultaneously, messages de-duplicated by sid:seq):
 *   1. WebSocket  → localhost server started by Electron (main.js) so the OBS
 *                   Browser Source (a separate browser process) receives states,
 *                   parts and screen-filter updates.
 *   2. BroadcastChannel('pngavatar') → same-browser fallback for the pure-web
 *                   version (index.html + obs-source.html as tabs of one browser).
 *
 * Message shapes:  { sid, seq, t:'cfg'|'st'|'fx', ... }
 *   cfg — full render config (renderMode, images, parts, states, bounce, …)
 *   st — live state (state, base, override, blinking, label)
 *   fx — live screen-filter output (color, bright, sat)
 *
 * The relay also exposes fetchState() which pulls the last known messages
 * from the server's HTTP endpoint (`/state`) so an OBS source that loads
 * after the app still boots with the right config.
 */

(function () {
  'use strict';

  const CHANNEL = 'pngavatar';
  const SERVER_PORT = 8787;

  function candidateUrls() {
    const urls = [];
    const add = u => { if (u && !urls.includes(u)) urls.push(u); };
    // Local desktop relay (Electron or a manually started local server)
    add('ws://127.0.0.1:' + SERVER_PORT + '/ws');
    // Same-origin server (when this page itself is served by the relay)
    try {
      if (location.host && (location.protocol === 'http:' || location.protocol === 'https:')) {
        add((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
      }
    } catch (e) { /* file:// */ }
    return urls;
  }

  function stateUrls() {
    const urls = [];
    const add = u => { if (u && !urls.includes(u)) urls.push(u); };
    add('http://127.0.0.1:' + SERVER_PORT + '/state');
    try {
      if (location.host && (location.protocol === 'http:' || location.protocol === 'https:')) {
        add(location.protocol + '//' + location.host + '/state');
      }
    } catch (e) { /* ignore */ }
    return urls;
  }

  class Relay {
    constructor(opts) {
      opts = opts || {};
      this.sid = Math.random().toString(36).slice(2, 10);
      this.seq = 0;
      this.seen = new Set();
      this.seenOrder = [];
      this.handlers = [];
      this.sockets = [];
      this.bc = null;
      this.enabled = opts.enabled !== false;
      this.retries = 0;
      this.closed = false;
      this.connected = false;
    }

    onMessage(cb) {
      this.handlers.push(cb);
    }

    connect() {
      if (!this.enabled) return;

      // BroadcastChannel (same-browser path)
      try {
        this.bc = new BroadcastChannel(CHANNEL);
        this.bc.onmessage = e => this._deliver(e.data);
      } catch (e) { /* unsupported */ }

      // WebSockets (cross-process path)
      candidateUrls().forEach(url => this._openSocket(url));
    }

    _openSocket(url) {
      if (this.closed) return;
      let ws;
      try { ws = new WebSocket(url); } catch (e) { return; }
      const entry = { ws, url, dead: false };
      this.sockets.push(entry);

      ws.onopen = () => {
        entry.dead = false;
        this.connected = true;
        this.retries = 0;
        this._status('relay connected (' + url + ')');
      };
      ws.onmessage = ev => {
        if (typeof ev.data === 'string') this._deliver(ev.data);
      };
      ws.onclose = () => {
        entry.dead = true;
        this.connected = this.sockets.some(s => !s.dead && s.ws.readyState === 1);
        this._scheduleReconnect(url, entry);
      };
      ws.onerror = () => { try { ws.close(); } catch (e) {} };
    }

    _scheduleReconnect(url, entry) {
      if (this.closed) return;
      this.retries++;
      const delay = Math.min(15000, 1500 * Math.pow(1.4, Math.min(this.retries, 8)));
      setTimeout(() => {
        if (this.closed) return;
        // Drop the dead entry and dial again
        this.sockets = this.sockets.filter(s => s !== entry);
        this._openSocket(url);
      }, delay);
    }

    send(msg) {
      if (!this.enabled) return;
      msg.sid = this.sid;
      msg.seq = ++this.seq;
      // Remember our own messages so a websocket echo can't double-apply
      this._mark(msg.sid + ':' + msg.seq);

      const raw = JSON.stringify(msg);

      // WebSocket: send on every open socket
      this.sockets.forEach(s => {
        if (!s.dead && s.ws.readyState === 1) {
          try { s.ws.send(raw); } catch (e) { /* ignore */ }
        }
      });

      // BroadcastChannel: same browser only
      if (this.bc) {
        try { this.bc.postMessage(msg); } catch (e) { /* ignore */ }
      }
    }

    _deliver(raw) {
      let msg = raw;
      if (typeof raw === 'string') {
        try { msg = JSON.parse(raw); } catch (e) { return; }
      }
      if (!msg || typeof msg !== 'object') return;
      if (msg.sid === this.sid) return;               // our own message
      const key = msg.sid + ':' + msg.seq;
      if (msg.seq != null) {
        if (this._marked(key)) return;                 // duplicate across channels
        this._mark(key);
      }
      this.handlers.forEach(h => {
        try { h(msg); } catch (e) { console.warn('PNGAvatar relay handler error:', e); }
      });
    }

    _mark(key) {
      this.seen.add(key);
      this.seenOrder.push(key);
      while (this.seenOrder.length > 400) {
        this.seen.delete(this.seenOrder.shift());
      }
    }
    _marked(key) { return this.seen.has(key); }

    _status(text) {
      const el = document.getElementById('relay-status');
      if (el) {
        el.textContent = text;
        el.classList.toggle('active', this.connected);
      }
    }

    close() {
      this.closed = true;
      this.sockets.forEach(s => { try { s.ws.close(); } catch (e) {} });
      if (this.bc) { try { this.bc.close(); } catch (e) {} }
    }

    /**
     * Fetch the last known { cfg, st, fx } from a relay server.
     * Tries each candidate URL; calls cb(null) if none respond.
     */
    static fetchState(cb) {
      const urls = stateUrls();
      let i = 0;
      const attempt = () => {
        if (i >= urls.length) { cb(null); return; }
        const url = urls[i++];
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = setTimeout(() => ctrl && ctrl.abort(), 1500);
        fetch(url, ctrl ? { signal: ctrl.signal } : undefined)
          .then(r => r.ok ? r.json() : Promise.reject(new Error('status ' + r.status)))
          .then(j => { clearTimeout(timer); cb(j, url); })
          .catch(() => { clearTimeout(timer); attempt(); });
      };
      attempt();
    }
  }

  window.PNGRelay = { Relay, CHANNEL, SERVER_PORT, candidateUrls, stateUrls };
})();
