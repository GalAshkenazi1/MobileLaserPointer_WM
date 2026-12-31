# CLAUDE.md: Phone Laser Pointer

Read this first. `DEVLOG.md` has the full internals (protocol, maths, per-OS
window details). This file covers the rules, the decisions behind them, what is
fragile, and what has never been tested.

## What it is

A phone becomes a laser pointer or mouse for a computer screen. `phone.html`
streams `deviceorientation` over PeerJS/WebRTC to a host page (`host.js`), which
maps it onto the screen with a 5-point homography. The host page runs either
in a browser tab (`index.html`) or in `laser_overlay.py`, a pywebview window
that is transparent, always on top and click-through, on macOS and Windows.
Python only serves files, sets up the native window and injects mouse input.
All logic is in the page.

## Branches: `develop` for work, `main` for releases

- **Work on `develop`, always.** Commit and push there.
- **`main` is release-only and leaves out every dev-only file**: this file,
  `DEVLOG.md`, `docs/*.md` (plans, specs, handoffs, the test checklist) and
  `scripts/`. The list is in `.release-exclude`. `main` keeps the code, the
  tests, `README.md` and `docs/images/` (the README's screenshots).
- **Release** with `sh scripts/release.sh` (on a clean `develop`), then
  `git push origin main develop`; or use `--push`. The script adds one commit to
  `main` containing develop's tree minus the excluded paths.
- **Release only when the user asks.** `main` is what users clone, and GitHub
  Pages serves the shared phone page from `main`. Every launcher in the world
  points its phones there by default, so a release goes live for everyone in
  about a minute.
- **Never commit to `main` by hand. Never merge `main` into `develop`, or
  `develop` into `main`.** The release commits aren't in develop's history, on
  purpose. A fix for `main` goes on `develop`, followed by a new release.
- **`README.md` is identical on both branches.** It must not link to dev-only
  files, because those links would break on `main`. A new dev-only file goes
  in `.release-exclude`.
- **Testing phone changes before a release:** push `develop`, then run
  `python3 laser_overlay.py --phone-url https://raw.githack.com/GalAshkenazi1/MobileLaserPointer_WM/<full-sha>/phone.html`.
  Use the full commit sha, not the branch name: githack caches branch URLs.
  The phone caches too: close the tab and rescan.
- Remote: `origin` = `https://github.com/GalAshkenazi1/MobileLaserPointer_WM.git`
  (the user's public fork). The user has allowed pushing.

### Releasing, step by step

1. **Before:** the user has asked for a release. `develop` is committed and
   pushed, and `sh tests/run_all.sh` passes. Phone page changes were tried on a
   real phone through the githack link above. Protocol changes are additive
   only, because launchers that haven't updated will talk to the new phone
   page.
2. **Run:** `sh scripts/release.sh --push` on `develop`. It refuses to run on
   another branch or with uncommitted changes. If `main` already matches, it
   does nothing. It stops if the release would lose `README.md`, the launcher,
   the phone page or the screenshots, which means a `.release-exclude` mistake.
3. **Check:** `git ls-tree -r --name-only origin/main` lists no dev-only file.
   After about a minute, GitHub Pages has rebuilt:
   `https://galashkenazi1.github.io/MobileLaserPointer_WM/phone.html` returns
   200, and `.../DEVLOG.md` returns 404.
4. **Tell the user** it's live: phones that had the page open should close the
   tab and rescan, and computers update with `git pull` on `main`.

A release commit on `main` reads `Release develop <short-sha>` plus that
commit's subject, so `git log main` shows which `develop` commit each release
came from.

## Working with this user

- **Commit every step**, with a clear message.
- For bigger work: plan first, then stop and review with the user after each
  step. For UI: show mockups or screenshots and get a choice before building.
- There is a Windows PC with its own Claude session. Work that needs Windows
  is handed over as a note in `docs/` (see `docs/windows-transparency-handoff.md`
  and `docs/handoff-windows-and-exit-button.md`), and the PC session writes one
  back.
- Users must be able to just clone and run (`python3 laser_overlay.py`;
  Windows `py laser_overlay.py`). The first run sets up `.venv` by itself.
  Keep it that way.

## Rules (decisions already made, don't undo)

- **Orientation maths is frozen**: `euler2quaternion`, the per-connection
  baseline, `upLocal`, `CALIBRATION_TIME_MS`, fixed `t1`. It is faithful to
  the reference client. The pause correction is applied *after* it.
- **The laser is never smoothed, averaged or gated.** The user likes the raw
  jitter. Only clicker mode smooths (One-Euro) and freezes around clicks.
- **No build step, no CDN.** Third-party code is vendored in `vendor/`, and
  pages use relative paths.
- **The protocol is additive only.** New message types; both sides ignore
  types they don't know. The phone shows only the controls the host lists in
  `host_info.features`. Old launchers keep talking to the newest phone page.
- **Spot colour is set in JS** (`background`, `boxShadow`), not through CSS
  variables inside gradients: WebKit doesn't re-evaluate those.
- **Clicker taps never move the cursor.** A press only makes it follow after
  `HOLD_TO_MOVE_MS` (250 ms); until then the heartbeat says `follow:false`.
  The user asked for this because tapping tilts the phone. Don't make taps
  follow again.
- **Clicker ordering:** at most one `mouse_frame` call in flight; batch events in
  order. pywebview runs js_api calls on separate threads, so a reordered
  button-up would leave a button stuck.
- **Fixed-height remote:** every section of the phone remote has a fixed
  height, so changing text never moves the buttons. Keep it that way when
  adding text.
- **Keep the credits.** Daniel Anderson created the project
  (https://github.com/AndersonDaniel/MobileLaserPointer), showed it to the
  user (Gal Ashkenazi) and let Gal run with it; this repo is Gal's fork.
  The README has a credit line under the intro (links to both GitHub
  profiles only) and a Credits section at the end. That section holds the
  original repo link, the lasers-in-space reference and the vendored
  libraries. The user trims it by hand, so keep its wording. Each source file
  starts with one line: "Phone Laser Pointer: created by Daniel Anderson
  (https://github.com/AndersonDaniel), extended by Gal Ashkenazi
  (https://github.com/GalAshkenazi1)." HTML pages also have
  `<meta name="author">`. Give new source files the same line. The original
  repo has no license, so don't add one without both of them.
- **Never commit `desktop-config.json`**: it's gitignored and held a private
  URL.

## Critical points (things that bit us)

- **Exit button / js_api:** never close the window inside a js_api call.
  pywebview returns each call's result with `evaluate_js`, which waits with no
  timeout for the run loop; once the window is closed the launcher hangs on a
  spinning cursor (macOS). `exit_overlay` closes it 0.2 s after returning.
- **macOS threads:** AppKit only on the main thread (`before_show`, or
  `AppHelper.callAfter`). The hit-test poller uses the window rect cached on
  the main thread.
- **Windows threads:** `before_show` runs on the GUI thread, so WinForms is
  safe there. Other pywebview events run on worker threads, where only plain
  Win32 calls on the saved hwnd are allowed.
- **The Windows 11 system backdrop** made the overlay solid grey; the fix is
  `DWMWA_SYSTEMBACKDROP_TYPE = DWMSBT_NONE`. The layered style and colour key
  were never the problem.
- **Windows focus:** pywebview activates the form, so the launcher hands the
  focus back (`_win_give_back_focus`).
- **`--win-transparency colorkey` has no Exit button**, because a colour-keyed
  window stays click-through. This was the Windows session's call, not the
  user's; quit with Ctrl+C there.
- **`easy_drag=False`**, or clicking Exit starts pywebview's window drag.
- **Motion permission is per website on iPhone.** A githack test link is a
  new site, so iOS asks again. Without permission, no motion data reaches the
  host, every fit fails, and calibration loops (2026-12-31: this was the
  cause, though the user first thought they had allowed it). The host
  says "No motion data is coming from the phone". The phone shows a
  **Motion off** state that calibration can't overwrite, plus an ⓘ help
  sheet (iPhone / Android steps). The iPhone help steps (quit Safari to be
  asked again) are not verified on every iOS version. githack also shows an
  "External Content Notice" first: tap **Open the page**.
- **Debugging the launcher in-process:** it re-runs itself inside `.venv` as a
  child. Set `LASER_OVERLAY_BOOTSTRAPPED=1` and run `.venv/bin/python` to stay
  in one process (needed for monkey-patching or thread dumps).
- **Launching the overlay puts a real window on the user's screen.** Say so
  before doing it.
- After `host.js`/`host.css` changes, restart the launcher (the page is cached).
- **Headless Chrome screenshots:** minimum window width is about 500 px; virtual
  time doesn't advance Web Animations, so pause them and set `currentTime`.
- **Windows PC quirks:** `core.autocrlf=true` makes
  `node tests/host_harness.js --check` fail on CRLF only. `python3` there is
  the Store stub, so use `py -m unittest discover -s tests -p "test_*.py"`.

## Verify

```sh
sh tests/run_all.sh                           # everything: Node + stdlib Python
node tests/host_harness.js <name> --update    # after an intended host change; inspect the diff first
```

The tests use fakes for PeerJS, the DOM, pywebview and Win32. Real hardware
checks are in `docs/test-checklist.md`.

## Not tested (as far as the notes record)

- **Windows:** a second monitor (`--display 1`), 150% scaling, Windows 10,
  and clicker mode. Tested so far: Windows 11 at 125% on one monitor,
  including laser with a phone, PowerPoint slideshow, and Exit.
- **macOS:** apps in fullscreen spaces are only partly covered
  (`--screensaver-level` helps; accepted for now).
- **Linux:** no native window setup at all (no click-through, no always on
  top); never run.
- **Auto-pause thresholds** (`PUTDOWN` in `phone.js`) are first guesses, not
  tuned on real phones.
- **Several phones at once:** only covered by the host harness. The
  calibration markers are shared, and only one phone can own clicker mode.
- **Windows clicker into admin (elevated) apps** silently fails (UIPI);
  expected, documented.
- **Known minors:** the Windows hit poller rebuilds its ctypes api 20 times a
  second. A phone connecting while the cursor rests on Exit leaves a dead click
  for about 0.3 s.
