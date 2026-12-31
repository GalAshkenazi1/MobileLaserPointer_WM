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
        with mock.patch.dict(on._overlay, {}, clear=True), \
                mock.patch.object(on, "IS_MAC", False), \
                mock.patch.object(on, "IS_WINDOWS", True), \
                mock.patch.object(on, "_win_api", lambda: api), \
                mock.patch.object(on, "display_rects", lambda: self.RECTS), \
                mock.patch.object(on, "_win_set_form_backcolor",
                                  lambda w, r, g, b: log.append(("BackColor", r, g, b))):
            on.configure_window(window, args)
            window.events.before_show.fire()
            before = list(log)
            window.events.shown.fire()
            self.state = dict(on._overlay)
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
        self.assertNotIn("previous_foreground", self.state)
        self.assertEqual(self.window.events.loaded.handlers, [])

    def test_click_through_toggle_only_changes_transparent_bit(self):
        log = []
        api = fake_api(log, exstyle=on.overlay_exstyle(0x100))
        on._win_set_click_through(api, 0x1234, False)
        on._win_set_click_through(api, 0x1234, True)
        writes = [c[3] for c in self.calls(log, "SetWindowLong")]
        base = on.overlay_exstyle(0x100)
        self.assertEqual(writes, [base & ~on.WS_EX_TRANSPARENT, base])

    def test_hit_poller_started_after_show(self):
        with mock.patch.object(on, "_start_hit_poller") as start:
            self.run_setup("dwm")
        self.assertEqual(start.call_count, 1)

    def test_no_hit_poller_in_none_mode(self):
        with mock.patch.object(on, "_start_hit_poller") as start:
            self.run_setup("none")
        start.assert_not_called()

    def test_none_mode_only_places_window(self):
        before, _ = self.run_setup("none")
        self.assertEqual(self.calls(before, "SetWindowLong"), [])
        self.assertEqual(self.calls(before, "SetLayeredWindowAttributes"), [])
        self.assertEqual(self.calls(before, "DwmSetWindowAttribute"), [])
        self.assertEqual(len(self.calls(before, "SetWindowPos")), 1)


class HitRect(unittest.TestCase):
    SCREEN = (0, 0, 1920, 1080)

    def test_point_inside_rect(self):
        self.assertTrue(on.hit_test((100, 100), self.SCREEN, (80, 90, 40, 20, 1), 1))

    def test_point_outside_rect(self):
        self.assertFalse(on.hit_test((79, 100), self.SCREEN, (80, 90, 40, 20, 1), 1))
        self.assertFalse(on.hit_test((100, 110), self.SCREEN, (80, 90, 40, 20, 1), 1))

    def test_css_px_scaled_to_physical_px(self):
        rect = (80, 80, 40, 20, 1.25)  # physical 100..149 x 100..124
        self.assertTrue(on.hit_test((100, 100), self.SCREEN, rect, 1.25))
        self.assertTrue(on.hit_test((149, 124), self.SCREEN, rect, 1.25))
        self.assertFalse(on.hit_test((150, 100), self.SCREEN, rect, 1.25))
        self.assertFalse(on.hit_test((100, 125), self.SCREEN, rect, 1.25))

    def test_window_origin_is_added(self):
        window = (1920, -200, 2560, 1440)
        self.assertTrue(on.hit_test((2020, -100), window, (80, 90, 40, 20, 1), 1))
        self.assertFalse(on.hit_test((100, 100), window, (80, 90, 40, 20, 1), 1))

    def test_no_rect_never_hits(self):
        self.assertFalse(on.hit_test((100, 100), self.SCREEN, None, 1))

    def test_set_hit_rect_stores_rect(self):
        with mock.patch.dict(on._overlay, {}, clear=True):
            on.set_hit_rect((1, 2, 3, 4, 1.5))
            self.assertEqual(on._overlay["hit_rect"], (1, 2, 3, 4, 1.5))
            on.set_hit_rect(None)
            self.assertIsNone(on._overlay["hit_rect"])


class HitPoll(unittest.TestCase):
    """_hit_poll_step: switch click-through only on changes."""

    def setUp(self):
        self.calls = []
        self.state = {"click_through": True, "hit_rect": (80, 90, 40, 20, 1)}

    def step(self, cursor):
        on._hit_poll_step(self.state, cursor, (0, 0, 1920, 1080), self.calls.append, lambda r: 1)

    def test_entering_and_leaving_switch_once_each(self):
        self.step((0, 0))
        self.assertEqual(self.calls, [])
        self.step((100, 100))
        self.step((101, 100))
        self.assertEqual(self.calls, [False])
        self.step((0, 0))
        self.assertEqual(self.calls, [False, True])

    def test_rect_cleared_while_cursor_rests_on_button(self):
        # A phone connects while the cursor sits on the button: the overlay
        # must become click-through again without the cursor moving.
        self.step((100, 100))
        self.state["hit_rect"] = None
        self.step((100, 100))
        self.assertEqual(self.calls, [False, True])
        self.step((100, 100))
        self.assertEqual(self.calls, [False, True])

    def test_no_window_rect_means_click_through(self):
        self.step((100, 100))
        on._hit_poll_step(self.state, (100, 100), None, self.calls.append, lambda r: 1)
        self.assertEqual(self.calls, [False, True])


class MacHitPoller(unittest.TestCase):
    """macOS poller wiring, with fake Quartz / PyObjCTools modules."""

    def test_uses_cached_rect_and_main_thread_toggle(self):
        after = mock.Mock()
        quartz = types.SimpleNamespace(
            CGEventCreate=lambda _: "event",
            CGEventGetLocation=lambda _: types.SimpleNamespace(x=10.0, y=20.0))
        apphelper = types.SimpleNamespace(callAfter=after)
        pyobjctools = types.SimpleNamespace(AppHelper=apphelper)
        native = mock.Mock()
        modules = {"Quartz": quartz, "PyObjCTools": pyobjctools, "PyObjCTools.AppHelper": apphelper}
        with mock.patch.dict(sys.modules, modules), \
                mock.patch.dict(on._overlay, {"mac_rect": (0, 25, 1440, 875)}, clear=True), \
                mock.patch.object(on, "_start_hit_poller") as start, \
                mock.patch.object(on, "overlay_rect", side_effect=AssertionError("AppKit off the main thread")):
            on._mac_start_hit_poller(native)
            _state, get_cursor, get_window_rect, set_click_through, scale, _alive = start.call_args[0]
            self.assertEqual(get_cursor(), (10.0, 20.0))
            self.assertEqual(get_window_rect(), (0, 25, 1440, 875))
            set_click_through(False)
        after.assert_called_once_with(native.setIgnoresMouseEvents_, False)
        self.assertEqual(scale((1, 2, 3, 4, 2.0)), 1)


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


class LauncherApi(unittest.TestCase):
    """The js_api object the overlay page calls (window.pywebview.api)."""

    def setUp(self):
        import laser_overlay
        self.lo = laser_overlay
        self.window = mock.Mock()

    def test_exit_destroys_the_window(self):
        api = self.lo.OverlayApi(lambda: self.window)
        with mock.patch.object(self.lo.threading, "Timer") as timer:
            api.exit_overlay()
            # Not inside the call: pywebview still has to send the call's
            # result back to the page, and that needs the window's run loop.
            # (Destroying it first left the launcher hanging on macOS.)
            self.window.destroy.assert_not_called()
            delay, close = timer.call_args[0]
            self.assertGreater(delay, 0)
            self.assertTrue(timer.return_value.daemon)
            timer.return_value.start.assert_called_once_with()
            close()
        self.window.destroy.assert_called_once_with()

    def test_set_hit_rect_passes_rect_to_native(self):
        api = self.lo.OverlayApi(lambda: self.window)
        with mock.patch.object(on, "set_hit_rect") as native:
            api.set_hit_rect(1, 2, 3, 4, 1.5)
            api.set_hit_rect()
        self.assertEqual(native.call_args_list, [mock.call((1, 2, 3, 4, 1.5)), mock.call(None)])

    def test_plain_api_has_no_clicker_methods(self):
        # host.js turns clicker mode on when api.mouse_frame exists.
        api = self.lo.OverlayApi(lambda: self.window)
        self.assertFalse(hasattr(api, "mouse_frame"))

    def test_clicker_api_delegates_mouse_methods(self):
        mouse = mock.Mock()
        api = self.lo.ClickerOverlayApi(mouse, lambda: self.window)
        api.mouse_frame(0.5, 0.5, [["down", "left"]])
        api.mouse_status(True)
        api.mouse_release_all()
        mouse.mouse_frame.assert_called_once_with(0.5, 0.5, [["down", "left"]])
        mouse.mouse_status.assert_called_once_with(True)
        mouse.mouse_release_all.assert_called_once_with()
        with mock.patch.object(self.lo.threading, "Timer") as timer:
            api.exit_overlay()
            timer.call_args[0][1]()
        self.window.destroy.assert_called_once_with()


class JsApiChoice(unittest.TestCase):
    """make_js_api: which api object the overlay page gets."""

    def make(self, mouse_api, exit_button):
        import laser_overlay
        return laser_overlay.make_js_api(mouse_api, lambda: None, exit_button)

    def test_exit_button_with_clicker(self):
        api = self.make(mock.Mock(), True)
        self.assertTrue(hasattr(api, "exit_overlay") and hasattr(api, "mouse_frame"))

    def test_exit_button_without_clicker(self):
        api = self.make(None, True)
        self.assertTrue(hasattr(api, "exit_overlay"))
        self.assertFalse(hasattr(api, "mouse_frame"))

    def test_no_exit_button_keeps_plain_mouse_api(self):
        mouse = mock.Mock(spec=["mouse_frame", "mouse_status", "mouse_release_all"])
        self.assertIs(self.make(mouse, False), mouse)
        self.assertIsNone(self.make(None, False))

    def test_exit_button_off_only_for_windows_colorkey(self):
        import laser_overlay
        args = lambda mode: types.SimpleNamespace(win_transparency=mode)
        with mock.patch.object(on, "IS_WINDOWS", True):
            self.assertFalse(laser_overlay.exit_button_supported(args("colorkey")))
            self.assertTrue(laser_overlay.exit_button_supported(args("dwm")))
            self.assertTrue(laser_overlay.exit_button_supported(args("none")))
        with mock.patch.object(on, "IS_WINDOWS", False):
            self.assertTrue(laser_overlay.exit_button_supported(args("colorkey")))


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
