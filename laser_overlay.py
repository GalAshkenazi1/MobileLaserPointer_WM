#!/usr/bin/env python3
# Phone Laser Pointer. Created by Daniel Anderson (https://github.com/AndersonDaniel/MobileLaserPointer),
# extended by Gal Ashkenazi (https://github.com/GalAshkenazi1/MobileLaserPointer_WM).
"""Transparent overlay launcher (macOS and Windows) for the phone laser pointer.

The WebView runs the existing host logic unchanged. Python only:
  * serves this directory on 127.0.0.1 for the WebView,
  * opens a frameless/transparent always-on-top window,
  * makes that window click-through (see overlay_native.py for the per-OS
    window flags).

The phone client must be reachable at an HTTPS URL, because the Device
Orientation API requires a secure context. By default the shared copy on
GitHub Pages is used, so no hosting is needed.

First run: if pywebview is not importable, the launcher creates .venv next to
this file, installs requirements-desktop.txt into it and relaunches itself
there. Later runs reuse it (and reinstall only if the requirements change).
"""

import argparse
import http.server
import json
import os
import hashlib
import socketserver
import subprocess
import sys
import threading
from pathlib import Path
from urllib.parse import quote, urlparse

import mouse_backend
import overlay_native

APP_DIR = Path(__file__).resolve().parent
CONFIG_PATH = APP_DIR / "desktop-config.json"
VENV_DIR = APP_DIR / ".venv"
REQUIREMENTS_PATH = APP_DIR / "requirements-desktop.txt"
REQUIREMENTS_STAMP = VENV_DIR / ".laser-overlay-requirements"
BOOTSTRAP_ENV = "LASER_OVERLAY_BOOTSTRAPPED"
EXIT_DELAY_S = 0.2  # Exit button: time for the click's reply to reach the page

# The phone page is static and identical for everyone, so one shared HTTPS
# copy serves every launcher. Override with --phone-url, PHONE_URL or
# phone_url in desktop-config.json to use your own deployment.
DEFAULT_PHONE_URL = "https://galashkenazi1.github.io/MobileLaserPointer_WM/phone.html"


def venv_python(venv_dir=None):
    venv_dir = venv_dir or VENV_DIR
    if os.name == "nt":
        return venv_dir / "Scripts" / "python.exe"
    return venv_dir / "bin" / "python"


def have_webview():
    try:
        import webview  # noqa: F401
    except ImportError:
        return False
    return True


def requirements_digest():
    return hashlib.sha256(REQUIREMENTS_PATH.read_bytes()).hexdigest()


def ensure_environment(run=subprocess.check_call, call=subprocess.call):
    """Make sure pywebview is available, setting up .venv on the first run.

    Returns normally when this process can go on; otherwise relaunches the
    launcher inside .venv and exits with the child's exit code.
    """
    if os.environ.get(BOOTSTRAP_ENV):
        return  # We are the relaunched child: use whatever is installed.
    in_project_venv = Path(sys.prefix).resolve() == VENV_DIR.resolve()
    if not in_project_venv and have_webview():
        return  # The user manages their own environment.

    python = venv_python()
    try:
        if not python.exists():
            print("First run: setting up the launcher in .venv "
                  "(this takes a minute)...", flush=True)
            run([sys.executable, "-m", "venv", str(VENV_DIR)])
        digest = requirements_digest()
        stamp = REQUIREMENTS_STAMP.read_text().strip() if REQUIREMENTS_STAMP.exists() else ""
        if stamp != digest:
            print("Installing requirements...", flush=True)
            run([str(python), "-m", "pip", "install", "--disable-pip-version-check",
                 "-q", "-r", str(REQUIREMENTS_PATH)])
            REQUIREMENTS_STAMP.write_text(digest + "\n")
    except (OSError, subprocess.CalledProcessError) as err:
        print("Setup failed: {}".format(err), file=sys.stderr)
        print("Check your internet connection and run the launcher again, or "
              "install manually: python3 -m pip install -r requirements-desktop.txt",
              file=sys.stderr)
        sys.exit(1)

    env = dict(os.environ, **{BOOTSTRAP_ENV: "1"})
    try:
        code = call([str(python), str(APP_DIR / "laser_overlay.py")] + sys.argv[1:], env=env)
    except KeyboardInterrupt:
        code = 130
    sys.exit(code)


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass


class ThreadingHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True


class OverlayApi:
    """Methods the overlay page calls as window.pywebview.api.<name>().
    Underscore attributes are not exposed to JavaScript."""

    def __init__(self, window_getter):
        self._window = window_getter  # () -> the pywebview window, or None

    def exit_overlay(self):
        """The QR screen's Exit button: close the overlay, ending the launcher.

        The window closes a moment after this returns, not inside the call:
        pywebview sends each call's result back to the page with evaluate_js,
        which waits for the window's run loop. Closed first, that wait never
        ends, and on macOS the launcher hung on a spinning cursor."""
        window = self._window()
        if window is not None:
            timer = threading.Timer(EXIT_DELAY_S, window.destroy)
            timer.daemon = True
            timer.start()

    def set_hit_rect(self, x=None, y=None, w=None, h=None, scale=1):
        """Where the Exit button is (CSS px), or no args when it is hidden."""
        overlay_native.set_hit_rect(None if x is None else (x, y, w, h, scale))


class ClickerOverlayApi(OverlayApi):
    """OverlayApi plus clicker mode. host.js turns clicker mode on only when
    mouse_frame exists, so these live in a subclass."""

    def __init__(self, mouse_api, window_getter):
        super().__init__(window_getter)
        self._mouse = mouse_api

    def mouse_status(self, prompt=False):
        return self._mouse.mouse_status(prompt)

    def mouse_frame(self, u=None, v=None, events=None):
        return self._mouse.mouse_frame(u, v, events)

    def mouse_release_all(self):
        return self._mouse.mouse_release_all()


def exit_button_supported(args):
    """Windows colorkey mode can't make the button clickable: a colour-keyed
    window is hit-tested on its own surface, which is the key colour under
    the whole page, so it stays click-through. Show no button there."""
    return not (overlay_native.IS_WINDOWS and args.win_transparency == "colorkey")


def make_js_api(mouse_api, window_getter, exit_button):
    """The overlay page's window.pywebview.api (or None)."""
    if not exit_button:
        return mouse_api
    if mouse_api:
        return ClickerOverlayApi(mouse_api, window_getter)
    return OverlayApi(window_getter)


def load_config():
    if not CONFIG_PATH.exists():
        return {}
    try:
        data = json.loads(CONFIG_PATH.read_text())
        return data if isinstance(data, dict) else {}
    except (OSError, json.JSONDecodeError) as err:
        print("Warning: could not read {}: {}".format(CONFIG_PATH, err), file=sys.stderr)
        return {}


def parse_args(config):
    parser = argparse.ArgumentParser(
        description="Run the phone laser pointer as a transparent desktop overlay."
    )
    parser.add_argument(
        "--phone-url",
        default=os.environ.get("PHONE_URL") or config.get("phone_url") or DEFAULT_PHONE_URL,
        help="HTTPS URL of the hosted phone.html client (default: the shared "
             "GitHub Pages copy)",
    )
    parser.add_argument(
        "--display",
        type=int,
        default=int(config.get("display", 0)),
        help="Display index for the overlay (default: 0, the main display)",
    )
    parser.add_argument(
        "--screensaver-level",
        action="store_true",
        default=bool(config.get("screensaver_level", False)),
        help="macOS: use an even higher window level (helps over some fullscreen apps)",
    )
    parser.add_argument(
        "--win-transparency",
        choices=overlay_native.WIN_TRANSPARENCY_MODES,
        default=config.get("win_transparency", "dwm"),
        help="Windows: how the overlay is made see-through (default: dwm; "
             "try colorkey if the overlay shows a solid background)",
    )
    parser.add_argument(
        "--no-clicker",
        action="store_true",
        default=bool(config.get("no_clicker", False)),
        help="Disable clicker (mouse control) mode",
    )
    parser.add_argument(
        "--test-pattern",
        action="store_true",
        help="Show a transparency/click-through test page instead of the laser "
             "host (no phone needed)",
    )
    args = parser.parse_args()

    if args.test_pattern:
        return args

    if urlparse(args.phone_url).scheme != "https":
        parser.error("Phone URL must use HTTPS (required by Device Orientation API).")

    return args


def main():
    ensure_environment()
    config = load_config()
    args = parse_args(config)
    overlay_native.prepare_process()

    try:
        import webview
    except ImportError:
        print("pywebview is missing. Install it with: "
              "python3 -m pip install -r requirements-desktop.txt", file=sys.stderr)
        sys.exit(1)

    handler = lambda *a, **kw: QuietHandler(*a, directory=str(APP_DIR), **kw)
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as httpd:
        port = httpd.server_address[1]
        threading.Thread(target=httpd.serve_forever, daemon=True).start()

        if args.test_pattern:
            overlay_url = "http://127.0.0.1:{}/overlay-test.html".format(port)
            print("Showing the overlay test pattern on display {}. Close with Ctrl+C."
                  .format(args.display))
        else:
            overlay_url = (
                "http://127.0.0.1:{}/host-overlay.html?phone={}".format(
                    port, quote(args.phone_url, safe="")
                )
            )
            print("Laser overlay running on display {}.".format(args.display))
            print("Phone client: {}".format(args.phone_url))
        if overlay_native.IS_WINDOWS:
            print("Windows transparency mode: {}".format(args.win_transparency))

        # Clicker mode: the page drives the OS cursor through this js_api.
        mouse_api = None
        if not args.no_clicker and not args.test_pattern:
            mouse_api = mouse_backend.MouseApi(
                mouse_backend.create_backend(), overlay_native.overlay_rect)
            status = mouse_api.mouse_status()
            if not status["available"] and status["message"]:
                print("Clicker mode: " + status["message"], file=sys.stderr)

        window_ref = {}
        js_api = None if args.test_pattern else make_js_api(
            mouse_api, lambda: window_ref.get("window"), exit_button_supported(args))

        window = webview.create_window(
            "Phone Laser Overlay",
            overlay_url,
            width=800,
            height=600,
            frameless=True,
            easy_drag=False,  # the Exit button's click must not drag the overlay
            transparent=True,
            resizable=False,
            focus=False,
            shadow=False,
            on_top=True,
            background_color="#000000",
            js_api=js_api,
        )
        window_ref["window"] = window

        overlay_native.configure_window(window, args)
        window.events.closed += httpd.shutdown
        if mouse_api:
            # Never leave a mouse button held down behind us.
            window.events.closed += mouse_api.mouse_release_all

        if overlay_native.IS_WINDOWS and not overlay_native.win_webview2_version():
            # pywebview silently falls back to legacy MSHTML, which cannot run
            # WebRTC: the overlay would just sit on "Starting PeerJS…".
            print(
                "Warning: the Microsoft Edge WebView2 Runtime was not found. "
                "Install it from https://developer.microsoft.com/microsoft-edge/webview2/ "
                "if the overlay stays blank or never shows a QR code.",
                file=sys.stderr,
            )

        webview.start()


if __name__ == "__main__":
    main()
