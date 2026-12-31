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

- [ ] The **Laser / Clicker** switch only appears in the launcher, not in the browser host (`index.html`).
- [ ] Hold the centre button: the cursor goes where the laser would. Release: it stays.
- [ ] Double-tap the centre button = click. Double-tap and hold, move the phone, release: drags.
- [ ] Aim, let go, then tilt the phone away and double-tap (or tap L): the click lands where the cursor was, which doesn't jump.
- [ ] Holding the centre button starts moving the cursor after about a quarter second, and doesn't feel laggy.
- [ ] L tap = click; L tapped twice = double-click (e.g. open a file or select a word).
- [ ] R tap opens a context menu.
- [ ] Turning a thumb around the ring scrolls; clockwise scrolls down.
- [ ] Small targets (e.g. toolbar icons) can be hit; the cursor doesn't jump on tap.
- [ ] Lock the phone or switch apps while holding Left: the button releases.
- [ ] Pause and Resume work in clicker mode.
- [ ] Switching back to **Laser** brings the laser spot back.
- [ ] Windows: clicks work in normal apps. Admin apps are expected to ignore them.

Smoothing feel: if it's too laggy or too jittery, try `?mouse_smoothing=0` on the host URL for comparison, and report which feels better.

## 4. Phone remote UI (real phone)

- [ ] The remote sits under the right thumb; everything on it is reachable one-handed.
- [ ] **Use left hand** mirrors the layout, and it is still mirrored after reloading the page.
- [ ] **Color** opens the box; a tapped hue shows at once in the Color dot, the remote and the dot on screen. Done and tapping outside close it.
- [ ] Calibration: the map on the remote lights the same target as the screen.
- [ ] Double-tapping the centre button never zooms the page.
- [ ] Holding a button never opens the text-selection or copy menu.
- [ ] Auto-pause off: the Pause button turns light and the hint reminds you to pause by hand.
- [ ] Small phone (e.g. iPhone SE): nothing overlaps or is cut off.
- [ ] iPhone: tap Connect, then **Don't Allow** motion access. The remote shows **Motion off** with **Allow**, and keeps showing it while the screen calibrates. **Allow** asks again; allowing brings back **Mark**.
- [ ] Android: block **Motion sensors** for the site. Within about 3 s the remote shows **Motion off** with **Reload**. Allow them, tap **Reload**, and it calibrates.
- [ ] The **ⓘ** button opens the help on your phone's tab; the other tab, **Done** and tapping outside work. In left-handed mode it sits on the left.
- [ ] The red power button: one tap shows "Tap the red button again", which goes away after 3 s. Two taps: the phone shows **Off** and the screen shows the QR code again. **Turn on** reconnects.
- [ ] Quit the launcher (Ctrl+C): within about 5 s the phone shows **Screen closed**.
- [ ] **Use left hand**: the remote and buttons slide across instead of jumping.
- [ ] Auto-pause by putting the phone down: the remote does not move when the long message appears.
- [ ] Screen: the QR card and calibration targets match the phone (a dark disc with a dot in the phone's color).

