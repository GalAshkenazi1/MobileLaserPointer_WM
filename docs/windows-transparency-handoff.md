# Handoff: make the overlay transparent on Windows

Instructions for a Claude Code session on the Windows PC. Read this file
first, then `DEVLOG.md` (especially "Windows") and `docs/plan.md`.

## The problem

The desktop overlay (`py laser_overlay.py`) works on Windows: QR code, phone
connection, calibration, laser and clicker all work. **But the overlay window
is not see-through**: it covers the screen with a solid background instead of
showing the apps underneath. On macOS the same launcher is fully transparent.

The overlay must be all of these at once:

1. **Transparent.** Only the drawn content (QR card, calibration targets, laser
   dot with its soft glow) is visible; everything else shows the desktop.
2. **Click-through.** Clicks and scrolls anywhere reach the window underneath.
3. **Always on top**, including over a fullscreen PowerPoint slideshow.
4. **No focus stealing**, and not in the taskbar or Alt-Tab.

## What the code does today

All of it is in `overlay_native.py` (Windows section), called from
`laser_overlay.py` through `configure_window(window, args)`:

- pywebview 6.2.1, WinForms + EdgeChromium (WebView2). `create_window(...,
  transparent=True, frameless=True, on_top=True, focus=False)`. With
  `transparent=True`, pywebview only sets the WebView2 `DefaultBackgroundColor`
  to transparent and the form style `SupportsTransparentBackColor`. The
  top-level form itself is not see-through. See
  `.venv\Lib\site-packages\webview\platforms\winforms.py` (search for
  `transparent`) and `edgechromium.py`.
- `_win_before_show` (GUI thread, before the first Show) adds ex-styles
  `WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE`
  and removes `WS_EX_APPWINDOW`. LAYERED + TRANSPARENT is what makes a
  top-level window click-through. Then, by `--win-transparency` mode:
  - `dwm` (default): black form background, `SetLayeredWindowAttributes(255,
    LWA_ALPHA)`, then `DwmEnableBlurBehindWindow` with an empty region, to get
    per-pixel alpha (Tauri's technique).
  - `colorkey`: form background RGB(1,0,1) and `SetLayeredWindowAttributes`
    with `LWA_COLORKEY` for that colour.
  - `none`: pywebview defaults only (for diagnostics).
- `_win_after_show` re-places the window over the chosen monitor
  (`SetWindowPos HWND_TOPMOST`), and a thread re-asserts topmost every 2 s.

**Working theory (unconfirmed):** `dwm` fails because per-pixel alpha from
blur-behind doesn't apply to a *layered* window, so the black background shows
as solid black. `colorkey` may fail because WebView2 draws through
DirectComposition in a child window, so the colour key may never see its
pixels. Confirm or refute this with the diagnostics below before changing
anything.

## Step 1: diagnose (report to the user before fixing)

Run each one and close it with Ctrl+C. The test pattern (`overlay-test.html`)
lists what you should see.

```
py laser_overlay.py --test-pattern
py laser_overlay.py --test-pattern --win-transparency colorkey
py laser_overlay.py --test-pattern --win-transparency none
```

For each mode, record:

- What's behind the card: black, grey, white, or the desktop?
- Do clicks reach the window underneath?
- Do the glowing dots have a dark box or fringe?
- Anything printed in the terminal.

Also record the Windows version (`winver`), the WebView2 runtime version (the
launcher can print it: `overlay_native.win_webview2_version()`), and
`py -m pip show pywebview` (run inside `.venv`).

Ask the user to describe what is on screen; you can't see it yourself, or use
a screenshot if they give you one. A small throwaway script that creates the
window and prints `GetWindowLong(GWL_EXSTYLE)` and the
`DwmEnableBlurBehindWindow` result also helps.

## Step 2: fix — candidates, roughly in order

Try one at a time, check each with `--test-pattern`, then with the real
overlay. Add each experiment as a new `--win-transparency` mode instead of
replacing the existing ones, so the user can switch between them. Make the
default the one that works.

1. **Colour key set through WinForms.** Set `form.TransparencyKey` to the same
   colour as `form.BackColor` (WinForms then sets the layered colour key
   itself), with WebView2 `DefaultBackgroundColor` transparent. Check whether
   the WebView2 transparent pixels really come out as that exact colour. This
   is the most commonly reported working setup for WinForms + WebView2.
2. **Per-pixel alpha without the alpha attribute.** Keep `WS_EX_LAYERED` for
   click-through, but replace `SetLayeredWindowAttributes(LWA_ALPHA)` with
   `DwmExtendFrameIntoClientArea(margins = -1)` on a black background, or try
   blur-behind without any `SetLayeredWindowAttributes` call. Check both
   transparency and click-through, since each change can break the other.
3. **Click-through by hit-testing instead of WS_EX_TRANSPARENT.** Only useful
   if transparency works only without `WS_EX_LAYERED`. Note that
   `WM_NCHITTEST → HTTRANSPARENT` only passes clicks to windows of the same
   thread, so it is not enough on its own for other apps.
4. **Last resort: a native laser window.** Draw the laser dot in a small
   separate `UpdateLayeredWindow(ULW_ALPHA)` window that moves to the spot
   position, while the WebView window shows only the QR card and calibration.
   This is a big change: ask the user before starting it.

If you end up on a colour-key mode, the laser's soft glow will get a dark
fringe, because blended pixels near the key colour aren't keyed out. That
needs a flat spot style for that mode only, for example a host URL parameter
that `host.js` reads. Check with the user first: the glow is part of the
look.

## Rules for this project

- **Don't touch macOS behaviour.** Keep Windows changes inside the Windows code
  paths of `overlay_native.py` (and `laser_overlay.py` arguments if needed).
- Don't change the orientation math, and don't smooth the laser (see DEVLOG).
- No build step. Libraries are vendored or come from `requirements-desktop.txt`.
- Python-side Windows code uses `ctypes` plus pythonnet (already loaded by
  pywebview). `before_show` runs on the GUI thread: the only safe place for
  WinForms calls. `shown` runs on a worker thread: only plain Win32 calls on
  the saved hwnd there.
- Update `tests/test_overlay_native.py`. It tests the Windows setup against a
  fake Win32 API (`WindowsSetup` class). Add a test for each new mode.
- Tests: `py -m unittest discover -s tests -p "test_*.py"`. If Node is
  installed, also `node tests/host_harness.js --check` and
  `node tests/phone_flow_test.js`. (`tests/run_all.sh` needs a POSIX shell,
  e.g. Git Bash.)
- **Commit every step** that works, with a clear message, ending with the
  Co-Authored-By line Claude Code gives you. Pushing to `origin main` is
  allowed. The GitHub Pages phone page rebuilds from it, but these changes are
  launcher-only.
- When it works, update `DEVLOG.md` (Windows section: what works, the chosen
  mode and why, and the status line saying it's untested on Windows) and the
  Windows rows of the README's Troubleshooting table.

## Done when

- [ ] `py laser_overlay.py --test-pattern` with the default mode passes every
      point on the test card: see-through, clicks pass, corners in place,
      clean glow, not in the taskbar or Alt-Tab.
- [ ] The real overlay: QR card over the desktop, calibration, laser over a
      fullscreen PowerPoint slideshow, clicker mode clicks the app underneath.
- [ ] Second monitor (`--display 1`) and 125% / 150% scaling, if available.
- [ ] Tests pass, committed and pushed, DEVLOG and README updated.
