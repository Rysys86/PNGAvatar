/**
 * PNGAvatar — screen-filter.js
 *
 * Samples the screen and turns its average color / luminance into an avatar
 * filter: dark screen → avatar darkens, blue screen → avatar gains a blue hue.
 *
 * Capture sources:
 *   • Browser: getDisplayMedia (one-time picker), sampled from a hidden <video>
 *   • Electron: same API — auto-approved by setDisplayMediaRequestHandler in
 *     main.js; if that fails, falls back to main-process desktopCapturer
 *     frames via IPC (window.pngavatar.screenColor()).
 *
 * Output (onChange): { enabled, color:'#rrggbb', bright:0..2, sat:0..3, luma, avg }
 */

(function () {
  'use strict';

  const SAMPLE_W = 48;
  const SAMPLE_H = 30;

  class ScreenFilter {
    constructor(cfg, onChange) {
      this.cfg = cfg;
      this.onChange = onChange;
      this.stream = null;
      this.video = null;
      this.canvas = null;
      this.ctx = null;
      this.timer = null;
      this.running = false;
      this.electronFallback = false;

      // smoothed values
      this.s = { r: 255, g: 255, b: 255, luma: 1 };
      this.lastTick = 0;
      this.lastAvg = { r: 128, g: 128, b: 128, luma: 0.5 };
      this.status = 'idle';
    }

    get filterCfg() {
      if (!this.cfg.filter) this.cfg.filter = {};
      const f = this.cfg.filter;
      if (f.strength == null) f.strength = 70;
      if (f.darkAmt == null) f.darkAmt = 45;
      if (f.hueAmt == null) f.hueAmt = 60;
      if (f.smoothing == null) f.smoothing = 350;
      return f;
    }

    // ── lifecycle ────────────────────────────────────────────────────────────
    async start() {
      if (this.running) return;
      this.setStatus('requesting…');

      // 1) Standard path: getDisplayMedia
      try {
        const stream = await navigator.mediaDevices.getDisplayMedia({
          video: { frameRate: { ideal: 10 } },
          audio: false
        });
        this.stream = stream;
        this._setupVideo(stream);
        stream.getVideoTracks()[0].addEventListener('ended', () => this.stop('capture ended'));
        this.running = true;
        this.electronFallback = false;
        this.setStatus(this._sourceLabel(stream));
        this._loop();
        return;
      } catch (err) {
        // 2) Electron fallback: main-process thumbnails
        if (window.pngavatar && window.pngavatar.isElectron && window.pngavatar.screenColor) {
          try {
            const probe = await window.pngavatar.screenColor();
            if (probe) {
              this.running = true;
              this.electronFallback = true;
              this.setStatus('screen (desktop capture)');
              this._loop();
              return;
            }
          } catch (e2) { /* fall through */ }
        }
        this.setStatus('error: ' + (err && err.message || err));
        this.running = false;
        this._emit(true);
      }
    }

    stop(reason) {
      this.running = false;
      if (this.stream) {
        this.stream.getTracks().forEach(t => t.stop());
        this.stream = null;
      }
      if (this.video) { this.video.srcObject = null; this.video = null; }
      clearInterval(this.timer);
      this.timer = null;
      this.setStatus(reason ? 'stopped (' + reason + ')' : 'stopped');
      // Reset filter to neutral
      this.s = { r: 255, g: 255, b: 255, luma: 1 };
      this._emit(true);
    }

    _setupVideo(stream) {
      const v = document.createElement('video');
      v.muted = true;
      v.playsInline = true;
      v.srcObject = stream;
      v.play().catch(() => {});
      this.video = v;
      if (!this.canvas) {
        this.canvas = document.createElement('canvas');
        this.canvas.width = SAMPLE_W;
        this.canvas.height = SAMPLE_H;
        this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
      }
    }

    _sourceLabel(stream) {
      const t = stream.getVideoTracks()[0];
      const settings = (t && t.getSettings) ? t.getSettings() : {};
      const label = (t && t.label) || '';
      if (settings.displaySurface === 'monitor') return 'capturing: entire screen';
      if (settings.displaySurface === 'window') return 'capturing: window';
      if (settings.displaySurface === 'browser') return 'capturing: browser tab';
      return 'capturing: ' + (label || 'screen').slice(0, 40);
    }

    // ── sampling loop ─────────────────────────────────────────────────────────
    _loop() {
      clearInterval(this.timer);
      const tick = () => {
        if (!this.running) return;
        if (this.electronFallback) this._tickElectron();
        else this._tickVideo();
      };
      tick();
      this.timer = setInterval(tick, 100);
    }

    _tickVideo() {
      const v = this.video;
      if (!v || v.readyState < 2) return;
      try {
        this.ctx.drawImage(v, 0, 0, SAMPLE_W, SAMPLE_H);
        const d = this.ctx.getImageData(0, 0, SAMPLE_W, SAMPLE_H).data;
        this._accumulate(d);
      } catch (e) { /* tainted or not ready */ }
    }

    async _tickElectron() {
      try {
        const c = await window.pngavatar.screenColor();
        if (c) this._setTarget(c.r, c.g, c.b, c.luma);
      } catch (e) { /* ignore */ }
    }

    _accumulate(data) {
      let r = 0, g = 0, b = 0, n = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 8) continue;
        r += data[i]; g += data[i + 1]; b += data[i + 2];
        n++;
      }
      if (!n) return;
      r /= n; g /= n; b /= n;
      const luma = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      this._setTarget(r, g, b, luma);
    }

    _setTarget(r, g, b, luma) {
      this.lastAvg = { r, g, b, luma };

      // Exponential smoothing, time-based
      const now = performance.now();
      const dt = this.lastTick ? Math.min(500, now - this.lastTick) : 100;
      this.lastTick = now;
      const smoothingMs = this.filterCfg.smoothing;
      const k = smoothingMs <= 0 ? 1 : Math.min(1, dt / smoothingMs);
      this.s.r += (r - this.s.r) * k;
      this.s.g += (g - this.s.g) * k;
      this.s.b += (b - this.s.b) * k;
      this.s.luma += (luma - this.s.luma) * k;

      this._emit(false);
    }

    // ── output ────────────────────────────────────────────────────────────────
    _emit(force) {
      const f = this.filterCfg;
      const strength = f.enabled === false ? 0 : (f.strength / 100);
      const hueAmt = f.hueAmt / 100;
      const darkAmt = f.darkAmt / 100;

      // Tint: per-channel multiplier, lerp(white, sampled, strength*hueAmt)
      //   black screen  → tint dark   → avatar darkens
      //   blue screen   → tint blue   → avatar turns blue
      //   white screen  → tint white  → no change
      const mix = strength * hueAmt;
      const tr = clamp01(1 - mix * (1 - this.s.r / 255));
      const tg = clamp01(1 - mix * (1 - this.s.g / 255));
      const tb = clamp01(1 - mix * (1 - this.s.b / 255));

      // Extra overall darkening driven by screen luminance
      const bright = 1 - strength * darkAmt * (1 - this.s.luma);
      const sat = 1 + strength * 0.25;

      const out = {
        enabled: strength > 0,
        color: 'rgb(' + Math.round(tr * 255) + ',' + Math.round(tg * 255) + ',' + Math.round(tb * 255) + ')',
        bright: Math.max(0.1, bright),
        sat: Math.min(2, sat),
        luma: this.s.luma,
        avg: this.lastAvg
      };
      this.onChange && this.onChange(out, force);
    }

    setStatus(text) {
      this.status = text;
      const el = document.getElementById('filter-status');
      if (el) el.textContent = text;
    }
  }

  function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }

  /**
   * Apply a filter output object to a page (updates CSS var + SVG flood).
   * Used by index.html and obs-source.html.
   */
  function applyFilterToDOM(out) {
    const root = document.getElementById('avatar-layers');
    if (!root) return;
    if (!out || !out.enabled) {
      root.style.setProperty('--avatar-filter', 'none');
      return;
    }
    root.style.setProperty(
      '--avatar-filter',
      `brightness(${out.bright.toFixed(3)}) saturate(${out.sat.toFixed(3)}) url(#screen-tint)`
    );
    const flood = document.getElementById('sf-flood');
    if (flood) {
      flood.setAttribute('flood-color', out.color);
      flood.setAttribute('flood-opacity', '1');
    }
  }

  window.PNGScreenFilter = { ScreenFilter, applyFilterToDOM, SAMPLE_W, SAMPLE_H };
})();
