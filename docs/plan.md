# Plan: Pause/Resume, Windows support, Clicker (mouse) mode

## Context

The project is a static WebRTC app (PeerJS). The phone (`phone.js`) streams `deviceorientation` Euler angles. The host (`host.js`, running in a browser tab or in the transparent pywebview overlay started by `laser_overlay.py`) turns them into a quaternion relative to a baseline (`initial_matrices`). It then maps the pointing direction onto the screen with a 5-point homography (`fitCalibration` / `mapDirectionToPage`) and draws a DOM spot. All the logic lives in host JS. Python only serves files and sets up the macOS window through AppKit.

Three goals:
1. **Put-down pause.** Put the phone down and pick it up again without a full 5-point recalibration.
2. **Windows.** Run the overlay launcher on Windows.
3. **Clicker mode.** The same absolute pointing, but the OS mouse cursor replaces the laser spot. Adds left/right buttons and a scroller.

Constraints from DEVLOG.md that we keep: the orientation math (`euler2quaternion`, baseline, `upLocal`) stays as it is. Laser mode stays unsmoothed. No build step. Vendored libraries only.

---

## Findings from reading the project (problems and suggested fixes)

| # | Problem | Impact | Suggested fix |
|---|---|---|---|
| 1 | **Why put-down breaks tracking.** `deviceorientation` is a fused sensor output. A sharp impact plus the phone lying flat pulls the fused pitch and roll, and alpha (yaw) has no absolute reference (iOS uses an arbitrary yaw start, Android "game rotation"). After a put-down, yaw has drifted, so the whole mapping is offset. The homography itself is still valid. | Pointer lands in the wrong place after a put-down. | Don't refit. Store a **correction rotation** that is applied before `mapDirectionToPage`, and re-derive it from 1 point (the screen centre), with an optional 2nd point to fix roll. |
| 2 | The host has no "paused" state. Orientation packets keep updating `clone.group`, and the laser heartbeat logic is the only gate. | During a put-down the spot or cursor would fly around. | Add a `paused` state per clone. While paused, ignore the mapped output (hide the spot, freeze the cursor) and keep receiving orientation. |
| 3 | `host.js` is a single `window.onload` closure that mixes PeerJS, calibration, and rendering. | Hard to add modes without making a mess. | A light refactor that keeps behaviour identical. Separate "compute uv per clone" from "output sink" (DOM spot vs OS cursor). Mapping math is unchanged. |
| 4 | **Windows.** `configure_native_window` is AppKit-only. On Windows it silently prints "AppKit unavailable", and the window is neither click-through nor topmost-over-everything, and may not be transparent. | Unusable overlay on Windows. | Per-OS window module. On Windows use the Win32 extended styles `WS_EX_LAYERED \| WS_EX_TRANSPARENT \| WS_EX_TOOLWINDOW \| WS_EX_NOACTIVATE` plus `HWND_TOPMOST` via `ctypes` on the window handle. |
| 5 | **Windows transparency risk.** pywebview's WebView2 (EdgeChromium) backend has had issues combining a transparent background with a layered window: it may render black. | Possible blocker. | **Do a spike first**: a minimal pywebview transparent click-through window on Windows. Fallbacks, in order: a WebView2 transparent background plus a layered colour-key; a different pywebview GUI backend. |
| 6 | **DPI and multi-monitor.** The display is picked by `NSScreen` index. Windows scaling (125/150%) makes the logical and physical pixels differ. | Overlay covers the wrong area; cursor positions are off. | Declare per-monitor DPI awareness at startup, enumerate monitors through Win32, and use one shared helper that returns the monitor rect in *the same units the cursor API uses*. |
| 7 | **Clicker needs a JS→Python bridge.** The browser cannot move the OS cursor. | Clicker mode works only in the desktop launcher, not in `index.html`. | Expose a pywebview `js_api` (move/button/scroll). The host advertises a capability (`mouse: true`) to the phone, and the phone hides the Clicker toggle when it isn't supported. |
| 8 | **OS permissions for input injection.** macOS requires *Accessibility* permission for the process that posts mouse events (Terminal/Python). On Windows, injected input can't reach elevated (admin) windows (UIPI). | "Nothing happens" with no error shown. | Check at startup (macOS `AXIsProcessTrusted`), show a clear message and how to grant it. Document the UIPI limit. |
| 9 | **Jitter versus clicking.** DEVLOG says the user *likes* the raw jitter for the laser, but an absolute cursor that jitters makes small targets hard to hit, and pressing a button tilts the phone. | Missed clicks. | Mouse mode only: optional light smoothing (One-Euro filter, adjustable or off) and a **click-freeze**: lock the cursor for about 150 ms around a press/release. Laser mode stays untouched. |
| 10 | **Stuck buttons.** If the connection drops while left is held, the OS keeps the button down. | Accidental drag or select. | Mirror the existing laser heartbeat: buttons are held via heartbeat, and the host (or Python) releases everything on timeout, disconnect, pause, or launcher exit. |
| 11 | Calibration markers and ghosts are shared by all clones (multi-phone). | Existing limitation. | Out of scope. Restrict mouse control to a single phone (first to claim it). |
| 12 | `desktop-config.json` is tracked in git and holds a real deployment URL. | Minor hygiene issue. | Optionally add it to `.gitignore` (the example file already exists). Ask the friend first. |
| 13 | Phone changes need a Firebase redeploy, and host changes need a launcher restart (DEVLOG). Old phones talking to a new host and the reverse must not break. | Version skew. | Additive protocol only: new message types, with unknown types ignored on both sides. |

---

## Feature 1: Put-down pause and quick re-center

**Phone (`phone.js`, `phone.html`, `phone.css`)**
- New **Pause** button, shown after calibration. While paused the phone shows a large **Resume: point at the centre and tap** button.
- **Auto-detect** (toggle in phone UI, on by default): listen to `devicemotion`. Trigger on an acceleration-magnitude spike followed by roughly 0.5 s of near-zero rotation rate, or the phone lying flat (gravity on the Z axis). Thresholds go in named constants and get tuned on real devices.
- Stop the laser and release mouse buttons when pausing.
- Messages: `{type:'pause'}`, `{type:'resume_mark'}`, plus an optional second `resume_mark` for the 2-point variant.

**Host (`host.js`)**
- New per-clone state `paused`. Hide the spot (or stop moving the cursor). Show only the centre marker and a "Paused — point at centre" status (reuse the existing marker and status elements).
- At calibration time, remember the **reference centre direction** (calibration sample #5, which is already the centre).
- On `resume_mark`, compute a correction rotation that takes the current pointing direction back to the reference centre direction. Default: yaw about the vertical axis plus pitch, so the user's wrist roll adds no error. Apply it to the direction before `mapDirectionToPage`. The fit is not refitted.
- Optional 2-point mode: centre, then one corner, which also solves roll. Expose it only if 1-point proves insufficient in testing.
- Full **Recalibrate** still exists and clears the correction.

---

## Feature 2: Windows support

- Split the native-window code in `laser_overlay.py` into per-OS functions (`configure_macos`, `configure_windows`), chosen by `sys.platform`. Linux keeps the current no-op with a clear message.
- Windows window setup: transparent, frameless, topmost, click-through, hidden from the Alt-Tab list, no focus stealing, sized to the selected monitor (DPI-aware).
- Make `requirements-desktop.txt` platform-conditional (pywebview on both; `pyobjc` Quartz on macOS only if needed for mouse; no extra Windows packages, since `ctypes` is enough).
- Check that it appears over a PowerPoint slideshow, a fullscreen browser, and on secondary monitors.
- README/DEVLOG: Windows install and run instructions (`py -m pip …`, WebView2 runtime note).

---

## Feature 3: Clicker (mouse) mode

**Behaviour:** identical to the laser, with the same calibration and the same homography. The OS cursor moves to `uv × monitor rect` instead of the spot being drawn. Pause and re-center apply here too.

**Phone UI (Clicker layout)**
- Mode toggle **Laser ⇄ Clicker**. It appears only if the host reports mouse capability.
- Clicker layout: large **Left** and **Right** buttons (press and release are sent separately, so drag works), a vertical **scroll strip** (touch-drag deltas become scroll ticks), a "hold to move" area mirroring *Hold for laser* (the cursor only follows while held, so the phone can be lowered without the cursor flying away), plus Pause.
- Messages: `{type:'mode',mode}`, `{type:'mouse_move_on'}` (heartbeat, like `laser_on`), `{type:'btn',button,down}`, `{type:'scroll',dy}`.

**Host JS:** in mouse mode, per frame compute `uv` (shared code path with the laser), apply the optional smoothing and click-freeze, and send it throttled to animation frames through `window.pywebview.api`. Hide the laser spot.

**Python (`laser_overlay.py` or a small new `mouse_backend.py`)**
- A `js_api` class with `move(u,v)`, `button(name,down)`, `scroll(dy)`, `release_all()`.
- Cross-platform injection with **pynput** (one dependency covering macOS, Windows, and Linux X11) unless the spike shows latency or DPI problems. Fallback: native `CGEventPost` / `SendInput`.
- Map normalized `uv` into the absolute coordinates of the selected monitor (reuse the DPI-aware monitor helper from Feature 2).
- Safety: `release_all()` on timeout, disconnect, pause, mode switch, and window close.

---

## Suggested order

1. Light `host.js` refactor (output sink abstraction). No behaviour change.
2. Feature 1 (pause and re-center). Pure web, testable in the browser host.
3. Windows spike (transparent click-through WebView2), then Feature 2.
4. Feature 3 (clicker) on macOS, then Windows.
5. Update README and DEVLOG (protocol messages, new states, OS permissions).

## Critical files
`host.js`, `phone.js`, `phone.html`, `phone.css`, `host.css`, `laser_overlay.py` (plus an optional new `mouse_backend.py` / `native_window.py`), `requirements-desktop.txt`, `README.md`, `DEVLOG.md`.

## Verification
- `node --check` on the JS and `py_compile` on the Python, as in the existing DEVLOG practice.
- Stubbed host state-machine harness (DEVLOG already uses one), extended with: calibrate → pause → resume_mark → correct mapping; lost messages; disconnect while a button is held → release.
- Unit check of the re-center math: rotate the calibration samples by a synthetic yaw offset, apply a 1-point resume, and confirm the mapped centre returns to (0.5, 0.5) with corners within the original RMS.
- Manual on real devices (iPhone and Android): put-down detection rate and false positives; re-center accuracy; laser and clicker over PowerPoint on macOS and Windows; 100/150% scaling; second monitor; macOS Accessibility prompt.

---

## Implementation status (2026-12-24)

All five steps are implemented and committed, one commit per step. Departures from the plan above:

- **Clicker heartbeat:** reuses the existing `laser_on` / `laser_off` messages ("pointer active") instead of a new `mouse_move_on`. The cursor follows while Move, Left or Right is held.
- **Mouse injection:** native APIs (Quartz on macOS, `SendInput` on Windows) instead of pynput. pywebview already depends on the needed bridges, so there's no new dependency.
- **Ordering:** JS sends one `mouse_frame(u, v, events)` at a time, not separate move/button/scroll calls, because pywebview may run calls on separate threads.
- **Windows transparency:** pywebview doesn't make the form see-through on its own. The launcher adds DWM per-pixel alpha (`--win-transparency dwm`), with `colorkey` and `none` as fallbacks, plus a `--test-pattern` page.
- **Resume:** has an id, so a late resend can't re-anchor. The 2-point resume was not built; add it only if 1-point proves insufficient.
- **Done later (2026-12-31):** `desktop-config.json` is untracked and gitignored (item 12); the launcher defaults to the shared GitHub Pages phone page and sets up `.venv` on first run.

See `docs/test-checklist.md` for the manual tests that are still needed.
