# Handoff: Windows transparency fix and the Exit button

Notes for the main agent on this project, from a Claude Code session on the
Windows PC (2026-12-31). Everything below is merged and pushed to `main`.
Details also live in `DEVLOG.md` (sections "Desktop overlay" and "Windows").

## 1. Windows overlay is now transparent (`overlay_native.py`)

Followed `docs/windows-transparency-handoff.md`.

- **Root cause:** Windows 11 fills every window with its theme-coloured
  *system backdrop* (#202020 dark mode, #F3F3F3 light). WebView2 draws
  through DirectComposition on top of it, so its transparent pixels showed
  that grey in every mode. The handoff's theory (layered window vs.
  DirectComposition) was wrong: the layered click-through setup and WebView2
  transparency already worked.
- **Fix:** `_win_disable_system_backdrop` sets
  `DWMWA_SYSTEMBACKDROP_TYPE (38) = DWMSBT_NONE (1)` in `before_show`, for
  both `dwm` and `colorkey`. `dwm` stays the default. On older Windows the call
  fails harmlessly; the warning prints only on build >= 22000.
- **Focus fix:** creating the form, and pywebview's `on_navigation_start` hack
  (`Show()` + `Activate()`), both made the overlay the foreground window.
  `configure_window` records the foreground window at launch, and
  `_win_give_back_focus` returns focus to it in `before_show`, on `loaded`
  and from the 2 s keep-on-top thread. Not in `none` mode.
- **Tested on Windows 11** (build 26300, 125% scaling, one monitor,
  WebView2 159, pywebview 6.2.1). With `--test-pattern`: see-through, clicks
  pass, corners in place, clean glow, no taskbar button, no focus taken. Also
  tested: the real QR card over the desktop, and the overlay over a fullscreen
  PowerPoint slideshow. The user then reported "all working great",
  including with the phone.
- **Not tested:** a second monitor, 150% scaling, Windows 10.

## 2. Exit button on the QR screen

The user asked for an Exit button on the PC screen, shown on every QR screen
(at startup and after a phone disconnects), on macOS, Windows and Linux,
with no Linux-specific work. Design and plan:
`docs/superpowers/specs/2026-12-31-exit-button-design.md`,
`docs/superpowers/plans/2026-12-31-exit-button.md`.

- **Page:** `host-exit.js` (overlay page only; `host.js` is unchanged). The
  button `#exit-button` in `host-overlay.html` shows with
  `body.overlay.awaiting-connection.can-exit`. Every 250 ms, and only when it
  changes, the script reports the button's rect (CSS px +
  `devicePixelRatio`) through `api.set_hit_rect(...)`, and calls
  `api.set_hit_rect()` once the button is hidden. A click calls
  `api.exit_overlay()`.
- **Launcher (`laser_overlay.py`):** `OverlayApi` (`exit_overlay`,
  `set_hit_rect`) and `ClickerOverlayApi` (adds the mouse methods).
  `make_js_api` picks one of them. The clicker methods live in a subclass
  because `host.js` detects clicker mode by `api.mouse_frame`.
  `easy_drag=False` on the window, because the button's click set off
  pywebview's frameless-window drag (it threw, and could move the overlay).
- **Native (`overlay_native.py`):** `set_hit_rect`, `hit_test`, and a 50 ms
  cursor poller that turns click-through off only while the cursor is over
  the button. Windows clears `WS_EX_TRANSPARENT` (rect × dpr = physical px).
  macOS calls `setIgnoresMouseEvents_` through `AppHelper.callAfter`, and
  uses the window rect cached on the main thread.
- **Tested on Windows (`dwm`):** only the button takes clicks, the card around
  it stays click-through, and a click ends the launcher with code 0.
- **macOS (tested later from the Mac session):** one click works. At first
  the click hung the launcher on a spinning cursor: `exit_overlay` destroyed
  the window inside the js_api call, and pywebview's return-value
  `evaluate_js` then waited forever. Fixed in `368d637`: the window now
  closes 0.2 s after the call returns.
- **Linux:** no native overlay setup exists, so the window takes clicks
  anyway, and the button just works.

### The colorkey limitation

In Windows `--win-transparency colorkey` mode, **no Exit button is shown**
(`exit_button_supported()` in `laser_overlay.py`). Windows hit-tests a
colour-keyed layered window on its own surface, and that surface is the key
colour under the whole page, so it stays click-through even with
`WS_EX_TRANSPARENT` cleared. I verified this with `WindowFromPoint`. Every
workaround found either darkens the whole screen while hovering, or needs
WinForms painting from the wrong thread. `colorkey` is only a fallback;
users of that mode quit with Ctrl+C. This is my ruling, not the user's: revisit
it if `colorkey` ever becomes important.

## 3. Design-check suppressions (made, then removed)

The impeccable design hook flagged two issues in `host-overlay.html`. Both
predate this work:

- `low-contrast` on line 27: that's `#readout`, which is `display: none` on
  the overlay (`body.overlay .readout`).
- `dark-glow`: the laser dot's coloured glow, which is the product's
  intended look (see the transparency handoff: "the glow is part of the look").

I suppressed both, scoped to `host-overlay.html`, in `.impeccable/config.json`.
At the user's request **that file was then deleted and not committed**, so
the hook may flag both again. They're still false positives for the reasons
above; nothing in the code was changed for them.

**Follow-up (Mac session):** `low-contrast` was only half a false positive.
The overlay hides `#readout`, but `index.html` shows it, in #8A9096 on the
#F4F5F6 card (about 3:1). It now uses `var(--muted)` (#5C6268, about 5.8:1),
so that flag needs no suppression. `dark-glow` stays as designed.

## 4. Known environment quirks on the Windows PC

- `node tests/host_harness.js --check` fails all scenarios here only because
  `core.autocrlf=true` checks the expected JSON out with CRLF. The traces
  match byte-for-byte apart from line endings. Adding a `.gitattributes`
  with `*.json text eol=lf` would fix it. Not done.
- `sh tests/run_all.sh` calls `python3`, which on this PC is the Microsoft
  Store stub. Use `py -m unittest discover -s tests -p "test_*.py"`.

## Deferred minors

- The Windows hit poller rebuilds the ctypes api (via `overlay_rect()`)
  20×/s. That's cheap, but it could be cached.
- If a phone connects while the cursor rests on the button, a click in the
  next ~0.3 s does nothing (the button is hidden, the rect not yet cleared).
