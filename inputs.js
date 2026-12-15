/**
 * PNGAvatar — inputs.js
 *
 * Input-driven avatar states.
 *   • keyboard   — key:<e.code>          (hold while pressed)
 *   • mouse      — mouse:<button>, dbl:<button>, wheel:<0|1>
 *   • controller — pad:<pad>:<button>, padaxis:<pad>:<axis>:+|-  (Gamepad API)
 *
 * Binding modes:
 *   hold   → state active while input held (auto-released 250ms after for
 *            momentary inputs like wheel / double-click / global hotkeys)
 *   toggle → press flips the state on/off
 *   pulse  → press activates the state for `ms` milliseconds
 *
 * Exposed: window.PNGInputs = class + editor init.
 */

(function () {
  'use strict';

  // Inputs that have no meaningful "release"
  const MOMENTARY = id => id.startsWith('wheel:') || id.startsWith('dbl:');

  function describe(id) {
    if (!id) return '—';
    const [kind, ...rest] = id.split(':');
    switch (kind) {
      case 'key':      return rest[0].replace(/^Key/, '').replace(/^Digit/, '')
                                      .replace('Arrow', '') || rest[0];
      case 'mouse':    return ['L-Mouse', 'M-Mouse', 'R-Mouse', 'Mouse 4', 'Mouse 5'][rest[0]] || ('Mouse ' + rest[0]);
      case 'dbl':      return 'Double-click';
      case 'wheel':    return rest[0] === '0' ? 'Wheel ↑' : 'Wheel ↓';
      case 'pad':      return 'Pad ' + rest[0] + ' btn ' + rest[1];
      case 'padaxis':  return 'Pad ' + rest[0] + ' axis ' + rest[1] + (rest[2] === '+' ? ' →' : ' ←');
      default:         return id;
    }
  }

  class Inputs {
    /**
     * @param cfg       full config (uses cfg.bindings)
     * @param onOverride called with active stateId or null
     * @param onActivity optional (inputId) → monitor display
     */
    constructor(cfg, onOverride) {
      this.cfg = cfg;
      this.onOverride = onOverride;
      this.stack = [];              // [{ inputId, stateId }]
      this.captureCb = null;        // one-shot capture
      this.lastInput = '';
      this.lastInputAt = 0;
      this.padState = [];           // previous button values per pad
      this.padNames = [];
      this.overrideId = null;
      this._raf = null;
      this._bound = false;
    }

    // ── public ──────────────────────────────────────────────────────────────
    get activeOverride() {
      return this.stack.length ? this.stack[this.stack.length - 1].stateId : null;
    }

    /** Begin listening for a single input to create a binding. cb({id,label}) */
    listen(cb) { this.captureCb = cb; }
    cancelListen() { this.captureCb = null; }

    start() {
      if (this._bound) return;
      this._bound = true;
      window.addEventListener('keydown', this._onKeyDown = e => this._key(e, true));
      window.addEventListener('keyup',   this._onKeyUp   = e => this._key(e, false));
      window.addEventListener('mousedown', this._onDown = e => this._mouse(e, true));
      window.addEventListener('mouseup',   this._onUp   = e => this._mouse(e, false));
      window.addEventListener('dblclick',  this._onDbl  = e => this._momentary('dbl:' + (e.button || 0), e));
      window.addEventListener('wheel',     this._onWheel = e => this._momentary('wheel:' + (e.deltaY < 0 ? 0 : 1), e), { passive: true });
      const loop = () => { this._pollPads(); this._raf = requestAnimationFrame(loop); };
      this._raf = requestAnimationFrame(loop);
    }

    stop() {
      if (!this._bound) return;
      this._bound = false;
      window.removeEventListener('keydown', this._onKeyDown);
      window.removeEventListener('keyup', this._onKeyUp);
      window.removeEventListener('mousedown', this._onDown);
      window.removeEventListener('mouseup', this._onUp);
      window.removeEventListener('dblclick', this._onDbl);
      window.removeEventListener('wheel', this._onWheel);
      cancelAnimationFrame(this._raf);
    }

    // ── event handlers ──────────────────────────────────────────────────────
    _isTyping(e) {
      const t = e.target;
      if (!t) return false;
      const tag = (t.tagName || '').toUpperCase();
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable;
    }

    /** True when the event happened on the settings/top bar UI (not the avatar area). */
    _isUiTarget(e) {
      const t = e && e.target;
      if (!t || !t.closest) return false;
      return !!(t.closest('#settings-panel') || t.closest('#topbar'));
    }

    _key(e, down) {
      const id = 'key:' + e.code;
      this.lastInput = id;
      this.lastInputAt = performance.now();

      if (this.captureCb) {
        if (down) {
          e.preventDefault();
          e.stopPropagation();
          const cb = this.captureCb;
          this.captureCb = null;
          cb({ id, label: describe(id) });
        }
        return;
      }

      // Never trigger bindings while typing in a field (except when the bound
      // key isn't a printable key — still safer to skip all)
      if (this._isTyping(e)) return;

      if (down) { if (!e.repeat) this.press(id); }
      else this.release(id);
    }

    _mouse(e, down) {
      const id = 'mouse:' + e.button;
      this.lastInput = id;
      this.lastInputAt = performance.now();

      if (this.captureCb) {
        if (down) {
          const cb = this.captureCb;
          this.captureCb = null;
          cb({ id, label: describe(id) });
        }
        return;
      }

      // Never trigger bindings from clicks inside the settings UI
      if (this._isUiTarget(e)) return;

      if (down) this.press(id);
      else this.release(id);
    }

    _momentary(id, e) {
      this.lastInput = id;
      this.lastInputAt = performance.now();
      if (this.captureCb) {
        const cb = this.captureCb;
        this.captureCb = null;
        cb({ id, label: describe(id) });
        return;
      }
      if (e && this._isUiTarget(e)) return;
      this.press(id);
      setTimeout(() => this.release(id), 250);
    }

    _pollPads() {
      let pads;
      try { pads = navigator.getGamepads ? navigator.getGamepads() : []; }
      catch (e) { return; }

      this.padNames = [];
      for (let pi = 0; pi < pads.length; pi++) {
        const gp = pads[pi];
        if (!gp) continue;
        this.padNames[pi] = gp.id;

        if (!this.padState[pi]) this.padState[pi] = { buttons: [], axes: [] };
        const prev = this.padState[pi];

        gp.buttons.forEach((b, bi) => {
          const pressed = !!b.pressed || b.value > 0.5;
          const id = 'pad:' + pi + ':' + bi;

          if (this.captureCb && pressed && !prev.buttons[bi]) {
            const cb = this.captureCb;
            this.captureCb = null;
            cb({ id, label: describe(id) });
          }
          if (pressed && !prev.buttons[bi]) {
            this.lastInput = id;
            this.lastInputAt = performance.now();
            this.press(id);
          }
          if (!pressed && prev.buttons[bi]) this.release(id);
          prev.buttons[bi] = pressed;
        });

        gp.axes.forEach((v, ai) => {
          ['+', '-'].forEach(dir => {
            const hit = dir === '+' ? v > 0.6 : v < -0.6;
            const was = prev.axes[ai + dir];
            const id = 'padaxis:' + pi + ':' + ai + ':' + dir;
            if (this.captureCb && hit && !was) {
              const cb = this.captureCb;
              this.captureCb = null;
              cb({ id, label: describe(id) });
            }
            if (hit && !was) { this.press(id); setTimeout(() => this.release(id), 250); }
            prev.axes[ai + dir] = hit;
          });
        });
      }
    }

    // ── binding resolution ───────────────────────────────────────────────────
    press(inputId) {
      const bindings = (this.cfg.bindings || []).filter(b => b.input === inputId);
      if (!bindings.length) return;

      bindings.forEach(b => {
        if (b.mode === 'toggle') {
          const i = this.stack.findIndex(s => s.inputId === inputId && s.stateId === b.state);
          if (i >= 0) this.stack.splice(i, 1);
          else this.stack.push({ inputId, stateId: b.state, mode: 'toggle' });
        } else if (b.mode === 'pulse') {
          this.stack.push({ inputId, stateId: b.state, mode: 'pulse' });
          const ms = Number(b.ms) || 1000;
          setTimeout(() => this.release(inputId, b.state), ms);
        } else { // hold
          this.stack.push({ inputId, stateId: b.state, mode: 'hold' });
          if (MOMENTARY(inputId)) {
            setTimeout(() => this.release(inputId, b.state), 250);
          }
        }
      });
      this._emit();
    }

    release(inputId, stateId) {
      // Remove the most recent hold/pulse entry for this input (optionally state-scoped)
      for (let i = this.stack.length - 1; i >= 0; i--) {
        const s = this.stack[i];
        if (s.inputId !== inputId) continue;
        if (stateId && s.stateId !== stateId) continue;
        if (s.mode === 'toggle') break;   // toggles only clear on next press
        this.stack.splice(i, 1);
        break;
      }
      this._emit();
    }

    clearAll() {
      this.stack = [];
      this._emit();
    }

    _emit() {
      const next = this.activeOverride;
      if (next === this.overrideId) return;
      this.overrideId = next;
      this.onOverride && this.onOverride(next);
    }
  }

  // ════════════════════════════════════════════════════════════════════════
  //  Bindings editor (index.html only)
  // ════════════════════════════════════════════════════════════════════════

  function initEditor(cfg, inputs, onChange) {
    const list = document.getElementById('bindings-list');
    const listenBtn = document.getElementById('btn-listen');
    const monitor = document.getElementById('input-monitor');
    const padStatus = document.getElementById('gamepad-status');
    if (!list || !listenBtn) return;

    function stateOptions(sel, value) {
      sel.innerHTML = '';
      const opts = [['idle', 'Idle'], ['talking', 'Talking']]
        .concat((cfg.states || []).map(s => [s.id, s.name]));
      opts.forEach(([v, label]) => {
        const o = document.createElement('option');
        o.value = v; o.textContent = label;
        if (v === value) o.selected = true;
        sel.appendChild(o);
      });
    }

    function render() {
      list.innerHTML = '';
      if (!cfg.bindings || !cfg.bindings.length) {
        list.innerHTML =
          '<div class="empty-hint">No bindings. Press “Listen”, then press a key, ' +
          'mouse button or controller button to create one.</div>';
        return;
      }
      cfg.bindings.forEach(b => list.appendChild(buildRow(b)));
    }

    function buildRow(b) {
      const row = document.createElement('div');
      row.className = 'binding-row';

      const input = document.createElement('span');
      input.className = 'binding-input';
      input.textContent = describe(b.input);
      input.title = b.input;

      const stateSel = document.createElement('select');
      stateOptions(stateSel, b.state);
      stateSel.addEventListener('change', () => { b.state = stateSel.value; changed(); });

      const modeSel = document.createElement('select');
      [['hold', 'while held'], ['toggle', 'toggle'], ['pulse', 'pulse']].forEach(([v, l]) => {
        const o = document.createElement('option');
        o.value = v; o.textContent = l;
        if (v === b.mode) o.selected = true;
        modeSel.appendChild(o);
      });
      modeSel.addEventListener('change', () => {
        b.mode = modeSel.value;
        msIn.style.display = b.mode === 'pulse' ? '' : 'none';
        changed();
      });

      const msIn = document.createElement('input');
      msIn.type = 'number';
      msIn.className = 'binding-ms';
      msIn.min = 100; msIn.max = 30000; msIn.step = 100;
      msIn.value = b.ms || 1000;
      msIn.title = 'Pulse duration (ms)';
      msIn.style.display = b.mode === 'pulse' ? '' : 'none';
      msIn.addEventListener('change', () => { b.ms = Number(msIn.value) || 1000; changed(); });

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'clear-btn';
      del.textContent = '✕';
      del.title = 'Remove binding';
      del.addEventListener('click', () => {
        cfg.bindings = cfg.bindings.filter(x => x !== b);
        changed();
        render();
      });

      row.append(input, stateSel, modeSel, msIn, del);
      return row;
    }

    function changed() { onChange && onChange(); }

    // Listen button → capture next input → new binding
    listenBtn.addEventListener('click', () => {
      listenBtn.classList.add('listening');
      listenBtn.textContent = '⌨ Press any input…';
      inputs.listen(({ id }) => {
        listenBtn.classList.remove('listening');
        listenBtn.textContent = '🎯 Listen for input';
        cfg.bindings = cfg.bindings || [];
        // Replace an existing binding for the same input
        cfg.bindings = cfg.bindings.filter(b => b.input !== id);
        const stateId = (cfg.states && cfg.states[0]) ? cfg.states[0].id : 'idle';
        cfg.bindings.push({ input: id, state: stateId, mode: 'toggle', ms: 1000 });
        changed();
        render();
      });
    });

    // Monitor + gamepad status, refreshed on an interval
    setInterval(() => {
      if (monitor) {
        const age = (performance.now() - inputs.lastInputAt) / 1000;
        const fresh = inputs.lastInputAt && age < 2;
        monitor.innerHTML = 'Last input: <b>' + (fresh ? describe(inputs.lastInput) : '—') + '</b>';
      }
      if (padStatus) {
        const names = inputs.padNames.filter(Boolean);
        padStatus.textContent = names.length
          ? '🎮 ' + names.length + ' controller(s): ' + names.map(n => (n || '').slice(0, 28)).join(' / ')
          : '🎮 No controller detected (press a button on it once)';
        padStatus.classList.toggle('active', names.length > 0);
      }
    }, 500);

    // Global hotkeys (Electron only)
    const gkToggle = document.getElementById('global-keys-toggle');
    const gkStatus = document.getElementById('global-keys-status');
    if (gkToggle) {
      const refresh = () => {
        const on = gkToggle.checked;
        if (!window.pngavatar || !window.pngavatar.isElectron) {
          gkStatus.textContent = 'Desktop app only';
          gkToggle.checked = false;
          gkToggle.disabled = true;
          return;
        }
        if (!on) {
          window.pngavatar.globalKeys([]);
          gkStatus.textContent = 'Off';
          return;
        }
        const accelerators = [];
        const skipped = [];
        (cfg.bindings || []).forEach(b => {
          if (!b.input.startsWith('key:')) return;
          const accel = codeToAccelerator(b.input.slice(4));
          if (!accel) { skipped.push(describe(b.input)); return; }
          // Require a modifier so we never swallow plain typing system-wide
          if (!/(Ctrl|Alt|Shift|Command|Super)/.test(accel)) { skipped.push(describe(b.input) + ' (needs Ctrl/Alt/Shift)'); return; }
          accelerators.push({ accel, code: b.input.slice(4) });
        });
        window.pngavatar.globalKeys(accelerators).then(res => {
          const ok = (res && res.ok) || [];
          const fail = (res && res.fail) || [];
          const parts = [ok.length + ' global hotkey(s) active'];
          if (skipped.length) parts.push('skipped: ' + skipped.join(', '));
          if (fail.length) parts.push('failed: ' + fail.join(', '));
          gkStatus.textContent = parts.join(' · ');
        }).catch(() => { gkStatus.textContent = 'Failed to register hotkeys'; });
      };
      gkToggle.addEventListener('change', refresh);
      window.PNGInputs.refreshGlobalKeys = refresh;
    }

    // Electron global hotkeys → treat as a short press (no keyup available)
    if (window.pngavatar && window.pngavatar.isElectron && window.pngavatar.onGlobalKey
        && !window.pngavatar._globalKeyBound) {
      window.pngavatar._globalKeyBound = true;
      window.pngavatar.onGlobalKey(code => {
        const id = 'key:' + code;
        inputs.press(id);
        setTimeout(() => inputs.release(id), 400);
      });
    }

    window.PNGInputs = Object.assign(window.PNGInputs || {}, {
      render,
      refreshStateOptions: render
    });

    render();
    return { render };
  }

  function codeToAccelerator(code) {
    if (!code) return null;
    if (/^Key[A-Z]$/.test(code)) return code.slice(3);
    if (/^Digit[0-9]$/.test(code)) return code.slice(5);
    if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
    if (code === 'Space') return 'Space';
    if (code.startsWith('Arrow')) return code.slice(5);
    return null;
  }

  window.PNGInputs = Object.assign(window.PNGInputs || {}, {
    Inputs, describe, initEditor, codeToAccelerator
  });
})();
