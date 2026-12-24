"""Tests for mouse_backend.py (pure logic + MouseApi with a recording backend).

Run: python3 -m unittest discover -s tests -p 'test_*.py'
"""

import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import mouse_backend as mb  # noqa: E402


class RecordingBackend:
    def __init__(self):
        self.log = []

    def status(self, prompt=False):
        return {"available": True, "message": "", "prompt": prompt}

    def move(self, x, y, held):
        self.log.append(("move", round(x, 3), round(y, 3), tuple(sorted(held))))

    def button(self, name, down, x, y):
        self.log.append(("down" if down else "up", name, round(x, 3), round(y, 3)))

    def scroll(self, lines, x, y):
        self.log.append(("scroll", lines))


class FakeClock:
    def __init__(self):
        self.t = 100.0

    def __call__(self):
        return self.t


RECT = (100, 50, 1001, 501)  # (w-1, h-1) = (1000, 500): easy numbers


class Mapping(unittest.TestCase):
    def test_uv_to_screen_corners_and_clamp(self):
        self.assertEqual(mb.uv_to_screen(0, 0, RECT), (100, 50))
        self.assertEqual(mb.uv_to_screen(1, 1, RECT), (1100, 550))
        self.assertEqual(mb.uv_to_screen(0.5, 0.25, RECT), (600, 175))
        self.assertEqual(mb.uv_to_screen(-3, 7, RECT), (100, 550))

    def test_windows_absolute_spans_virtual_desktop(self):
        virtual = (-1920, 0, 3840, 1080)  # second monitor left of the primary
        self.assertEqual(mb.win_absolute(-1920, 0, virtual), (0, 0))
        self.assertEqual(mb.win_absolute(1919, 1079, virtual), (65535, 65535))
        nx, ny = mb.win_absolute(0, 540, virtual)
        self.assertAlmostEqual(nx, 32776, delta=2)
        self.assertAlmostEqual(ny, 32797, delta=2)
        self.assertEqual(mb.win_absolute(99999, -5, virtual), (65535, 0))

    def test_click_counter(self):
        c = mb.ClickCounter(interval=0.4, distance=6)
        self.assertEqual(c.press("left", 0.0, 10, 10), 1)
        self.assertEqual(c.press("left", 0.3, 12, 11), 2, "double click")
        self.assertEqual(c.press("left", 0.6, 12, 11), 3, "triple click")
        self.assertEqual(c.current("left"), 3)
        self.assertEqual(c.press("left", 1.5, 12, 11), 1, "too slow")
        self.assertEqual(c.press("left", 1.6, 40, 11), 1, "too far")
        self.assertEqual(c.press("right", 1.7, 40, 11), 1, "other button")


class Api(unittest.TestCase):
    def setUp(self):
        self.backend = RecordingBackend()
        self.clock = FakeClock()
        self.rect = RECT
        self.api = mb.MouseApi(self.backend, lambda: self.rect, clock=self.clock, start_watchdog=False)

    def test_move_then_events_in_order(self):
        self.api.mouse_frame(0.5, 0.5, [["down", "left"], ["scroll", 2], ["up", "left"]])
        self.assertEqual(self.backend.log, [
            ("move", 600, 300, ()),
            ("down", "left", 600, 300),
            ("scroll", 2),
            ("up", "left", 600, 300),
        ])

    def test_drag_reports_held_buttons(self):
        self.api.mouse_frame(0.1, 0.1, [["down", "left"]])
        self.api.mouse_frame(0.2, 0.1, [])
        self.assertEqual(self.backend.log[-1], ("move", 300, 100, ("left",)))

    def test_same_position_not_resent(self):
        self.api.mouse_frame(0.5, 0.5, [])
        self.api.mouse_frame(0.5, 0.5, [])
        self.api.mouse_frame(None, None, [])
        self.assertEqual(len(self.backend.log), 1)

    def test_events_without_position_use_last_position(self):
        self.api.mouse_frame(0.0, 1.0, [])
        self.api.mouse_frame(None, None, [["down", "right"]])
        self.assertEqual(self.backend.log[-1], ("down", "right", 100, 550))

    def test_duplicate_down_and_stray_up_ignored(self):
        self.api.mouse_frame(0.5, 0.5, [["up", "left"], ["down", "left"], ["down", "left"]])
        self.assertEqual([e for e in self.backend.log if e[0] in ("down", "up")],
                         [("down", "left", 600, 300)])

    def test_bad_events_ignored(self):
        self.api.mouse_frame(None, None, [["down", "middle"], [], "x", ["scroll", 0], ["nope"]])
        self.assertEqual(self.backend.log, [])

    def test_release_all(self):
        self.api.mouse_frame(0.5, 0.5, [["down", "left"], ["down", "right"]])
        self.api.mouse_frame(None, None, [["release_all"]])
        self.assertEqual(self.backend.log[-2:], [("up", "left", 600, 300), ("up", "right", 600, 300)])
        self.api.mouse_release_all()
        self.assertEqual(len(self.backend.log), 5, "nothing left to release")

    def test_watchdog_releases_after_silence(self):
        self.api.mouse_frame(0.5, 0.5, [["down", "left"]])
        self.clock.t += mb.WATCHDOG_TIMEOUT_S - 0.1
        self.api._check_watchdog()
        self.assertNotIn(("up", "left", 600, 300), self.backend.log)
        self.clock.t += 0.2
        self.api._check_watchdog()
        self.assertEqual(self.backend.log[-1], ("up", "left", 600, 300))

    def test_watchdog_quiet_without_buttons(self):
        self.api.mouse_frame(0.5, 0.5, [])
        self.clock.t += 60
        self.api._check_watchdog()
        self.assertEqual(len(self.backend.log), 1)

    def test_no_overlay_rect_skips_move(self):
        self.rect = None
        self.api.mouse_frame(0.5, 0.5, [["down", "left"]])
        self.assertEqual(self.backend.log, [("down", "left", 0, 0)])

    def test_status_passes_prompt(self):
        self.assertTrue(self.api.mouse_status(True)["prompt"])

    def test_js_exposes_only_public_methods(self):
        public = sorted(n for n in dir(self.api) if not n.startswith("_"))
        self.assertEqual(public, ["mouse_frame", "mouse_release_all", "mouse_status"])


class Backends(unittest.TestCase):
    def test_null_backend(self):
        b = mb.NullBackend("nope")
        self.assertEqual(b.status(), {"available": False, "message": "nope"})

    def test_create_backend_on_this_os(self):
        backend = mb.create_backend()
        self.assertTrue(hasattr(backend, "status"))

    def test_windows_button_flags(self):
        self.assertEqual(mb.WIN_BUTTON_FLAGS[("left", True)], mb.MOUSEEVENTF_LEFTDOWN)
        self.assertEqual(mb.WIN_BUTTON_FLAGS[("right", False)], mb.MOUSEEVENTF_RIGHTUP)


if __name__ == "__main__":
    unittest.main()
