# Phone Laser Pointer, created by Daniel Anderson (https://github.com/AndersonDaniel/MobileLaserPointer).
# Written for the fork by Gal Ashkenazi (https://github.com/GalAshkenazi1/MobileLaserPointer_WM).
"""Per-OS native setup for the transparent laser overlay window.

The overlay must be: transparent, frameless, always on top, click-through,
not in the app switcher, never stealing focus, and sized to one monitor.
pywebview cannot do all of that portably, so this module applies the native
window flags after pywebview creates the window.

Entry points used by laser_overlay.py:
  prepare_process()            call once before webview.start()
  configure_window(window, a)  hook into window.events (before_show + shown)
  display_rects()              monitors, main display first, as (x, y, w, h)
                               in the coordinate space mouse injection uses
  overlay_rect()               the overlay window's actual rectangle in that
                               same space (clicker mode maps the page onto it)
  set_hit_rect(rect)           the one page area that takes clicks (the QR
                               screen's Exit button), or None

Nothing here imports platform modules at import time, so the file loads on
every OS.
"""

import sys
import threading
import time

IS_MAC = sys.platform == "darwin"
IS_WINDOWS = sys.platform == "win32"

# Windows transparency strategies, selectable with --win-transparency.
# WebView2 draws through DirectComposition on top of the form, so its
# transparent pixels show whatever the form's own surface holds. Both real
# modes also turn off the Windows 11 system backdrop (see
# _win_disable_system_backdrop), which otherwise fills that surface grey.
#   dwm      per-pixel alpha via DWM blur-behind with an empty region (what
#            Tauri does for transparent WebView2 windows). Default.
#   colorkey the form background RGB COLOR_KEY is keyed out by a layered
#            colour key. Alternative if `dwm` misbehaves on some system.
#   none     pywebview defaults only (diagnostics).
WIN_TRANSPARENCY_MODES = ("dwm", "colorkey", "none")
COLOR_KEY_RGB = (1, 0, 1)

KEEP_ON_TOP_INTERVAL_S = 2.0
HIT_POLL_INTERVAL_S = 0.05

# The single overlay window, filled in by configure_window's hooks.
_overlay = {}


def prepare_process():
    """Process-wide setup that must happen before any window exists."""
    if IS_WINDOWS:
        _win_enable_dpi_awareness()


def display_rects():
    """Monitors as (x, y, width, height), main display first.

    Windows: physical pixels (process is per-monitor DPI aware), the space of
    SetWindowPos and SendInput. macOS: global points with a top-left origin,
    the space of Quartz mouse events.
    """
    if IS_WINDOWS:
        return _win_monitor_rects()
    if IS_MAC:
        return _mac_display_rects()
    return []


def overlay_rect():
    """Overlay window rectangle (x, y, w, h) in mouse coordinates, or None.

    Uses the window's real frame rather than the display's: macOS, for one,
    keeps the window below the menu bar, so the two differ.
    """
    if IS_WINDOWS and _overlay.get("hwnd"):
        api = _win_api()
        r = api["wintypes"].RECT()
        if api["user32"].GetWindowRect(_overlay["hwnd"], api["ctypes"].byref(r)):
            return (r.left, r.top, r.right - r.left, r.bottom - r.top)
        return None
    if IS_MAC and _overlay.get("native") is not None:
        try:
            return _mac_quartz_rect(_overlay["native"].frame())
        except Exception:
            return _overlay.get("mac_rect")
    return None


def set_hit_rect(rect):
    """rect: (x, y, w, h, scale) in page CSS px with scale = devicePixelRatio,
    or None. While the cursor is inside it the overlay takes clicks; it stays
    click-through everywhere else. A poller thread (macOS, Windows) applies it."""
    _overlay["hit_rect"] = tuple(rect) if rect else None


def hit_test(cursor, window_rect, rect, os_scale):
    """Is cursor (overlay_rect() space) inside the page rect? os_scale turns
    CSS px into that space: devicePixelRatio on Windows, 1 on macOS."""
    if rect is None or window_rect is None or cursor is None:
        return False
    x, y, w, h = rect[:4]
    left = window_rect[0] + x * os_scale
    top = window_rect[1] + y * os_scale
    return (left <= cursor[0] < left + w * os_scale
            and top <= cursor[1] < top + h * os_scale)


def _hit_poll_step(state, cursor, window_rect, set_click_through, os_scale_from_rect):
    """One poll: click-through unless the cursor is over the hit rect.
    Calls set_click_through(bool) only when the wanted state changes."""
    rect = state.get("hit_rect")
    scale = os_scale_from_rect(rect) if rect else 1
    want = not hit_test(cursor, window_rect, rect, scale)
    if want != state.get("click_through", True):
        set_click_through(want)
        state["click_through"] = want


def _start_hit_poller(state, get_cursor, get_window_rect, set_click_through,
                      os_scale_from_rect, alive):
    def poll():
        while alive():
            try:
                _hit_poll_step(state, get_cursor(), get_window_rect(),
                               set_click_through, os_scale_from_rect)
            except Exception as err:  # never let the poller die silently
                print("Exit button hit test failed: {}".format(err), file=sys.stderr)
                return
            time.sleep(HIT_POLL_INTERVAL_S)

    state["click_through"] = True
    threading.Thread(target=poll, daemon=True).start()


def configure_window(window, args):
    """Register native setup on pywebview window events."""
    if IS_MAC:
        window.events.before_show += lambda: _mac_configure(window, args)
    elif IS_WINDOWS:
        state = _overlay
        state.pop("previous_foreground", None)
        # before_show runs synchronously on the GUI thread, before the first
        # Show(): the safe place to touch the WinForms form.
        window.events.before_show += lambda: _win_before_show(window, args, state)
        # shown runs on a worker thread: only plain Win32 calls on the hwnd.
        window.events.shown += lambda: _win_after_show(state)
        if args.win_transparency != "none":
            # The form takes the focus as soon as it is created; remember who
            # had it now, while the launcher is the only thing running.
            state["previous_foreground"] = _win_api()["user32"].GetForegroundWindow()
            # loaded fires after the navigation that pywebview's hack
            # activates the form on (worker thread).
            window.events.loaded += lambda: _win_give_back_focus(_win_api(), state)
    else:
        print(
            "Native overlay flags are only implemented for macOS and Windows; "
            "the window may not be click-through or stay on top.",
            file=sys.stderr,
        )


# --------------------------------------------------------------------------
# macOS
# --------------------------------------------------------------------------

def _mac_configure(window, args):
    try:
        import AppKit
    except ImportError:
        print("AppKit is unavailable; running without native overlay tweaks.", file=sys.stderr)
        return

    native = window.native
    native.setOpaque_(False)
    native.setHasShadow_(False)
    native.setBackgroundColor_(AppKit.NSColor.clearColor())

    screensaver_level = getattr(AppKit, "NSScreenSaverWindowLevel", None)
    level = screensaver_level if args.screensaver_level and screensaver_level else AppKit.NSStatusWindowLevel
    native.setLevel_(level)

    # Let clicks pass through to whatever is underneath the overlay.
    native.setIgnoresMouseEvents_(True)

    # Appear over fullscreen spaces and stay put when spaces switch.
    behavior = (
        AppKit.NSWindowCollectionBehaviorCanJoinAllSpaces
        | AppKit.NSWindowCollectionBehaviorStationary
        | AppKit.NSWindowCollectionBehaviorIgnoresCycle
    )
    native.setCollectionBehavior_(behavior)

    screens = AppKit.NSScreen.screens()
    if screens and 0 <= args.display < len(screens):
        native.setFrame_display_(screens[args.display].frame(), True)

    # Show without stealing focus from the app underneath.
    native.orderFrontRegardless()

    _overlay["native"] = native
    _overlay["mac_rect"] = _mac_quartz_rect(native.frame())
    _mac_start_hit_poller(native)


def _mac_start_hit_poller(native):
    """Let the Exit button take clicks: setIgnoresMouseEvents_ is switched
    off while the cursor is over it (AppKit, so on the main thread)."""
    try:
        import Quartz
        from PyObjCTools import AppHelper
    except ImportError:
        return

    def cursor():
        point = Quartz.CGEventGetLocation(Quartz.CGEventCreate(None))
        return (point.x, point.y)  # global points, top-left origin

    def set_click_through(flag):
        AppHelper.callAfter(native.setIgnoresMouseEvents_, flag)

    # The window never moves: use the rect computed on the main thread rather
    # than reading AppKit (overlay_rect) from this worker thread.
    _start_hit_poller(_overlay, cursor, lambda: _overlay.get("mac_rect"), set_click_through,
                      lambda rect: 1, lambda: _overlay.get("native") is not None)


def _mac_quartz_rect(frame):
    """Cocoa frame (bottom-left origin) → Quartz rect (top-left origin)."""
    import AppKit
    primary_height = AppKit.NSScreen.screens()[0].frame().size.height
    top = primary_height - (frame.origin.y + frame.size.height)
    return (frame.origin.x, top, frame.size.width, frame.size.height)


def _mac_display_rects():
    """NSScreen order (main first) mapped to Quartz global display bounds."""
    try:
        import AppKit
        import Quartz
    except ImportError:
        return []
    rects = []
    for screen in AppKit.NSScreen.screens():
        display_id = screen.deviceDescription()["NSScreenNumber"]
        b = Quartz.CGDisplayBounds(display_id)
        rects.append((b.origin.x, b.origin.y, b.size.width, b.size.height))
    return rects


# --------------------------------------------------------------------------
# Windows
# --------------------------------------------------------------------------

GWL_EXSTYLE = -20
WS_EX_TRANSPARENT = 0x00000020
WS_EX_TOOLWINDOW = 0x00000080
WS_EX_APPWINDOW = 0x00040000
WS_EX_LAYERED = 0x00080000
WS_EX_NOACTIVATE = 0x08000000
LWA_COLORKEY = 0x1
LWA_ALPHA = 0x2
SWP_NOSIZE = 0x0001
SWP_NOMOVE = 0x0002
SWP_NOACTIVATE = 0x0010
SWP_FRAMECHANGED = 0x0020
SWP_NOOWNERZORDER = 0x0200
HWND_TOPMOST = -1
DWM_BB_ENABLE = 0x1
DWM_BB_BLURREGION = 0x2
DWMWA_SYSTEMBACKDROP_TYPE = 38
DWMSBT_NONE = 1
WIN11_FIRST_BUILD = 22000
MONITORINFOF_PRIMARY = 0x1


def overlay_exstyle(current):
    """Extended style for a click-through, no-activate, tool overlay.

    LAYERED + TRANSPARENT makes the window and its children invisible to
    hit-testing (clicks reach the app underneath). TOOLWINDOW without
    APPWINDOW keeps it out of the taskbar and Alt-Tab.
    """
    style = current | WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE
    return style & ~WS_EX_APPWINDOW


def order_displays(monitors):
    """[(rect, is_primary)] -> rects with the primary first, rest in order."""
    primary = [rect for rect, is_primary in monitors if is_primary]
    others = [rect for rect, is_primary in monitors if not is_primary]
    return primary + others


WEBVIEW2_CLIENT_ID = "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"


def win_webview2_version():
    """Installed WebView2 Runtime version from the registry, or None."""
    import winreg

    client = "Microsoft\\EdgeUpdate\\Clients\\" + WEBVIEW2_CLIENT_ID
    keys = [
        (winreg.HKEY_LOCAL_MACHINE, "SOFTWARE\\WOW6432Node\\" + client),
        (winreg.HKEY_LOCAL_MACHINE, "SOFTWARE\\" + client),
        (winreg.HKEY_CURRENT_USER, "Software\\" + client),
    ]
    for root, path in keys:
        try:
            with winreg.OpenKey(root, path) as key:
                version, _ = winreg.QueryValueEx(key, "pv")
                if version and version != "0.0.0.0":
                    return version
        except OSError:
            continue
    return None


def _win_api():
    import ctypes
    from ctypes import wintypes

    user32 = ctypes.windll.user32
    gdi32 = ctypes.windll.gdi32
    dwmapi = ctypes.windll.dwmapi

    # 64-bit Python needs the *Ptr variants for window longs.
    get_long = getattr(user32, "GetWindowLongPtrW", user32.GetWindowLongW)
    set_long = getattr(user32, "SetWindowLongPtrW", user32.SetWindowLongW)
    get_long.argtypes = [wintypes.HWND, ctypes.c_int]
    get_long.restype = ctypes.c_ssize_t
    set_long.argtypes = [wintypes.HWND, ctypes.c_int, ctypes.c_ssize_t]
    set_long.restype = ctypes.c_ssize_t

    user32.SetWindowPos.argtypes = [
        wintypes.HWND, wintypes.HWND, ctypes.c_int, ctypes.c_int,
        ctypes.c_int, ctypes.c_int, wintypes.UINT,
    ]
    user32.SetWindowPos.restype = wintypes.BOOL
    user32.SetLayeredWindowAttributes.argtypes = [
        wintypes.HWND, wintypes.COLORREF, wintypes.BYTE, wintypes.DWORD,
    ]
    user32.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
    user32.IsWindow.argtypes = [wintypes.HWND]
    user32.GetCursorPos.argtypes = [ctypes.POINTER(wintypes.POINT)]
    user32.GetForegroundWindow.restype = wintypes.HWND
    user32.SetForegroundWindow.argtypes = [wintypes.HWND]
    gdi32.CreateRectRgn.restype = wintypes.HRGN
    dwmapi.DwmSetWindowAttribute.argtypes = [
        wintypes.HWND, wintypes.DWORD, ctypes.c_void_p, wintypes.DWORD,
    ]
    dwmapi.DwmSetWindowAttribute.restype = ctypes.c_long
    gdi32.DeleteObject.argtypes = [wintypes.HGDIOBJ]

    class DWM_BLURBEHIND(ctypes.Structure):
        _fields_ = [
            ("dwFlags", wintypes.DWORD),
            ("fEnable", wintypes.BOOL),
            ("hRgnBlur", wintypes.HRGN),
            ("fTransitionOnMaximized", wintypes.BOOL),
        ]

    return {
        "ctypes": ctypes, "wintypes": wintypes, "user32": user32, "gdi32": gdi32,
        "dwmapi": dwmapi, "get_long": get_long, "set_long": set_long,
        "DWM_BLURBEHIND": DWM_BLURBEHIND,
    }


def _win_enable_dpi_awareness():
    """Per-monitor v2 so every coordinate is a physical pixel, falling back
    to older APIs on older Windows. pywebview's own later
    SetProcessDPIAware() call then becomes a harmless no-op."""
    import ctypes

    try:
        if ctypes.windll.user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4)):
            return
    except (AttributeError, OSError):
        pass
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(2)  # PROCESS_PER_MONITOR_DPI_AWARE
        return
    except (AttributeError, OSError):
        pass
    try:
        ctypes.windll.user32.SetProcessDPIAware()
    except (AttributeError, OSError):
        pass


def _win_monitor_rects():
    api = _win_api()
    ctypes, wintypes, user32 = api["ctypes"], api["wintypes"], api["user32"]

    class MONITORINFO(ctypes.Structure):
        _fields_ = [
            ("cbSize", wintypes.DWORD),
            ("rcMonitor", wintypes.RECT),
            ("rcWork", wintypes.RECT),
            ("dwFlags", wintypes.DWORD),
        ]

    monitors = []
    proc_type = ctypes.WINFUNCTYPE(
        wintypes.BOOL, wintypes.HMONITOR, wintypes.HDC,
        ctypes.POINTER(wintypes.RECT), wintypes.LPARAM,
    )

    def on_monitor(hmonitor, _hdc, _rect, _data):
        info = MONITORINFO()
        info.cbSize = ctypes.sizeof(MONITORINFO)
        if user32.GetMonitorInfoW(hmonitor, ctypes.byref(info)):
            r = info.rcMonitor
            monitors.append((
                (r.left, r.top, r.right - r.left, r.bottom - r.top),
                bool(info.dwFlags & MONITORINFOF_PRIMARY),
            ))
        return True

    user32.EnumDisplayMonitors(None, None, proc_type(on_monitor), 0)
    return order_displays(monitors)


def _win_before_show(window, args, state):
    api = _win_api()
    user32 = api["user32"]

    try:
        hwnd = int(window.native.Handle.ToInt64())
    except Exception as err:  # pythonnet missing or API changed
        print("Could not get the overlay window handle: {}".format(err), file=sys.stderr)
        return
    state["hwnd"] = hwnd

    rects = display_rects()
    if rects and 0 <= args.display < len(rects):
        state["rect"] = rects[args.display]
    elif rects:
        print("Display {} not found; using the main display.".format(args.display), file=sys.stderr)
        state["rect"] = rects[0]

    mode = args.win_transparency
    state["mode"] = mode
    if mode != "none":
        api["set_long"](hwnd, GWL_EXSTYLE, overlay_exstyle(api["get_long"](hwnd, GWL_EXSTYLE)))
        # A layered window draws nothing until its attributes are set.
        if mode == "colorkey":
            r, g, b = COLOR_KEY_RGB
            _win_set_form_backcolor(window, r, g, b)
            user32.SetLayeredWindowAttributes(hwnd, r | (g << 8) | (b << 16), 0, LWA_COLORKEY)
        else:
            # Under blur-behind, black GDI pixels have alpha 0 (see-through);
            # transparent WebView2 pixels show this background.
            _win_set_form_backcolor(window, 0, 0, 0)
            user32.SetLayeredWindowAttributes(hwnd, 0, 255, LWA_ALPHA)
            _win_enable_per_pixel_alpha(api, hwnd)
        _win_disable_system_backdrop(api, hwnd)

    _win_place(api, hwnd, state.get("rect"), SWP_FRAMECHANGED)
    _win_give_back_focus(api, state)


def _win_after_show(state):
    """WinForms re-centres the form on its first Show(); put it back over
    the chosen monitor and keep it above other topmost windows."""
    hwnd = state.get("hwnd")
    if not hwnd:
        return
    api = _win_api()
    _win_place(api, hwnd, state.get("rect"), 0)

    if state.get("keeper"):
        return

    def keep_on_top():
        while api["user32"].IsWindow(hwnd):
            time.sleep(KEEP_ON_TOP_INTERVAL_S)
            _win_place(api, hwnd, state.get("rect"), 0, only_if_moved=True)
            _win_give_back_focus(api, state)

    state["keeper"] = threading.Thread(target=keep_on_top, daemon=True)
    state["keeper"].start()

    if state.get("mode", "none") != "none":
        _win_start_hit_poller(api, state)


def _win_start_hit_poller(api, state):
    """Let the Exit button take clicks: WS_EX_TRANSPARENT is cleared while
    the cursor is over it. Plain Win32 on the saved hwnd (worker thread)."""
    hwnd = state["hwnd"]
    user32, wintypes, ctypes = api["user32"], api["wintypes"], api["ctypes"]

    def cursor():
        point = wintypes.POINT()
        if user32.GetCursorPos(ctypes.byref(point)):
            return (point.x, point.y)
        return None

    _start_hit_poller(state, cursor, overlay_rect,
                      lambda flag: _win_set_click_through(api, hwnd, flag),
                      lambda rect: rect[4], lambda: user32.IsWindow(hwnd))


def _win_set_click_through(api, hwnd, click_through):
    style = api["get_long"](hwnd, GWL_EXSTYLE)
    if click_through:
        style |= WS_EX_TRANSPARENT
    else:
        style &= ~WS_EX_TRANSPARENT
    api["set_long"](hwnd, GWL_EXSTYLE, style)


def _win_place(api, hwnd, rect, extra_flags, only_if_moved=False):
    user32 = api["user32"]
    flags = SWP_NOACTIVATE | SWP_NOOWNERZORDER | extra_flags
    if rect is None:
        user32.SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, flags | SWP_NOMOVE | SWP_NOSIZE)
        return
    x, y, w, h = rect
    if only_if_moved:
        current = api["wintypes"].RECT()
        if user32.GetWindowRect(hwnd, api["ctypes"].byref(current)) and (
            (current.left, current.top, current.right - current.left, current.bottom - current.top)
            == (x, y, w, h)
        ):
            # Right place: only re-assert topmost (cheap, no repaint).
            user32.SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, flags | SWP_NOMOVE | SWP_NOSIZE)
            return
    user32.SetWindowPos(hwnd, HWND_TOPMOST, int(x), int(y), int(w), int(h), flags)


def _win_enable_per_pixel_alpha(api, hwnd):
    """DwmEnableBlurBehindWindow with an empty region: enables per-pixel
    alpha for the window without actually blurring anything."""
    gdi32, dwmapi = api["gdi32"], api["dwmapi"]
    region = gdi32.CreateRectRgn(0, 0, -1, -1)
    try:
        bb = api["DWM_BLURBEHIND"]()
        bb.dwFlags = DWM_BB_ENABLE | DWM_BB_BLURREGION
        bb.fEnable = True
        bb.hRgnBlur = region
        bb.fTransitionOnMaximized = False
        result = dwmapi.DwmEnableBlurBehindWindow(hwnd, api["ctypes"].byref(bb))
        if result != 0:
            print("DwmEnableBlurBehindWindow failed (0x{:08x}); try --win-transparency colorkey."
                  .format(result & 0xFFFFFFFF), file=sys.stderr)
    finally:
        gdi32.DeleteObject(region)


def _win_give_back_focus(api, state):
    """Creating the form, and pywebview's transparent-window hack (Show() +
    Activate() on the first navigation), both take the focus despite
    WS_EX_NOACTIVATE. The overlay is click-through and not in Alt-Tab, so it
    should never be the foreground window: return the focus to the window
    that had it when the launcher started. Plain Win32, any thread."""
    previous, hwnd = state.get("previous_foreground"), state.get("hwnd")
    if not previous or not hwnd or previous == hwnd:
        return
    user32 = api["user32"]
    if user32.GetForegroundWindow() == hwnd:
        user32.SetForegroundWindow(previous)


def _win_disable_system_backdrop(api, hwnd):
    """Windows 11 paints a theme-coloured system backdrop (#202020 in dark
    mode, #F3F3F3 in light mode) under the window's content. It shows through
    every transparent WebView2 pixel, so the overlay looks solid grey however
    the layered window is set up. DWMSBT_NONE turns it off. Older Windows has
    no such backdrop and rejects the attribute, which is fine."""
    ctypes = api["ctypes"]
    value = ctypes.c_int(DWMSBT_NONE)
    result = api["dwmapi"].DwmSetWindowAttribute(
        hwnd, DWMWA_SYSTEMBACKDROP_TYPE, ctypes.byref(value), ctypes.sizeof(value))
    if result != 0 and _win_build() >= WIN11_FIRST_BUILD:
        print("Could not turn off the Windows 11 window backdrop (0x{:08x}); the overlay "
              "may show a solid grey background.".format(result & 0xFFFFFFFF), file=sys.stderr)


def _win_build():
    try:
        return sys.getwindowsversion().build
    except AttributeError:
        return 0


def _win_set_form_backcolor(window, r, g, b):
    """Set the WinForms form background (GUI thread only)."""
    try:
        from System.Drawing import Color  # pythonnet, loaded by pywebview
        window.native.BackColor = Color.FromArgb(255, r, g, b)
    except Exception as err:
        print("Could not set the overlay background colour: {}".format(err), file=sys.stderr)
