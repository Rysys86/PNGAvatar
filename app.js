/**
 * PNGAvatar — app.js
 * v2 state machine: mic base state + input override + blink overlay,
 * layered parts rendering, screen-reactive filter, OBS relay.
 */

(function () {
  'use strict';

  const STATE = { IDLE: 'idle', TALKING: 'talking' };

  class AvatarApp {
    constructor() {
      // ── DOM refs ─────────────────────────────────────────────────────────
      this.imgIdle    = document.getElementById('img-idle');
      this.imgTalking = document.getElementById('img-talking');
      this.imgBlink   = document.getElementById('img-blink');
      this.classicWrap= document.getElementById('classic-wrap');
      this.fallback   = document.getElementById('avatar-canvas-fallback');
      this.layers     = document.getElementById('avatar-layers');
      this.vuCanvas   = document.getElementById('vu-meter');
      this.micLevelBar= document.getElementById('mic-level-bar');
      this.stateLabel = document.getElementById('state-label');

      this.sensitivitySlider    = document.getElementById('sensitivity-slider');
      this.sensitivityVal       = document.getElementById('sensitivity-val');
      this.micDeviceSelect      = document.getElementById('mic-device-select');
      this.micFilterToggle      = document.getElementById('mic-filter-toggle');
      this.micGainSlider        = document.getElementById('mic-gain-slider');
      this.micGainVal           = document.getElementById('mic-gain-val');
      this.micSmoothingSlider   = document.getElementById('mic-smoothing-slider');
      this.micSmoothingVal      = document.getElementById('mic-smoothing-val');
      this.micHysteresisSlider  = document.getElementById('mic-hysteresis-slider');
      this.micHysteresisVal     = document.getElementById('mic-hysteresis-val');
      this.btnMicCalibrate      = document.getElementById('btn-mic-calibrate');
      this.blinkMinSlider       = document.getElementById('blink-min-slider');
      this.blinkMinVal          = document.getElementById('blink-min-val');
      this.blinkMaxSlider       = document.getElementById('blink-max-slider');
      this.blinkMaxVal          = document.getElementById('blink-max-val');
      this.blinkDurationSlider  = document.getElementById('blink-duration-slider');
      this.blinkDurationVal     = document.getElementById('blink-duration-val');
      this.bounceToggle         = document.getElementById('bounce-toggle');
      this.bounceStyleSelect    = document.getElementById('bounce-style');
      this.bounceHeightSlider   = document.getElementById('bounce-height');
      this.bounceHeightVal      = document.getElementById('bounce-height-val');
      this.bounceSpeedSlider    = document.getElementById('bounce-speed');
      this.bounceSpeedVal       = document.getElementById('bounce-speed-val');
      this.bounceReactToggle    = document.getElementById('bounce-react');
      this.classicBreatheToggle = document.getElementById('classic-breathe-toggle');
      this.classicBreatheSpeed  = document.getElementById('classic-breathe-speed');
      this.classicBreatheSpeedVal = document.getElementById('classic-breathe-speed-val');
      this.classicBreatheAmp    = document.getElementById('classic-breathe-amp');
      this.classicBreatheAmpVal = document.getElementById('classic-breathe-amp-val');
      this.silenceDebounceSlider= document.getElementById('silence-debounce-slider');
      this.silenceDebounceVal   = document.getElementById('silence-debounce-val');
      this.micStatusLabel       = document.getElementById('mic-status');
      this.btnStartMic          = document.getElementById('btn-start-mic');

      // ── Config (v2 schema, same object identity for the lifetime of app) ──
      this.cfg = window.migrateConfig({});

      // ── Runtime state ──────────────────────────────────────────────────────
      this.base        = STATE.IDLE;   // mic-derived: idle | talking
      this.override    = null;         // input-derived custom state id
      this.isBlinking  = false;
      this.blinkTimer  = null;
      this.silenceTimer= null;
      this.rmsVolume   = 0;
      this.micActive   = false;

      // Web Audio
      this.audioCtx    = null;
      this.analyser   = null;
      this.gainNode   = null;
      this.dataArray   = null;
      this.micStream   = null;
      this._calibrating = false;

      // ── Subsystems ─────────────────────────────────────────────────────────
      this.partsRenderer = new window.PNGParts.Renderer(this.layers);
      this.inputs = new window.PNGInputs.Inputs(this.cfg, id => {
        this.override = id;
        this._renderState();
        this._broadcastState();
      });
      this.screenFilter = new window.PNGScreenFilter.ScreenFilter(this.cfg, (out, force) => {
        window.PNGScreenFilter.applyFilterToDOM(out);
        this._broadcastFilter(out, force);
        this._updateFilterSwatch(out);
      });
      this.relay = new window.PNGRelay.Relay();
      this.relay.connect();

      this._cfgDirty = null;   // debounce timer for cfg broadcast

      this._bindUI();
      this._initEditors();
      this._startFallbackDraw();
      this._startVUDraw();
      this._scheduleNextBlink();
      this.inputs.start();
      this._renderState();

      // Heartbeat: keeps the OBS source's "relay is live" window fresh even
      // while the state hasn't changed for a long time.
      setInterval(() => this._broadcastState(), 2500);
    }

    // ── UI bindings ──────────────────────────────────────────────────────────
    _bindUI() {
      // Classic image uploads: idle / talking / blink
      ['idle', 'talking', 'blink'].forEach(type => {
        const btn   = document.getElementById(`btn-upload-${type}`);
        const input = document.getElementById(`file-${type}`);
        const clear = document.getElementById(`btn-clear-${type}`);
        if (!btn) return;

        btn.addEventListener('click', () => input.click());
        input.addEventListener('change', e => {
          const file = e.target.files[0];
          if (!file) return;
          const reader = new FileReader();
          reader.onload = ev => {
            this.cfg.images[type] = ev.target.result;
            this._applyImage(type, ev.target.result);
            this._contentChanged();
          };
          reader.readAsDataURL(file);
          input.value = '';
        });
        clear.addEventListener('click', () => {
          this.cfg.images[type] = '';
          this._applyImage(type, '');
          this._contentChanged();
        });
      });

      // Mic / blink / animation sliders
      this.sensitivitySlider.addEventListener('input', () => {
        this.cfg.sensitivity = Number(this.sensitivitySlider.value);
        this.sensitivityVal.textContent = this.cfg.sensitivity;
        this._contentChanged();
      });
      this.blinkMinSlider.addEventListener('input', () => {
        this.cfg.blinkMin = Number(this.blinkMinSlider.value);
        this.blinkMinVal.textContent = this.cfg.blinkMin;
        this._contentChanged();
      });
      this.blinkMaxSlider.addEventListener('input', () => {
        this.cfg.blinkMax = Number(this.blinkMaxSlider.value);
        this.blinkMaxVal.textContent = this.cfg.blinkMax;
        this._contentChanged();
      });
      this.blinkDurationSlider.addEventListener('input', () => {
        this.cfg.blinkDuration = Number(this.blinkDurationSlider.value);
        this.blinkDurationVal.textContent = this.cfg.blinkDuration;
        this._contentChanged();
      });
      this.bounceToggle.addEventListener('change', () => {
        this.cfg.bounce = this.bounceToggle.checked;
        this._contentChanged();
      });
      if (this.bounceStyleSelect) {
        this.bounceStyleSelect.addEventListener('change', () => {
          this.cfg.bounceStyle = this.bounceStyleSelect.value;
          this._contentChanged();
        });
      }
      if (this.bounceHeightSlider) {
        this.bounceHeightSlider.addEventListener('input', () => {
          this.cfg.bounceHeight = Number(this.bounceHeightSlider.value);
          this.bounceHeightVal.textContent = this.cfg.bounceHeight;
          this._contentChanged();
        });
      }
      if (this.bounceSpeedSlider) {
        this.bounceSpeedSlider.addEventListener('input', () => {
          this.cfg.bounceSpeed = Number(this.bounceSpeedSlider.value);
          this.bounceSpeedVal.textContent = this.cfg.bounceSpeed.toFixed(2);
          this._contentChanged();
        });
      }
      if (this.bounceReactToggle) {
        this.bounceReactToggle.addEventListener('change', () => {
          this.cfg.bounceReact = this.bounceReactToggle.checked;
          this._contentChanged();
        });
      }
      if (this.classicBreatheToggle) {
        this.classicBreatheToggle.addEventListener('change', () => {
          this.cfg.classicBreathe = this.classicBreatheToggle.checked;
          this._contentChanged();
        });
      }
      if (this.classicBreatheSpeed) {
        this.classicBreatheSpeed.addEventListener('input', () => {
          this.cfg.classicBreatheSpeed = Number(this.classicBreatheSpeed.value);
          this.classicBreatheSpeedVal.textContent = this.cfg.classicBreatheSpeed;
          this._contentChanged();
        });
      }
      if (this.classicBreatheAmp) {
        this.classicBreatheAmp.addEventListener('input', () => {
          this.cfg.classicBreatheAmp = Number(this.classicBreatheAmp.value);
          this.classicBreatheAmpVal.textContent = this.cfg.classicBreatheAmp;
          this._contentChanged();
        });
      }
      this.silenceDebounceSlider.addEventListener('input', () => {
        this.cfg.silenceDebounce = Number(this.silenceDebounceSlider.value);
        this.silenceDebounceVal.textContent = this.cfg.silenceDebounce;
        this._contentChanged();
      });

      // Mic toggle & advanced mic settings
      this.btnStartMic.addEventListener('click', () => {
        if (this.micActive) this._stopMic();
        else this._startMic();
      });

      this._refreshMicDevices();
      if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
        navigator.mediaDevices.addEventListener('devicechange', () => this._refreshMicDevices());
      }

      if (this.micDeviceSelect) {
        this.micDeviceSelect.addEventListener('change', async () => {
          this.cfg.micDeviceId = this.micDeviceSelect.value;
          this._contentChanged();
          if (this.micActive) {
            this._stopMic();
            await this._startMic();
          }
        });
      }

      if (this.micFilterToggle) {
        this.micFilterToggle.addEventListener('change', async () => {
          this.cfg.micFilter = this.micFilterToggle.checked;
          this._contentChanged();
          if (this.micActive) {
            this._stopMic();
            await this._startMic();
          }
        });
      }

      if (this.micGainSlider) {
        this.micGainSlider.addEventListener('input', () => {
          this.cfg.micGain = Number(this.micGainSlider.value);
          this.micGainVal.textContent = this.cfg.micGain.toFixed(1);
          if (this.gainNode) this.gainNode.gain.value = this.cfg.micGain;
          this._contentChanged();
        });
      }

      if (this.micSmoothingSlider) {
        this.micSmoothingSlider.addEventListener('input', () => {
          this.cfg.micSmoothing = Number(this.micSmoothingSlider.value);
          this.micSmoothingVal.textContent = this.cfg.micSmoothing;
          if (this.analyser) this.analyser.smoothingTimeConstant = this.cfg.micSmoothing / 100;
          this._contentChanged();
        });
      }

      if (this.micHysteresisSlider) {
        this.micHysteresisSlider.addEventListener('input', () => {
          this.cfg.micHysteresis = Number(this.micHysteresisSlider.value);
          this.micHysteresisVal.textContent = this.cfg.micHysteresis;
          this._contentChanged();
        });
      }

      if (this.btnMicCalibrate) {
        this.btnMicCalibrate.addEventListener('click', () => this._autoCalibrateMic());
      }

      // Render mode (classic vs parts)
      const modeSel = document.getElementById('render-mode');
      if (modeSel) {
        modeSel.value = this.cfg.renderMode;
        modeSel.addEventListener('change', () => {
          this.cfg.renderMode = modeSel.value;
          this._applyRenderMode();
          this._contentChanged();
        });
      }
      document.addEventListener('pngavatar:mode', () => this._applyRenderMode());

      // Tabs
      document.querySelectorAll('[data-tab]').forEach(btn => {
        btn.addEventListener('click', () => this._showTab(btn.dataset.tab));
      });

      // Screen filter controls
      const fEnabled = document.getElementById('filter-enabled');
      const fBtn     = document.getElementById('btn-filter');
      const fStrength= document.getElementById('filter-strength');
      const fDark    = document.getElementById('filter-dark');
      const fHue     = document.getElementById('filter-hue');
      const fSmooth  = document.getElementById('filter-smoothing');
      const F = () => this.cfg.filter;

      if (fEnabled) {
        fEnabled.checked = F().enabled !== false;
        fEnabled.addEventListener('change', () => {
          F().enabled = fEnabled.checked;
          if (!fEnabled.checked) {
            this.screenFilter.stop('disabled');
            window.PNGScreenFilter.applyFilterToDOM(null);
          }
          this._contentChanged();
        });
      }
      const bindRange = (el, key, label) => {
        if (!el) return;
        el.value = F()[key];
        const out = document.getElementById(label);
        if (out) out.textContent = el.value;
        el.addEventListener('input', () => {
          F()[key] = Number(el.value);
          if (out) out.textContent = el.value;
          this._contentChanged();
        });
      };
      bindRange(fStrength, 'strength', 'filter-strength-val');
      bindRange(fDark, 'darkAmt', 'filter-dark-val');
      bindRange(fHue, 'hueAmt', 'filter-hue-val');
      bindRange(fSmooth, 'smoothing', 'filter-smoothing-val');

      if (fBtn) {
        fBtn.addEventListener('click', async () => {
          if (this.screenFilter.running) {
            this.screenFilter.stop('stopped by user');
            fBtn.textContent = '▶ Start screen capture';
          } else {
            await this.screenFilter.start();
            fBtn.textContent = this.screenFilter.running ? '■ Stop screen capture' : '▶ Start screen capture';
          }
        });
      }

      // Config buttons (export / import / save / new / delete / select / name)
      const cfgSelect = document.getElementById('config-select');
      const cfgNameIn = document.getElementById('config-name');
      const btnSaveActive = document.getElementById('btn-save-active');
      const btnNewCfg = document.getElementById('btn-new-config');
      const btnDelCfg = document.getElementById('btn-delete-config');

      if (cfgNameIn) {
        cfgNameIn.value = this.cfg.name || 'Default';
        cfgNameIn.addEventListener('input', () => {
          this.cfg.name = cfgNameIn.value.trim() || 'Default';
          this._contentChanged();
          this._refreshConfigList();
        });
      }

      if (cfgSelect) {
        cfgSelect.addEventListener('change', async () => {
          const id = cfgSelect.value;
          if (!id || id === this.cfg.id) return;
          if (window.saveConfigNow) await window.saveConfigNow(this.cfg);
          const loaded = window.loadConfigById && await window.loadConfigById(id);
          if (loaded) this.applyConfig(loaded);
        });
      }

      if (btnSaveActive) {
        btnSaveActive.addEventListener('click', async () => {
          if (window.saveConfigNow) await window.saveConfigNow(this.cfg);
          await this._refreshConfigList();
          const prev = btnSaveActive.textContent;
          btnSaveActive.textContent = 'Saved ✓';
          setTimeout(() => { btnSaveActive.textContent = prev; }, 1200);
        });
      }

      if (btnNewCfg) {
        btnNewCfg.addEventListener('click', async () => {
          if (window.saveConfigNow) await window.saveConfigNow(this.cfg);
          const name = prompt('New config name:', 'Avatar ' + (Math.floor(Math.random() * 90) + 10));
          if (!name) return;
          const fresh = window.migrateConfig({
            id: window.makeCfgId ? window.makeCfgId() : ('cfg_' + Date.now()),
            name: name.trim() || 'New Avatar'
          });
          if (window.saveConfigNow) await window.saveConfigNow(fresh);
          this.applyConfig(fresh);
        });
      }

      if (btnDelCfg) {
        btnDelCfg.addEventListener('click', async () => {
          const list = window.listConfigs ? await window.listConfigs() : [];
          if (list.length <= 1) {
            alert('Cannot delete the only config.');
            return;
          }
          if (!confirm(`Delete config "${this.cfg.name}"?`)) return;
          if (window.deleteConfigById) await window.deleteConfigById(this.cfg.id);
          const nextList = window.listConfigs ? await window.listConfigs() : [];
          if (nextList[0] && window.loadConfigById) {
            const loaded = await window.loadConfigById(nextList[0].id);
            if (loaded) this.applyConfig(loaded);
          }
          await this._refreshConfigList();
        });
      }

      document.getElementById('btn-save-config').addEventListener('click', () => {
        window.saveConfig && window.saveConfig(this.cfg);
      });
      document.getElementById('btn-load-config').addEventListener('click', () => {
        document.getElementById('file-config').click();
      });
      document.getElementById('file-config').addEventListener('change', e => {
        const file = e.target.files[0];
        if (!file) return;
        window.loadConfig && window.loadConfig(file, cfg => this.applyConfig(cfg));
        e.target.value = '';
      });

      // Dedicated Data & Images Folders (Electron only)
      this._initDataFolderUI();
      this._refreshConfigList();

      // OBS source button + copy URL
      const obsBtn = document.getElementById('btn-obs-source');
      const copyObsBtn = document.getElementById('btn-copy-obs-url');
      const getObsUrl = () => {
        const isElectron = window.pngavatar && window.pngavatar.isElectron;
        return isElectron
          ? 'http://127.0.0.1:8787/obs-source.html'
          : new URL('obs-source.html', window.location.href).href;
      };
      if (obsBtn) obsBtn.addEventListener('click', () => {
        window.open(getObsUrl(), '_blank');
      });
      if (copyObsBtn) copyObsBtn.addEventListener('click', async () => {
        const url = getObsUrl();
        try {
          await navigator.clipboard.writeText(url);
          const prev = copyObsBtn.textContent;
          copyObsBtn.textContent = 'Copied ✓';
          setTimeout(() => { copyObsBtn.textContent = prev; }, 1200);
        } catch (e) {
          prompt('Copy OBS Browser Source URL:', url);
        }
      });
    }

    _initEditors() {
      window.PNGParts.initEditors(this.cfg, () => this._contentChanged());
      window.PNGInputs.initEditor(this.cfg, this.inputs, () => this._contentChanged());
    }

    _showTab(name) {
      document.querySelectorAll('[data-tab]').forEach(b =>
        b.classList.toggle('active', b.dataset.tab === name));
      document.querySelectorAll('[data-panel]').forEach(p =>
        p.classList.toggle('active', p.dataset.panel === name));
    }

    _applyRenderMode() {
      const mode = this.cfg.renderMode;
      const modeSel = document.getElementById('render-mode');
      if (modeSel) modeSel.value = mode;
      const classic = document.getElementById('classic-images');
      if (classic) classic.style.display = mode === 'classic' ? '' : 'none';
      const partsHint = document.getElementById('parts-hint');
      if (partsHint) partsHint.style.display = mode === 'parts' ? '' : 'none';

      if (mode === 'parts') this.partsRenderer.sync(this.cfg.parts);
      this._updateFallbackVisibility();
      this._renderState();
    }

    // ── Content changed (parts/states/bindings/images) ───────────────────────
    _contentChanged() {
      window.autoSaveConfig && window.autoSaveConfig(this.cfg);
      this.partsRenderer.sync(this.cfg.parts);
      this._renderState();
      this._broadcastConfig();
    }

    async _refreshConfigList() {
      const sel = document.getElementById('config-select');
      if (!sel || !window.listConfigs) return;
      const list = await window.listConfigs();
      const hasCurrent = list.some(c => c.id === this.cfg.id);
      if (!hasCurrent) {
        list.unshift({ id: this.cfg.id, name: this.cfg.name || 'Default', updatedAt: this.cfg.updatedAt || Date.now() });
      }
      sel.innerHTML = '';
      list.forEach(item => {
        const opt = document.createElement('option');
        opt.value = item.id;
        opt.textContent = item.name || item.id;
        if (item.id === this.cfg.id) opt.selected = true;
        sel.appendChild(opt);
      });
    }

    // ── Dedicated Data & Images Folders (Electron) ──────────────────────────
    _initDataFolderUI() {
      const storage = window.pngavatar && window.pngavatar.storage;
      const box = document.getElementById('data-folder-box');
      const pathEl = document.getElementById('data-dir-path');
      const imgPathEl = document.getElementById('images-dir-path');
      const btnChoose = document.getElementById('btn-choose-dir');
      const btnOpen = document.getElementById('btn-open-dir');
      const btnReset = document.getElementById('btn-reset-dir');
      const btnImgChoose = document.getElementById('btn-choose-images-dir');
      const btnImgOpen = document.getElementById('btn-open-images-dir');
      const btnImgReset = document.getElementById('btn-reset-images-dir');
      if (!storage || !box) return;

      box.style.display = '';
      const refreshDir = () => {
        storage.getDir().then(info => {
          if (!info) return;
          if (pathEl) { pathEl.value = info.dir; pathEl.title = info.dir; }
          if (imgPathEl) { imgPathEl.value = info.imagesDir; imgPathEl.title = info.imagesDir; }
        }).catch(() => {});
      };
      refreshDir();

      const handleDirSwitch = async (res) => {
        if (!res) return;
        refreshDir();
        if (res.hasConfig) {
          const loadExisting = confirm(
            'Found existing configs in this folder.\n\nOK = Load latest config from this folder\nCancel = Save current config into this folder'
          );
          if (loadExisting) {
            const loaded = await storage.loadConfig();
            if (loaded) this.applyConfig(loaded);
            await this._refreshConfigList();
            return;
          }
        }
        await storage.saveConfig(window.migrateConfig(JSON.parse(JSON.stringify(this.cfg))));
        await this._refreshConfigList();
      };

      if (pathEl) {
        pathEl.addEventListener('change', async () => {
          const val = pathEl.value.trim();
          if (!val) { refreshDir(); return; }
          const res = await storage.setDir(val);
          await handleDirSwitch(res);
        });
      }
      if (imgPathEl) {
        imgPathEl.addEventListener('change', async () => {
          const val = imgPathEl.value.trim();
          if (!val) { refreshDir(); return; }
          const res = await storage.setImagesDir(val);
          if (res) {
            refreshDir();
            await storage.saveConfig(window.migrateConfig(JSON.parse(JSON.stringify(this.cfg))));
          }
        });
      }

      if (btnChoose) btnChoose.addEventListener('click', async () => {
        const res = await storage.chooseDir();
        await handleDirSwitch(res);
      });
      if (btnOpen) btnOpen.addEventListener('click', () => storage.openDir());
      if (btnReset) btnReset.addEventListener('click', async () => {
        const res = await storage.resetDir();
        await handleDirSwitch(res);
      });

      if (btnImgChoose) btnImgChoose.addEventListener('click', async () => {
        const res = await storage.chooseImagesDir();
        if (res) {
          refreshDir();
          await storage.saveConfig(window.migrateConfig(JSON.parse(JSON.stringify(this.cfg))));
        }
      });
      if (btnImgOpen) btnImgOpen.addEventListener('click', () => storage.openImagesDir());
      if (btnImgReset) btnImgReset.addEventListener('click', async () => {
        await storage.resetImagesDir();
        refreshDir();
        await storage.saveConfig(window.migrateConfig(JSON.parse(JSON.stringify(this.cfg))));
      });
    }

    // ── Images ───────────────────────────────────────────────────────────────
    _applyImage(type, dataURL) {
      const imgEl   = document.getElementById(`img-${type}`);
      const preview = document.getElementById(`preview-${type}`);
      const next = dataURL || '';
      if (preview && preview.getAttribute('src') !== next) preview.src = next;
      if (imgEl && imgEl.getAttribute('src') !== next) {
        if (!next) {
          imgEl.src = '';
        } else {
          const pre = new Image();
          pre.onload = () => {
            imgEl.src = next;
            this._updateFallbackVisibility();
            this._renderState();
          };
          pre.src = next;
          return;
        }
      }
      this._updateFallbackVisibility();
      this._renderState();
    }

    _updateFallbackVisibility() {
      const hasClassic = !!(this.cfg.images.idle || this.cfg.images.talking || this.cfg.images.blink);
      const hasParts = (this.cfg.parts || []).some(p =>
        p.src || (p.variants && Object.keys(p.variants || {}).length));
      const visible = this.cfg.renderMode === 'parts' ? !hasParts : !hasClassic;
      this.fallback.style.display = visible ? 'block' : 'none';
    }

    // ── State machine (v2) ───────────────────────────────────────────────────
    effectiveState() { return this.override || this.base; }

    _setBase(newBase) {
      if (this.base === newBase) return;
      this.base = newBase;
      this._renderState();
      this._broadcastState();
    }

    _renderState() {
      const effective = this.effectiveState();
      const blinking = this.isBlinking;

      // Classic image layers
      let classicState = effective;
      if (classicState !== 'idle' && classicState !== 'talking') classicState = this.base;
      [this.imgIdle, this.imgTalking, this.imgBlink].forEach(el => el && el.classList.remove('active'));
      if (this.cfg.renderMode !== 'parts') {
        if (blinking && this.cfg.images.blink) this.imgBlink.classList.add('active');
        else if (classicState === STATE.TALKING && this.cfg.images.talking) this.imgTalking.classList.add('active');
        else if (this.cfg.images.idle) this.imgIdle.classList.add('active');
      }

      // Layered parts
      this.partsRenderer.updateState(effective, blinking);

      // Label + color
      let label, color = '';
      if (blinking) label = 'Blinking';
      else {
        label = effective.charAt(0).toUpperCase() + effective.slice(1);
        const st = (this.cfg.states || []).find(s => s.id === effective);
        if (st) color = st.color;
      }
      this.stateLabel.textContent = label;
      this.stateLabel.style.color = color || '';
      this.stateLabel.className = '';
      if (blinking) this.stateLabel.classList.add('blinking');
      else if (effective === STATE.TALKING) this.stateLabel.classList.add('talking');

      // Bounce
      const bounce = this.cfg.bounce && effective === STATE.TALKING && !blinking;
      this.partsRenderer.setBounce(bounce);
      if (this.layers) {
        this.layers.dataset.bounceStyle = this.cfg.bounceStyle || 'hop';
        this.layers.style.setProperty('--bounce-height', (this.cfg.bounceHeight != null ? this.cfg.bounceHeight : 6) + 'px');
        this.layers.style.setProperty('--bounce-speed', (this.cfg.bounceSpeed != null ? this.cfg.bounceSpeed : 0.35) + 's');
        this.layers.classList.toggle('bounce-react', !!this.cfg.bounceReact);
      }

      // Classic breathing
      if (this.classicWrap) {
        const breathing = this.cfg.renderMode !== 'parts' && !!this.cfg.classicBreathe;
        this.classicWrap.classList.toggle('breathing', breathing);
        this.classicWrap.style.setProperty('--speed', (this.cfg.classicBreatheSpeed || 3.5) + 's');
        this.classicWrap.style.setProperty('--amp', String(this.cfg.classicBreatheAmp != null ? this.cfg.classicBreatheAmp : 4));
      }

      this._updateFallbackVisibility();
    }

    // ── Mic / audio ───────────────────────────────────────────────────────────
    async _refreshMicDevices() {
      if (!this.micDeviceSelect || !navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
      try {
        const devs = await navigator.mediaDevices.enumerateDevices();
        const inputs = devs.filter(d => d.kind === 'audioinput');
        const cur = this.cfg.micDeviceId || '';
        this.micDeviceSelect.innerHTML = '<option value="">System Default</option>';
        inputs.forEach((d, idx) => {
          const opt = document.createElement('option');
          opt.value = d.deviceId;
          opt.textContent = d.label || `Microphone ${idx + 1}`;
          if (d.deviceId === cur) opt.selected = true;
          this.micDeviceSelect.appendChild(opt);
        });
      } catch (e) {}
    }

    async _startMic() {
      if (this.micActive) return;
      try {
        this.micStatusLabel.textContent = 'Requesting…';
        this.micStatusLabel.className = 'mic-status-label';

        const useFilter = this.cfg.micFilter !== false;
        const audioConstraints = {
          echoCancellation: useFilter,
          noiseSuppression: useFilter,
          autoGainControl: useFilter
        };
        if (this.cfg.micDeviceId) {
          audioConstraints.deviceId = { exact: this.cfg.micDeviceId };
        }

        const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints, video: false });
        this.micStream = stream;
        this._refreshMicDevices();

        this.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        this.analyser = this.audioCtx.createAnalyser();
        this.analyser.fftSize = 1024;
        this.analyser.smoothingTimeConstant = Math.max(0, Math.min(0.95, (this.cfg.micSmoothing != null ? this.cfg.micSmoothing : 65) / 100));
        this.dataArray = new Uint8Array(this.analyser.frequencyBinCount);

        const source = this.audioCtx.createMediaStreamSource(stream);
        this.gainNode = this.audioCtx.createGain();
        this.gainNode.gain.value = this.cfg.micGain != null ? this.cfg.micGain : 1.0;

        if (useFilter) {
          // Voice isolation bandpass: cut fan/rumble (<100Hz) and hiss (>4.5kHz)
          const hp = this.audioCtx.createBiquadFilter();
          hp.type = 'highpass';
          hp.frequency.value = 100;
          hp.Q.value = 0.7;

          const lp = this.audioCtx.createBiquadFilter();
          lp.type = 'lowpass';
          lp.frequency.value = 4500;
          lp.Q.value = 0.7;

          source.connect(hp);
          hp.connect(lp);
          lp.connect(this.gainNode);
        } else {
          source.connect(this.gainNode);
        }
        this.gainNode.connect(this.analyser);

        this.micActive = true;
        this.micStatusLabel.textContent = 'Active';
        this.micStatusLabel.className = 'mic-status-label active';
        this.btnStartMic.textContent = 'Turn Mic Off';

        this._micLoop();
      } catch (err) {
        this.micStatusLabel.textContent = 'Error: ' + err.message;
        this.micStatusLabel.className = 'mic-status-label error';
      }
    }

    _stopMic() {
      this.micActive = false;
      if (this.silenceTimer) { clearTimeout(this.silenceTimer); this.silenceTimer = null; }
      if (this.micStream) {
        this.micStream.getTracks().forEach(t => { try { t.stop(); } catch (e) {} });
        this.micStream = null;
      }
      if (this.audioCtx) {
        try { this.audioCtx.close(); } catch (e) {}
        this.audioCtx = null;
      }
      this.analyser = null;
      this.gainNode = null;
      this.dataArray = null;
      this.rmsVolume = 0;
      document.documentElement.style.setProperty('--talk-amp', '0');
      this._setBase(STATE.IDLE);

      this.micStatusLabel.textContent = 'Off';
      this.micStatusLabel.className = 'mic-status-label';
      this.btnStartMic.textContent = 'Turn Mic On';
    }

    async _autoCalibrateMic() {
      if (this._calibrating) return;
      this._calibrating = true;
      const wasOff = !this.micActive;
      if (wasOff) await this._startMic();
      if (!this.micActive) { this._calibrating = false; return; }

      const prevText = this.btnMicCalibrate.textContent;
      this.btnMicCalibrate.textContent = 'Listening…';
      this.btnMicCalibrate.disabled = true;

      const samples = [];
      const started = performance.now();
      const collect = () => {
        if (!this.micActive) {
          this.btnMicCalibrate.textContent = prevText;
          this.btnMicCalibrate.disabled = false;
          this._calibrating = false;
          return;
        }
        samples.push(this.rmsVolume);
        if (performance.now() - started < 1500) {
          requestAnimationFrame(collect);
        } else {
          const peak = Math.max(...samples, 0);
          const avg = samples.reduce((a, b) => a + b, 0) / Math.max(1, samples.length);
          const noiseFloor = Math.max(peak, avg * 1.4);
          // Convert noiseFloor into 0..100 sensitivity scale (+4 headroom)
          const nextSens = Math.min(95, Math.max(3, Math.ceil(noiseFloor * 3 * 100) + 4));
          this.cfg.sensitivity = nextSens;
          this.sensitivitySlider.value = nextSens;
          this.sensitivityVal.textContent = nextSens;
          this._contentChanged();

          if (wasOff) this._stopMic();
          this.btnMicCalibrate.textContent = `Set: ${nextSens}`;
          setTimeout(() => {
            this.btnMicCalibrate.textContent = prevText;
            this.btnMicCalibrate.disabled = false;
            this._calibrating = false;
          }, 1200);
        }
      };
      requestAnimationFrame(collect);
    }

    _micLoop() {
      if (!this.micActive) return;
      this.analyser.getByteFrequencyData(this.dataArray);

      let sum = 0;
      for (let i = 0; i < this.dataArray.length; i++) {
        const v = this.dataArray[i] / 255;
        sum += v * v;
      }
      const rawRms = Math.sqrt(sum / this.dataArray.length);
      const smoothFactor = Math.max(0, Math.min(0.9, (this.cfg.micSmoothing != null ? this.cfg.micSmoothing : 65) / 100));
      this.rmsVolume = this.rmsVolume * smoothFactor + rawRms * (1 - smoothFactor);

      const openThreshold = (this.cfg.sensitivity / 100) / 3;
      const hyst = Math.max(0, Math.min(0.5, (this.cfg.micHysteresis != null ? this.cfg.micHysteresis : 20) / 100));
      const closeThreshold = openThreshold * (1 - hyst);
      const isTalking = this.base === STATE.TALKING
        ? this.rmsVolume > closeThreshold
        : this.rmsVolume > openThreshold;

      // No animate below sensitivity threshold
      const amp = isTalking ? Math.min(1, this.rmsVolume * 3) : 0;
      document.documentElement.style.setProperty('--talk-amp', amp.toFixed(3));

      if (isTalking) {
        if (this.silenceTimer) { clearTimeout(this.silenceTimer); this.silenceTimer = null; }
        this._setBase(STATE.TALKING);
      } else if (this.base === STATE.TALKING && !this.silenceTimer) {
        this.silenceTimer = setTimeout(() => {
          this.silenceTimer = null;
          this._setBase(STATE.IDLE);
        }, this.cfg.silenceDebounce);
      }

      requestAnimationFrame(() => this._micLoop());
    }

    // ── Blink ────────────────────────────────────────────────────────────────
    _scheduleNextBlink() {
      clearTimeout(this.blinkTimer);
      const minMs = this.cfg.blinkMin * 1000;
      const maxMs = this.cfg.blinkMax * 1000;
      const delay = minMs + Math.random() * Math.max(1, maxMs - minMs);
      this.blinkTimer = setTimeout(() => this._doBlink(), delay);
    }

    _doBlink() {
      this.isBlinking = true;
      this._renderState();
      this._broadcastState();

      setTimeout(() => {
        this.isBlinking = false;
        this._renderState();
        this._broadcastState();
        this._scheduleNextBlink();
      }, this.cfg.blinkDuration);
    }

    // ── VU meter & sensitivity-aligned mic bar ──────────────────────────────
    _startVUDraw() {
      const drawBar = (canvas, vol, talking, sensRatio) => {
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        const W = canvas.width, H = canvas.height;
        ctx.clearRect(0, 0, W, H);
        const fillW = vol * W;

        ctx.fillStyle = '#1e1f28';
        ctx.fillRect(0, 0, W, H);

        const grad = ctx.createLinearGradient(0, 0, W, 0);
        grad.addColorStop(0, '#4ecb7f');
        grad.addColorStop(0.6, talking ? '#f0a844' : '#4ecb7f');
        grad.addColorStop(1, talking ? '#e05252' : '#4ecb7f');
        ctx.fillStyle = grad;
        ctx.fillRect(2, 2, Math.max(0, fillW - 4), H - 4);

        const markerX = Math.max(1, Math.min(W - 2, sensRatio * W));
        ctx.strokeStyle = '#ffffffaa';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(markerX, 0);
        ctx.lineTo(markerX, H);
        ctx.stroke();
      };

      const draw = () => {
        const vol = Math.min(1, this.rmsVolume * 3);
        const talking = this.base === STATE.TALKING;
        const sensRatio = Math.max(0, Math.min(1, this.cfg.sensitivity / 100));

        drawBar(this.vuCanvas, vol, talking, sensRatio);
        drawBar(this.micLevelBar, vol, talking, sensRatio);

        requestAnimationFrame(draw);
      };
      requestAnimationFrame(draw);
    }

    // ── Fallback canvas ──────────────────────────────────────────────────────
    _startFallbackDraw() {
      const canvas = this.fallback;
      const ctx = canvas.getContext('2d');
      const W = canvas.width, H = canvas.height;

      const draw = () => {
        if (this.fallback.style.display === 'none') {
          requestAnimationFrame(draw);
          return;
        }
        ctx.clearRect(0, 0, W, H);

        const talking  = this.base === STATE.TALKING;
        const blinking = this.isBlinking;
        const cx = W / 2, cy = H / 2, r = 150;

        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fillStyle = talking ? '#7c5cfc' : '#5c5c8a';
        ctx.fill();
        ctx.strokeStyle = talking ? '#b09aff' : '#888899';
        ctx.lineWidth = 4;
        ctx.stroke();

        const eyeY = cy - 40, eyeRx = 60, eyeW = 20, eyeH = blinking ? 3 : 20;
        ctx.beginPath(); ctx.ellipse(cx - eyeRx, eyeY, eyeW, eyeH, 0, 0, Math.PI * 2);
        ctx.fillStyle = '#e8e8f0'; ctx.fill();
        ctx.beginPath(); ctx.ellipse(cx + eyeRx, eyeY, eyeW, eyeH, 0, 0, Math.PI * 2);
        ctx.fillStyle = '#e8e8f0'; ctx.fill();

        if (!blinking) {
          ctx.beginPath(); ctx.arc(cx - eyeRx, eyeY, 8, 0, Math.PI * 2);
          ctx.fillStyle = '#1a1a1f'; ctx.fill();
          ctx.beginPath(); ctx.arc(cx + eyeRx, eyeY, 8, 0, Math.PI * 2);
          ctx.fillStyle = '#1a1a1f'; ctx.fill();
        }

        const mouthY = cy + 55;
        if (talking) {
          ctx.beginPath(); ctx.ellipse(cx, mouthY, 50, 28, 0, 0, Math.PI * 2);
          ctx.fillStyle = '#1a1a1f'; ctx.fill();
          ctx.strokeStyle = '#e8e8f0'; ctx.lineWidth = 3; ctx.stroke();
        } else {
          ctx.beginPath(); ctx.arc(cx, mouthY - 10, 50, 0.1 * Math.PI, 0.9 * Math.PI);
          ctx.strokeStyle = '#e8e8f0'; ctx.lineWidth = 4; ctx.stroke();
        }

        requestAnimationFrame(draw);
      };
      requestAnimationFrame(draw);
    }

    // ── Filter preview swatch ────────────────────────────────────────────────
    _updateFilterSwatch(out) {
      const sw = document.getElementById('filter-swatch');
      if (!sw) return;
      if (!out || !out.enabled) {
        sw.style.background = 'transparent';
        sw.title = 'Filter off';
        return;
      }
      const a = Math.round((1 - out.bright) * 100);
      sw.style.background = `linear-gradient(135deg, ${out.color}, rgba(0,0,0,${(a / 100).toFixed(2)}))`;
      sw.title = `tint ${out.color} · brightness ${out.bright.toFixed(2)} · luma ${(out.luma || 0).toFixed(2)}`;
    }

    // ── Relay ────────────────────────────────────────────────────────────────
    _configPayload() {
      return {
        t: 'cfg',
        renderMode: this.cfg.renderMode,
        images: this.cfg.images,
        parts: this.cfg.parts,
        states: this.cfg.states,
        bounce: this.cfg.bounce,
        bounceStyle: this.cfg.bounceStyle,
        bounceHeight: this.cfg.bounceHeight,
        bounceSpeed: this.cfg.bounceSpeed,
        bounceReact: this.cfg.bounceReact,
        classicBreathe: this.cfg.classicBreathe,
        classicBreatheSpeed: this.cfg.classicBreatheSpeed,
        classicBreatheAmp: this.cfg.classicBreatheAmp,
        sensitivity: this.cfg.sensitivity,
        micFilter: this.cfg.micFilter,
        micGain: this.cfg.micGain,
        micSmoothing: this.cfg.micSmoothing,
        micHysteresis: this.cfg.micHysteresis,
        blinkMin: this.cfg.blinkMin,
        blinkMax: this.cfg.blinkMax,
        blinkDuration: this.cfg.blinkDuration,
        silenceDebounce: this.cfg.silenceDebounce,
        filter: this.cfg.filter
      };
    }

    _broadcastConfig() {
      clearTimeout(this._cfgDirty);
      this._cfgDirty = setTimeout(() => {
        if (this.relay) this.relay.send(this._configPayload());
      }, 350);
    }

    _broadcastState() {
      if (!this.relay) return;
      this.relay.send({
        t: 'st',
        state: this.effectiveState(),
        base: this.base,
        override: this.override,
        blinking: this.isBlinking
      });
    }

    _broadcastFilter(out, force) {
      if (!this.relay) return;
      const now = performance.now();
      if (!force && this._lastFx && now - this._lastFx < 250) return;
      this._lastFx = now;
      this.relay.send({
        t: 'fx',
        enabled: out.enabled,
        color: out.color,
        bright: out.bright,
        sat: out.sat
      });
    }

    // ── Config apply ────────────────────────────────────────────────────────
    applyConfig(cfg) {
      if (!cfg) return;
      const migrated = window.migrateConfig(cfg);

      // Mutate in place — editors/inputs hold a reference to this object
      Object.keys(this.cfg).forEach(k => delete this.cfg[k]);
      Object.assign(this.cfg, migrated);

      const cfgNameIn = document.getElementById('config-name');
      if (cfgNameIn) cfgNameIn.value = this.cfg.name || 'Default';
      this._refreshConfigList();

      // Sliders
      this.sensitivitySlider.value = this.cfg.sensitivity;
      this.sensitivityVal.textContent = this.cfg.sensitivity;
      if (this.micDeviceSelect) this.micDeviceSelect.value = this.cfg.micDeviceId || '';
      if (this.micFilterToggle) this.micFilterToggle.checked = this.cfg.micFilter !== false;
      if (this.micGainSlider) {
        this.micGainSlider.value = this.cfg.micGain != null ? this.cfg.micGain : 1;
        this.micGainVal.textContent = Number(this.micGainSlider.value).toFixed(1);
        if (this.gainNode) this.gainNode.gain.value = Number(this.micGainSlider.value);
      }
      if (this.micSmoothingSlider) {
        this.micSmoothingSlider.value = this.cfg.micSmoothing != null ? this.cfg.micSmoothing : 65;
        this.micSmoothingVal.textContent = this.micSmoothingSlider.value;
        if (this.analyser) this.analyser.smoothingTimeConstant = Number(this.micSmoothingSlider.value) / 100;
      }
      if (this.micHysteresisSlider) {
        this.micHysteresisSlider.value = this.cfg.micHysteresis != null ? this.cfg.micHysteresis : 20;
        this.micHysteresisVal.textContent = this.micHysteresisSlider.value;
      }
      this.blinkMinSlider.value = this.cfg.blinkMin;
      this.blinkMinVal.textContent = this.cfg.blinkMin;
      this.blinkMaxSlider.value = this.cfg.blinkMax;
      this.blinkMaxVal.textContent = this.cfg.blinkMax;
      this.blinkDurationSlider.value = this.cfg.blinkDuration;
      this.blinkDurationVal.textContent = this.cfg.blinkDuration;
      this.bounceToggle.checked = this.cfg.bounce;
      if (this.bounceStyleSelect) this.bounceStyleSelect.value = this.cfg.bounceStyle || 'hop';
      if (this.bounceHeightSlider) {
        this.bounceHeightSlider.value = this.cfg.bounceHeight;
        this.bounceHeightVal.textContent = this.cfg.bounceHeight;
      }
      if (this.bounceSpeedSlider) {
        this.bounceSpeedSlider.value = this.cfg.bounceSpeed;
        this.bounceSpeedVal.textContent = Number(this.cfg.bounceSpeed).toFixed(2);
      }
      if (this.bounceReactToggle) this.bounceReactToggle.checked = !!this.cfg.bounceReact;
      if (this.classicBreatheToggle) this.classicBreatheToggle.checked = !!this.cfg.classicBreathe;
      if (this.classicBreatheSpeed) {
        this.classicBreatheSpeed.value = this.cfg.classicBreatheSpeed;
        this.classicBreatheSpeedVal.textContent = this.cfg.classicBreatheSpeed;
      }
      if (this.classicBreatheAmp) {
        this.classicBreatheAmp.value = this.cfg.classicBreatheAmp;
        this.classicBreatheAmpVal.textContent = this.cfg.classicBreatheAmp;
      }
      this.silenceDebounceSlider.value = this.cfg.silenceDebounce;
      this.silenceDebounceVal.textContent = this.cfg.silenceDebounce;

      // Filter controls
      const F = this.cfg.filter;
      const set = (id, val) => { const el = document.getElementById(id); if (el) el.value = val; };
      const setChk = (id, val) => { const el = document.getElementById(id); if (el) el.checked = val; };
      setChk('filter-enabled', F.enabled);
      set('filter-strength', F.strength);
      set('filter-dark', F.darkAmt);
      set('filter-hue', F.hueAmt);
      set('filter-smoothing', F.smoothing);
      [['filter-strength-val', F.strength], ['filter-dark-val', F.darkAmt],
       ['filter-hue-val', F.hueAmt], ['filter-smoothing-val', F.smoothing]
      ].forEach(([id, v]) => { const el = document.getElementById(id); if (el) el.textContent = v; });

      // Classic images
      ['idle', 'talking', 'blink'].forEach(type => {
        const imgEl = document.getElementById(`img-${type}`);
        const preview = document.getElementById(`preview-${type}`);
        const src = (this.cfg.images && this.cfg.images[type]) || '';
        if (imgEl && imgEl.getAttribute('src') !== src) imgEl.src = src;
        if (preview && preview.getAttribute('src') !== src) preview.src = src;
      });

      // Modules
      this._applyRenderMode();
      if (window.PNGPartsEditors) window.PNGPartsEditors.renderAll();
      if (window.PNGInputs && window.PNGInputs.render) window.PNGInputs.render();
      if (window.PNGInputs && window.PNGInputs.refreshGlobalKeys) window.PNGInputs.refreshGlobalKeys();

      this.partsRenderer.sync(this.cfg.parts);
      this._renderState();
      this._scheduleNextBlink();
      this._broadcastConfig();
      this._broadcastState();
    }
  }

  // ── Entry point ───────────────────────────────────────────────────────────
  document.addEventListener('DOMContentLoaded', () => {
    const app = new AvatarApp();
    window.avatarApp = app;

    window._cfgSave = () => app._contentChanged();

    // Auto-load persisted config (IndexedDB, falls back to localStorage v1)
    if (window.autoLoadConfig) {
      window.autoLoadConfig().then(cfg => {
        if (cfg) app.applyConfig(cfg);
        app._applyRenderMode();
      }).catch(() => app._applyRenderMode());
    } else {
      app._applyRenderMode();
    }
  });
})();
