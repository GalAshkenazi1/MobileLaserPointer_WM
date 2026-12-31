"""Tests for overlay_native.py. Windows code paths run against a recording
fake of the Win32 API, so they can be checked on any OS.

Run: python3 -m unittest discover -s tests -p 'test_*.py'
"""

import os
from pathlib import Path
import sys
import types
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import overlay_native as on  # noqa: E402


class FakeEvent:
    def __init__(self):
        self.handlers = []

    def __iadd__(self, fn):
        self.handlers.append(fn)
        return self

    def fire(self, *args):
        for fn in self.handlers:
            fn(*args)


def fake_window(hwnd=0x1234):
    handle = types.SimpleNamespace(ToInt64=lambda: hwnd)
    return types.SimpleNamespace(
        events=types.SimpleNamespace(before_show=FakeEvent(), shown=FakeEvent(), loaded=FakeEvent()),
        native=types.SimpleNamespace(Handle=handle),
    )


class FakeFn:
    def __init__(self, log, name, result=1):
        self.log, self.name, self.result = log, name, result

    def __call__(self, *args):
        self.log.append((self.name,) + args)
        return self.result(*args) if callable(self.result) else self.result


def fake_api(log, exstyle=0x100):
    names = ["SetWindowPos", "SetLayeredWindowAttributes", "GetWindowRect"]
    user32 = types.SimpleNamespace(**{n: FakeFn(log, n) for n in names})
    user32.IsWindow = lambda hwnd: False  # keeper thread exits immediately
    user32.GetForegroundWindow = FakeFn(log, "GetForegroundWindow", 0x9999)
    user32.SetForegroundWindow = FakeFn(log, "SetForegroundWindow")
    gdi32 = types.SimpleNamespace(CreateRectRgn=FakeFn(log, "CreateRectRgn", 77),
                                  DeleteObject=FakeFn(log, "DeleteObject"))
    dwmapi = types.SimpleNamespace(DwmEnableBlurBehindWindow=FakeFn(log, "DwmEnableBlurBehindWindow", 0),
                                   DwmSetWindowAttribute=FakeFn(log, "DwmSetWindowAttribute", 0))

    class BB:
        pass

    ctypes_stub = types.SimpleNamespace(byref=lambda x: x, sizeof=lambda x: 4,
                                        c_int=lambda v: types.SimpleNamespace(value=v))
    return {
        "ctypes": ctypes_stub, "wintypes": types.SimpleNamespace(RECT=object),
        "user32": user32, "gdi32": gdi32, "dwmapi": dwmapi,
        "get_long": FakeFn(log, "GetWindowLong", exstyle),
        "set_long": FakeFn(log, "SetWindowLong"),
        "DWM_BLURBEHIND": BB,
    }


class PureLogic(unittest.TestCase):
    def test_exstyle_adds_overlay_flags_and_drops_appwindow(self):
        style = on.overlay_exstyle(on.WS_EX_APPWINDOW | 0x100)
        for flag in (on.WS_EX_LAYERED, on.WS_EX_TRANSPARENT, on.WS_EX_TOOLWINDOW, on.WS_EX_NOACTIVATE):
            self.assertTrue(style & flag)
        self.assertFalse(style & on.WS_EX_APPWINDOW)
        self.assertTrue(style & 0x100, "unrelated bits are kept")

    def test_primary_display_first(self):
        rects = on.order_displays([((1920, 0, 1280, 1024), False),
                                   ((0, 0, 1920, 1080), True),
                                   ((-1600, 0, 1600, 900), False)])
        self.assertEqual(rects, [(0, 0, 1920, 1080), (1920, 0, 1280, 1024), (-1600, 0, 1600, 900)])

    def test_modes(self):
        self.assertEqual(on.WIN_TRANSPARENCY_MODES, ("dwm", "colorkey", "none"))


class WindowsSetup(unittest.TestCase):
    RECTS = [(0, 0, 1920, 1080), (1920, -200, 2560, 1440)]

    def run_setup(self, mode, display=1):
        log = []
        api = fake_api(log)
        window = fake_window()
        args = types.SimpleNamespace(display=display, win_transparency=mode, screensaver_level=False)
        with mock.patch.object(on, "IS_MAC", False), \
                mock.patch.object(on, "IS_WINDOWS", True), \
                mock.patch.object(on, "_win_api", lambda: api), \
                mock.patch.object(on, "display_rects", lambda: self.RECTS), \
                mock.patch.object(on, "_win_set_form_backcolor",
                                  lambda w, r, g, b: log.append(("BackColor", r, g, b))):
            on.configure_window(window, args)
            window.events.before_show.fire()
            before = list(log)
            window.events.shown.fire()
        self.window = window
        return before, log

    def calls(self, log, name):
        return [c for c in log if c[0] == name]

    def test_dwm_mode(self):
        before, log = self.run_setup("dwm")
        set_long = self.calls(before, "SetWindowLong")
        self.assertEqual(len(set_long), 1)
        self.assertEqual(set_long[0][1:3], (0x1234, on.GWL_EXSTYLE))
        self.assertTrue(set_long[0][3] & on.WS_EX_LAYERED and set_long[0][3] & on.WS_EX_TRANSPARENT)
        self.assertIn(("BackColor", 0, 0, 0), before)
        self.assertEqual(self.calls(before, "SetLayeredWindowAttributes"),
                         [("SetLayeredWindowAttributes", 0x1234, 0, 255, on.LWA_ALPHA)])
        self.assertEqual(len(self.calls(before, "DwmEnableBlurBehindWindow")), 1)
        self.assertEqual(len(self.calls(before, "DeleteObject")), 1, "region freed")

    def test_window_covers_chosen_display_and_is_topmost(self):
        before, log = self.run_setup("dwm", display=1)
        place = self.calls(before, "SetWindowPos")[-1]
        self.assertEqual(place[1:7], (0x1234, on.HWND_TOPMOST, 1920, -200, 2560, 1440))
        self.assertTrue(place[7] & on.SWP_NOACTIVATE)
        # Re-placed after the first Show() (WinForms re-centres it).
        after = log[len(before):]
        self.assertEqual(self.calls(after, "SetWindowPos")[0][3:7], (1920, -200, 2560, 1440))

    def test_unknown_display_falls_back_to_main(self):
        before, _ = self.run_setup("dwm", display=7)
        self.assertEqual(self.calls(before, "SetWindowPos")[-1][3:7], (0, 0, 1920, 1080))

    def test_colorkey_mode(self):
        before, _ = self.run_setup("colorkey")
        r, g, b = on.COLOR_KEY_RGB
        self.assertIn(("BackColor", r, g, b), before)
        self.assertEqual(self.calls(before, "SetLayeredWindowAttributes"),
                         [("SetLayeredWindowAttributes", 0x1234, r | (g << 8) | (b << 16), 0, on.LWA_COLORKEY)])
        self.assertEqual(self.calls(before, "DwmEnableBlurBehindWindow"), [])

    def backdrop_calls(self, log):
        return [(c[1], c[2], c[3].value) for c in self.calls(log, "DwmSetWindowAttribute")
                if c[2] == on.DWMWA_SYSTEMBACKDROP_TYPE]

    def test_system_backdrop_disabled_in_transparent_modes(self):
        # Windows 11 fills windows with a theme-coloured backdrop (#202020 in
        # dark mode) that hides the desktop behind transparent WebView2 pixels.
        for mode in ("dwm", "colorkey"):
            before, _ = self.run_setup(mode)
            self.assertEqual(self.backdrop_calls(before),
                             [(0x1234, on.DWMWA_SYSTEMBACKDROP_TYPE, on.DWMSBT_NONE)], mode)

    def test_activation_gives_focus_back(self):
        # pywebview's transparent-window hack calls form.Activate() on the
        # first navigation; the overlay must hand the focus straight back.
        log = []
        api = fake_api(log)
        foreground = [0x9999]  # the terminal / presentation, at launch
        api["user32"].GetForegroundWindow = lambda: foreground[0]
        api["user32"].SetForegroundWindow = lambda h: (log.append(("SetForegroundWindow", h)),
                                                       foreground.__setitem__(0, h))
        window = fake_window()
        args = types.SimpleNamespace(display=0, win_transparency="dwm", screensaver_level=False)
        with mock.patch.object(on, "IS_MAC", False), mock.patch.object(on, "IS_WINDOWS", True), \
                mock.patch.object(on, "_win_api", lambda: api), \
                mock.patch.object(on, "display_rects", lambda: self.RECTS), \
                mock.patch.object(on, "_win_set_form_backcolor", lambda *a: None):
            on.configure_window(window, args)
            foreground[0] = 0x1234  # creating the form took the focus
            window.events.before_show.fire()
            self.assertEqual(self.calls(log, "SetForegroundWindow"), [("SetForegroundWindow", 0x9999)])
            foreground[0] = 0x1234  # form.Activate() on the first navigation
            window.events.loaded.fire()
        self.assertEqual(len(self.calls(log, "SetForegroundWindow")), 2)
        self.assertEqual(foreground[0], 0x9999)

    def test_no_focus_handback_when_overlay_was_foreground(self):
        log = []
        api = fake_api(log)
        api["user32"].GetForegroundWindow = FakeFn(log, "GetForegroundWindow", 0x1234)
        window = fake_window()
        args = types.SimpleNamespace(display=0, win_transparency="dwm", screensaver_level=False)
        with mock.patch.object(on, "IS_MAC", False), mock.patch.object(on, "IS_WINDOWS", True), \
                mock.patch.object(on, "_win_api", lambda: api), \
                mock.patch.object(on, "display_rects", lambda: self.RECTS), \
                mock.patch.object(on, "_win_set_form_backcolor", lambda *a: None):
            on.configure_window(window, args)
            window.events.before_show.fire()
            window.events.loaded.fire()
        self.assertEqual(self.calls(log, "SetForegroundWindow"), [])

    def test_none_mode_leaves_focus_alone(self):
        before, _ = self.run_setup("none")
        self.assertEqual(self.calls(before, "GetForegroundWindow"), [])
        self.assertNotIn("previous_foreground", on._overlay)
        self.assertEqual(self.window.events.loaded.handlers, [])

    def test_none_mode_only_places_window(self):
        before, _ = self.run_setup("none")
        self.assertEqual(self.calls(before, "SetWindowLong"), [])
        self.assertEqual(self.calls(before, "SetLayeredWindowAttributes"), [])
        self.assertEqual(self.calls(before, "DwmSetWindowAttribute"), [])
        self.assertEqual(len(self.calls(before, "SetWindowPos")), 1)


class Dispatch(unittest.TestCase):
    def test_other_os_warns_without_hooks(self):
        window = fake_window()
        with mock.patch.object(on, "IS_MAC", False), mock.patch.object(on, "IS_WINDOWS", False), \
                mock.patch("sys.stderr") as err:
            on.configure_window(window, types.SimpleNamespace())
        self.assertEqual(window.events.before_show.handlers, [])
        self.assertTrue(err.write.called)


class LauncherArgs(unittest.TestCase):
    def parse(self, argv, config=None):
        import laser_overlay
        with mock.patch.object(sys, "argv", ["laser_overlay.py"] + argv):
            return laser_overlay.parse_args(config or {})

    def test_defaults(self):
        args = self.parse(["--phone-url", "https://example.com/phone.html"])
        self.assertEqual(args.win_transparency, "dwm")
        self.assertEqual(args.display, 0)

    def test_config_sets_transparency(self):
        args = self.parse(["--phone-url", "https://example.com/p.html"], {"win_transparency": "colorkey"})
        self.assertEqual(args.win_transparency, "colorkey")

    def test_test_pattern_needs_no_phone_url(self):
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("PHONE_URL", None)
            args = self.parse(["--test-pattern"])
        self.assertTrue(args.test_pattern)

    def test_phone_url_defaults_to_shared_page(self):
        import laser_overlay
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("PHONE_URL", None)
            args = self.parse([])
        self.assertEqual(args.phone_url, laser_overlay.DEFAULT_PHONE_URL)
        self.assertTrue(args.phone_url.startswith("https://"))

    def test_config_phone_url_overrides_default(self):
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("PHONE_URL", None)
            args = self.parse([], {"phone_url": "https://mine.example/phone.html"})
        self.assertEqual(args.phone_url, "https://mine.example/phone.html")

    def test_http_phone_url_rejected(self):
        with mock.patch("sys.stderr"), self.assertRaises(SystemExit):
            self.parse(["--phone-url", "http://example.com/phone.html"])


class FirstRunSetup(unittest.TestCase):
    """ensure_environment(): create .venv, install, relaunch, without network."""

    def setUp(self):
        import tempfile
        import laser_overlay
        self.lo = laser_overlay
        self.tmp = Path(tempfile.mkdtemp())
        self.venv = self.tmp / ".venv"
        req = self.tmp / "requirements-desktop.txt"
        req.write_text("pywebview>=5.0\n")
        self.patches = [
            mock.patch.object(laser_overlay, "VENV_DIR", self.venv),
            mock.patch.object(laser_overlay, "REQUIREMENTS_PATH", req),
            mock.patch.object(laser_overlay, "REQUIREMENTS_STAMP", self.venv / ".stamp"),
            mock.patch.dict(os.environ, {}, clear=False),
        ]
        for p in self.patches:
            p.start()
        os.environ.pop(laser_overlay.BOOTSTRAP_ENV, None)
        self.runs, self.calls = [], []

    def tearDown(self):
        import shutil
        for p in reversed(self.patches):
            p.stop()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def fake_run(self, cmd):
        self.runs.append(cmd)
        if cmd[1:3] == ["-m", "venv"]:  # pretend to create the venv
            python = self.lo.venv_python()
            python.parent.mkdir(parents=True, exist_ok=True)
            python.write_text("")

    def fake_call(self, cmd, env):
        self.calls.append((cmd, env))
        return 0

    def ensure(self, webview_available=False):
        with mock.patch.object(self.lo, "have_webview", return_value=webview_available), \
                mock.patch("builtins.print"):
            try:
                self.lo.ensure_environment(run=self.fake_run, call=self.fake_call)
            except SystemExit as exit_:
                return exit_.code
        return None

    def test_first_run_creates_venv_installs_and_relaunches(self):
        with mock.patch.object(sys, "argv", ["laser_overlay.py", "--display", "1"]):
            code = self.ensure()
        self.assertEqual(code, 0)
        self.assertEqual(self.runs[0][1:], ["-m", "venv", str(self.venv)])
        self.assertIn("pip", self.runs[1])
        cmd, env = self.calls[0]
        self.assertEqual(cmd[0], str(self.lo.venv_python()))
        self.assertEqual(cmd[2:], ["--display", "1"])
        self.assertEqual(env[self.lo.BOOTSTRAP_ENV], "1")

    def test_second_run_skips_install(self):
        self.ensure()
        self.runs.clear()
        self.ensure()
        self.assertEqual(self.runs, [])
        self.assertEqual(len(self.calls), 2)

    def test_changed_requirements_reinstall(self):
        self.ensure()
        self.lo.REQUIREMENTS_PATH.write_text("pywebview>=6.0\n")
        self.runs.clear()
        self.ensure()
        self.assertEqual(len(self.runs), 1)
        self.assertIn("pip", self.runs[0])

    def test_own_environment_with_webview_is_left_alone(self):
        self.assertIsNone(self.ensure(webview_available=True))
        self.assertEqual(self.runs + self.calls, [])

    def test_relaunched_child_does_not_loop(self):
        os.environ[self.lo.BOOTSTRAP_ENV] = "1"
        self.assertIsNone(self.ensure())
        self.assertEqual(self.runs + self.calls, [])

    def test_failed_install_exits_with_message(self):
        import subprocess

        def failing(cmd):
            raise subprocess.CalledProcessError(1, cmd)
        with mock.patch.object(self.lo, "have_webview", return_value=False), \
                mock.patch("builtins.print"), self.assertRaises(SystemExit) as ctx:
            self.lo.ensure_environment(run=failing, call=self.fake_call)
        self.assertEqual(ctx.exception.code, 1)
        self.assertEqual(self.calls, [])


if __name__ == "__main__":
    unittest.main()
