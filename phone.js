// Phone Laser Pointer. Created by Daniel Anderson (https://github.com/AndersonDaniel/MobileLaserPointer),
// extended by Gal Ashkenazi (https://github.com/GalAshkenazi1/MobileLaserPointer_WM).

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
// Clicker: a press only moves the cursor once it lasts longer than a tap, so
// taps and double-taps click where the cursor already is. Until then the
// heartbeat says follow:false (buttons stay held, the cursor stays still).
const HOLD_TO_MOVE_MS = TAP_MAX_MS;
// After the orientation stream starts, readings must arrive within this
// long, or the phone shows "Motion off" (e.g. Android with motion sensors
// blocked for the site, which fires no events and asks nothing).
const MOTION_CHECK_MS = 2500;
// Scroll ring: degrees of thumb travel per scroll line (clockwise = down).
const RING_DEG_PER_LINE = 15;
// The screen sends host_alive every second. After this long without one
// (from a screen that sent it before), the phone treats the screen as closed.
const HOST_SILENCE_MS = 5000;
// The power button needs a second tap within this time.
const POWER_CONFIRM_MS = 3000;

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
    var peer = null;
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
    var remote = $('remote');
    var powerButton = $('power');
    var hostId = window.location.hash.replace('#hid=', '');

    var conn = null;
    // connecting → connect → waiting → calibrating → ready ⇄ paused;
    // off after the power button, a lost connection or a closed screen.
    var uiState = 'connecting';
    var offReason = 'power';     // 'power', 'lost' or 'closed'
    var offMessage = '';
    var lastHostAlive = 0;       // 0 until the screen sends host_alive
    var hostWatch = null;
    var powerArmTimer = null;
    var orientationStarted = false;
    var motionStarted = false;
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
    var clickerFollow = false;   // has a press outlasted a tap?
    // Motion access. While blocked the remote shows "Motion off" whatever
    // the host is doing, so the reason can't be overwritten and Mark is off.
    var motionBlocked = false;
    var motionReason = '';       // 'denied' (permission) or 'silent' (no readings)
    var motionNote = '';         // overrides the motion hint (e.g. "still not allowed")
    var motionSeen = false;      // a real reading has arrived
    var motionCheckTimer = null;
    var followTimer = null;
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
        // The hint slot has a fixed height; long messages use smaller type
        // so nothing on the remote moves.
        status.classList.toggle('long', String(text).length > 84);
    }

    // --- Screen states ---------------------------------------------------

    var STATES = ['connecting', 'connect', 'waiting', 'calibrating', 'ready', 'paused', 'off', 'motion'];

    // What the remote shows: uiState follows the host; "motion" covers it
    // while motion access is missing.
    function displayState() {
        var connected = ['waiting', 'calibrating', 'ready', 'paused'].indexOf(uiState) >= 0;
        return motionBlocked && connected ? 'motion' : uiState;
    }

    // iPhone can be asked again (from a tap); elsewhere the fix is in the
    // browser's settings, followed by a reload.
    function canAskMotion() {
        return motionReason === 'denied' && typeof DeviceOrientationEvent !== 'undefined' &&
            typeof DeviceOrientationEvent.requestPermission === 'function';
    }

    function defaultHint() {
        switch (displayState()) {
            case 'motion':
                if (motionNote) return motionNote;
                return motionReason === 'denied'
                    ? 'Motion access is off, so the pointer can\u2019t follow the phone. Tap Allow, or \u24D8 for help.'
                    : 'No motion data from this phone. Allow motion sensors for this site (tap \u24D8), then tap Reload.';
            case 'connect': return 'Tap Connect, then allow motion access if asked.';
            case 'waiting': return 'Waiting for the screen to start calibration…';
            case 'calibrating': return 'Point at the lit target on the screen, then press Mark.';
            case 'paused': return 'Aim at the centre of the screen, then press Resume.';
            case 'off':
                if (offMessage) return offMessage;
                if (offReason === 'closed') return 'The pointer was closed on the computer. Start it again, then scan the new QR code.';
                if (offReason === 'lost') return 'The connection to the screen dropped. Tap Retry to reconnect.';
                return 'Tap Turn on to connect to the screen again.';
            case 'ready':
                if (outputMode === 'mouse') return 'Turn the ring to scroll. Tap L or R to click.';
                return autoPause || !hostFeatures.pause
                    ? 'Hold the centre button to point.'
                    : 'Auto-pause is off. Tap Pause before you put the phone down.';
            default: return 'Connecting to the screen…';
        }
    }

    function render() {
        var shown = displayState();
        STATES.forEach(function(name) {
            body.classList.toggle('state-' + name, name === shown);
        });
        body.classList.toggle('motion-blocked', shown === 'motion');
        var clicker = shown === 'ready' && outputMode === 'mouse';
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
            paused: ['Paused', 'Still connected', 'Resume', 'when aimed'],
            motion: canAskMotion()
                ? ['Motion off', 'Connected to the screen', 'Allow', 'motion access']
                : ['Motion off', 'Connected to the screen', 'Reload', 'after allowing'],
            off: offReason === 'power'
                ? ['Off', 'Not connected', 'Turn on', 'tap to reconnect']
                : [offReason === 'closed' ? 'Screen closed' : 'Disconnected', 'Not connected', 'Retry', 'tap to reconnect']
        }[shown];
        modeName.textContent = texts[0];
        substatus.textContent = texts[1];
        triggerTitle.textContent = texts[2];
        triggerSub.textContent = texts[3];
        trigger.setAttribute('aria-label', shown === 'ready'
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

    // --- Help: how to allow motion access ------------------------------------

    var infoButton = $('info');
    var helpIos = $('help_ios');
    var helpAndroid = $('help_android');

    function setHelpTab(name) {
        body.setAttribute('data-help', name);
        helpIos.setAttribute('aria-pressed', String(name === 'ios'));
        helpAndroid.setAttribute('aria-pressed', String(name === 'android'));
    }

    function setHelpOpen(open) {
        body.classList.toggle('help-open', open);
        infoButton.setAttribute('aria-expanded', String(open));
    }

    var userAgent = (typeof navigator !== 'undefined' && navigator.userAgent) || '';
    setHelpTab(/android/i.test(userAgent) ? 'android' : 'ios');
    infoButton.addEventListener('click', function() { setHelpOpen(true); });
    $('help_done').addEventListener('click', function() { setHelpOpen(false); });
    $('help_scrim').addEventListener('click', function() { setHelpOpen(false); });
    helpIos.addEventListener('click', function() { setHelpTab('ios'); });
    helpAndroid.addEventListener('click', function() { setHelpTab('android'); });

    // --- Orientation stream ----------------------------------------------

    function startOrientationStream() {
        if (orientationStarted) return;
        orientationStarted = true;
        // t1 is intentionally fixed, exactly as in the reference implementation.
        // dt_ms therefore grows with time, which triggers the host's baseline on
        // the first sample after CALIBRATION_TIME_MS. Our laser calibration is
        // fitted on top of the resulting clone rotation.
        var t1 = new Date();
        window.addEventListener('deviceorientation', function(event) {
            if (!motionSeen && typeof event.beta === 'number') motionArrived();
            var t2 = new Date();
            send({
                alpha: event.alpha,
                beta: event.beta,
                gamma: event.gamma,
                dt_ms: t2 - t1
            });
        }, true);
        motionCheckTimer = setTimeout(function() {
            motionCheckTimer = null;
            if (!motionSeen) blockMotion('silent');
        }, MOTION_CHECK_MS);
    }

    function motionArrived() {
        motionSeen = true;
        if (motionCheckTimer) {
            clearTimeout(motionCheckTimer);
            motionCheckTimer = null;
        }
        if (motionBlocked) {
            motionBlocked = false;
            motionNote = '';
            render();
        }
    }

    function blockMotion(reason) {
        motionBlocked = true;
        motionReason = reason;
        stopPointing();
        render();
    }

    // iPhone: ask for motion access. Must run from a tap.
    function askMotion() {
        DeviceOrientationEvent.requestPermission().then(function(response) {
            if (response === 'granted') {
                startOrientationStream();
                startMotionStream();
            } else {
                if (motionBlocked) motionNote = 'Still not allowed. Tap \u24D8 to see how to turn motion access on.';
                blockMotion('denied');
            }
        }).catch(function(err) {
            console.error(err);
            blockMotion('denied');
        });
    }

    function retryMotion() {
        if (canAskMotion()) askMotion();
        else window.location.reload();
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
        if (!calibrated || paused || laserActive || motionBlocked) return;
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

    function sendClickerBeat() {
        send({type: 'laser_on', follow: clickerFollow});
    }

    function clickerHoldStart(name, element) {
        if (!calibrated || paused || motionBlocked || outputMode !== 'mouse' || clickerHolds[name]) return false;
        var wasHolding = clickerHolding();
        clickerHolds[name] = element;
        element.classList.add('active');
        // Heartbeat first, so the host already holds the pointer when a
        // button press arrives. It starts still: see HOLD_TO_MOVE_MS.
        if (!wasHolding) {
            clickerFollow = false;
            sendClickerBeat();
            clickerInterval = setInterval(sendClickerBeat, 200);
        }
        if (!clickerFollow) {
            if (followTimer) clearTimeout(followTimer);
            followTimer = setTimeout(function() {
                followTimer = null;
                if (!clickerHolding()) return;
                clickerFollow = true;
                sendClickerBeat(); // start moving now, not at the next beat
            }, HOLD_TO_MOVE_MS);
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
            if (followTimer) {
                clearTimeout(followTimer);
                followTimer = null;
            }
            clickerFollow = false;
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
        if (motionStarted) return;
        motionStarted = true;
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

        if (data.type === 'host_alive') {
            lastHostAlive = performance.now();
        } else if (data.type === 'bye') {
            screenGone('closed');
        } else if (data.type === 'host_info') {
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
        if (displayState() !== 'ready') return;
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
        if (displayState() === 'motion') retryMotion();
        else if (uiState === 'off') connectToHost();
        else if (uiState === 'connect') startSession();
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

    // Slide the remote and the top buttons to their new places instead of
    // jumping: measure, switch sides, then animate from the old positions.
    function animateMove(change) {
        var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (reduce || typeof remote.animate !== 'function' || !document.querySelectorAll) {
            change();
            return;
        }
        var moving = [remote, powerButton].concat(Array.prototype.slice.call(document.querySelectorAll('.pill')));
        var before = moving.map(function(el) { return el.getBoundingClientRect(); });
        change();
        moving.forEach(function(el, i) {
            var after = el.getBoundingClientRect();
            if (!after.width || !before[i].width) return;
            var dx = before[i].left - after.left;
            var dy = before[i].top - after.top;
            if (!dx && !dy) return;
            el.animate([
                {transform: 'translate(' + dx + 'px, ' + dy + 'px)'},
                {transform: 'translate(0, 0)'}
            ], {duration: 460, easing: 'cubic-bezier(0.22, 1, 0.36, 1)'});
        });
    }

    handToggle.addEventListener('click', function() {
        animateMove(function() {
            leftHanded = !leftHanded;
            try { localStorage.setItem('hand', leftHanded ? 'left' : 'right'); } catch (e) {}
            render();
        });
    });

    // Power: the first tap arms it, a second tap within POWER_CONFIRM_MS
    // disconnects. A stray touch in the corner can't end a talk.
    function disarmPower() {
        if (powerArmTimer) {
            clearTimeout(powerArmTimer);
            powerArmTimer = null;
        }
        powerButton.classList.remove('armed');
    }

    powerButton.addEventListener('click', function() {
        if (powerArmTimer) {
            disarmPower();
            powerOff();
            return;
        }
        powerButton.classList.add('armed');
        setStatus('Tap the red button again to turn off.');
        powerArmTimer = setTimeout(function() {
            disarmPower();
            setStatus(defaultHint());
        }, POWER_CONFIRM_MS);
    });

    window.addEventListener('blur', stopPointing);
    window.addEventListener('pagehide', stopPointing);
    document.addEventListener('visibilitychange', function() {
        if (document.hidden) stopPointing();
    });

    // --- Connection ------------------------------------------------------

    // --- Off ---------------------------------------------------------------

    function enterOffUi(reason, message) {
        stopPointing();
        cancelAckRetry();
        awaitingRecalibAck = false;
        if (recalibRetry) {
            clearInterval(recalibRetry);
            recalibRetry = null;
        }
        disarmPower();
        setColorOpen(false);
        if (hostWatch) {
            clearInterval(hostWatch);
            hostWatch = null;
        }
        lastHostAlive = 0;
        calibrated = false;
        paused = false;
        calibrationIndex = 0;
        outputMode = 'laser';
        hostFeatures = {};
        offReason = reason;
        offMessage = message || '';
        try { noSleep.disable(); } catch (e) {}
        setUiState('off');
    }

    // Drop the connection without waiting for PeerJS to notice.
    function dropConnection() {
        var oldConn = conn, oldPeer = peer;
        conn = null;
        peer = null;
        setTimeout(function() {
            try { if (oldConn) oldConn.close(); } catch (e) {}
            try { if (oldPeer) oldPeer.destroy(); } catch (e) {}
        }, 150);
    }

    function powerOff() {
        stopPointing();
        send({type: 'bye'}); // lets the screen drop this phone at once
        dropConnection();
        enterOffUi('power');
    }

    function screenGone(reason) {
        if (uiState === 'off') return;
        dropConnection();
        enterOffUi(reason);
    }

    function startSession() {
        noSleep.enable().catch(function() {});
        send(self_data);
        setUiState('waiting');

        if ( typeof( DeviceOrientationEvent ) !== "undefined"
            && typeof( DeviceOrientationEvent.requestPermission ) === "function" ) {
            askMotion();
        } else {
            startOrientationStream();
            startMotionStream();
        }
    }

    function connectToHost() {
        offMessage = '';
        setUiState('connecting');
        var thisPeer = new Peer();
        peer = thisPeer;

        thisPeer.on('open', function() {
            if (peer !== thisPeer) return;
            var thisConn = thisPeer.connect(hostId);
            conn = thisConn;

            thisConn.on('open', function() {
                if (conn !== thisConn) return;
                setUiState('connect');
                // Watch for a screen that stops answering (quit, crash,
                // computer asleep). Only screens that send host_alive count.
                if (hostWatch) clearInterval(hostWatch);
                hostWatch = setInterval(function() {
                    if (lastHostAlive && performance.now() - lastHostAlive > HOST_SILENCE_MS) {
                        screenGone('closed');
                    }
                }, 1000);
            });

            thisConn.on('data', function(data) {
                if (conn === thisConn) handleHostData(data);
            });

            thisConn.on('close', function() {
                if (conn === thisConn) screenGone('lost');
            });

            thisConn.on('error', function(err) {
                console.error(err);
            });
        });

        thisPeer.on('error', function(err) {
            if (peer !== thisPeer) return;
            console.error(err);
            var wasConnecting = uiState === 'connecting';
            dropConnection();
            enterOffUi(wasConnecting ? 'closed' : 'lost', err.type === 'peer-unavailable'
                ? 'This screen is no longer open. Scan the QR code on the computer again.'
                : 'Connection error (' + err.type + '). Tap Retry to try again.');
        });
    }

    render();
    connectToHost();
}
