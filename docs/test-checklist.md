# Manual test checklist

The automated tests (`sh tests/run_all.sh`) cover the logic. These checks need real hardware. Before testing, redeploy `phone.html`, `phone.js` and `phone.css` to the HTTPS host, then restart the launcher.

## 1. Windows overlay (do this first)

Install: `py -m pip install -r requirements-desktop.txt`

1. Run `py laser_overlay.py --test-pattern`. Expect:
   - [ ] The desktop is visible around the card, and faintly through it.
   - [ ] The four yellow corner marks sit exactly in the corners of the monitor.
   - [ ] Clicks and scrolling anywhere (even on the card) reach the window underneath.
   - [ ] The dots glow softly, with no black or grey square around them.
   - [ ] No taskbar button, and not listed in Alt-Tab.
   - [ ] The overlay stays on top when you click other windows.
2. If the background is solid black or grey, try `--win-transparency colorkey`, then `none`, and note what each looks like.
3. Run with `--display 1` on a second monitor, if you have one.
4. Change display scaling (Settings › Display › Scale, 100% / 125% / 150%) and check that the corners still line up.
5. Start a PowerPoint slideshow, then run the launcher. Is the overlay visible above it?
6. Real run: `py laser_overlay.py --phone-url https://…/phone.html`. Scan the QR code, calibrate, and use the laser.

## 2. Put-down pause (any OS, real phone)

- [ ] The Pause button hides the laser and shows the teal centre target. The panel stays hidden in the overlay.
- [ ] Resume: point at the centre, tap. The laser lands where you point (check the corners too).
- [ ] Auto-pause: put the phone down firmly on a table. It should pause within about 0.5 s.
- [ ] Auto-pause: lay it down gently and flat. It should pause after about 1.5 s.
- [ ] Hand-held pointing for a few minutes, including holding very steady: no false pauses.
- [ ] The Auto-pause toggle survives a page reload.
- [ ] Recalibrate from the paused state works.

If auto-pause misfires or misses, the thresholds are in `PUTDOWN` at the top of `phone.js`. Note what happened, e.g. "paused while holding still" or "didn't pause on a soft table".

## 3. Clicker mode (desktop launcher)

macOS: the first switch to Clicker opens the Accessibility prompt. Grant it to the terminal app, then switch again.

- [ ] **Switch to clicker** only appears in the launcher, not in the browser host (`index.html`).
- [ ] Hold Move: the cursor goes where the laser would. Release: it stays.
- [ ] Left tap = click; double tap = double-click (e.g. open a file or select a word).
- [ ] Right tap opens a context menu.
- [ ] Press Left, move the phone, release: drags (e.g. a window or a text selection).
- [ ] The ⇕ strip scrolls; drag up scrolls the content down.
- [ ] Small targets (e.g. toolbar icons) can be hit; the cursor doesn't jump on tap.
- [ ] Lock the phone or switch apps while holding Left: the button releases.
- [ ] Pause and Resume work in clicker mode.
- [ ] **Switch to laser** brings the laser spot back.
- [ ] Windows: clicks work in normal apps. Admin apps are expected to ignore them.

Smoothing feel: if it's too laggy or too jittery, try `?mouse_smoothing=0` on the host URL for comparison, and report which feels better.
