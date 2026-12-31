// Phone Laser Pointer, created by Daniel Anderson (https://github.com/AndersonDaniel/MobileLaserPointer).
// Written for the fork by Gal Ashkenazi (https://github.com/GalAshkenazi1/MobileLaserPointer_WM).

// Exit button on the overlay's QR screen (host-overlay.html only).
// The overlay ignores clicks, so the launcher makes it take clicks only
// while the cursor is over the button: this script tells it where the
// button is (api.set_hit_rect), and nothing at all when it is hidden.
(function() {
    var POLL_MS = 250;
    var button = document.getElementById('exit-button');
    var lastSent; // JSON of the last rect sent

    function launcherApi() {
        var api = window.pywebview && window.pywebview.api;
        return api && typeof api.exit_overlay === 'function' ? api : null;
    }

    function sync() {
        var api = launcherApi();
        if (!api) return;
        document.body.classList.add('can-exit');

        var rect = null;
        if (document.body.classList.contains('awaiting-connection')) {
            var r = button.getBoundingClientRect();
            if (r.width > 0 && r.height > 0) {
                rect = [Math.floor(r.left), Math.floor(r.top), Math.ceil(r.width),
                        Math.ceil(r.height), window.devicePixelRatio || 1];
            }
        }
        var key = JSON.stringify(rect);
        if (key === lastSent) return;
        lastSent = key;
        if (rect) api.set_hit_rect(rect[0], rect[1], rect[2], rect[3], rect[4]);
        else api.set_hit_rect();
    }

    button.addEventListener('click', function() {
        var api = launcherApi();
        if (api) api.exit_overlay();
    });
    window.addEventListener('pywebviewready', sync);
    setInterval(sync, POLL_MS);
    sync();
})();
