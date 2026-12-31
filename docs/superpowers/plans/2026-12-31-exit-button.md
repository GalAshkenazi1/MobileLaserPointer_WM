# Exit Button Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An Exit button on the overlay's QR screen that quits the launcher, clickable although the overlay is click-through.

**Architecture:** A small page script reports the button's rect to the launcher's js_api. `overlay_native` polls the cursor and turns click-through off only while the cursor is over that rect (Windows: `WS_EX_TRANSPARENT`; macOS: `setIgnoresMouseEvents_`). `exit_overlay()` destroys the window.

**Tech Stack:** Python 3 + pywebview 6 (ctypes / pyobjc), vanilla JS, no build step.

**Spec:** `docs/superpowers/specs/2026-12-31-exit-button-design.md`

## Global Constraints

- Don't touch Linux behaviour (no native code there; the button just works).
- Don't touch macOS behaviour other than the new hit-rect toggle; don't change the Windows transparency setup, orientation math or laser.
- `host.js` stays unchanged (shared with the browser page; its harness traces must not move).
- No build step, no new dependencies.
- Windows: `shown`/worker threads only make plain Win32 calls on the saved hwnd. macOS: AppKit calls only on the main thread.

## Review Focus

1. Phone connects while the cursor rests on the button → the overlay must go back to click-through (rect cleared ⇒ `click_through=True`). Test in Task 1.
2. Button hidden but cursor never moves → still click-through, no stuck "clickable" state. Covered by the same test.
3. `colorkey` mode: keyed pixels may stay click-through even without `WS_EX_TRANSPARENT`. Verify by hand in Task 3 for both modes.
4. 125% scaling: rect is CSS px; Windows must scale by `devicePixelRatio`. Test in Task 1 (`scale=1.25`).
5. macOS first click on an inactive window may only activate it (untestable here) — note it in DEVLOG as unverified.

---

### Task 1: Native hit rect (`overlay_native.py`)

**Files:** Modify `overlay_native.py`; Test `tests/test_overlay_native.py`

**Interfaces — Produces:**
- `set_hit_rect(rect)` — `rect` is `None` or `(x, y, w, h, scale)` in page CSS px, `scale` = devicePixelRatio. Stores it in `_overlay["hit_rect"]`.
- `hit_test(cursor, window_rect, rect, os_scale)` → bool. `cursor` and `window_rect` in `overlay_rect()` space; `os_scale` is `rect[4]` on Windows, `1` on macOS.
- `HIT_POLL_INTERVAL_S = 0.05`.
- `_hit_poll_step(state, cursor, window_rect, set_click_through, os_scale_from_rect)` — one poll: computes wanted click-through, calls `set_click_through(bool)` only when it differs from `state["click_through"]` (initially `True`).

- [ ] Tests: `hit_test((100,100),(0,0,1920,1080),(80,90,40,20,1),1)` → True; outside → False; at 125%: `hit_test(p,(0,0,1920,1080),(80,80,40,20,1.25),1.25)` is True for physical `100..149 × 100..124`, False at `(150,100)`; window origin is added (window at `(1920,-200)`); `None` rect → False. `_hit_poll_step` calls the setter once with False entering, once with True when `set_hit_rect(None)` with cursor still inside, never twice in a row with the same value. Windows: `_win_set_click_through(api, hwnd, False)` clears only `WS_EX_TRANSPARENT` via `SetWindowLong`; `True` sets it back. A poller is started from `_win_after_show` only in non-`none` modes.
- [ ] Run, see them fail.
- [ ] Implement. Windows cursor: `GetCursorPos`. macOS cursor: `Quartz.CGEventGetLocation(Quartz.CGEventCreate(None))`; toggle with `PyObjCTools.AppHelper.callAfter(native.setIgnoresMouseEvents_, flag)`; poller started at the end of `_mac_configure`. Poller thread is daemon, exits when the window is gone (Windows `IsWindow`).
- [ ] `py -m unittest discover -s tests -p "test_*.py"` → OK.
- [ ] Commit.

### Task 2: Launcher api (`laser_overlay.py`)

**Files:** Modify `laser_overlay.py`; Test `tests/test_overlay_native.py` (class `LauncherApi`)

**Interfaces — Consumes:** `overlay_native.set_hit_rect`. **Produces:** js_api methods `exit_overlay()`, `set_hit_rect(x=None, y=None, w=None, h=None, scale=1)`; with clicker also `mouse_status`, `mouse_frame`, `mouse_release_all` (delegating to `MouseApi`).

- `OverlayApi(window_getter)` and `ClickerOverlayApi(mouse_api, window_getter)` (subclass adding the three mouse methods). js_api is now always set for the real overlay; test pattern keeps `None`.

- [ ] Tests: `exit_overlay()` calls `destroy()` on the window; `set_hit_rect(1,2,3,4,1.5)` → `overlay_native.set_hit_rect((1,2,3,4,1.5))`; `set_hit_rect()` → `set_hit_rect(None)`; `OverlayApi` has no `mouse_frame` attribute; `ClickerOverlayApi.mouse_frame(...)` delegates.
- [ ] Fail → implement → pass → commit.

### Task 3: Page button, docs, manual check

**Files:** Create `host-exit.js`, `tests/exit_button_test.js`; Modify `host-overlay.html`, `host.css`, `README.md`, `DEVLOG.md`

- `host-overlay.html`: `<button id="exit-button" type="button">Exit</button>` after the hint inside `#qr-panel`; `<script src="host-exit.js">` after `host.js`.
- `host-exit.js`: on `pywebviewready` (and at load), if `api.exit_overlay` exists add `can-exit` to body. Every 250 ms: shown = body has `awaiting-connection` and `can-exit`; rect = `getBoundingClientRect()` rounded; call `api.set_hit_rect(x, y, w, h, devicePixelRatio)` or `api.set_hit_rect()` only when the value changed. Click → `api.exit_overlay()`.
- `host.css`: `#exit-button` hidden unless `body.overlay.awaiting-connection.can-exit`; quiet secondary style matching the card.

- [ ] `tests/exit_button_test.js` (vm + fakes, prints PASS/FAIL, exit code): no api → no `can-exit`, no calls; with api while awaiting → one `set_hit_rect(…, dpr)`; unchanged tick → no extra call; `awaiting-connection` removed → `set_hit_rect()` with no args; click → `exit_overlay` called.
- [ ] Fail → implement → pass. Also `node tests/host_harness.js --check` unchanged result, `node tests/phone_flow_test.js`.
- [ ] Manual on Windows (`dwm` and `colorkey`): button visible on QR screen; cursor away → `WindowFromPoint` is the app underneath; over the button → overlay; click exits the launcher.
- [ ] README (usage: Exit button on the QR screen), DEVLOG (overlay section: hit rect mechanism, macOS first-click unverified). Commit and push.
