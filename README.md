# Phone Laser Pointer

Use your phone as a laser pointer, or as a mouse, on your computer screen.
There's no app to install: scan a QR code, point at five targets, and you're
ready. The laser shows over slides, videos or any other app.

Created by [Daniel Anderson](https://github.com/AndersonDaniel)
([original project](https://github.com/AndersonDaniel/MobileLaserPointer)),
and developed further in this fork by
[Gal Ashkenazi](https://github.com/GalAshkenazi1). See [Credits](#credits).

<p align="center">
  <img src="docs/images/remote-modes.png" width="820"
       alt="The phone remote in four states: laser, clicker with L and R keys and a scroll ring, calibration with a map of the five targets, and paused with a Resume button. Each has the red power button and the info button at the top right.">
</p>
<p align="center"><sub>The phone remote: laser, clicker, calibration, paused.</sub></p>

**[How to use](#how-to-use)** · **[Features](#features)** ·
**[Troubleshooting](#troubleshooting)** · **[Technical details](#technical-details)**

---

## How to use

You need **Python 3** on a Mac or Windows computer, and a phone with motion
sensors. Both devices need internet.

### 1. Get the project

```sh
git clone https://github.com/GalAshkenazi1/MobileLaserPointer_WM.git
cd MobileLaserPointer_WM
```

### 2. Run it

```sh
python3 laser_overlay.py
```

On **Windows**, type `py laser_overlay.py` instead.

The first run sets itself up, which takes about a minute. Later runs start
right away. A QR code then appears on your screen.

**To quit**, click **Exit** under the QR code. It shows whenever no phone is
connected.

Without the Exit button, quit from the terminal you started the launcher in.
Click that window first, then press the keys below. The overlay never takes
the keyboard, so these keys do nothing anywhere else.

| | Mac | Windows |
|---|---|---|
| Keys | **Control+C**. Cmd+C only copies text. | **Ctrl+C** |
| When you need them | A phone is still connected (or turn the phone off first), or you started with `--test-pattern` | The same, and always with `--win-transparency colorkey`: that mode has no Exit button |

### 3. Connect the phone

Scan the QR code with the phone's camera and open the link. The phone shows a
remote: tap **Connect** in its centre. On iPhone, allow motion access when asked.
If the remote says **Motion off**, tap the **ⓘ** button at the top for how to
allow it on iPhone or Android.

<p align="center">
  <img src="docs/images/remote-motion.png" width="620"
       alt="Three phone screens: the remote showing Motion off with an Allow button and a highlighted info button, then the Motion access help sheet with its iPhone steps, and with its Android steps.">
</p>
<p align="center"><sub>Motion off, and the ⓘ help for iPhone and Android.</sub></p>

### 4. Calibrate

A target lights up in each corner of the screen, then in the centre. Point the
phone at the lit target and tap **Mark**. A small map on the remote shows
which target is next. After the fifth point, you're done.

### 5. Point

Press and hold the centre button to show the laser, and let go to hide it.
That's it.

> [!TIP]
> **Left-handed?** Tap **Use left hand** at the top. The remote moves to the
> left edge, and the phone remembers it.

> [!TIP]
> **No install at all?** Open
> [the browser version](https://galashkenazi1.github.io/MobileLaserPointer_WM/index.html)
> on the computer instead. The laser then shows only inside that browser tab,
> and clicker mode isn't available.

---

## Features

<p align="center">
  <img src="docs/images/remote-options.png" width="620"
       alt="Three phone screens: the color box with 12 hues open, auto-pause switched off with the Pause button highlighted, and the left-handed layout with the remote on the left edge.">
</p>
<p align="center"><sub>Color box, auto-pause off, left-handed.</sub></p>

### Laser pointer over any app

The overlay is transparent and always on top, and clicks pass through it to
the apps underneath. Once you've calibrated, only the laser dot is visible.

- **Color**: tap it at the top and pick one of 12 hues. The button, the
  remote and the dot on screen change together.
- **Recalibrate**: use it any time the setup changes, for example if you move
  to another spot in the room.
- **Turn off**: tap the small red button in the top corner twice. The phone
  disconnects and the QR code comes back on the screen. Tap **Turn on** to
  reconnect.
- **Several phones** can connect at once, and each gets its own color.
- **Quit on the computer** with the **Exit** button under the QR code. It
  shows whenever no phone is connected, so turn the phone off first. Or press
  Control+C (Mac) or Ctrl+C (Windows) in the terminal, which works at any
  time. The phone says **Screen closed** within a few seconds, instead of
  staying on the remote.
- **Use left hand** slides the remote and the buttons over to the other side.

### Put-down pause

Put the phone down mid-talk and pick it up again without recalibrating.

1. Tap **Pause** on the remote, or just put the phone down. **Auto-pause**
   notices.
2. Pick the phone up, point at the **centre target**, and tap **Resume** in
   the centre of the remote.

One tap fixes the drift that putting the phone down causes.

- Auto-pause is on by default. Tap **Auto-pause** at the top to switch it
  off; the phone remembers your choice. While it's off, the **Pause** button
  turns light, as a reminder to pause by hand.
- It triggers when the phone goes still right after a bump, or lies flat and
  still for 1.5 s. A hand is never that still, so pointing won't trigger it.
- A gentle put-down on the phone's side, with no bump, isn't detected. Use the
  **Pause** button for that.

### Clicker mode (phone as a mouse)

Point at the screen and the mouse cursor goes there. It uses the same
calibration as the laser. Clicker mode works with the overlay only.

1. Slide the switch on the remote to **Clicker**.
2. Press and hold the centre button, then aim: after a moment the cursor
   follows.
3. **Double-tap** the centre button to click. Double-tap and hold to drag.
4. Tap **L** or **R** on the ring for a left or right click; tap **L** twice
   to double-click. Hold **L** to drag.

Taps never move the cursor: they click right where it is. Only a press held
longer than a quarter of a second moves it, so aim first, let go, then tap.
5. Run your thumb around the ring to scroll. Clockwise scrolls down.

The remote sits under your thumb, so one hand is enough. Pause and Resume work
here too.

- The cursor is lightly smoothed, and it holds still for a moment around each
  click, because tapping tilts the phone.
- Buttons are released automatically if the phone pauses, loses connection or
  goes to sleep.
- Only one phone at a time can use clicker mode.

> [!IMPORTANT]
> **macOS:** clicker mode needs **Accessibility** permission for the app that
> runs the launcher, such as Terminal, iTerm or VS Code. Turn it on in
> **System Settings → Privacy & Security → Accessibility**, then restart the
> launcher. macOS asks the first time you switch to clicker mode.
>
> **Windows:** no permission is needed. Windows doesn't let normal programs
> click into apps that run as administrator.

---

## Troubleshooting

| Problem | Fix |
|---|---|
| The phone has no **Pause** button or **Laser / Clicker** switch | The phone is showing an old copy of the page. Close the browser tab on the phone and scan again. |
| The **Laser / Clicker** switch is missing | Clicker mode works only with the overlay, not in a browser tab. Also check that you didn't pass `--no-clicker`. |
| The clicker does nothing (macOS) | Grant Accessibility permission (see above), then restart the launcher. |
| The overlay has a black or grey background (Windows) | Update the launcher (`git pull`): older versions showed Windows 11's grey window backdrop. If it's still solid, start with `--win-transparency colorkey`. |
| A warning about WebView2 (Windows) | Install the [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/). Windows 11 already includes it. |
| A fullscreen app hides the overlay (macOS) | Start with `--screensaver-level`. |
| The overlay is on the wrong monitor | Start with `--display 1` (or `2`…). `0` is the main display. |
| There's no **Exit** button | It shows only while no phone is connected: tap the phone's red button twice first. On Windows with `--win-transparency colorkey` there's never one; click the terminal window and press **Ctrl+C**. |
| Control+C doesn't quit (Mac) | Click the Terminal window first. Use the Control key, not Cmd: Cmd+C copies text. |
| Ctrl+C doesn't quit (Windows) | Click inside the terminal window first, so it has the keyboard. If text is selected there, Ctrl+C copies it instead: press Esc, then Ctrl+C. |
| The phone says **Screen closed** | The launcher stopped or the computer went to sleep. Start it again and scan the new QR code. |
| The laser is off after you put the phone down | Tap **Pause**, point at the centre and tap **Resume**. If it's still off, tap **Recalibrate**. |
| The remote says **Motion off**, or calibration keeps starting over | The browser isn't sharing the phone's motion sensors. Tap **ⓘ** on the phone for the steps (iPhone and Android). On iPhone, tap **Allow** in the centre of the remote; on Android, allow **Motion sensors** for the site, then tap **Reload**. |
| The phone won't connect | Both devices need internet. Each launch shows a new QR code, so scan the current one. |
| You want to check the overlay without a phone | Run `python3 laser_overlay.py --test-pattern` (it has no Exit button: quit with Control+C on a Mac, Ctrl+C on Windows, in the terminal). Then check that you can see through it, that it fills the screen, and that clicks pass through. |

---

## Technical details

### How it works

- **The phone page is static.** Every computer uses the same `phone.html`,
  which holds no data and doesn't know about any computer.
- **Each launch gets its own ID.** When the computer side starts, it gets a
  random ID from [PeerJS](https://peerjs.com/)'s free public signaling server.
  The QR code is the phone page's address plus that ID, for example
  `…/phone.html#hid=8f3a2c…`. That's why each computer and each launch shows a
  different QR code.
- **The connection is direct.** PeerJS only introduces the two devices. After
  that, the phone streams its orientation to the computer over a direct WebRTC
  connection.
- **The computer does all the maths.** `host.js` turns the phone's
  orientation into a screen position using the 5-point calibration, then draws
  the laser dot or moves the mouse.
- **The Python launcher stays small.** It serves the project folder on
  `127.0.0.1` only, opens the see-through window, and moves the mouse in
  clicker mode.

No build step is needed: third-party libraries are included in `vendor/`.

### Launcher options

| Option | Config key | What it does |
|---|---|---|
| `--phone-url URL` | `phone_url` | HTTPS address of `phone.html`. Defaults to the shared copy on GitHub Pages. You can also set the `PHONE_URL` environment variable. |
| `--display N` | `display` | Which monitor to cover. `0` (the default) is the main display. |
| `--screensaver-level` | `screensaver_level` | macOS only: raises the window even higher, for fullscreen apps that hide it. |
| `--win-transparency dwm\|colorkey\|none` | `win_transparency` | Windows only: how the window is made see-through. `dwm` (the default) gives a soft glow. With `colorkey`, the glow gets a dark edge and there's no **Exit** button: quit with Ctrl+C in the terminal. |
| `--no-clicker` | `no_clicker` | Turns clicker mode off. |
| `--test-pattern` | — | Shows a test page instead of the laser, with no phone needed. |

Settings come from the flag first, then the `PHONE_URL` environment variable
(phone URL only), then `desktop-config.json`. To create that file, copy
`desktop-config.example.json`. Git ignores it, so your settings stay local.

```json
{
  "phone_url": "https://<your-site>/phone.html",
  "display": 0,
  "screensaver_level": false,
  "win_transparency": "dwm"
}
```

### First-run setup

If pywebview isn't installed, `laser_overlay.py` creates a `.venv` folder next
to itself, installs `requirements-desktop.txt` into it, and restarts itself
from there. It reinstalls only when the requirements change. If the Python you
run it with already has pywebview, that Python is used as-is. To start the
setup again from scratch, delete `.venv`.

### Using your own phone page

The phone page is static and the same for everyone, so by default every
launcher uses the shared copy on this repo's GitHub Pages. That copy updates on
every push to `main`. To host your own (for example on a fork with your own
changes):

1. On GitHub, open **Settings → Pages** of your fork.
2. Choose **Deploy from a branch**, then **main** and **/ (root)**, and click
   **Save**.
3. Pass `--phone-url https://<you>.github.io/<repo>/phone.html`, or set
   `phone_url` in `desktop-config.json`.

Any static HTTPS host works, such as Firebase Hosting or Netlify. Phones only
allow motion sensors on HTTPS pages. Older local copies keep working with the
newer shared page, because new messages are additive.

### Project files

| File | Purpose |
|---|---|
| `index.html` | Browser host page: QR code, calibration targets and laser dot |
| `host-overlay.html` | Transparent host page used by the desktop launcher |
| `phone.html` | The page that opens on the phone |
| `host.js`, `phone.js` | Connection, orientation, calibration, pause and clicker logic |
| `host-exit.js` | The desktop launcher's Exit button on the QR screen |
| `host.css`, `phone.css` | Styling |
| `laser_overlay.py` | Desktop launcher for macOS and Windows |
| `overlay_native.py` | Per-OS window settings: see-through, on top, click-through |
| `mouse_backend.py` | Moves the mouse for clicker mode |
| `overlay-test.html` | Test page shown with `--test-pattern` |
| `desktop-config.example.json` | Example launcher configuration |
| `vendor/` | three.js, PeerJS, qrcode.js, NoSleep.js, and the Atkinson Hyperlegible font (`vendor/fonts/`, OFL) |
| `tests/` | Automated tests that need no browser or phone |
| `docs/images/` | The screenshots in this README |

<details>
<summary><b>Calibration</b></summary>

- Five points are used: four corners (pulled in by 7% of the screen width and
  height, so the target rings stay fully visible) and the centre. Four points
  would be enough to fit the mapping exactly; the fifth gives a least-squares
  fit and an error estimate.
- The mapping is a homography with 8 unknowns, solved from the 10 linear
  equations the five points give. The pointing direction is normalized first,
  for stability.
- Each mark uses the orientation from the most recent packet, with no
  smoothing or averaging. Packets arrive in order, so that's the orientation
  the user saw when tapping.
- The fit error is shown as a percentage of the screen.
- Positions are stored as fractions of the screen: `(0,0)` is the top left and
  `(1,1)` the bottom right. The page uses percentage-based CSS, so the
  calibration still holds when the window is resized.
- While the centre button is held, the phone keeps sending `laser_on`
  messages. The host hides the laser when they stop, which covers tab sleep,
  app switching and connection loss.

</details>

<details>
<summary><b>Put-down pause: how Resume works</b></summary>

Putting a phone down jolts its sensors and lets its heading drift, so every
direction ends up off by about the same rotation. The calibration itself is
still good, so it isn't redone.

On **Resume**, the host compares where the phone points now with where it
pointed when the centre was calibrated. It turns the direction back with a
turn about the vertical, then a tilt; this order adds no sideways roll. That
correction is applied before the calibrated mapping. **Recalibrate** clears it.

Auto-pause uses `devicemotion`. Its thresholds are in `PUTDOWN` at the top of
`phone.js`.

</details>

<details>
<summary><b>Clicker internals</b></summary>

- Pointing works exactly as in laser mode; only the output changes.
  `host.js` sends the screen position to Python through pywebview's `js_api`.
  `mouse_backend.py` then moves the OS cursor, with Quartz on macOS and
  `SendInput` on Windows.
- Smoothing uses a One-Euro filter in mouse mode only; the laser stays
  unsmoothed. The cursor freezes for 150 ms around each press and release.
  Add `?mouse_smoothing=0` to the host page address to turn smoothing off.
- The phone shows the **Laser / Clicker** switch only when the host reports that it can
  move the mouse.

</details>

<details>
<summary><b>Orientation maths and compatibility with the original</b></summary>

The original orientation maths and connection protocol are unchanged:

- `euler2quaternion(alpha, beta, gamma)` maps `beta → x`, `gamma → y` and
  `alpha → z`, and builds the quaternion exactly as in the host reference.
- Calibration uses `CALIBRATION_TIME_MS = 200` and an `initial_matrices` entry
  per connection. The first sample with `dt_ms > 200` becomes the baseline.
  Later samples are multiplied on the left by the inverse baseline, then
  applied with `setRotationFromMatrix` to a lightweight `THREE.Object3D`.
- The phone sends `dt_ms = t2 - t1` with a **fixed** `t1`, exactly as in the
  reference client.
- `new Peer()` / `peer.connect(id)`, the Connect button and the NoSleep
  behaviour follow the reference client.
- The host still handles the reference `reset_mirror` message, but the phone
  no longer shows a reset button.
- three.js is used only for the quaternion and matrix maths; there is no 3D
  scene. The original game logic (mirrors, reflections, levels) isn't used.
- New messages are additive, and both sides ignore types they don't know. An
  old phone page therefore still works with a new host, and the other way
  round.

</details>

### Tests

```sh
sh tests/run_all.sh
```

These tests run with plain Node and Python, with no packages to install.

- **Host scenarios** run `host.js` through scripted sessions
  (`node tests/host_harness.js --check`).
- **Put-down detector** tests check that putting the phone down triggers a
  pause and that ordinary pointing doesn't.
- **Phone UI flow** tests step through the phone page's buttons and screens.
- **Exit button** tests check when the QR screen's Exit button reports its
  position to the launcher, and that clicking it quits.
- **Python tests** cover the launcher, the window settings and the mouse
  backend.

The Windows code is tested against a fake Windows API, so check changes on
a real Windows PC and a real phone too.

---

## Credits

- **[Daniel Anderson](https://github.com/AndersonDaniel)** created Phone Laser
  Pointer ([original repository](https://github.com/AndersonDaniel/MobileLaserPointer)):
  the phone-to-screen pointing over WebRTC, the five-point calibration and the
  first macOS overlay. He showed it to Gal and let Gal run with it.
- **[Gal Ashkenazi](https://github.com/GalAshkenazi1)** develops this fork:
  Windows support, clicker mode, put-down pause, the one-handed phone remote,
  the Exit button, motion access help and the one-command launcher.
- The orientation handling follows andersource's
  [lasers-in-space](https://github.com/andersource/andersource.github.io/blob/master/assets/lasers-in-space/index.js)
  toy, kept as close to it as possible.
- Included in `vendor/`, each under its own license:
  [three.js](https://threejs.org/), [PeerJS](https://peerjs.com/),
  [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator),
  [NoSleep.js](https://github.com/richtr/NoSleep.js) and the
  [Atkinson Hyperlegible](https://www.brailleinstitute.org/freefont/) font
  (SIL Open Font License, `vendor/fonts/OFL.txt`).
