# Phone Laser Pointer

A tiny static WebRTC toy: open the host page on a computer, scan the QR code with
your phone, calibrate the phone against five markers on the browser page, then use
the phone as a laser pointer on that page.

All paths are relative. Third-party libraries are vendored in `vendor/`, so the
site needs no build step and no backend other than PeerJS's public signaling
server.

## Files

- `index.html` — host page: QR code, calibration markers, and laser spot.
- `phone.html` — page to open on the phone.
- `host.js`, `phone.js` — connection, orientation, and calibration logic.
- `host.css`, `phone.css` — styling.
- `vendor/` — three.js, PeerJS, qrcode.js, NoSleep.js.
- `host-overlay.html` — transparent host page used by the desktop launcher.
- `laser_overlay.py` — Python launcher for the desktop overlay (macOS and Windows).
- `overlay_native.py` — per-OS window flags (transparent, on top, click-through).
- `mouse_backend.py` — OS mouse control for clicker mode.
- `overlay-test.html` — transparency/click-through test page (`--test-pattern`).
- `desktop-config.example.json` — example desktop configuration.
- `tests/` — headless tests (`sh tests/run_all.sh`).
- `docs/plan.md` — design notes for pause/resume, Windows and clicker mode.

## Use

1. Serve this directory over HTTPS (or `localhost`) — both WebRTC and the Device
   Orientation API require a secure context on a phone.
2. Open `index.html` on the computer.
3. Scan the QR code with the phone and tap **Connect**.
4. Calibration starts automatically. The host highlights a marker at each of the
   four page corners, then the centre. Point the phone at the highlighted marker
   and tap **Mark point**. A small teal dot marks each accepted point.
5. After five marks the host fits the mapping and shows the fit error. The phone
   switches to **Hold for laser** and **Recalibrate**.
6. Hold the big button to show the laser spot; release to hide it. Use
   **Recalibrate** any time the phone setup changes. Tap **Change laser color**
   at any time to open a hue wheel; drag around it to pick a color. The phone
   background and the host spot/glow update together as you choose.
7. To put the phone down without losing calibration, tap **Pause** (or just
   put it down: **Auto-pause** notices a put-down). The laser hides and only
   the centre target shows. Pick the phone up, point at the centre target and
   tap **Resume**; one tap corrects the drift a put-down causes.
8. With the desktop launcher, **Switch to clicker** turns the phone into a
   mouse: see [Clicker mode](#clicker-mode).

## Put-down pause

Putting a phone down jolts its orientation sensors and lets its heading drift,
so afterwards every direction is off by roughly the same rotation. The
calibration itself is still good, so instead of recalibrating:

- **Pause** stops the laser (and the clicker) and shows only the centre
  target. The overlay panel stays hidden, so nothing pops up during a talk.
- **Auto-pause** (on by default, toggle on the phone; remembered) pauses when
  the phone goes still right after an impact, or lies flat and very still for
  1.5 s. A hand is never that still, so pointing does not trigger it. A gentle
  put-down on its side, with no jolt, is not detected: use the button. It
  needs motion-sensor access; without it the button still works.
- **Resume**: point at the centre target and tap. The host computes the
  rotation that brings the current direction back to the one recorded when the
  centre was calibrated (a turn about the vertical, then a tilt, so no
  sideways roll is introduced) and applies it before the calibrated mapping.
  **Recalibrate** clears it.

There is no reset button. Absolute orientation matching isn't used — the
calibration itself defines the mapping from phone orientation to page position.

## Browser screen target

- There is no WebGL scene and no movable 3D screen. The browser viewport itself
  is the projection surface.
- three.js is still loaded, but only for the quaternion/matrix orientation math.
- The four corner markers are inset by 7% of the viewport width/height so their
  rings stay fully visible. The fifth marker is at the centre.
- Calibration targets and mapped laser positions are stored as normalized
  coordinates: `(0,0)` is top-left and `(1,1)` is bottom-right. DOM elements are
  positioned with percentage-based CSS, so the calibration remains valid when
  the window is resized.
- Each connected phone gets its own spot, colored with that phone's randomly
  generated color. The spot is a pure DOM overlay with `pointer-events: none`.
- No pre-calibration aiming spot is shown. The raw orientation beam from the
  earlier 3D version is gone.

## Calibration details

- Five points are used: four inset corners plus the centre. Four would exactly
  determine a homography; the fifth gives a least-squares fit and an error
  estimate.
- The homography has 8 unknowns and is solved from the 10 linear equations
  produced by the five correspondences. The input direction projection is
  normalized for stability.
- No smoothing, averaging, or stability gating is applied. Each mark uses the
  single clone quaternion already computed for the most recent orientation
  packet. Data-channel ordering guarantees that this is the orientation the user
  saw when pressing the button.
- The fit error is reported as a percentage of the viewport.
- The hold-to-laser button sends `laser_on` heartbeats while held. The host
  stops the laser if heartbeats stop arriving, which covers tab sleep, app
  switching, and connection loss.

## Reference fidelity

The original orientation math and connection protocol are untouched:

- `euler2quaternion(alpha, beta, gamma)` maps `beta → x`, `gamma → y`,
  `alpha → z` and builds the quaternion exactly as in the host reference.
- Calibration uses `CALIBRATION_TIME_MS = 200` and per-connection
  `initial_matrices`. The first sample with `dt_ms > 200` becomes the baseline;
  later samples are premultiplied by the inverse baseline and applied with
  `setRotationFromMatrix` to a lightweight `THREE.Object3D` container.
- The phone sends `dt_ms = t2 - t1` with a **fixed** `t1`, exactly as in the
  reference client.
- `new Peer()` / `peer.connect(id)`, the Connect button, and NoSleep behavior
  follow the reference client. The starting color uses a random hue; a mobile
  button opens a hue wheel to change it live.
- The reference `reset_mirror` message is still handled by the host for
  compatibility, but the phone UI no longer exposes a reset button.

The original game logic (mirrors, laser reflections, levels) is not used. The
calibration maps orientation directly to page coordinates rather than to a 3D
surface.

## Desktop overlay (macOS and Windows)

`laser_overlay.py` runs the same host logic in a transparent, frameless,
always-on-top, click-through WebView window, so the laser spot can appear over
other apps. It also enables [clicker mode](#clicker-mode).

1. Install the desktop dependency:

   ```sh
   python3 -m pip install -r requirements-desktop.txt
   ```

   On Windows use `py -m pip install -r requirements-desktop.txt` (and `py`
   instead of `python3` below). Windows also needs the Microsoft Edge WebView2
   Runtime, which Windows 11 already includes; the launcher warns if it is
   missing.

2. Tell the launcher where your HTTPS phone client is hosted. Any of these work:

   ```sh
   python3 laser_overlay.py --phone-url https://your-project.firebaseapp.com/laser3/phone.html
   ```

   ```sh
   PHONE_URL=https://your-project.firebaseapp.com/laser3/phone.html python3 laser_overlay.py
   ```

   Or copy `desktop-config.example.json` to `desktop-config.json` and edit it:

   ```json
   {
     "phone_url": "https://your-project.firebaseapp.com/laser3/phone.html",
     "display": 0,
     "screensaver_level": false,
     "win_transparency": "dwm"
   }
   ```

3. The QR shown in the overlay points at that HTTPS phone URL with the current
   PeerJS id in the hash. Before a phone connects it is displayed as a large
   centered card. The phone client can be the same `phone.html` used by the web
   version; no protocol changes are needed.

4. Calibration and laser use are identical to the browser version. After
   calibration the status panel, target markers, and captured-point ghosts are
   hidden so only the laser spot remains. Recalibrating from the phone brings the
   panel and markers back.

Useful options:

- `--display N` chooses which monitor the overlay covers (`0` is the main display).
- `--screensaver-level` (macOS) raises the window level further if the overlay
  is hidden by a particular fullscreen app.
- `--win-transparency dwm|colorkey|none` (Windows) picks how the window is made
  see-through. `dwm` (default) gives a soft glow; if the overlay shows a solid
  black or grey background instead of your desktop, try `colorkey` (the glow
  then gets a dark edge).
- `--test-pattern` shows a test page instead of the laser host: no phone
  needed. Use it to check that the overlay is see-through, sits in the corners
  of the chosen display, lets clicks through, and stays out of the taskbar.
- `--no-clicker` disables clicker mode.

The launcher serves this directory on `127.0.0.1` only. The phone still needs
internet access for PeerJS signaling, and the phone page must be HTTPS.

## Clicker mode

With the desktop launcher, the phone can drive the real mouse cursor instead of
the laser spot. Pointing works exactly like the laser (same calibration, same
pause/resume); only the output changes.

- On the phone, tap **Switch to clicker** (it appears only when the host can
  move the mouse, i.e. in the desktop launcher, not in a browser tab).
- Hold **Move** to steer the cursor. Holding **Left** or **Right** also steers,
  so press-and-move drags. Because pointing is absolute, letting go of Move and
  pressing Left keeps the cursor where it was.
- Drag on the **⇕** strip to scroll (drag up scrolls the content down, like a
  touchscreen).
- The cursor is lightly smoothed (mouse mode only, so small targets can be
  hit) and holds still for 150 ms around each press and release, because
  tapping tilts the phone. Add `?mouse_smoothing=0` to the host URL to turn
  smoothing off.
- Buttons are released automatically when the phone pauses, loses focus,
  disconnects or stops sending its heartbeat.
- One phone at a time can use clicker mode.

Permissions:

- **macOS**: mouse control needs Accessibility permission for the app that runs
  the launcher (Terminal, iTerm, VS Code…): System Settings › Privacy &
  Security › Accessibility. macOS asks the first time you switch to clicker;
  until it is granted the phone shows how to fix it and stays in laser mode.
- **Windows**: no permission is needed, but Windows does not let a normal
  program click into apps running as administrator.

## Tests

```sh
sh tests/run_all.sh
```

Runs headless tests with Node and Python, no packages needed: a host test that
drives `host.js` through scripted sessions (`node tests/host_harness.js --check`),
the put-down detector, the phone UI flow, and the Python launcher, window flags
and mouse backend. The Windows window and mouse code is tested against a
recording fake of the Win32 API; it still needs a run on real Windows.
