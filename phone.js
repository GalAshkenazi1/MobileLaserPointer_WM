// Connection/orientation flow kept as close as possible to the reference:
// https://github.com/andersource/andersource.github.io/blob/master/static/lasers-in-space-client.html
// Laser calibration is layered on top; the orientation math is unchanged.

const HUE_SATURATION = 90;
const HUE_LIGHTNESS = 55;
// The color box offers 12 hues, 30° apart; each phone starts on a random one
// so several phones are told apart on screen.
const HUE_STEPS = 12;
const HUE_NAMES = ['Red', 'Orange', 'Amber', 'Yellow', 'Lime', 'Green',
    'Teal', 'Cyan', 'Blue', 'Indigo', 'Violet', 'Pink'];
const INITIAL_HUE = Math.floor(Math.random() * HUE_STEPS) * (360 / HUE_STEPS);

function hueColor(hue) {
    return 'hsl(' + Math.round(hue) + ', ' + HUE_SATURATION + '%, ' + HUE_LIGHTNESS + '%)';
}

function hueGlow(hue) {
    return 'hsla(' + Math.round(hue) + ', ' + HUE_SATURATION + '%, ' + HUE_LIGHTNESS + '%, 0.33)';
}

function genIdAndColor() {
    return { color: hueColor(INITIAL_HUE) };
}

// Clicker double-tap on the centre button: a short tap, then a second press
// within DOUBLE_TAP_MS. The second press holds the left button, so a quick
// double-tap clicks and double-tap-and-hold drags.
const DOUBLE_TAP_MS = 300;
const TAP_MAX_MS = 250;
// Scroll ring: degrees of thumb travel per scroll line (clockwise = down).
const RING_DEG_PER_LINE = 15;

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
    var body = document.body;
    var rootStyle = document.documentElement.style;

    function $(id) { return document.getElementById(id); }

    var handToggle = $('hand_toggle');
    var handLabel = $('hand_label');
    var recalibrateButton = $('recalibrate');
    var changeColorButton = $('change_color');
    var autoPauseButton = $('auto_pause');
    var autoLabel = $('auto_label');
    var modeName = $('mode_name');
    var substatus = $('substatus');
    var modeLaserButton = $('mode_laser');
    var modeClickerButton = $('mode_clicker');
    var targets = [0, 1, 2, 3, 4].map(function(i) {
        return document.querySelector('#calib_map .t' + i);
    });
    var scrollRing = $('scroll_ring');
    var leftButton = $('btn_left');
    var rightButton = $('btn_right');
    var trigger = $('trigger');
    var triggerTitle = $('trigger_title');
    var triggerSub = $('trigger_sub');
    var status = $('status');
    var pauseButton = $('pause');
    var colorScrim = $('color_scrim');
    var colorDone = $('color_done');
    var hueGrid = $('hue_grid');
    var hostId = window.location.hash.replace('#hid=', '');

    var conn = null;
    // connecting → connect → waiting → calibrating → ready ⇄ paused
    var uiState = 'connecting';
    var calibrationIndex = 0;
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
    // Clicker holds by name ('move', 'left', 'right') → the element showing
    // it. While any is held the cursor follows the phone (laser heartbeat).
    var clickerHolds = {};
    var clickerInterval = null;
    var triggerHold = null;      // which hold the centre button started
    var triggerDownAt = 0;
    var lastTapUpAt = -Infinity; // end of the last short move tap
    // Filled from the host's host_info; an older host sends none, so pause
    // and clicker controls stay hidden there.
    var hostFeatures = {};
    var putDownDetector = createPutDownDetector(PUTDOWN);
    var autoPause = true;
    var leftHanded = false;
    try {
        autoPause = localStorage.getItem('autoPause') !== 'off';
        leftHanded = localStorage.getItem('hand') === 'left';
    } catch (e) {}

    function send(payload) {
        if (conn && conn.open) conn.send(JSON.stringify(payload));
    }

    function setStatus(text) {
        status.textContent = text;
    }

    // --- Screen states ---------------------------------------------------

    var STATES = ['connecting', 'connect', 'waiting', 'calibrating', 'ready', 'paused'];

    function defaultHint() {
        switch (uiState) {
            case 'connect': return 'Tap Connect, then allow motion access if asked.';
            case 'waiting': return 'Waiting for the screen to start calibration…';
            case 'calibrating': return 'Point at the lit target on the screen, then press Mark.';
            case 'paused': return 'Aim at the centre of the screen, then press Resume.';
            case 'ready':
                if (outputMode === 'mouse') return 'Turn the ring to scroll. Tap L or R to click.';
                return autoPause || !hostFeatures.pause
                    ? 'Hold the centre button to point.'
                    : 'Auto-pause is off. Tap Pause before you put the phone down.';
            default: return 'Connecting to the screen…';
        }
    }

    function render() {
        STATES.forEach(function(name) {
            body.classList.toggle('state-' + name, name === uiState);
        });
        var clicker = uiState === 'ready' && outputMode === 'mouse';
        body.classList.toggle('clicker-mode', clicker);
        body.classList.toggle('has-pause', !!hostFeatures.pause);
        body.classList.toggle('has-mouse', !!hostFeatures.mouse);
        body.classList.toggle('auto-off', !autoPause);
        body.classList.toggle('left-handed', leftHanded);

        var point = 'point ' + (calibrationIndex + 1) + ' of 5';
        var texts = {
            connecting: ['Connecting', 'Looking for the screen…', 'Wait', 'connecting…'],
            connect: ['Ready', 'Connected to the screen', 'Connect', 'tap to start'],
            waiting: ['Starting', 'Connected to the screen', 'Wait', 'starting…'],
            calibrating: ['Calibrating', 'Point ' + (calibrationIndex + 1) + ' of 5', 'Mark', point],
            ready: [clicker ? 'Clicker' : 'Laser', 'Connected to the screen', 'Hold',
                clicker ? 'double-tap to click' : 'to point'],
            paused: ['Paused', 'Still connected', 'Resume', 'when aimed']
        }[uiState];
        modeName.textContent = texts[0];
        substatus.textContent = texts[1];
        triggerTitle.textContent = texts[2];
        triggerSub.textContent = texts[3];
        trigger.setAttribute('aria-label', uiState === 'ready'
            ? (clicker ? 'Hold to move the cursor, double-tap to click' : 'Hold to point')
            : texts[2] + ', ' + texts[3]);

        targets.forEach(function(target, i) {
            if (!target) return;
            target.classList.toggle('done', i < calibrationIndex);
            target.classList.toggle('current', i === calibrationIndex);
        });

        var shownMode = outputMode === 'mouse' ? 'mouse' : 'laser';
        modeLaserButton.setAttribute('aria-pressed', String(shownMode === 'laser'));
        modeClickerButton.setAttribute('aria-pressed', String(shownMode === 'mouse'));
        pauseButton.textContent = uiState === 'paused' ? 'Recalibrate' : 'Pause';

        autoLabel.textContent = autoPause ? 'Auto-pause on' : 'Auto-pause off';
        autoPauseButton.setAttribute('aria-pressed', String(autoPause));
        handLabel.textContent = leftHanded ? 'Use right hand' : 'Use left hand';

        setStatus(defaultHint());
    }

    function setUiState(name) {
        uiState = name;
        render();
    }

    if (!hostId) {
        render();
        setStatus('Open this page using the QR code shown on the screen.');
        return;
    }

    // --- Laser color -----------------------------------------------------

    var selectedHue = INITIAL_HUE;
    var hueButtons = [];

    function applyColor() {
        rootStyle.setProperty('--laser', hueColor(selectedHue));
        rootStyle.setProperty('--laser-glow', hueGlow(selectedHue));
        hueButtons.forEach(function(button) {
            var selected = Number(button.getAttribute('data-hue')) === selectedHue;
            button.classList.toggle('selected', selected);
            button.setAttribute('aria-pressed', String(selected));
        });
    }

    function selectHue(hue) {
        selectedHue = hue;
        self_data.color = hueColor(hue);
        applyColor();
        send({type: 'set_color', color: self_data.color});
    }

    HUE_NAMES.forEach(function(name, i) {
        var hue = i * (360 / HUE_STEPS);
        var button = document.createElement('button');
        button.className = 'hue';
        button.setAttribute('data-hue', String(hue));
        button.setAttribute('aria-label', name + ' laser');
        button.style.background = hueColor(hue);
        button.addEventListener('click', function() { selectHue(hue); });
        hueGrid.appendChild(button);
        hueButtons.push(button);
    });
    applyColor();

    function setColorOpen(open) {
        body.classList.toggle('color-open', open);
        changeColorButton.setAttribute('aria-expanded', String(open));
    }

    changeColorButton.addEventListener('click', function() { setColorOpen(true); });
    colorDone.addEventListener('click', function() { setColorOpen(false); });
    colorScrim.addEventListener('click', function() { setColorOpen(false); });

    // --- Orientation stream ----------------------------------------------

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

    // --- Laser and clicker holds -----------------------------------------

    function stopLaser() {
        if (!laserActive) return;
        laserActive = false;
        if (laserInterval) {
            clearInterval(laserInterval);
            laserInterval = null;
        }
        trigger.classList.remove('active');
        send({type: 'laser_off'});
    }

    function startLaser() {
        if (!calibrated || paused || laserActive) return;
        laserActive = true;
        trigger.classList.add('active');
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
        if (!calibrated || paused || outputMode !== 'mouse' || clickerHolds[name]) return false;
        var wasHolding = clickerHolding();
        clickerHolds[name] = element;
        element.classList.add('active');
        // Heartbeat first, so the host is already following when a button
        // press arrives.
        if (!wasHolding) {
            send({type: 'laser_on'});
            clickerInterval = setInterval(function() { send({type: 'laser_on'}); }, 200);
        }
        if (name !== 'move') send({type: 'btn', button: name, down: true});
        return true;
    }

    function clickerHoldEnd(name) {
        var element = clickerHolds[name];
        if (!element) return;
        delete clickerHolds[name];
        var stillShown = Object.keys(clickerHolds).some(function(other) {
            return clickerHolds[other] === element;
        });
        if (!stillShown) element.classList.remove('active');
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
        clickerHoldEnd('left');
        clickerHoldEnd('right');
        clickerHoldEnd('move');
        triggerHold = null;
    }

    // Everything that makes the host point or press: laser and clicker.
    function stopPointing() {
        stopLaser();
        releaseClicker();
    }

    // --- State transitions -----------------------------------------------

    function enterCalibrationUi(index) {
        calibrated = false;
        paused = false;
        calibrationIndex = index || 0;
        cancelAckRetry();
        stopPointing();
        setUiState('calibrating');
    }

    function enterReadyUi() {
        calibrated = true;
        paused = false;
        stopPointing();
        setUiState('ready');
    }

    function enterPausedUi() {
        paused = true;
        stopPointing();
        setUiState('paused');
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
            setStatus('You put the phone down, so it paused. Aim at the centre, then press Resume.');
        }
        sendUntilAck({type: 'pause'}, 'paused');
    }

    function resume() {
        if (!paused) return;
        setStatus('Resuming…');
        // The id lets the host apply each tap once: a delayed resend must
        // not re-anchor to wherever the phone points by then.
        resumeSeq++;
        sendUntilAck({type: 'resume_mark', id: resumeSeq}, 'resumed', function() {
            setStatus('The screen did not respond. Press Resume again.');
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
            else render();
        } else if (data.type === 'mode') {
            outputMode = data.mode === 'mouse' ? 'mouse' : 'laser';
            if (calibrated && !paused) enterReadyUi();
            if (data.message) setStatus(data.message);
        } else if (data.type === 'paused') {
            // Host confirmed; UI is already in the paused state.
        } else if (data.type === 'resumed') {
            putDownDetector.reset(performance.now());
            enterReadyUi();
        } else if (data.type === 'calibration_point') {
            // Host is driving calibration now; stop the resend safety net.
            awaitingRecalibAck = false;
            if (recalibRetry) {
                clearInterval(recalibRetry);
                recalibRetry = null;
            }
            enterCalibrationUi(data.index);
        } else if (data.type === 'calibration_done') {
            putDownDetector.reset(performance.now());
            enterReadyUi();
        } else if (data.type === 'laser_off') {
            stopLaser();
        }
    }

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
                setStatus('The screen did not respond. Reconnect and try again.');
                return;
            }
            send({type: 'recalibrate'});
        }, 600);
    }

    function recalibrate() {
        stopPointing();
        setColorOpen(false);
        enterCalibrationUi(0);
        requestRecalibration();
    }

    function requestMode(target) {
        if (!hostFeatures.mouse || uiState !== 'ready' || target === outputMode) return;
        stopPointing();
        setStatus(target === 'mouse' ? 'Switching to clicker…' : 'Switching to laser…');
        sendUntilAck({type: 'mode', mode: target}, 'mode', function() {
            setStatus('The screen did not respond. Try again.');
        });
    }

    // --- Controls --------------------------------------------------------

    function capture(element, event) {
        if (element.setPointerCapture && event.pointerId !== undefined) {
            try { element.setPointerCapture(event.pointerId); } catch (e) {}
        }
    }

    // The centre button does one job per state: Connect, Mark, Resume, or
    // (when ready) hold to point / move, double-tap to click.
    trigger.addEventListener('pointerdown', function(event) {
        if (uiState !== 'ready') return;
        event.preventDefault();
        capture(trigger, event);
        if (outputMode !== 'mouse') {
            startLaser();
            return;
        }
        var now = performance.now();
        var second = now - lastTapUpAt <= DOUBLE_TAP_MS;
        lastTapUpAt = -Infinity;
        triggerDownAt = now;
        triggerHold = second ? 'left' : 'move';
        if (!clickerHoldStart(triggerHold, trigger)) triggerHold = null;
    });

    function triggerUp() {
        if (outputMode !== 'mouse' || uiState !== 'ready') {
            stopLaser();
            return;
        }
        if (!triggerHold) return;
        var hold = triggerHold;
        triggerHold = null;
        clickerHoldEnd(hold);
        var now = performance.now();
        if (hold === 'move' && now - triggerDownAt <= TAP_MAX_MS) lastTapUpAt = now;
    }

    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function(eventName) {
        trigger.addEventListener(eventName, triggerUp);
    });

    trigger.addEventListener('click', function() {
        if (uiState === 'connect') startSession();
        else if (uiState === 'calibrating') send({type: 'calibration_mark'});
        else if (uiState === 'paused') resume();
    });

    // L and R on the ring: hold to press (and drag); the cursor follows
    // while they are held.
    [['left', leftButton], ['right', rightButton]].forEach(function(entry) {
        var name = entry[0], element = entry[1];
        element.addEventListener('pointerdown', function(event) {
            event.preventDefault();
            capture(element, event);
            clickerHoldStart(name, element);
        });
        ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function(eventName) {
            element.addEventListener(eventName, function() {
                if (clickerHolds[name] === element) clickerHoldEnd(name);
            });
        });
    });

    [trigger, leftButton, rightButton, scrollRing].forEach(function(element) {
        element.addEventListener('contextmenu', function(event) { event.preventDefault(); });
    });

    // Scroll ring: thumb travel around the ring, clockwise scrolls down.
    var ringLastAngle = null;
    var ringCarry = 0;

    function ringAngle(event) {
        var rect = scrollRing.getBoundingClientRect();
        var dx = event.clientX - (rect.left + rect.width / 2);
        var dy = event.clientY - (rect.top + rect.height / 2);
        return Math.atan2(dy, dx) * 180 / Math.PI;
    }

    scrollRing.addEventListener('pointerdown', function(event) {
        event.preventDefault();
        capture(scrollRing, event);
        ringLastAngle = ringAngle(event);
        ringCarry = 0;
        scrollRing.classList.add('active');
    });

    scrollRing.addEventListener('pointermove', function(event) {
        if (ringLastAngle === null || outputMode !== 'mouse' || paused) return;
        var angle = ringAngle(event);
        var delta = angle - ringLastAngle;
        if (delta > 180) delta -= 360;
        if (delta < -180) delta += 360;
        ringLastAngle = angle;
        ringCarry += delta;
        var lines = ringCarry > 0
            ? Math.floor(ringCarry / RING_DEG_PER_LINE)
            : Math.ceil(ringCarry / RING_DEG_PER_LINE);
        if (lines) {
            ringCarry -= lines * RING_DEG_PER_LINE;
            send({type: 'scroll', lines: lines});
        }
    });

    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function(eventName) {
        scrollRing.addEventListener(eventName, function() {
            ringLastAngle = null;
            scrollRing.classList.remove('active');
        });
    });

    modeLaserButton.addEventListener('click', function() { requestMode('laser'); });
    modeClickerButton.addEventListener('click', function() { requestMode('mouse'); });

    pauseButton.addEventListener('click', function() {
        if (uiState === 'paused') recalibrate();
        else pause('button');
    });

    recalibrateButton.addEventListener('click', recalibrate);

    autoPauseButton.addEventListener('click', function() {
        autoPause = !autoPause;
        try { localStorage.setItem('autoPause', autoPause ? 'on' : 'off'); } catch (e) {}
        putDownDetector.reset(performance.now());
        render();
    });

    handToggle.addEventListener('click', function() {
        leftHanded = !leftHanded;
        try { localStorage.setItem('hand', leftHanded ? 'left' : 'right'); } catch (e) {}
        render();
    });

    window.addEventListener('blur', stopPointing);
    window.addEventListener('pagehide', stopPointing);
    document.addEventListener('visibilitychange', function() {
        if (document.hidden) stopPointing();
    });

    // --- Connection ------------------------------------------------------

    function startSession() {
        noSleep.enable().catch(function() {});
        send(self_data);
        setUiState('waiting');

        if ( typeof( DeviceOrientationEvent ) !== "undefined"
            && typeof( DeviceOrientationEvent.requestPermission ) === "function" ) {
            DeviceOrientationEvent.requestPermission().then(response => {
                if (response == 'granted') {
                    startOrientationStream();
                    startMotionStream();
                } else {
                    setStatus('Motion access was denied. Allow it in the browser settings, then reload.');
                }
            }).catch(function(err) {
                setStatus('Could not get motion access. Reload and try again.');
                console.error(err);
            });
        } else {
            startOrientationStream();
            startMotionStream();
        }
    }

    render();

    peer.on('open', function(id) {
        conn = peer.connect(hostId);

        conn.on('open', function() {
            setUiState('connect');
        });

        conn.on('data', handleHostData);

        conn.on('close', function() {
            stopPointing();
            setStatus('Disconnected from the screen. Scan the QR code again.');
        });

        conn.on('error', function(err) {
            setStatus('Connection error: ' + err.type);
            console.error(err);
        });
    });

    peer.on('error', function(err) {
        setStatus('Connection error: ' + err.type + '. Scan the QR code again.');
        console.error(err);
    });
}
