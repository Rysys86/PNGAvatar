# PNGAvatar

A PNGtuber avatar app that runs on **Linux, Windows, and in a web browser**, built
for **OBS**.

## Features

- **Layered character parts & props** — back hair, body, clothes, head, front
  hair, face, accessory and prop slots, each with its own PNG/GIF/APNG/WebP
  image, position/scale/flip, visibility per state, and one of 12 built-in
  animations (sway, bob, wiggle, float, pulse, breathe, jitter, pendulum, wave,
  spin, nod…). Animated GIFs/APNGs play natively. Parts bounce harder while
  you talk.
- **Classic mode** — the original 3-image (idle / talking / blink) system is
  still there; switch per avatar under *Avatar → Rendering mode*. Includes
  optional **breathing animation** (adjustable speed & intensity) and
  flicker-free instant image switching.
- **Bounce animations** — choose from 5 bounce styles (`hop`, `squash`,
  `jump`, `bob`, `wiggle`) with configurable height, speed, and optional
  **react to mic volume**.
- **Microphone & voice isolation** — input device selector, on/off toggle,
  sensitivity-aligned level bar, **Auto-Calibrate** noise floor button, WebRTC
  noise suppression + voice bandpass filter (100 Hz – 4.5 kHz), input gain,
  smoothing, and hysteresis (prevents mouth flicker). No animation runs below
  the sensitivity threshold.
- **Multi-config manager & custom folders** — create, name, switch, delete,
  import, and export configs as JSON; auto-loads the latest config on
  startup. In the desktop app, choose custom folder locations for **configs**
  and **uploaded images** directly in Settings.
- **Custom states** — create named states (`angry`, `happy`, `shrug`…) with
  their own color and per-state part variants (e.g. a different face while
  angry).
- **Input bindings** — bind **keyboard keys, mouse buttons, double-click,
  mouse wheel and controller buttons/axes** to states, with `while held` /
  `toggle` / `pulse (ms)` modes. A *Listen* button captures the next input, and
  a live monitor shows what the app is receiving. In the desktop app,
  optional **global hotkeys** work while another window is focused
  (Electron, requires Ctrl/Alt/Shift in the accelerator).
- **Screen-reactive filter** — samples your screen a few times per second and
  blends its average color onto the avatar: dark scenes dim it, blue scenes
  tint it blue. Implemented with an SVG filter clipped to the avatar's alpha,
  so the background stays fully transparent (OBS chroma-free friendly).
- **OBS integration** — a local relay (HTTP + WebSocket on
  `127.0.0.1:8787`) pushes live states, parts and the filter color into the
  OBS Browser Source. Without the relay, the source still works standalone
  with its own microphone.

## Run it

### Desktop app (Linux / Windows / macOS)

```bash
npm install
npm start
```

Build installers:

```bash
npm run build-linux   # AppImage
npm run build-win     # NSIS installer
```

### Web browser only

```bash
npm run serve          # or any static file server
# open http://localhost:3000
```

Everything works in the browser except the local relay (so OBS sync needs the
desktop app — see limitations below).

## OBS setup

1. In OBS: **Sources → + → Browser**
2. **URL:** `http://127.0.0.1:8787/obs-source.html` *(desktop app running)*
   or **Local File** → `obs-source.html`
3. Size: `800 × 800`, leave *“Shutdown source when not visible”* unchecked.
4. OBS → **Settings → Privacy/Security** → allow microphone access so the
   source can talk on its own when the app isn't running.
5. Keep the PNGAvatar app running: it relays states, part images and the
   screen-filter color to the source. If the app closes, the source reverts to
   standalone mic mode after ~6 s.

Tips:

- Append `?debug=1` to the source URL to see whether it's *relayed* or
  *standalone mic*.
- `?mode=parts`, `?sensitivity=25`, `?bounce=1` override standalone defaults.
- Input bindings and the screen filter are captured **in the app window** and
  relayed — you never have to send input to OBS itself.

## Architecture

| File | Purpose |
|---|---|
| `index.html` / `style.css` | App UI (tabs: Avatar / Parts / States / Inputs / Filter) |
| `app.js` | State machine: mic base state → input override → blink overlay |
| `parts.js` | Shared layer renderer + parts/states editors |
| `inputs.js` | Keyboard / mouse / gamepad bindings + capture UI |
| `screen-filter.js` | Screen sampling → tint/brightness output |
| `relay.js` | WebSocket + BroadcastChannel message relay (shared with OBS page) |
| `config.js` | Config schema v2, multi-config persistence, IndexedDB & JSON import/export |
| `avatar.css` | Shared layer stack + animation presets (both pages) |
| `obs-source.html` | Thin OBS renderer: receives relayed state, renders avatar |
| `main.js` | Electron + local HTTP/WebSocket relay + folder storage & screen IPC |
| `preload.js` | Context-isolated bridge (screen color, global hotkeys, folder storage) |

State precedence: **input override → talking (mic) → idle**, with blinking as
an independent overlay.

## License

MIT — see [LICENSE](LICENSE).

## Limitations

- Full OBS sync (states, props, screen filter) requires the **desktop app** —
  OBS's browser is a separate process and cannot share BroadcastChannel with
  a hosted website. In browser-only mode, open `obs-source.html` as a second
  tab of the *same browser* to sync via BroadcastChannel.
- Mouse bindings fire only while the app window is focused (no global mouse
  hooks). Keyboard bindings can be global in Electron via *Global hotkeys*.
- Controllers need one button press before the browser exposes them.
- Global hotkeys must include Ctrl/Alt/Shift so they never swallow normal
  typing in other applications.
