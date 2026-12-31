# Phone Laser Pointer, created by Daniel Anderson (https://github.com/AndersonDaniel/MobileLaserPointer).
# Written for the fork by Gal Ashkenazi (https://github.com/GalAshkenazi1/MobileLaserPointer_WM).
"""OS mouse control for clicker mode.

The host page (running in the overlay WebView) calls MouseApi through
pywebview's js_api bridge. The page owns all pointing maths; Python only turns
"cursor at (u, v) of the overlay window, these button/scroll events" into OS
input events.

Ordering: the page keeps at most one mouse_frame() call in flight, and each
call carries its events in order, so a button-up can never overtake its
button-down. A watchdog releases held buttons if the page stops calling.
"""

import sys
import threading
import time

IS_MAC = sys.platform == "darwin"
IS_WINDOWS = sys.platform == "win32"

WATCHDOG_TIMEOUT_S = 1.5   # no frame for this long while a button is held → release
DOUBLE_CLICK_S = 0.4       # macOS: presses this close together count as a multi-click
DOUBLE_CLICK_PX = 6
BUTTONS = ("left", "right")


def uv_to_screen(u, v, rect):
    """Normalized overlay position → global screen coordinates, clamped to
    the overlay rectangle (x, y, width, height)."""
    x, y, w, h = rect
    u = min(max(u, 0.0), 1.0)
    v = min(max(v, 0.0), 1.0)
    return (x + u * (w - 1), y + v * (h - 1))


# --------------------------------------------------------------------------
# Backends: move(x, y), button(name, down, x, y), scroll(lines), status()
# --------------------------------------------------------------------------

class NullBackend:
    def __init__(self, reason):
        self.reason = reason

    def status(self, prompt=False):
        return {"available": False, "message": self.reason}

    def move(self, x, y, held):
        pass

    def button(self, name, down, x, y):
        pass

    def scroll(self, lines, x, y):
        pass


class ClickCounter:
    """macOS apps detect double-clicks from the event's click state, which
    synthetic events must set themselves."""

    def __init__(self, interval=DOUBLE_CLICK_S, distance=DOUBLE_CLICK_PX):
        self.interval, self.distance = interval, distance
        self.last = None  # (name, time, x, y, count)

    def press(self, name, now, x, y):
        count = 1
        if self.last:
            lname, ltime, lx, ly, lcount = self.last
            if (lname == name and now - ltime <= self.interval
                    and abs(x - lx) <= self.distance and abs(y - ly) <= self.distance):
                count = lcount + 1
        self.last = (name, now, x, y, count)
        return count

    def current(self, name):
        return self.last[4] if self.last and self.last[0] == name else 1


class MacBackend:
    def __init__(self):
        import Quartz
        self.Q = Quartz
        self.clicks = ClickCounter()
        self._prompted = False

    def status(self, prompt=False):
        trusted = _mac_accessibility_trusted(prompt and not self._prompted)
        if prompt:
            self._prompted = True
        if trusted is False:
            return {
                "available": False,
                "message": "Allow mouse control: System Settings › Privacy & Security › "
                           "Accessibility › enable the app running the launcher "
                           "(Terminal, iTerm, VS Code…), then switch to Clicker again.",
            }
        return {"available": True, "message": ""}

    def _post(self, event_type, x, y, button, click_state=None):
        Q = self.Q
        event = Q.CGEventCreateMouseEvent(None, event_type, (x, y), button)
        if click_state is not None:
            Q.CGEventSetIntegerValueField(event, Q.kCGMouseEventClickState, click_state)
        Q.CGEventPost(Q.kCGHIDEventTap, event)

    def move(self, x, y, held):
        Q = self.Q
        # While a button is held, apps expect *dragged* events, not moves.
        if "left" in held:
            self._post(Q.kCGEventLeftMouseDragged, x, y, Q.kCGMouseButtonLeft)
        elif "right" in held:
            self._post(Q.kCGEventRightMouseDragged, x, y, Q.kCGMouseButtonRight)
        else:
            self._post(Q.kCGEventMouseMoved, x, y, Q.kCGMouseButtonLeft)

    def button(self, name, down, x, y):
        Q = self.Q
        if name == "left":
            kind = Q.kCGEventLeftMouseDown if down else Q.kCGEventLeftMouseUp
            button = Q.kCGMouseButtonLeft
        else:
            kind = Q.kCGEventRightMouseDown if down else Q.kCGEventRightMouseUp
            button = Q.kCGMouseButtonRight
        count = self.clicks.press(name, time.monotonic(), x, y) if down else self.clicks.current(name)
        self._post(kind, x, y, button, click_state=count)

    def scroll(self, lines, x, y):
        Q = self.Q
        # Positive `lines` scrolls the content down (like dragging up on a
        # touchscreen); Quartz wheel deltas are positive for scrolling up.
        event = Q.CGEventCreateScrollWheelEvent(None, Q.kCGScrollEventUnitLine, 1, -int(lines))
        Q.CGEventPost(Q.kCGHIDEventTap, event)


def _mac_accessibility_trusted(prompt):
    """True/False from AXIsProcessTrusted(WithOptions); None if unknown."""
    try:
        import ctypes
        ax = ctypes.cdll.LoadLibrary(
            "/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices")
        if prompt:
            import objc
            from Foundation import NSDictionary
            options = NSDictionary.dictionaryWithObject_forKey_(True, "AXTrustedCheckOptionPrompt")
            ax.AXIsProcessTrustedWithOptions.argtypes = [ctypes.c_void_p]
            ax.AXIsProcessTrustedWithOptions.restype = ctypes.c_bool
            return bool(ax.AXIsProcessTrustedWithOptions(objc.pyobjc_id(options)))
        ax.AXIsProcessTrusted.restype = ctypes.c_bool
        return bool(ax.AXIsProcessTrusted())
    except Exception:
        return None


# Windows SendInput
MOUSEEVENTF_MOVE = 0x0001
MOUSEEVENTF_LEFTDOWN = 0x0002
MOUSEEVENTF_LEFTUP = 0x0004
MOUSEEVENTF_RIGHTDOWN = 0x0008
MOUSEEVENTF_RIGHTUP = 0x0010
MOUSEEVENTF_WHEEL = 0x0800
MOUSEEVENTF_VIRTUALDESK = 0x4000
MOUSEEVENTF_ABSOLUTE = 0x8000
WHEEL_DELTA = 120
SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN = 76, 77, 78, 79

WIN_BUTTON_FLAGS = {
    ("left", True): MOUSEEVENTF_LEFTDOWN, ("left", False): MOUSEEVENTF_LEFTUP,
    ("right", True): MOUSEEVENTF_RIGHTDOWN, ("right", False): MOUSEEVENTF_RIGHTUP,
}


def win_absolute(x, y, virtual):
    """Pixel position → SendInput absolute coordinates (0..65535 across the
    whole virtual desktop). virtual = (left, top, width, height)."""
    vx, vy, vw, vh = virtual
    nx = int(round((x - vx) * 65535.0 / max(vw - 1, 1)))
    ny = int(round((y - vy) * 65535.0 / max(vh - 1, 1)))
    return (min(max(nx, 0), 65535), min(max(ny, 0), 65535))


class WindowsBackend:
    def __init__(self):
        import ctypes
        from ctypes import wintypes

        self.ctypes = ctypes
        self.user32 = ctypes.windll.user32

        class MOUSEINPUT(ctypes.Structure):
            _fields_ = [("dx", wintypes.LONG), ("dy", wintypes.LONG),
                        ("mouseData", wintypes.DWORD), ("dwFlags", wintypes.DWORD),
                        ("time", wintypes.DWORD), ("dwExtraInfo", ctypes.c_size_t)]

        class KEYBDINPUT(ctypes.Structure):
            _fields_ = [("wVk", wintypes.WORD), ("wScan", wintypes.WORD),
                        ("dwFlags", wintypes.DWORD), ("time", wintypes.DWORD),
                        ("dwExtraInfo", ctypes.c_size_t)]

        class HARDWAREINPUT(ctypes.Structure):
            _fields_ = [("uMsg", wintypes.DWORD), ("wParamL", wintypes.WORD),
                        ("wParamH", wintypes.WORD)]

        class _UNION(ctypes.Union):
            # All members, so sizeof(INPUT) matches what SendInput expects.
            _fields_ = [("mi", MOUSEINPUT), ("ki", KEYBDINPUT), ("hi", HARDWAREINPUT)]

        class INPUT(ctypes.Structure):
            _fields_ = [("type", wintypes.DWORD), ("u", _UNION)]

        self.INPUT = INPUT
        self.user32.SendInput.argtypes = [wintypes.UINT, ctypes.POINTER(INPUT), ctypes.c_int]
        self.user32.SendInput.restype = wintypes.UINT

    def status(self, prompt=False):
        return {"available": True, "message": ""}

    def _virtual_desktop(self):
        m = self.user32.GetSystemMetrics
        return (m(SM_XVIRTUALSCREEN), m(SM_YVIRTUALSCREEN),
                m(SM_CXVIRTUALSCREEN), m(SM_CYVIRTUALSCREEN))

    def _send(self, flags, dx=0, dy=0, data=0):
        event = self.INPUT()
        event.type = 0  # INPUT_MOUSE
        event.u.mi.dx, event.u.mi.dy = dx, dy
        event.u.mi.mouseData = data & 0xFFFFFFFF
        event.u.mi.dwFlags = flags
        self.user32.SendInput(1, self.ctypes.byref(event), self.ctypes.sizeof(self.INPUT))

    def move(self, x, y, held):
        nx, ny = win_absolute(x, y, self._virtual_desktop())
        self._send(MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, nx, ny)

    def button(self, name, down, x, y):
        self._send(WIN_BUTTON_FLAGS[(name, down)])

    def scroll(self, lines, x, y):
        # Positive `lines` scrolls content down; Windows wheel is positive up.
        self._send(MOUSEEVENTF_WHEEL, data=-int(lines) * WHEEL_DELTA)


def create_backend():
    try:
        if IS_MAC:
            return MacBackend()
        if IS_WINDOWS:
            return WindowsBackend()
    except Exception as err:
        return NullBackend("Mouse control unavailable: {}".format(err))
    return NullBackend("Clicker mode is only supported on macOS and Windows.")


# --------------------------------------------------------------------------
# The js_api object exposed to the page
# --------------------------------------------------------------------------

class MouseApi:
    """Methods callable from the page as window.pywebview.api.<name>()."""

    def __init__(self, backend, overlay_rect, clock=time.monotonic, start_watchdog=True):
        # Underscore attributes are not exposed to JavaScript.
        self._backend = backend
        self._overlay_rect = overlay_rect  # () -> (x, y, w, h) or None
        self._clock = clock
        self._lock = threading.Lock()
        self._held = set()
        self._last_pos = None
        self._last_frame = clock()
        if start_watchdog:
            threading.Thread(target=self._watchdog, daemon=True).start()

    def mouse_status(self, prompt=False):
        return self._backend.status(prompt=bool(prompt))

    def mouse_frame(self, u=None, v=None, events=None):
        """One frame: optional cursor position, then events in order.
        events: [["down"|"up", "left"|"right"], ["scroll", lines], ["release_all"]]
        """
        with self._lock:
            self._last_frame = self._clock()
            if u is not None and v is not None:
                rect = self._overlay_rect()
                if rect:
                    pos = uv_to_screen(float(u), float(v), rect)
                    if pos != self._last_pos:
                        self._backend.move(pos[0], pos[1], set(self._held))
                        self._last_pos = pos
            for event in events or []:
                self._apply(event)
        return True

    def mouse_release_all(self):
        with self._lock:
            self._release_all()
        return True

    # -- internals ---------------------------------------------------------

    def _apply(self, event):
        if not isinstance(event, (list, tuple)) or not event:
            return
        kind = event[0]
        x, y = self._last_pos or (0, 0)
        if kind in ("down", "up") and len(event) > 1 and event[1] in BUTTONS:
            name, down = event[1], kind == "down"
            if down == (name in self._held):
                return  # duplicate down / stray up: keep OS state consistent
            if down:
                self._held.add(name)
            else:
                self._held.discard(name)
            self._backend.button(name, down, x, y)
        elif kind == "scroll" and len(event) > 1:
            lines = int(event[1])
            if lines:
                self._backend.scroll(lines, x, y)
        elif kind == "release_all":
            self._release_all()

    def _release_all(self):
        x, y = self._last_pos or (0, 0)
        for name in sorted(self._held):
            self._backend.button(name, False, x, y)
        self._held.clear()

    def _check_watchdog(self):
        with self._lock:
            if self._held and self._clock() - self._last_frame > WATCHDOG_TIMEOUT_S:
                self._release_all()

    def _watchdog(self):
        while True:
            time.sleep(0.25)
            self._check_watchdog()
