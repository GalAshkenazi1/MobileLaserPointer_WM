// Connection/orientation flow kept as close as possible to the reference:
// https://github.com/andersource/andersource.github.io/blob/master/static/lasers-in-space-client.html
// Laser calibration is layered on top; the orientation math is unchanged.

const WHEEL_SATURATION = 90;
const WHEEL_LIGHTNESS = 55;
const INITIAL_HUE = Math.random() * 360;

function hueColor(hue) {
    return 'hsl(' + Math.round(hue) + ', ' + WHEEL_SATURATION + '%, ' + WHEEL_LIGHTNESS + '%)';
}

function genIdAndColor() {
    return { color: hueColor(INITIAL_HUE) };
}

function hslToRgb(h, s, l) {
    function hue2rgb(p, q, t) {
        if (t < 0) t += 1;
        if (t > 1) t -= 1;
        if (t < 1 / 6) return p + (q - p) * 6 * t;
        if (t < 1 / 2) return q;
        if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
        return p;
    }

    if (s === 0) {
        var v = Math.round(l * 255);
        return [v, v, v];
    }

    var q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    var p = 2 * l - q;
    return [
        Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
        Math.round(hue2rgb(p, q, h) * 255),
        Math.round(hue2rgb(p, q, h - 1 / 3) * 255)
    ];
}

// --- Put-down detection ----------------------------------------------------
// A phone lying on a table is far stiller than any hand can hold it. We pause
// when the phone goes still right after an impact (the put-down jolt), or
// when it lies flat and stays very still for a while (a gentle put-down).
// Starting values; tune on real devices.
const PUTDOWN = {
    SPIKE_MS2: 12,            // linear acceleration (m/s²) counted as an impact
    SPIKE_WINDOW_MS: 1500,    // the stillness must begin within this long after it
    STILL_RATE_DEG_S: 2.5,    // rotation rate below this counts as "still"
    STILL_ACCEL_MS2: 0.8,     // ...and linear acceleration below this
    STILL_MS: 500,            // still this long after an impact → pause
    FLAT_GRAVITY_FRACTION: 0.97, // |z| share of gravity for "lying flat"
    FLAT_RATE_DEG_S: 0.8,     // stricter stillness for the no-impact path
    FLAT_STILL_MS: 1500,      // flat and this still this long → pause
    GRACE_AFTER_RESUME_MS: 2000 // ignore motion right after resuming
};
const GRAVITY_SMOOTHING = 0.1; // low-pass factor per sample (~150 ms at 60 Hz)

// Feed it devicemotion samples; returns true once when a put-down is seen.
function createPutDownDetector(config) {
    var lastSpike = -Infinity;
    var stillSince = null;
    var flatStillSince = null;
    var graceUntil = -Infinity;
    var gravityEstimate = null;

    function magnitude(v) {
        if (!v || v.x === null || v.x === undefined) return null;
        return Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
    }

    return {
        // Call after resuming so picking the phone up can't re-trigger.
        reset: function(now) {
            lastSpike = -Infinity;
            stillSince = null;
            flatStillSince = null;
            graceUntil = now + config.GRACE_AFTER_RESUME_MS;
        },

        // sample: {t, acceleration, accelerationIncludingGravity, rotationRate}
        update: function(sample) {
            var t = sample.t;
            if (t < graceUntil) return false;

            var g = sample.accelerationIncludingGravity;
            var withGravity = magnitude(g);
            if (withGravity !== null) {
                // Low-pass estimate of gravity, for devices that report no
                // gravity-free acceleration.
                if (!gravityEstimate) gravityEstimate = {x: g.x, y: g.y, z: g.z};
                gravityEstimate.x += GRAVITY_SMOOTHING * (g.x - gravityEstimate.x);
                gravityEstimate.y += GRAVITY_SMOOTHING * (g.y - gravityEstimate.y);
                gravityEstimate.z += GRAVITY_SMOOTHING * (g.z - gravityEstimate.z);
            }
            var linear = magnitude(sample.acceleration);
            if (linear === null && withGravity !== null) {
                linear = magnitude({
                    x: g.x - gravityEstimate.x,
                    y: g.y - gravityEstimate.y,
                    z: g.z - gravityEstimate.z
                });
            }
            var rr = sample.rotationRate;
            var rate = rr && rr.alpha !== null && rr.alpha !== undefined
                ? Math.sqrt(rr.alpha * rr.alpha + rr.beta * rr.beta + rr.gamma * rr.gamma)
                : null;
            if (linear === null || rate === null) return false;

            if (linear > config.SPIKE_MS2) lastSpike = t;

            var still = rate < config.STILL_RATE_DEG_S && linear < config.STILL_ACCEL_MS2;
            if (!still) stillSince = null;
            else if (stillSince === null) stillSince = t;

            var flat = withGravity > 1 &&
                Math.abs(g.z) / withGravity > config.FLAT_GRAVITY_FRACTION;
            var flatStill = flat && rate < config.FLAT_RATE_DEG_S && linear < config.STILL_ACCEL_MS2;
            if (!flatStill) flatStillSince = null;
            else if (flatStillSince === null) flatStillSince = t;

            var afterImpact = stillSince !== null &&
                t - stillSince >= config.STILL_MS &&
                stillSince - lastSpike <= config.SPIKE_WINDOW_MS;
            var restingFlat = flatStillSince !== null &&
                t - flatStillSince >= config.FLAT_STILL_MS;

            if (afterImpact || restingFlat) {
                // Fire once; require a fresh put-down for the next trigger.
                lastSpike = -Infinity;
                stillSince = null;
                flatStillSince = null;
                return true;
            }
            return false;
        }
    };
}

window.onload = function() {
    var noSleep = new NoSleep();
    var peer = new Peer();
    var self_data = genIdAndColor();
    document.body.setAttribute('style', 'background: ' + self_data.color);

    var connectButton = document.getElementById('connect');
    var changeColorButton = document.getElementById('change_color');
    var colorWheel = document.getElementById('color_wheel');
    var colorSwatch = document.getElementById('color_swatch');
    var colorDone = document.getElementById('color_done');
    var markButton = document.getElementById('mark_point');
    var laserButton = document.getElementById('hold_laser');
    var recalibrateButton = document.getElementById('recalibrate');
    var pauseButton = document.getElementById('pause');
    var resumeButton = document.getElementById('resume');
    var autoPauseButton = document.getElementById('auto_pause');
    var modeToggleButton = document.getElementById('mode_toggle');
    var moveButton = document.getElementById('hold_move');
    var leftButton = document.getElementById('btn_left');
    var rightButton = document.getElementById('btn_right');
    var scrollStrip = document.getElementById('scroll_strip');
    var status = document.getElementById('status');
    var hostId = window.location.hash.replace('#hid=', '');

    var conn = null;
    var calibrated = false;
    var paused = false;
    var laserActive = false;
    var laserInterval = null;
    var recalibRetry = null;
    var awaitingRecalibAck = false;
    var ackRetry = null;
    var resumeSeq = 0;
    // 'laser' or 'mouse' (clicker), as confirmed by the host.
    var outputMode = 'laser';
    // Clicker holds: 'move', 'left', 'right'. While any is held the cursor
    // follows the phone (same heartbeat as the laser).
    var clickerHolds = {};
    var clickerInterval = null;
    // Filled from the host's host_info; an older host sends none, so pause
    // controls stay hidden there.
    var hostFeatures = {};
    var putDownDetector = createPutDownDetector(PUTDOWN);
    var autoPause = true;
    try { autoPause = localStorage.getItem('autoPause') !== 'off'; } catch (e) {}

    if (!hostId) {
        status.textContent = 'Open this page using the QR code shown on the host.';
        return;
    }

    function send(payload) {
        if (conn && conn.open) conn.send(JSON.stringify(payload));
    }

    var selectedHue = INITIAL_HUE;
    var wheelBase = document.createElement('canvas');
    wheelBase.width = colorWheel.width;
    wheelBase.height = colorWheel.height;
    var baseCtx = wheelBase.getContext('2d');
    var wheelCtx = colorWheel.getContext('2d');

    function buildWheelBase() {
        var size = wheelBase.width;
        var image = baseCtx.createImageData(size, size);
        var center = size / 2;
        var radius = center;

        for (var y = 0; y < size; y++) {
            for (var x = 0; x < size; x++) {
                var dx = x - center;
                var dy = center - y;
                var distance = Math.sqrt(dx * dx + dy * dy);
                var offset = (y * size + x) * 4;

                if (distance > radius) {
                    image.data[offset + 3] = 0;
                    continue;
                }

                var hue = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360;
                var rgb = hslToRgb(
                    hue / 360,
                    WHEEL_SATURATION / 100,
                    WHEEL_LIGHTNESS / 100
                );
                image.data[offset] = rgb[0];
                image.data[offset + 1] = rgb[1];
                image.data[offset + 2] = rgb[2];
                image.data[offset + 3] = 255;
            }
        }

        baseCtx.putImageData(image, 0, 0);
    }

    function drawWheel() {
        var size = colorWheel.width;
        wheelCtx.clearRect(0, 0, size, size);
        wheelCtx.drawImage(wheelBase, 0, 0);

        var radians = selectedHue * Math.PI / 180;
        var distance = size * 0.44;
        var x = size / 2 + Math.cos(radians) * distance;
        var y = size / 2 - Math.sin(radians) * distance;

        wheelCtx.beginPath();
        wheelCtx.arc(x, y, 9, 0, Math.PI * 2);
        wheelCtx.lineWidth = 3;
        wheelCtx.strokeStyle = '#fff';
        wheelCtx.stroke();

        wheelCtx.beginPath();
        wheelCtx.arc(x, y, 4, 0, Math.PI * 2);
        wheelCtx.fillStyle = '#000';
        wheelCtx.fill();
    }

    function setLaserColor(color) {
        self_data.color = color;
        document.body.setAttribute('style', 'background: ' + color);
        colorSwatch.style.background = color;
        send({type: 'set_color', color: color});
    }

    function selectHue(hue) {
        selectedHue = (hue + 360) % 360;
        setLaserColor(hueColor(selectedHue));
        drawWheel();
    }

    function pickHueFromEvent(event) {
        var rect = colorWheel.getBoundingClientRect();
        var x = event.clientX - rect.left - rect.width / 2;
        var y = rect.height / 2 - (event.clientY - rect.top);

        if (Math.sqrt(x * x + y * y) > rect.width / 2 * 1.15) return;
        selectHue(Math.atan2(y, x) * 180 / Math.PI);
    }

    colorWheel.addEventListener('pointerdown', function(event) {
        event.preventDefault();
        pickHueFromEvent(event);
    });

    colorWheel.addEventListener('pointermove', function(event) {
        if (!event.buttons) return;
        event.preventDefault();
        pickHueFromEvent(event);
    });

    changeColorButton.addEventListener('click', function() {
        document.body.classList.add('wheel-open');
        drawWheel();
    });

    colorDone.addEventListener('click', function() {
        document.body.classList.remove('wheel-open');
    });

    buildWheelBase();
    colorSwatch.style.background = self_data.color;
    drawWheel();

    function startOrientationStream() {
        // t1 is intentionally fixed, exactly as in the reference implementation.
        // dt_ms therefore grows with time, which triggers the host's baseline on
        // the first sample after CALIBRATION_TIME_MS. Our laser calibration is
        // fitted on top of the resulting clone rotation.
        var t1 = new Date();
        window.addEventListener('deviceorientation', function(event) {
            var t2 = new Date();
            send({
                alpha: event.alpha,
                beta: event.beta,
                gamma: event.gamma,
                dt_ms: t2 - t1
            });
        }, true);
    }

    function stopLaser() {
        if (!laserActive) return;
        laserActive = false;
        if (laserInterval) {
            clearInterval(laserInterval);
            laserInterval = null;
        }
        laserButton.classList.remove('active');
        send({type: 'laser_off'});
    }

    function startLaser() {
        if (!calibrated || paused || laserActive) return;
        laserActive = true;
        laserButton.classList.add('active');
        send({type: 'laser_on'});
        // Heartbeat so the host can stop the laser if this tab sleeps or dies.
        laserInterval = setInterval(function() {
            send({type: 'laser_on'});
        }, 200);
    }

    function clickerHolding() {
        return Object.keys(clickerHolds).length > 0;
    }

    function clickerHoldStart(name, element) {
        if (!calibrated || paused || outputMode !== 'mouse' || clickerHolds[name]) return;
        var wasHolding = clickerHolding();
        clickerHolds[name] = true;
        element.classList.add('active');
        // Heartbeat first, so the host is already following when a button
        // press arrives.
        if (!wasHolding) {
            send({type: 'laser_on'});
            clickerInterval = setInterval(function() { send({type: 'laser_on'}); }, 200);
        }
        if (name !== 'move') send({type: 'btn', button: name, down: true});
    }

    function clickerHoldEnd(name, element) {
        if (!clickerHolds[name]) return;
        delete clickerHolds[name];
        element.classList.remove('active');
        if (name !== 'move') send({type: 'btn', button: name, down: false});
        if (!clickerHolding()) {
            if (clickerInterval) {
                clearInterval(clickerInterval);
                clickerInterval = null;
            }
            send({type: 'laser_off'});
        }
    }

    function releaseClicker() {
        clickerHoldEnd('left', leftButton);
        clickerHoldEnd('right', rightButton);
        clickerHoldEnd('move', moveButton);
    }

    // Everything that makes the host point or press: laser and clicker.
    function stopPointing() {
        stopLaser();
        releaseClicker();
    }

    function show(button, visible) {
        button.style.display = visible ? 'block' : 'none';
    }

    function enterCalibrationUi() {
        calibrated = false;
        paused = false;
        cancelAckRetry();
        stopPointing();
        document.body.classList.remove('clicker-mode');
        show(laserButton, false);
        show(modeToggleButton, false);
        show(recalibrateButton, false);
        show(pauseButton, false);
        show(resumeButton, false);
        show(autoPauseButton, false);
        show(markButton, true);
        markButton.textContent = 'Mark point 1/5';
    }

    function enterReadyUi() {
        calibrated = true;
        paused = false;
        stopPointing();
        var clicker = outputMode === 'mouse';
        document.body.classList.toggle('clicker-mode', clicker);
        show(markButton, false);
        show(resumeButton, false);
        show(laserButton, !clicker);
        show(changeColorButton, !clicker);
        show(modeToggleButton, !!hostFeatures.mouse);
        modeToggleButton.textContent = clicker ? 'Switch to laser' : 'Switch to clicker';
        show(recalibrateButton, true);
        show(pauseButton, !!hostFeatures.pause);
        show(autoPauseButton, !!hostFeatures.pause);
        status.textContent = clicker
            ? 'Clicker: hold Move (or Left/Right) to steer the cursor.'
            : 'Calibrated. Hold for laser.';
    }

    function enterPausedUi() {
        paused = true;
        stopPointing();
        document.body.classList.remove('clicker-mode');
        show(laserButton, false);
        show(modeToggleButton, false);
        show(pauseButton, false);
        show(markButton, false);
        show(resumeButton, true);
        show(recalibrateButton, true);
        show(autoPauseButton, true);
        status.textContent = 'Paused. Pick the phone up, point at the centre target, tap Resume.';
    }

    function renderAutoPause() {
        autoPauseButton.textContent = 'Auto-pause: ' + (autoPause ? 'on' : 'off');
        autoPauseButton.classList.toggle('off', !autoPause);
    }

    // Send `payload` and resend until the host replies with `ackType`, like
    // the recalibrate safety net. Only one such exchange runs at a time.
    function cancelAckRetry() {
        if (ackRetry) {
            clearInterval(ackRetry.timer);
            ackRetry = null;
        }
    }

    function sendUntilAck(payload, ackType, onGiveUp) {
        cancelAckRetry();
        send(payload);
        var attempts = 0;
        ackRetry = {
            ackType: ackType,
            timer: setInterval(function() {
                if (!conn || !conn.open || ++attempts > 5) {
                    cancelAckRetry();
                    if (onGiveUp) onGiveUp();
                    return;
                }
                send(payload);
            }, 400)
        };
    }

    function pause(reason) {
        if (!calibrated || paused || !hostFeatures.pause) return;
        enterPausedUi();
        if (reason === 'auto') {
            status.textContent = 'Put-down detected — paused. Point at the centre target, tap Resume.';
        }
        sendUntilAck({type: 'pause'}, 'paused');
    }

    function resume() {
        if (!paused) return;
        status.textContent = 'Resuming…';
        // The id lets the host apply each tap once: a delayed resend must
        // not re-anchor to wherever the phone points by then.
        resumeSeq++;
        sendUntilAck({type: 'resume_mark', id: resumeSeq}, 'resumed', function() {
            status.textContent = 'Host did not respond. Tap Resume again.';
        });
    }

    function handleMotion(event) {
        if (!autoPause || !calibrated || paused || laserActive || clickerHolding()) return;
        var fired = putDownDetector.update({
            t: performance.now(),
            acceleration: event.acceleration,
            accelerationIncludingGravity: event.accelerationIncludingGravity,
            rotationRate: event.rotationRate
        });
        if (fired) pause('auto');
    }

    // Motion feeds auto-pause only. On iOS, motion and orientation share one
    // permission, so asking after orientation was granted resolves without a
    // second prompt or user gesture. If refused, auto-pause stays off and
    // the Pause button still works.
    function startMotionStream() {
        requestMotionPermission().then(function(granted) {
            if (granted) window.addEventListener('devicemotion', handleMotion, true);
        });
    }

    function requestMotionPermission() {
        if (typeof DeviceMotionEvent === 'undefined') return Promise.resolve(false);
        if (typeof DeviceMotionEvent.requestPermission !== 'function') return Promise.resolve(true);
        return DeviceMotionEvent.requestPermission()
            .then(function(response) { return response === 'granted'; })
            .catch(function() { return false; });
    }

    function handleHostData(data) {
        if (typeof data === 'string') data = JSON.parse(data);
        if (!data || typeof data !== 'object') return;

        if (ackRetry && data.type === ackRetry.ackType) cancelAckRetry();

        if (data.type === 'host_info') {
            hostFeatures = (data.features && typeof data.features === 'object') ? data.features : {};
            if (!hostFeatures.mouse) outputMode = 'laser';
            if (calibrated && !paused) enterReadyUi();
        } else if (data.type === 'mode') {
            outputMode = data.mode === 'mouse' ? 'mouse' : 'laser';
            if (calibrated && !paused) enterReadyUi();
            if (data.message) status.textContent = data.message;
        } else if (data.type === 'paused') {
            // Host confirmed; UI is already in the paused state.
        } else if (data.type === 'resumed') {
            putDownDetector.reset(performance.now());
            enterReadyUi();
            status.textContent = 'Resumed. Hold for laser.';
        } else if (data.type === 'calibration_point') {
            // Host is driving calibration now; stop the resend safety net.
            awaitingRecalibAck = false;
            if (recalibRetry) {
                clearInterval(recalibRetry);
                recalibRetry = null;
            }
            enterCalibrationUi();
            markButton.textContent = 'Mark point ' + (data.index + 1) + '/5';
            status.textContent = 'Point at marker ' + (data.index + 1) + '/5, then tap Mark.';
        } else if (data.type === 'calibration_done') {
            putDownDetector.reset(performance.now());
            enterReadyUi();
        } else if (data.type === 'laser_off') {
            stopLaser();
        }
    }

    markButton.addEventListener('click', function() {
        if (calibrated) return;
        send({type: 'calibration_mark'});
    });

    function requestRecalibration() {
        awaitingRecalibAck = true;
        send({type: 'recalibrate'});

        // If the host misses the message, the Mark taps would be ignored and
        // no targets would appear. Resend until the host confirms with a
        // calibration_point message (cleared in handleHostData above).
        if (recalibRetry) clearInterval(recalibRetry);
        var attempts = 0;
        recalibRetry = setInterval(function() {
            if (!awaitingRecalibAck || !conn || !conn.open) {
                clearInterval(recalibRetry);
                recalibRetry = null;
                return;
            }
            if (++attempts > 8) {
                clearInterval(recalibRetry);
                recalibRetry = null;
                status.textContent = 'Host did not respond. Reconnect and try again.';
                return;
            }
            send({type: 'recalibrate'});
        }, 600);
    }

    recalibrateButton.addEventListener('click', function() {
        stopPointing();
        enterCalibrationUi();
        status.textContent = 'Recalibrating — point at marker 1/5.';
        requestRecalibration();
    });

    modeToggleButton.addEventListener('click', function() {
        var target = outputMode === 'mouse' ? 'laser' : 'mouse';
        stopPointing();
        status.textContent = target === 'mouse' ? 'Switching to clicker…' : 'Switching to laser…';
        sendUntilAck({type: 'mode', mode: target}, 'mode', function() {
            status.textContent = 'Host did not respond. Try again.';
        });
    });

    // Hold buttons capture their pointer, so a thumb drifting off the
    // button mid-drag does not release it; only lifting the finger does.
    [['move', moveButton], ['left', leftButton], ['right', rightButton]].forEach(function(entry) {
        var name = entry[0], element = entry[1];
        element.addEventListener('pointerdown', function(event) {
            event.preventDefault();
            if (element.setPointerCapture && event.pointerId !== undefined) {
                try { element.setPointerCapture(event.pointerId); } catch (e) {}
            }
            clickerHoldStart(name, element);
        });
        ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function(eventName) {
            element.addEventListener(eventName, function() { clickerHoldEnd(name, element); });
        });
        element.addEventListener('contextmenu', function(event) { event.preventDefault(); });
    });

    // Scroll strip: drag up to scroll the content down (like a touchscreen).
    var SCROLL_PX_PER_LINE = 24;
    var scrollLastY = null;
    var scrollCarry = 0;
    scrollStrip.addEventListener('pointerdown', function(event) {
        event.preventDefault();
        if (scrollStrip.setPointerCapture && event.pointerId !== undefined) {
            try { scrollStrip.setPointerCapture(event.pointerId); } catch (e) {}
        }
        scrollLastY = event.clientY;
        scrollCarry = 0;
        scrollStrip.classList.add('active');
    });
    scrollStrip.addEventListener('pointermove', function(event) {
        if (scrollLastY === null || outputMode !== 'mouse' || paused) return;
        scrollCarry += scrollLastY - event.clientY;
        scrollLastY = event.clientY;
        var lines = scrollCarry > 0
            ? Math.floor(scrollCarry / SCROLL_PX_PER_LINE)
            : Math.ceil(scrollCarry / SCROLL_PX_PER_LINE);
        if (lines) {
            scrollCarry -= lines * SCROLL_PX_PER_LINE;
            send({type: 'scroll', lines: lines});
        }
    });
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function(eventName) {
        scrollStrip.addEventListener(eventName, function() {
            scrollLastY = null;
            scrollStrip.classList.remove('active');
        });
    });

    pauseButton.addEventListener('click', function() { pause('button'); });
    resumeButton.addEventListener('click', resume);

    autoPauseButton.addEventListener('click', function() {
        autoPause = !autoPause;
        try { localStorage.setItem('autoPause', autoPause ? 'on' : 'off'); } catch (e) {}
        putDownDetector.reset(performance.now());
        renderAutoPause();
    });
    renderAutoPause();

    laserButton.addEventListener('pointerdown', function(event) {
        event.preventDefault();
        startLaser();
    });

    ['pointerup', 'pointercancel', 'pointerleave'].forEach(function(eventName) {
        laserButton.addEventListener(eventName, stopLaser);
    });

    laserButton.addEventListener('contextmenu', function(event) {
        event.preventDefault();
    });

    window.addEventListener('blur', stopPointing);
    window.addEventListener('pagehide', stopPointing);
    document.addEventListener('visibilitychange', function() {
        if (document.hidden) stopPointing();
    });

    peer.on('open', function(id) {
        status.textContent = 'Connecting to host…';
        conn = peer.connect(hostId);

        conn.on('open', function() {
            status.textContent = 'Connected. Tap Connect to begin.';
            connectButton.style.display = 'block';
            changeColorButton.style.display = 'block';

            connectButton.addEventListener('click', function() {
                noSleep.enable().catch(function() {});

                connectButton.style.display = 'none';
                send(self_data);

                if ( typeof( DeviceOrientationEvent ) !== "undefined"
                    && typeof( DeviceOrientationEvent.requestPermission ) === "function" ) {
                    DeviceOrientationEvent.requestPermission().then(response => {
                        if (response == 'granted') {
                            startOrientationStream();
                            startMotionStream();
                            status.textContent = 'Orientation active. Waiting for calibration…';
                        } else {
                            status.textContent = 'Orientation permission denied.';
                        }
                    }).catch(function(err) {
                        status.textContent = 'Could not get orientation permission.';
                        console.error(err);
                    });
                } else {
                    startOrientationStream();
                    startMotionStream();
                    status.textContent = 'Orientation active. Waiting for calibration…';
                }
            });
        });

        conn.on('data', handleHostData);

        conn.on('close', function() {
            stopPointing();
            status.textContent = 'Disconnected from host.';
        });

        conn.on('error', function(err) {
            status.textContent = 'Connection error: ' + err.type;
            console.error(err);
        });
    });

    peer.on('error', function(err) {
        status.textContent = 'PeerJS error: ' + err.type;
        console.error(err);
    });
}
