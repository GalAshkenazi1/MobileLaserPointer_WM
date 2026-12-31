# DEVLOG — laser3

Context for future agents. Read this before changing anything.

## What this is

A phone-as-laser-pointer toy. The phone streams device orientation to a host; the
host maps that orientation onto a browser page and draws a glowing spot. The host
can run in a browser tab or as a transparent always-on-top overlay (macOS and
Windows) so the spot appears over other apps (e.g. presentations). In the overlay,
clicker mode drives the OS mouse cursor instead of the spot.

It is a **static app**: relative paths, user self-hosts, no build step. All
third-party code is vendored in `vendor/` (three.js, PeerJS, qrcode.js, NoSleep.js).

## Files

| File | Role |
| --- | --- |
| `host.js`, `host.css` | All orientation math, calibration, homography, DOM markers/spot, PeerJS receive side |
| `index.html` | Normal browser host page |
| `host-overlay.html` | Overlay host page (`body.overlay`): transparent, compact panel, big QR |
| `host-exit.js` | Overlay only: the QR screen's Exit button and its hit rect |
| `phone.html`, `phone.js`, `phone.css` | Phone controller: the one-handed "remote" UI (orientation, calibration, pause, clicker, color) |
| `laser_overlay.py` | Desktop launcher: local HTTP server + pywebview window + js_api |
| `overlay_native.py` | Per-OS window flags (AppKit / Win32), monitor and window rects |
| `mouse_backend.py` | Clicker mode: `MouseApi` js_api, Quartz / SendInput backends, watchdog |
| `overlay-test.html` | `--test-pattern` page for checking transparency and click-through |
| `desktop-config.example.json`, `requirements-desktop.txt` | Desktop config/dependency |
| `tests/` | Headless tests, `sh tests/run_all.sh` (see Verification) |
| `docs/plan.md` | Plan and design notes for pause, Windows and clicker |
| `docs/*.md` | Handoff notes, specs/plans, the manual test checklist |
| `CLAUDE.md` | Start here: rules, decisions, untested areas, branch convention |
| `scripts/release.sh`, `.release-exclude` | Release `develop` to `main` without the dev-only files |
| `README.md` | User-facing instructions (same text on both branches) |

## Architecture / data flow

- Phone connects to host over **PeerJS public signaling** with `new Peer()`.
  Host QR encodes `<PHONE_URL>#hid=<peerId>`.
- Phone URL is configurable: `?phone=…` on host, `window.PHONE_URL`, `--phone-url`,
  `PHONE_URL` env var, or `phone_url` in `desktop-config.json` (untracked; copy the
  example). The browser host defaults to relative `phone.html`; the launcher
  defaults to `DEFAULT_PHONE_URL`, the shared GitHub Pages copy
  (`https://galashkenazi1.github.io/MobileLaserPointer_WM/phone.html`), which
  redeploys on every push to `main`, that is on every release (see CLAUDE.md). Must be **HTTPS** (iOS
  `DeviceOrientationEvent.requestPermission()`). The shared page always tracks
  `main`, so older local clones rely on the additive protocol rules below.
- **All logic lives in the WebView host.** Python only serves files and manages the
  window. Three.js is used purely for quaternion/vector math — **no WebGL rendering**.
- Messages (JSON strings):
  - phone → host: `{color}`, orientation `{alpha,beta,gamma,dt_ms}`,
    `{type:'calibration_mark'}`, `{type:'recalibrate'}`, `{type:'set_color',color}`,
    `{type:'laser_on',follow?}` (200 ms heartbeat = "pointer active", laser or
    cursor; clicker sends `follow:false` while a press is still tap-length:
    buttons stay held, the cursor stays still. No field = follow, so old
    phones behave as before),
    `{type:'laser_off'}`, `{type:'reset_mirror'}` (compat only, no UI),
    `{type:'pause'}`, `{type:'resume_mark',id}`, `{type:'mode',mode:'laser'|'mouse'}`,
    `{type:'btn',button:'left'|'right',down}`, `{type:'scroll',lines}`,
    `{type:'bye'}` (power button: the host drops the phone at once).
  - host → phone: `{type:'host_info',features:{pause,mouse}}` (on connect, and
    again when the pywebview api appears), `{type:'calibration_point',index}`,
    `{type:'calibration_done',rms}`, `{type:'paused'}`, `{type:'resumed'}`,
    `{type:'mode',mode,message}` (the mode actually in effect + refusal reason),
    `{type:'host_alive'}` (every `HOST_ALIVE_MS` 1 s, to every open connection),
    `{type:'bye'}` (on pagehide/beforeunload).
- **Leaving.** The phone shows "Screen closed" on a host `bye`, or when a host
  that has sent `host_alive` stays silent for `HOST_SILENCE_MS` (5 s): a Ctrl+C'd
  launcher runs no page code, so silence is the only signal. Old hosts never send
  `host_alive`, so there is no false alarm; a PeerJS `close` still shows
  "Disconnected". Power off sends `bye`, closes the connection and destroys the
  Peer; Turn on / Retry makes a fresh Peer to the same `hid` (works while that
  host is still running) and goes through Connect and calibration again.
- **Version skew is handled additively.** The phone only shows controls named in
  `host_info.features`, so a new phone on an old host never sends pause/mode
  messages. The host ignores any `type` it does not know (it used to treat
  unknown messages as orientation packets). Old phones ignore unknown host
  messages already.
- `pause`, `resume_mark` and `mode` are resent by the phone every 400 ms until
  acked (`paused` / `resumed` / `mode`), like the recalibrate safety net.

## Orientation math — DO NOT CHANGE

Kept reference-faithful intentionally (from the original lasers-in-space toy):

- `euler2quaternion(alpha,beta,gamma)` with `beta→x`, `gamma→y`, `alpha→z`.
- `CALIBRATION_TIME_MS = 200`.
- Per-connection `initial_matrices`: first packet with `dt_ms > 200` establishes the
  baseline; later packets do `rotMatrix.premultiply(initial.clone().invert())` and
  `group.setRotationFromMatrix(rotMatrix)`.
- Phone holds `t1` fixed; `dt_ms = t2 - t1`.
- Laser direction = local `+Y` (`upLocal`) rotated by the clone quaternion.

`../laser2` has a stale-recenter baseline problem; it was studied but left untouched.

## Calibration

- Five targets: four inset corners + centre. `CALIBRATION_INSET = 0.07`,
  normalized `(u,v)` with `(0,0)` top-left — survives resizes.
- `fitCalibration()` fits an 8-unknown homography from projected direction `(s,t)`
  to page `(u,v)`: mean/std normalize, solve with normal equations + Gaussian
  elimination, reject degenerate pointing (`d·k <= 0.01`), report `rms`.
- `mapDirectionToPage()` applies the fit each frame; out-of-range spots are hidden.

**Deliberately absent:** smoothing, averaging, stability gating, reset button,
pre-calibration aiming spot. The user likes the current jitter behaviour — do not
"fix" it.

## UI behaviour

- Phone UI is a "remote" (designed 2026-12-31 from three mockups; the user picked
  the remote-dial idea). A dark rounded body hugs the thumb side; `body.left-handed`
  mirrors it (stored in `localStorage.hand`). Top pills, rarely used: hand switch +
  Recalibrate, then Color + Auto-pause.
- One centre button per state, driven by body classes `state-connecting|connect|
  waiting|calibrating|ready|paused`: Connect → Mark (calibration map shows the 5
  targets) → Hold (laser, or move in clicker) → Resume. The pause slot reads
  Recalibrate while paused. `render()` sets all labels; `setStatus()` overrides the
  hint for messages.
- Clicker: centre hold = move; **double-tap = left click** (short tap ≤ `TAP_MAX_MS`
  250, second press within `DOUBLE_TAP_MS` 300 holds `left`, so double-tap-and-hold
  drags; a third tap starts fresh). L/R keys on the ring hold left/right. The ring is
  the scroll wheel: `RING_DEG_PER_LINE` 15°, clockwise = positive lines (down).
- Color: Color pill opens a box of 12 hues (30° apart, saturation 90%, lightness 55%);
  the phone starts on a random one. `--laser` / `--laser-glow` CSS variables tint the
  pill dot, LED, calibration target and pressed button. The page no longer paints its
  background with the laser color.
- Font: Atkinson Hyperlegible, vendored in `vendor/fonts/` (OFL, see `OFL.txt`).
- Short screens (`max-height: 700px`, iPhone SE) get tighter spacing; narrow ones
  (`max-width: 370px`) smaller pills so row 1 clears the power button.
- **Motion access** (`motion` display state, `body.motion-blocked`): shown over
  any connected state when iOS permission is denied/fails, or when no reading
  with a numeric `beta` arrives within `MOTION_CHECK_MS` (2.5 s) of starting
  the stream (Android with motion sensors blocked fires nothing and asks
  nothing). `displayState()` returns `motion` while `uiState` keeps following
  the host, so calibration messages can't overwrite the warning, and Mark,
  hold and clicker are off. The centre button is **Allow**
  (`requestPermission` again, iPhone only) or **Reload**. The first real
  reading clears it and the remote returns to the host's state. Before this, the
  denial text was overwritten by the calibration hint and calibration
  looped (2026-12-31, githack origin on iPhone).
- Info button (ⓘ, under the power button, follows the hand switch): opens the
  help sheet with iPhone / Android steps (`body[data-help]`, chosen from the
  user agent). It's always visible and turns dark while motion is off.
- Power button: small red, top corner opposite the hand side of the pills; two taps
  (`POWER_CONFIRM_MS` 3 s) so a stray touch can't end a talk.
- Remote sections all have fixed heights (hint = 4 lines, `.long` = smaller type
  past 84 chars), so changing text never moves the remote.
- Hand switch animates with FLIP (measure, switch class, `el.animate` from the old
  offset; 460 ms), skipped under reduced motion.
- Screen side (`host.css`) uses the same language: Atkinson Hyperlegible, light
  cards, calibration targets as dark discs whose dot is the calibrating (or
  paused) phone's color via the `--target` variable, marked points as white dots.
- Before a phone connects: large centered QR card (`awaiting-connection`,
  `min(58vmin, 520px)`). After connect: compact panel.
- After calibration: panel, markers and ghosts fade/hide; only the laser spot remains.
  Recalibrating brings them back.
- Spot colour is applied by setting `background` and `boxShadow` **directly in JS**.
  WebKit does not reliably re-evaluate CSS variables inside gradients — do not revert
  to `--spot-color`.

## Recalibration robustness (recent fix)

Symptoms that were fixed: phone showed "Mark point 1/5" but host targets stayed
hidden and Mark taps did nothing. Causes/handling:

- Overlay CSS hides targets with `!important` while `body.calibrated` is set.
  `startCalibration()` now removes that class explicitly and calls
  `updateCalibrationVisuals()` synchronously.
- If the `recalibrate` message was lost, the host stayed `ready` and ignored Marks.
  `recalibrate` is now first in the host dispatch; `handleMark()` self-heals by
  starting calibration on an orphan Mark; the phone resends `recalibrate` every
  600 ms until the host replies with `calibration_point`.

## Put-down pause / resume

- Why: after a put-down the fused orientation's yaw drifts (no absolute
  heading) and the impact can disturb pitch. The homography is still valid; all
  directions are off by about the same rotation.
- Host state per clone: `paused`, `referenceCenterDir` (direction of calibration
  sample #5, the centre), `correction` (quaternion, identity until a resume),
  `lastResumeId`.
- `getPointingDirection()` = raw direction × `correction`, applied *after* the
  reference orientation math and *before* `mapDirectionToPage()`. The
  orientation math itself is untouched.
- `computeResumeCorrection()` = yaw about world-vertical (vertical in the
  baseline-relative frame is `initial⁻¹ · (0,0,1)`), then the minimal rotation
  (a pure pitch, since both directions then share a vertical plane). The
  minimal rotation alone would add roll and tilt the mapping around the centre.
  Pure yaw drift is corrected exactly (harness: 0.0000%); 4° pitch + 40° yaw
  within 0.61% of the page.
- `resume_mark` carries an id; a resend with an already-applied id is only
  re-acked, otherwise a late resend would re-anchor to wherever the phone points
  by then. A resume without a preceding pause is accepted (lost pause message).
- While paused the overlay keeps `body.calibrated` (panel stays hidden) and adds
  `body.paused`, which shows only the centre marker in teal.
- Phone auto-pause: `createPutDownDetector()` in `phone.js`, thresholds in
  `PUTDOWN`. Fires when still (rotation < 2.5°/s, linear accel < 0.8 m/s²) for
  500 ms within 1.5 s of an impact (> 12 m/s²), or when flat and *very* still
  (< 0.8°/s) for 1.5 s. Gravity is low-pass estimated when a device reports no
  gravity-free acceleration. 2 s grace after resume. Never fires while a hold
  button is pressed. **Thresholds are first guesses — tune on real phones**
  (`tests/putdown_detector_test.js` has the synthetic cases).
- Motion permission is requested *after* orientation is granted: on iOS they
  are one permission, so this cannot disturb the critical orientation prompt.

## Clicker mode

- Same mapping as the laser; `outputSinks.mouse` replaces the DOM spot.
  Pipeline in `host.js`: `isPointerActive` → `computePointerUv` → sink.
- Mouse mode only (laser stays raw, by request): One-Euro smoothing
  (`MOUSE_SMOOTHING`, `?mouse_smoothing=0` disables) and a 150 ms freeze after
  each press/release (`MOUSE_CLICK_FREEZE_MS`).
- The cursor follows while the phone holds Move, Left or Right (heartbeat =
  `laser_on`), but only once a press outlasts a tap (`HOLD_TO_MOVE_MS` =
  `TAP_MAX_MS`, 250 ms; `follow:false` until then, `follow:true` sent the
  moment it passes). User request: with absolute pointing, a tap used to
  snap the cursor to wherever the tilted phone aimed, so clicks missed. Now
  taps, double-taps and L/R taps click where the cursor is; holding moves or
  drags. The host keeps buttons held while `follow` is false and resets the
  filter when following starts, so the hold begins at the aim.
- One owner phone (`mouse.owner`). Buttons released on heartbeat lapse, pause,
  recalibrate, mode switch and disconnect; Python also has a 1.5 s watchdog and
  releases on window close.
- **Ordering:** pywebview may run js_api calls on separate threads, so JS keeps at
  most one `mouse_frame(u, v, events)` in flight and batches the newest position
  plus queued events in order. Never call the api from elsewhere without
  keeping this invariant (a reordered button-up would leave a button stuck).
- Python maps `(u,v)` onto the overlay window's **real** rect
  (`overlay_native.overlay_rect()`), not the display's: macOS keeps the window
  below the menu bar (Y=25, bottom 25 px off-screen), which calibration absorbs
  for the laser but would offset the cursor.
- macOS: Quartz `CGEventPost`; dragged events while a button is held; click
  state set for double-clicks (`ClickCounter`); Accessibility checked on every
  mode request, prompting once. Windows: `SendInput` absolute over the virtual
  desktop; UIPI blocks input into elevated apps (no error is reported).
- Dependencies: none new — pywebview already brings pyobjc Quartz / pythonnet.

## Desktop overlay (`laser_overlay.py`)

- First-run setup (`ensure_environment`): if pywebview is not importable and
  this is not the project venv, create `.venv`, `pip install -r
  requirements-desktop.txt`, then relaunch inside it (`subprocess.call`, works
  on Windows too) with `LASER_OVERLAY_BOOTSTRAPPED=1` to prevent loops. A
  sha256 stamp of the requirements in `.venv/.laser-overlay-requirements`
  triggers a reinstall when they change. A Python that already has pywebview
  is used as-is.
- Serves the app directory on `127.0.0.1` with a stdlib threading HTTP server.
  Uses a local `ThreadingHTTPServer` mixin class — `socketserver` has no such class
  on older Python.
- pywebview window: `frameless`, `transparent`, `on_top`, `focus=False`, `shadow=False`.
- Cocoa tweaks: opaque false, clear background, `NSStatusWindowLevel` (or
  `NSScreenSaverWindowLevel` via `--screensaver-level`), `setIgnoresMouseEvents_(True)`,
  `CanJoinAllSpaces | Stationary | IgnoresCycle`, frame to selected display,
  `orderFrontRegardless()` (does not steal focus).
- Fullscreen-app coverage is limited and accepted for now.
- **Exit button** (QR screen, `body.overlay.awaiting-connection.can-exit`):
  the overlay ignores clicks, so `host-exit.js` reports the button's rect
  (CSS px + `devicePixelRatio`, every 250 ms, only on change) through
  `api.set_hit_rect`, and `api.set_hit_rect()` once it is hidden.
  `overlay_native` polls the cursor every 50 ms and turns click-through off
  only while the cursor is inside: Windows clears `WS_EX_TRANSPARENT` (rect ×
  dpr = physical px), macOS calls `setIgnoresMouseEvents_(False)` via
  `AppHelper.callAfter` (rect = points). `exit_overlay()` destroys the window
  0.2 s *after* returning (daemon `threading.Timer`). Destroying it inside the
  call hung the launcher on macOS with a spinning cursor: pywebview returns
  each js_api result through `evaluate_js`, which waits (no timeout) on a
  run loop that had already stopped, and that non-daemon thread kept Python
  from exiting.
  Clicker methods sit in a js_api subclass because `host.js` detects clicker
  mode by `mouse_frame`. `easy_drag=False`, so the click doesn't trigger
  pywebview's frameless-window drag (it threw and could move the overlay).
  Windows `colorkey` mode gets no button: a colour-keyed window is hit-tested
  on its own surface, which is the key colour under the whole page, so it
  stays click-through regardless. Linux: no native setup, the window takes
  clicks anyway. Tested on Windows (`dwm`): only the button takes clicks, the
  card around it stays click-through, and a click ends the launcher with
  code 0. macOS: with the deferred destroy, a click ends the launcher in
  about 0.4 s (code 0), and the first click works (it doesn't just activate
  the window): tested by the user. Windows retested by the user with the
  deferred destroy: still works.
- Native code lives in `overlay_native.py`; `before_show` runs synchronously on
  the GUI thread (safe for AppKit / WinForms), other pywebview events on worker
  threads (Windows: only plain Win32 calls on the saved hwnd there).

### Windows

- pywebview's `transparent=True` on Windows only makes the WebView2 background
  transparent; the top-level form is not see-through by itself. We add:
  per-monitor-v2 DPI awareness (`prepare_process`, before pywebview's own
  `SetProcessDPIAware`), ex-styles `LAYERED|TRANSPARENT|TOOLWINDOW|NOACTIVATE`
  minus `APPWINDOW` (click-through, no taskbar/Alt-Tab), and per-pixel alpha via
  `DwmEnableBlurBehindWindow` with an empty region + black form background
  (`--win-transparency dwm`, Tauri's technique, the default). Alternative
  `colorkey` keys out an RGB(1,0,1) form background; `none` = pywebview
  defaults (diagnostics only).
- **The Windows 11 system backdrop was the real blocker.** DWM fills every
  window under its content with a theme colour (#202020 dark, #F3F3F3 light).
  WebView2 draws through DirectComposition *above* that, so its transparent
  pixels showed solid grey in every mode. Neither the layered style nor the
  colour key was at fault. `DwmSetWindowAttribute(DWMWA_SYSTEMBACKDROP_TYPE=38,
  DWMSBT_NONE)` in `before_show` removes it. Found by screenshotting each
  variant and sampling pixels: the card was the page's rgba(8,13,22,.55) blended
  over exactly (32,32,32), and toggling `DWMWA_USE_IMMERSIVE_DARK_MODE` turned
  that grey to #F3F3F3. With the backdrop off, `dwm` and `colorkey` both work,
  and so does a bare layered window. Because WebView2 isn't part of the
  layered surface, the colour key doesn't touch the glow: no dark fringe in
  either mode.
- Focus: creating the form, and pywebview's `on_navigation_start` hack
  (`Show()` + `Activate()`), both make the overlay the foreground window, and
  the second doesn't raise WinForms `Activated`. `configure_window` records the
  foreground window at launch; `_win_give_back_focus` returns it in
  `before_show`, on `loaded` and from the keep-on-top thread (only if the
  overlay holds the focus). Not in `none` mode.
- Placement: `SetWindowPos(HWND_TOPMOST, monitor rect, NOACTIVATE)` in
  `before_show`, again after the first Show (WinForms re-centres the form), and
  every 2 s (re-asserts topmost, re-places only if moved).
- pywebview silently falls back to MSHTML if the WebView2 Runtime is missing
  (no WebRTC there); the launcher checks the registry and warns.
- **Status: tested on Windows 11 (build 26300, 125% scaling, one monitor),
  WebView2 159, pywebview 6.2.1.** `--test-pattern` passes every point: see-through
  (screenshot pixels match the bare desktop), clicks reach the window
  underneath (`WindowFromPoint`), corners in place, clean glow, no taskbar
  button, no focus taken. Also tested: the QR card over the desktop, and the
  overlay over a fullscreen PowerPoint slideshow (still on top, slideshow keeps
  focus and gets the clicks). Not yet tested: calibration and laser with a
  phone, clicker mode, a second monitor, 150% scaling, Windows 10.

Run:

```sh
python3 laser_overlay.py          # Windows: py laser_overlay.py
```

## Operational notes

- Phone files (`phone.html`, `phone.js`, `phone.css`) go live when released to
  `main` (GitHub Pages, about a minute). Before that, test them from `develop`
  with `--phone-url https://raw.githack.com/GalAshkenazi1/MobileLaserPointer_WM/<full-sha>/phone.html`; phones may cache the old page, so close
  the tab and rescan. Self-hosted deployments must be redeployed. The host can
  be cached, so **restart the overlay launcher** after `host.js`/`host.css`
  changes.
- Verification: `sh tests/run_all.sh` runs everything below (Node + stdlib
  Python only):
  - `tests/host_harness.js`: loads `host.js` with stubbed DOM/PeerJS/pywebview
    and plays scripted sessions; `--check` compares each scenario's trace with
    `tests/host_harness.<name>.expected.json` and fails on any `check()`.
    Scenarios: `basic` (connect → calibrate → laser → recalibrate → disconnect),
    `pause` (drift correction, acks, duplicates), `mouse` (clicker). After an
    intended behaviour change, inspect the diff, then
    `node tests/host_harness.js <name> --update`.
  - `tests/putdown_detector_test.js`, `tests/phone_flow_test.js`: phone logic.
  - `tests/exit_button_test.js`: `host-exit.js` with a stubbed DOM/pywebview.
  - `tests/test_overlay_native.py`, `tests/test_mouse_backend.py`: launcher,
    window flags (Win32 via a recording fake), mouse API ordering/watchdog.
  - Also used: DOM-id cross-checks between JS and HTML; a real pywebview bridge
    run on macOS (nested event lists arrive intact; calls return thenables).
- No credentials are stored here. `desktop-config.json` is gitignored (it used
  to be tracked with a private Firebase URL).
