/**
 * PNGAvatar — parts.js
 *
 * Shared layered-part renderer (used by index.html AND obs-source.html)
 * plus the Parts & Props / States editors (only initialized when the
 * editor UI exists in the page).
 *
 * Exposed globals:
 *   window.PNGParts.SLOTS / SLOT_LIST / ANIMS / RESERVED_STATES
 *   window.PNGParts.createPart(partial)  → new part object
 *   new window.PNGParts.Renderer(container)
 *   window.PNGParts.initEditors(cfg, onChange)   (index.html only)
 */

(function () {
  'use strict';

  // ── Slot definitions (z-order base) ───────────────────────────────────────
  const SLOTS = {
    'back-hair':  1,
    'body':       10,
    'clothes':    20,
    'head':       30,
    'front-hair': 40,
    'face':       50,
    'accessory':  60,
    'prop':       70
  };

  const SLOT_LIST = [
    ['back-hair',  'Back hair (behind head)'],
    ['body',       'Body'],
    ['clothes',    'Clothes'],
    ['head',       'Head'],
    ['front-hair', 'Front hair'],
    ['face',       'Face (eyes / mouth)'],
    ['accessory',  'Accessory'],
    ['prop',       'Prop / item']
  ];

  const ANIMS = ['none', 'sway', 'bob', 'wiggle', 'float', 'pulse',
                 'breathe', 'jitter', 'pendulum', 'wave', 'spin', 'nod'];

  // States every avatar has (custom states are appended)
  const RESERVED_STATES = ['idle', 'talking', 'blink'];

  function makeId() {
    return 'p' + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-3);
  }

  function createPart(partial) {
    return Object.assign({
      id:       makeId(),
      name:     'Part',
      slot:     'front-hair',
      src:      '',                     // default image (data URL)
      variants: {},                     // { stateId: dataURL } per-state variants
      x:        0,                      // offset px
      y:        0,
      scale:    1,
      flip:     false,
      visible:  true,
      showIn:   [],                     // [] = all states
      anim:     { preset: 'none', speed: 3, amp: 4 }
    }, partial || {});
  }

  // ── Renderer ──────────────────────────────────────────────────────────────
  class Renderer {
    constructor(container) {
      this.container = container;
      this.parts = [];
      this.els = {};   // partId → { root, inner, anim, img }
      this.bouncing = false;
      this.effectiveState = 'idle';
      this.blinking = false;
    }

    /** (Re)build DOM nodes from the parts config array. */
    sync(parts) {
      this.parts = Array.isArray(parts) ? parts : [];

      // Order: by slot base, then array order for ties
      const ordered = this.parts.map((p, i) => ({ p, i }));
      ordered.sort((a, b) => (SLOTS[a.p.slot] || 50) - (SLOTS[b.p.slot] || 50) || a.i - b.i);

      // Remove nodes for parts that no longer exist
      const keep = new Set(this.parts.map(p => p.id));
      Object.keys(this.els).forEach(id => {
        if (!keep.has(id)) {
          const el = this.els[id];
          el.root.remove();
          delete this.els[id];
        }
      });

      ordered.forEach(({ p }, idx) => {
        let e = this.els[p.id];
        if (!e) {
          const root = document.createElement('div');
          root.className = 'part';
          root.dataset.id = p.id;
          const inner = document.createElement('div');
          inner.className = 'part-inner';
          const anim = document.createElement('div');
          anim.className = 'part-anim';
          const img = document.createElement('img');
          img.alt = '';
          img.draggable = false;
          anim.appendChild(img);
          inner.appendChild(anim);
          root.appendChild(inner);
          this.container.appendChild(root);
          e = this.els[p.id] = { root, inner, anim, img };
        }

        // z-index (slot base + position within slot)
        e.root.style.zIndex = String((SLOTS[p.slot] || 50) * 10 + idx);

        // static placement
        const sx = p.scale != null ? p.scale : 1;
        e.inner.style.transform =
          `translate(${p.x || 0}px, ${p.y || 0}px) scale(${p.flip ? -sx : sx}, ${sx})`;
        e.inner.style.transformOrigin = '50% 50%';

        // animation
        const a = p.anim || {};
        e.anim.dataset.anim = ANIMS.includes(a.preset) ? a.preset : 'none';
        e.anim.style.setProperty('--amp', String(a.amp != null ? a.amp : 4));
        e.anim.style.setProperty('--speed', (a.speed != null ? a.speed : 3) + 's');
      });

      this.updateState(this.effectiveState, this.blinking);
    }

    /**
     * Resolve source + visibility for the current state.
     * - blink overlay wins when the part has a blink variant
     * - custom-state variants override the default image
     * - showIn (when non-empty) gates visibility
     */
    updateState(state, blinking) {
      this.effectiveState = state;
      this.blinking = !!blinking;

      this.parts.forEach(p => {
        const e = this.els[p.id];
        if (!e) return;

        const showIn = Array.isArray(p.showIn) ? p.showIn : [];
        let visible = p.visible !== false;
        if (visible && showIn.length) {
          visible = showIn.includes(state) || (blinking && showIn.includes('blink'));
        }

        let src = p.src || '';
        if (blinking && p.variants && p.variants.blink) src = p.variants.blink;
        else if (p.variants && p.variants[state]) src = p.variants[state];

        if (!src) visible = false;

        e.img.src = src || '';
        e.root.classList.toggle('is-hidden', !visible);
      });
    }

    setBounce(on) {
      if (on === this.bouncing) return;
      this.bouncing = on;
      this.container.classList.toggle('bouncing', on);
    }
  }

  // ════════════════════════════════════════════════════════════════════════
  //  Editors (index.html only)
  // ════════════════════════════════════════════════════════════════════════

  function initEditors(cfg, onChange) {
    const partsList = document.getElementById('parts-list');
    const statesList = document.getElementById('states-list');
    if (!partsList && !statesList) return;

    function allStates() {
      return RESERVED_STATES.concat((cfg.states || []).map(s => s.id));
    }

    // ── Parts editor ────────────────────────────────────────────────────────
    function renderParts() {
      if (!partsList) return;
      partsList.innerHTML = '';

      if (!cfg.parts || !cfg.parts.length) {
        partsList.innerHTML =
          '<div class="empty-hint">No parts yet. Add a part, then upload a PNG ' +
          '(hair, clothes, face, prop…). Animated GIF/APNG/WebP works too.</div>';
      }

      (cfg.parts || []).forEach(part => {
        partsList.appendChild(buildPartRow(part));
      });
    }

    function buildPartRow(part) {
      const row = document.createElement('div');
      row.className = 'part-row';

      // Header
      const head = document.createElement('div');
      head.className = 'part-head';

      const nameIn = document.createElement('input');
      nameIn.type = 'text';
      nameIn.className = 'part-name';
      nameIn.value = part.name || 'Part';
      nameIn.placeholder = 'Name';
      nameIn.addEventListener('input', () => {
        part.name = nameIn.value;
        changed();
      });

      const slotSel = document.createElement('select');
      slotSel.className = 'part-slot';
      SLOT_LIST.forEach(([val, label]) => {
        const o = document.createElement('option');
        o.value = val; o.textContent = label;
        if (val === part.slot) o.selected = true;
        slotSel.appendChild(o);
      });
      slotSel.addEventListener('change', () => {
        part.slot = slotSel.value;
        changed();
      });

      const visLbl = document.createElement('label');
      visLbl.className = 'part-vis';
      visLbl.title = 'Show this part';
      const visChk = document.createElement('input');
      visChk.type = 'checkbox';
      visChk.checked = part.visible !== false;
      visChk.addEventListener('change', () => {
        part.visible = visChk.checked;
        changed();
      });
      visLbl.appendChild(visChk);
      visLbl.appendChild(document.createTextNode('vis'));

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'clear-btn';
      del.title = 'Delete part';
      del.textContent = '✕';
      del.addEventListener('click', () => {
        cfg.parts = cfg.parts.filter(p => p.id !== part.id);
        changed();
        renderParts();
      });

      head.append(nameIn, slotSel, visLbl, del);

      // Body
      const body = document.createElement('div');
      body.className = 'part-body';

      // — image upload
      const up = document.createElement('div');
      up.className = 'upload-preview-wrap';
      const prev = document.createElement('img');
      prev.className = 'upload-preview';
      if (part.src) prev.src = part.src;
      const file = document.createElement('input');
      file.type = 'file';
      file.accept = 'image/png,image/gif,image/webp,image/apng';
      file.hidden = true;
      const upBtn = document.createElement('button');
      upBtn.type = 'button';
      upBtn.className = 'upload-btn';
      upBtn.textContent = part.src ? 'Replace image' : 'Upload image';
      const clr = document.createElement('button');
      clr.type = 'button';
      clr.className = 'clear-btn';
      clr.title = 'Clear image';
      clr.textContent = '✕';
      upBtn.addEventListener('click', () => file.click());
      file.addEventListener('change', () => {
        const f = file.files[0];
        if (!f) return;
        const r = new FileReader();
        r.onload = ev => {
          part.src = ev.target.result;
          prev.src = part.src;
          upBtn.textContent = 'Replace image';
          autoSwitchToParts();
          changed();
        };
        r.readAsDataURL(f);
        file.value = '';
      });
      clr.addEventListener('click', () => {
        part.src = '';
        prev.removeAttribute('src');
        upBtn.textContent = 'Upload image';
        changed();
      });
      up.append(prev, upBtn, file, clr);

      // — animation controls
      const animRow = document.createElement('div');
      animRow.className = 'setting-row';
      const animLbl = document.createElement('label');
      animLbl.textContent = 'Animation';
      const animSel = document.createElement('select');
      ANIMS.forEach(a => {
        const o = document.createElement('option');
        o.value = a;
        o.textContent = a;
        if (a === (part.anim && part.anim.preset)) o.selected = true;
        animSel.appendChild(o);
      });
      animSel.addEventListener('change', () => {
        part.anim = part.anim || {};
        part.anim.preset = animSel.value;
        changed();
      });
      animRow.append(animLbl, animSel);

      const speedRow = makeRange('Speed (s)', 0.3, 12, 0.1,
        part.anim ? part.anim.speed : 3, v => {
          part.anim = part.anim || {};
          part.anim.speed = v;
        });
      const ampRow = makeRange('Intensity', 0, 12, 0.5,
        part.anim ? part.anim.amp : 4, v => {
          part.anim = part.anim || {};
          part.anim.amp = v;
        });

      // — transform controls
      const xRow = makeRange('Offset X', -150, 150, 1, part.x || 0,
        v => { part.x = v; });
      const yRow = makeRange('Offset Y', -150, 150, 1, part.y || 0,
        v => { part.y = v; });
      const scaleRow = makeRange('Scale', 0.1, 3, 0.05, part.scale != null ? part.scale : 1,
        v => { part.scale = v; });

      const flipRow = document.createElement('div');
      flipRow.className = 'setting-row';
      const flipLbl = document.createElement('label');
      flipLbl.textContent = 'Flip horizontal';
      const flipChk = document.createElement('input');
      flipChk.type = 'checkbox';
      flipChk.checked = !!part.flip;
      flipChk.addEventListener('change', () => {
        part.flip = flipChk.checked;
        changed();
      });
      flipLbl.prepend(flipChk);
      flipRow.append(flipLbl);

      // — show in states
      const showWrap = document.createElement('div');
      showWrap.className = 'showin-wrap';
      const showTitle = document.createElement('div');
      showTitle.className = 'mini-title';
      showTitle.textContent = 'Visible in states (none checked = all):';
      showWrap.appendChild(showTitle);

      const chips = document.createElement('div');
      chips.className = 'chip-row';
      allStates().forEach(sid => {
        const chip = document.createElement('label');
        chip.className = 'chip';
        const chk = document.createElement('input');
        chk.type = 'checkbox';
        chk.checked = (part.showIn || []).includes(sid);
        if (chk.checked) chip.classList.add('checked');
        chk.addEventListener('change', () => {
          part.showIn = part.showIn || [];
          if (chk.checked) {
            if (!part.showIn.includes(sid)) part.showIn.push(sid);
            chip.classList.add('checked');
          } else {
            part.showIn = part.showIn.filter(s => s !== sid);
            chip.classList.remove('checked');
          }
          changed();
        });
        chip.append(chk, document.createTextNode(stateLabel(cfg, sid)));
        chips.appendChild(chip);
      });
      showWrap.appendChild(chips);

      // — per-state variant
      const varWrap = document.createElement('div');
      varWrap.className = 'variant-wrap';
      const varTitle = document.createElement('div');
      varTitle.className = 'mini-title';
      varTitle.textContent = 'Variant for state (e.g. different eyes while angry):';
      const varSel = document.createElement('select');
      allStates().forEach(sid => {
        const o = document.createElement('option');
        o.value = sid;
        o.textContent = stateLabel(cfg, sid);
        varSel.appendChild(o);
      });
      const varPrev = document.createElement('img');
      varPrev.className = 'upload-preview';
      const varFile = document.createElement('input');
      varFile.type = 'file';
      varFile.accept = 'image/png,image/gif,image/webp,image/apng';
      varFile.hidden = true;
      const varUp = document.createElement('button');
      varUp.type = 'button';
      varUp.className = 'upload-btn';
      varUp.textContent = 'Upload variant';
      const varClr = document.createElement('button');
      varClr.type = 'button';
      varClr.className = 'clear-btn';
      varClr.textContent = '✕';
      varClr.title = 'Remove variant';

      function refreshVarPrev() {
        const v = part.variants && part.variants[varSel.value];
        if (v) { varPrev.src = v; } else { varPrev.removeAttribute('src'); }
      }
      varSel.addEventListener('change', refreshVarPrev);

      varUp.addEventListener('click', () => varFile.click());
      varFile.addEventListener('change', () => {
        const f = varFile.files[0];
        if (!f) return;
        const r = new FileReader();
        r.onload = ev => {
          part.variants = part.variants || {};
          part.variants[varSel.value] = ev.target.result;
          refreshVarPrev();
          changed();
        };
        r.readAsDataURL(f);
        varFile.value = '';
      });
      varClr.addEventListener('click', () => {
        if (part.variants) delete part.variants[varSel.value];
        refreshVarPrev();
        changed();
      });

      varWrap.append(varTitle, varSel, varPrev, varUp, varFile, varClr);
      refreshVarPrev();

      body.append(up, animRow, speedRow, ampRow, xRow, yRow, scaleRow,
                  flipRow, showWrap, varWrap);

      row.append(head, body);
      return row;
    }

    // ── States editor ──────────────────────────────────────────────────────
    function renderStates() {
      if (!statesList) return;
      statesList.innerHTML = '';

      if (!cfg.states || !cfg.states.length) {
        statesList.innerHTML =
          '<div class="empty-hint">No custom states yet. Add one (e.g. “angry”) ' +
          'and bind it to a key, mouse button or controller button.</div>';
        return;
      }

      cfg.states.forEach(state => {
        const row = document.createElement('div');
        row.className = 'state-row';

        const color = document.createElement('input');
        color.type = 'color';
        color.className = 'state-color';
        color.value = state.color || '#7c5cfc';
        color.addEventListener('input', () => {
          state.color = color.value;
          changed();
        });

        const name = document.createElement('input');
        name.type = 'text';
        name.className = 'part-name';
        name.value = state.name || state.id;
        name.addEventListener('input', () => {
          state.name = name.value;
          changed();
          // Refresh only the bindings dropdowns — re-rendering this list would
          // steal focus from the name field mid-typing.
          window.PNGInputs && window.PNGInputs.refreshStateOptions && window.PNGInputs.refreshStateOptions();
        });

        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'clear-btn';
        del.title = 'Delete state';
        del.textContent = '✕';
        del.addEventListener('click', () => {
          cfg.states = cfg.states.filter(s => s.id !== state.id);
          // Drop bindings that pointed at it
          cfg.bindings = (cfg.bindings || []).filter(b => b.state !== state.id);
          changed();
          renderStates();
          window.PNGInputs && window.PNGInputs.refreshStateOptions && window.PNGInputs.refreshStateOptions();
        });

        row.append(color, name, del);
        statesList.appendChild(row);
      });
    }

    // ── Buttons ─────────────────────────────────────────────────────────────
    const btnAddPart = document.getElementById('btn-add-part');
    if (btnAddPart) {
      btnAddPart.addEventListener('click', () => {
        cfg.parts = cfg.parts || [];
        const part = createPart({
          name: 'Part ' + (cfg.parts.length + 1),
          slot: cfg.parts.length === 0 ? 'front-hair'
              : cfg.parts.some(p => p.slot === 'prop') ? 'accessory' : 'front-hair'
        });
        cfg.parts.push(part);
        changed();
        renderParts();
      });
    }

    const btnAddState = document.getElementById('btn-add-state');
    if (btnAddState) {
      btnAddState.addEventListener('click', () => {
        cfg.states = cfg.states || [];
        const palette = ['#e05252', '#f0a844', '#4ecb7f', '#4ea8f0', '#b06cf0', '#f04cb0'];
        const n = cfg.states.length;
        const id = 'st' + Date.now().toString(36);
        cfg.states.push({
          id,
          name: 'State ' + (n + 1),
          color: palette[n % palette.length]
        });
        changed();
        renderStates();
        window.PNGInputs && window.PNGInputs.refreshStateOptions && window.PNGInputs.refreshStateOptions();
      });
    }

    // ── Helpers ─────────────────────────────────────────────────────────────
    function makeRange(label, min, max, step, value, onInput) {
      const row = document.createElement('div');
      row.className = 'setting-row';
      const lbl = document.createElement('label');
      const out = document.createElement('span');
      out.textContent = value;
      lbl.append(document.createTextNode(label + ' '), out);
      const inp = document.createElement('input');
      inp.type = 'range';
      inp.min = min; inp.max = max; inp.step = step; inp.value = value;
      inp.addEventListener('input', () => {
        out.textContent = inp.value;
        onInput(Number(inp.value));
        changed();
      });
      row.append(lbl, inp);
      return row;
    }

    function changed() {
      autoSwitchToParts();
      onChange && onChange();
    }

    function autoSwitchToParts() {
      // First image added while in classic mode → switch to parts mode
      if (cfg.renderMode === 'classic' && (cfg.parts || []).some(p => p.src || (p.variants && Object.keys(p.variants).length))) {
        const sel = document.getElementById('render-mode');
        cfg.renderMode = 'parts';
        if (sel) sel.value = 'parts';
        document.dispatchEvent(new CustomEvent('pngavatar:mode'));
      }
    }

    // Public refresh (called when config loads)
    const api = {
      renderParts,
      renderStates,
      renderAll() { renderParts(); renderStates(); }
    };
    window.PNGPartsEditors = api;

    api.renderAll();
    return api;
  }

  function stateLabel(cfg, sid) {
    if (sid === 'idle') return 'Idle';
    if (sid === 'talking') return 'Talking';
    if (sid === 'blink') return 'Blink';
    const s = (cfg.states || []).find(s => s.id === sid);
    return s ? s.name : sid;
  }

  window.PNGParts = { SLOTS, SLOT_LIST, ANIMS, RESERVED_STATES, createPart, Renderer, initEditors, stateLabel, makeId };
})();
