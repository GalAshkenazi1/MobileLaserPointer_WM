# Exit button on the overlay's QR screen — design

## Intent

Let the presenter quit the desktop overlay from the screen itself, without
finding the terminal and pressing Ctrl+C.

## What the user sees

- An **Exit** button under the "Scan with your phone's camera…" line on the
  overlay's QR screen. It shows at startup and every time the screen returns
  to the QR code (all phones gone).
- It is hidden while a phone is connected, and in `--test-pattern`.
- Clicking it closes the overlay and the launcher ends, as with Ctrl+C.
- macOS, Windows and Linux. (Linux has no click-through today, so the button
  simply works there.)

## Goals / non-goals / anti-goals

- Goal: one click on the QR screen quits.
- Non-goal: an exit control while presenting, keyboard shortcuts, a confirm
  dialog.
- Anti-goal: the overlay must stay click-through everywhere except the button
  itself, so a dropped phone never blocks the app underneath.

## Approaches

1. **Click-through off only over the button (picked).** The button is
   part of the page. The page tells the launcher where the button is; a
   thread polls the cursor ~20×/s and makes the window take clicks only while
   the cursor is inside that rect. One button that matches the card, all OSes.
2. A separate small button window: no toggling, but a second window to
   position, scale, keep on top and hide from taskbar/Alt-Tab per OS.
3. The whole overlay takes clicks while the QR screen shows: simplest, but
   blocks the slideshow if the phone drops mid-talk (violates the anti-goal).

User handed over the how; option 1 is the builder's pick.

## Design

- **Page** (`host-overlay.html`, `host.css`, `host.js`): an `#exit-button`,
  shown only with `body.overlay.awaiting-connection` and only when the
  launcher's api has `exit_overlay`. While shown, the page reports its rect
  (CSS px, plus `devicePixelRatio`) to `api.set_hit_rect(...)`, and again on
  resize; when hidden it reports `null`. A click calls `api.exit_overlay()`.
  The regular browser host page (`index.html`) is unchanged.
- **Launcher api** (`laser_overlay.py`): the js_api object is always present
  now. It has `exit_overlay()` (destroys the window; existing `closed`
  handlers stop the server and release mouse buttons) and `set_hit_rect()`.
  Clicker methods (`mouse_frame`, `mouse_status`) are added only when clicker
  mode is on, because `host.js` detects clicker mode by `mouse_frame`.
- **Native** (`overlay_native.py`): `set_hit_rect(rect)` stores the rect; a
  poller thread compares the cursor with it in the coordinate space of
  `overlay_rect()` and switches click-through:
  - Windows: toggle `WS_EX_TRANSPARENT` (plain Win32 on the saved hwnd);
    cursor from `GetCursorPos`; CSS px × devicePixelRatio = physical px.
  - macOS: `setIgnoresMouseEvents_` on the main thread; cursor from Quartz
    (top-left global points); CSS px = points.
  - Linux / other: no-op.
  - No rect (button hidden) → always click-through. Only switch on changes.
- Don't touch the orientation math, the laser, or the Windows transparency
  setup.

## Left to the builder

- Exact button styling (should match the card: quiet secondary button).
- Poll interval (~50 ms).
- Tests: pure hit-test/mapping logic, the Windows toggle against the fake
  Win32 API, the api's exit and clicker-method exposure, and a host harness
  check that the button reports its rect only on the QR screen.
