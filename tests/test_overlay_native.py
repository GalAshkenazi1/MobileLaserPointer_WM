"""Tests for overlay_native.py. Windows code paths run against a recording
fake of the Win32 API, so they can be checked on any OS.

Run: python3 -m unittest discover -s tests -p 'test_*.py'
"""

import os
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

    def fire(self):
        for fn in self.handlers:
            fn()


def fake_window(hwnd=0x1234):
    handle = types.SimpleNamespace(ToInt64=lambda: hwnd)
    return types.SimpleNamespace(
        events=types.SimpleNamespace(before_show=FakeEvent(), shown=FakeEvent()),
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
    gdi32 = types.SimpleNamespace(CreateRectRgn=FakeFn(log, "CreateRectRgn", 77),
                                  DeleteObject=FakeFn(log, "DeleteObject"))
    dwmapi = types.SimpleNamespace(DwmEnableBlurBehindWindow=FakeFn(log, "DwmEnableBlurBehindWindow", 0))

    class BB:
        pass

    ctypes_stub = types.SimpleNamespace(byref=lambda x: x)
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

    def test_none_mode_only_places_window(self):
        before, _ = self.run_setup("none")
        self.assertEqual(self.calls(before, "SetWindowLong"), [])
        self.assertEqual(self.calls(before, "SetLayeredWindowAttributes"), [])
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

    def test_http_phone_url_rejected(self):
        with mock.patch("sys.stderr"), self.assertRaises(SystemExit):
            self.parse(["--phone-url", "http://example.com/phone.html"])


if __name__ == "__main__":
    unittest.main()
