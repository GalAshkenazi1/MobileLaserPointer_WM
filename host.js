// Phone Laser Pointer. Created by Daniel Anderson (https://github.com/AndersonDaniel/MobileLaserPointer),
// extended by Gal Ashkenazi (https://github.com/GalAshkenazi1/MobileLaserPointer_WM).

// Orientation handling below is kept as close as possible to the reference:
// https://github.com/andersource/andersource.github.io/blob/master/assets/lasers-in-space/index.js

var degtorad = Math.PI / 180;
var initial_matrices = {};
const CALIBRATION_TIME_MS = 200;
// How often the host tells each phone it is still here (see phone.js HOST_SILENCE_MS).
const HOST_ALIVE_MS = 1000;

function euler2quaternion(alpha, beta, gamma) {
  var _x = beta  ? beta  * degtorad : 0; // beta value
  var _y = gamma ? gamma * degtorad : 0; // gamma value
  var _z = alpha ? alpha * degtorad : 0; // alpha value

  var cX = Math.cos( _x/2 );
  var cY = Math.cos( _y/2 );
  var cZ = Math.cos( _z/2 );
  var sX = Math.sin( _x/2 );
  var sY = Math.sin( _y/2 );
  var sZ = Math.sin( _z/2 );

  var w = cX * cY * cZ - sX * sY * sZ;
  var x = sX * cY * cZ - cX * sY * sZ;
  var y = cX * sY * cZ + sX * cY * sZ;
  var z = cX * cY * sZ + sX * sY * cZ;

  return new THREE.Quaternion(x, y, z, w);
}

function uuidv4() {
    return ([1e7]+-1e3+-4e3+-8e3+-1e11).replace(/[018]/g, c =>
        (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16)
    );
}

var clones = {};

const CALIBRATION_INSET = 0.07; // fraction of viewport width/height
const LASER_TIMEOUT_MS = 600;
var upLocal = new THREE.Vector3(0, 1, 0);

// Target coordinates are normalized: (0,0) top-left, (1,1) bottom-right.
// Normalized values survive window resizes without invalidating calibration.
const CALIBRATION_POINTS = [
    new THREE.Vector2(CALIBRATION_INSET, CALIBRATION_INSET),
    new THREE.Vector2(1 - CALIBRATION_INSET, CALIBRATION_INSET),
    new THREE.Vector2(1 - CALIBRATION_INSET, 1 - CALIBRATION_INSET),
    new THREE.Vector2(CALIBRATION_INSET, 1 - CALIBRATION_INSET),
    new THREE.Vector2(0.5, 0.5)
];
const CENTER_POINT_INDEX = 4;

// --- Clicker (mouse) mode -------------------------------------------------
// The cursor goes exactly where the laser would. Two differences, both only
// in mouse mode (the laser stays raw on purpose):
//  * light One-Euro smoothing, so small targets can be hit; disable with
//    ?mouse_smoothing=0 on the host URL;
//  * a short freeze around each press/release, because tapping a button
//    tilts the phone.
const MOUSE_CLICK_FREEZE_MS = 150;
const MOUSE_KEEPALIVE_MS = 250; // resend while a button is held (Python watchdog)
const MOUSE_SMOOTHING = {
    enabled: new URLSearchParams(window.location.search).get('mouse_smoothing') !== '0',
    minCutoff: 1.2, // Hz: lower = steadier when still
    beta: 8,        // higher = less lag when moving fast
    dCutoff: 1.0
};

// One-Euro filter (Casiez et al.): smooths jitter at rest, follows quickly
// when moving. Times in ms.
function createOneEuroFilter(params) {
    var x = null, dx = 0, lastT = null;

    function alpha(cutoff, dt) {
        var tau = 1 / (2 * Math.PI * cutoff);
        return 1 / (1 + tau / dt);
    }

    return {
        reset: function() { x = null; dx = 0; lastT = null; },
        filter: function(value, tMs) {
            if (x === null) {
                x = value;
                lastT = tMs;
                return x;
            }
            var dt = Math.max((tMs - lastT) / 1000, 1e-3);
            lastT = tMs;
            dx += alpha(params.dCutoff, dt) * ((value - x) / dt - dx);
            x += alpha(params.minCutoff + params.beta * Math.abs(dx), dt) * (value - x);
            return x;
        }
    };
}

// Direction recorded when the centre target was marked: the anchor for
// put-down resume.
function findCenterDirection(samples) {
    var center = CALIBRATION_POINTS[CENTER_POINT_INDEX];
    for (var i = 0; i < samples.length; i++) {
        if (samples[i].uv.equals(center)) {
            return upLocal.clone().applyQuaternion(samples[i].q).normalize();
        }
    }
    return null;
}

function setStatus(text) {
    document.getElementById('status').textContent = text;
}

function getPhoneUrl() {
    var fromQuery = new URLSearchParams(window.location.search).get('phone');
    if (fromQuery) return fromQuery;
    if (window.PHONE_URL) return window.PHONE_URL;
    return new URL('phone.html', window.location.href).href;
}

function makeQR(data) {
    var typeNumber = 0;
    var errorCorrectionLevel = 'L';
    var qr = qrcode(typeNumber, errorCorrectionLevel);
    qr.addData(data);
    qr.make();
    document.getElementById('qr-code').innerHTML = qr.createImgTag(4);
}

// Least-squares solver via normal equations, for the 8-unknown homography.
function solveLinearSystem(A, b) {
    var n = A[0].length;
    var m = A.length;

    var normal = [];
    var rhs = [];
    for (var i = 0; i < n; i++) {
        normal.push(new Array(n).fill(0));
        rhs.push(0);
    }

    for (var i = 0; i < n; i++) {
        for (var j = 0; j < n; j++) {
            var sum = 0;
            for (var k = 0; k < m; k++) sum += A[k][i] * A[k][j];
            normal[i][j] = sum;
        }
        for (var k = 0; k < m; k++) rhs[i] += A[k][i] * b[k];
    }

    var M = normal.map(function(row, i) { return row.concat([rhs[i]]); });

    for (var col = 0; col < n; col++) {
        var pivot = col;
        for (var r = col + 1; r < n; r++) {
            if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
        }
        if (Math.abs(M[pivot][col]) < 1e-12) return null;

        var tmp = M[col]; M[col] = M[pivot]; M[pivot] = tmp;

        var pv = M[col][col];
        for (var c = col; c <= n; c++) M[col][c] /= pv;

        for (var r = 0; r < n; r++) {
            if (r === col) continue;
            var factor = M[r][col];
            if (Math.abs(factor) < 1e-12) continue;
            for (var c = col; c <= n; c++) M[r][c] -= factor * M[col][c];
        }
    }

    return M.map(function(row) { return row[n]; });
}

// Fit a homography from projected phone direction to normalized page (u, v).
// samples: [{q: THREE.Quaternion, uv: THREE.Vector2}, ...]
function fitCalibration(samples) {
    if (samples.length !== CALIBRATION_POINTS.length) return null;

    var directions = samples.map(function(sample) {
        return upLocal.clone().applyQuaternion(sample.q).normalize();
    });

    var k = new THREE.Vector3();
    directions.forEach(function(d) { k.add(d); });
    if (k.lengthSq() < 1e-8) return null;
    k.normalize();

    var reference = Math.abs(k.z) > 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);
    var e1 = new THREE.Vector3().crossVectors(reference, k).normalize();
    var e2 = new THREE.Vector3().crossVectors(k, e1).normalize();

    var projected = [];
    for (var i = 0; i < directions.length; i++) {
        var den = directions[i].dot(k);
        if (den <= 0.01) return null;
        projected.push({
            s: directions[i].dot(e1) / den,
            t: directions[i].dot(e2) / den,
            uv: samples[i].uv
        });
    }

    function average(key) {
        var sum = 0;
        projected.forEach(function(p) { sum += p[key]; });
        return sum / projected.length;
    }
    function stddev(key, mean) {
        var sum = 0;
        projected.forEach(function(p) { sum += (p[key] - mean) * (p[key] - mean); });
        return Math.sqrt(sum / projected.length) || 1e-6;
    }

    var meanS = average('s'), meanT = average('t');
    var scaleS = stddev('s', meanS), scaleT = stddev('t', meanT);

    var A = [], b = [];
    projected.forEach(function(p) {
        var sn = (p.s - meanS) / scaleS;
        var tn = (p.t - meanT) / scaleT;
        var u = p.uv.x, v = p.uv.y;
        A.push([sn, tn, 1, 0, 0, 0, -u * sn, -u * tn]); b.push(u);
        A.push([0, 0, 0, sn, tn, 1, -v * sn, -v * tn]); b.push(v);
    });

    var H = solveLinearSystem(A, b);
    if (!H) return null;

    var error = 0;
    projected.forEach(function(p) {
        var sn = (p.s - meanS) / scaleS;
        var tn = (p.t - meanT) / scaleT;
        var w = H[6] * sn + H[7] * tn + 1;
        if (Math.abs(w) < 1e-9) return;
        var mu = (H[0] * sn + H[1] * tn + H[2]) / w;
        var mv = (H[3] * sn + H[4] * tn + H[5]) / w;
        error += (mu - p.uv.x) * (mu - p.uv.x) + (mv - p.uv.y) * (mv - p.uv.y);
    });

    return {
        k: k, e1: e1, e2: e2,
        meanS: meanS, scaleS: scaleS,
        meanT: meanT, scaleT: scaleT,
        H: H,
        rms: Math.sqrt(error / projected.length)
    };
}

// Correction rotation for resuming after a put-down.
//
// After the phone is put down and picked up, the fused orientation's yaw has
// drifted (and the impact can disturb pitch), so every direction is off by
// roughly the same rotation. The homography itself is still valid. Rather
// than refit, we find a rotation C with C * currentDir = referenceDir, where
// referenceDir is the direction recorded when the centre target was marked.
//
// C is built as yaw-about-vertical followed by pitch (both rotations about
// physically meaningful axes) instead of the minimal rotation, so it never
// adds a spurious roll that would tilt the mapping around the centre.
//
// vertical: world "up" expressed in the same (baseline-relative) frame as the
// directions, or null to fall back to the minimal rotation.
function computeResumeCorrection(currentDir, referenceDir, vertical) {
    var from = currentDir.clone().normalize();
    var to = referenceDir.clone().normalize();
    var yaw = new THREE.Quaternion();

    if (vertical) {
        var v = vertical.clone().normalize();
        var fromFlat = from.clone().sub(v.clone().multiplyScalar(from.dot(v)));
        var toFlat = to.clone().sub(v.clone().multiplyScalar(to.dot(v)));
        // Skip yaw when either direction points (almost) straight up or down:
        // its heading is undefined there.
        if (fromFlat.lengthSq() > 1e-4 && toFlat.lengthSq() > 1e-4) {
            yaw.setFromUnitVectors(fromFlat.normalize(), toFlat.normalize());
        }
    }

    // After yaw, both directions share a vertical plane, so the minimal
    // rotation between them is a pure pitch about a horizontal axis.
    var afterYaw = from.clone().applyQuaternion(yaw);
    var pitch = new THREE.Quaternion().setFromUnitVectors(afterYaw, to);
    return pitch.multiply(yaw);
}

function mapDirectionToPage(calibration, direction) {
    var den = direction.dot(calibration.k);
    if (den <= 0.01) return null;

    var s = direction.dot(calibration.e1) / den;
    var t = direction.dot(calibration.e2) / den;
    var sn = (s - calibration.meanS) / calibration.scaleS;
    var tn = (t - calibration.meanT) / calibration.scaleT;

    var w = calibration.H[6] * sn + calibration.H[7] * tn + 1;
    if (Math.abs(w) < 1e-9) return null;

    var u = (calibration.H[0] * sn + calibration.H[1] * tn + calibration.H[2]) / w;
    var v = (calibration.H[3] * sn + calibration.H[4] * tn + calibration.H[5]) / w;
    return new THREE.Vector2(u, v);
}

window.onload = function() {
    var peer = new Peer();

    var laserOverlay = document.getElementById('laser-overlay');
    var calibrationStatusElement = document.getElementById('calibration-status');

    var markerElements = [];
    var ghostElements = [];

    CALIBRATION_POINTS.forEach(function(point, i) {
        var marker = document.createElement('div');
        marker.className = 'calibration-marker';
        marker.style.left = (point.x * 100) + '%';
        marker.style.top = (point.y * 100) + '%';
        laserOverlay.appendChild(marker);
        markerElements.push(marker);

        var ghost = document.createElement('div');
        ghost.className = 'calibration-ghost';
        ghost.style.left = (point.x * 100) + '%';
        ghost.style.top = (point.y * 100) + '%';
        laserOverlay.appendChild(ghost);
        ghostElements.push(ghost);
    });

    function setCalibrationStatus(text, ready) {
        calibrationStatusElement.textContent = text;
        calibrationStatusElement.classList.toggle('ready', !!ready);
        document.body.classList.toggle('calibrated', !!ready);
    }

    function setSpotColor(spot, color) {
        // Set these directly rather than via a CSS variable: WebKit does not
        // reliably re-evaluate gradients when a custom property changes.
        spot.style.background =
            'radial-gradient(circle, #fff 0 16%, ' + color + ' 42%, transparent 72%)';
        spot.style.boxShadow = '0 0 22px 8px ' + color;
    }

    function makeSpot(color) {
        var spot = document.createElement('div');
        spot.className = 'laser-spot';
        setSpotColor(spot, color);
        laserOverlay.appendChild(spot);
        return spot;
    }

    function makeCloneState(color) {
        // Object3D is used only as a container for the reference rotation math.
        // Nothing is rendered with WebGL.
        return {
            color: color,
            group: new THREE.Object3D(),
            spotElement: makeSpot(color),
            outputMode: 'laser', // key into outputSinks
            calibrationState: 'calibrating',
            calibration: null,
            calibrated: false,
            laserOn: false,
            lastLaserOn: 0,
            samples: [],
            calibrationIndex: 0,
            // Put-down pause: while paused the pointer is hidden. Resuming
            // re-derives `correction` from one centre mark.
            paused: false,
            referenceCenterDir: null,
            correction: new THREE.Quaternion(),
            lastResumeId: undefined,
            // Clicker mode: mouse buttons this phone holds down right now.
            buttons: {}
        };
    }

    function clearPauseState(clone) {
        clone.paused = false;
        clone.referenceCenterDir = null;
        clone.correction.identity();
    }

    function hideAllSpots() {
        Object.values(clones).forEach(function(clone) {
            clone.spotElement.classList.remove('visible');
        });
    }

    // --- Clicker (mouse) mode ----------------------------------------------
    // Only one phone drives the OS cursor at a time (mouse.owner). Calls to
    // Python are serialized: at most one mouse_frame() in flight, carrying the
    // newest position plus every queued event in order.
    var mouse = {
        api: null,          // window.pywebview.api when the launcher provides it
        owner: null,        // uuid of the phone in mouse mode
        inFlight: false,
        pendingUv: null,
        pendingEvents: [],
        lastSentAt: 0,
        frozenUntil: 0,
        filterU: createOneEuroFilter(MOUSE_SMOOTHING),
        filterV: createOneEuroFilter(MOUSE_SMOOTHING),
        following: false
    };

    function hostFeatures() {
        return { pause: true, mouse: !!mouse.api };
    }

    function sendHostInfo(conn) {
        if (conn && conn.open !== false) {
            conn.send(JSON.stringify({type: 'host_info', features: hostFeatures()}));
        }
    }

    // pywebview injects its api asynchronously and fires `pywebviewready`.
    function detectMouseApi() {
        var api = window.pywebview && window.pywebview.api;
        if (!api || typeof api.mouse_frame !== 'function' || mouse.api) return;
        mouse.api = api;
        // Phones that connected earlier learn about clicker mode now.
        Object.values(clones).forEach(function(clone) { sendHostInfo(clone.conn); });
    }
    if (window.addEventListener) window.addEventListener('pywebviewready', detectMouseApi);
    detectMouseApi(); // in case pywebview was ready before onload

    function callMouseApi(name, args, onDone) {
        var done = function(result) { if (onDone) onDone(result); };
        try {
            var result = mouse.api[name].apply(mouse.api, args);
            if (result && typeof result.then === 'function') {
                result.then(done, function(err) {
                    console.error('Mouse API ' + name + ' failed', err);
                    done(null);
                });
            } else {
                done(result);
            }
        } catch (err) {
            console.error('Mouse API ' + name + ' failed', err);
            done(null);
        }
    }

    function queueMouseEvent(event) {
        if (mouse.api) mouse.pendingEvents.push(event);
    }

    function flushMouse(now) {
        if (!mouse.api || mouse.inFlight) return;
        var owner = mouse.owner && clones[mouse.owner];
        var holding = owner && Object.keys(owner.buttons).length > 0;
        var keepalive = holding && now - mouse.lastSentAt > MOUSE_KEEPALIVE_MS;
        if (!mouse.pendingUv && !mouse.pendingEvents.length && !keepalive) return;

        var uv = mouse.pendingUv;
        var events = mouse.pendingEvents;
        mouse.pendingUv = null;
        mouse.pendingEvents = [];
        mouse.inFlight = true;
        mouse.lastSentAt = now;
        callMouseApi('mouse_frame', [uv ? uv.x : null, uv ? uv.y : null, events], function() {
            mouse.inFlight = false;
        });
    }

    function releaseMouseButtons(clone) {
        if (!clone) return;
        var held = Object.keys(clone.buttons);
        held.forEach(function(name) { queueMouseEvent(['up', name]); });
        clone.buttons = {};
        if (held.length) queueMouseEvent(['release_all']);
    }

    function setOutputMode(clone, mode) {
        if (mode === clone.outputMode) return;
        if (clone.outputMode === 'mouse') {
            releaseMouseButtons(clone);
            if (mouse.owner === clone.uuid) mouse.owner = null;
        }
        clone.outputMode = mode;
        if (mode === 'mouse') {
            mouse.owner = clone.uuid;
            mouse.following = false;
            clone.spotElement.classList.remove('visible');
        }
    }

    function handleModeRequest(uuid, conn, mode) {
        var clone = clones[uuid];
        if (!clone) return;
        function reply(message) {
            conn.send(JSON.stringify({type: 'mode', mode: clone.outputMode, message: message || ''}));
        }

        if (mode !== 'mouse') {
            setOutputMode(clone, 'laser');
            reply();
            return;
        }
        if (!mouse.api) {
            reply('This host cannot move the mouse. Run it with the desktop launcher.');
            return;
        }
        if (mouse.owner && mouse.owner !== uuid && clones[mouse.owner]) {
            reply('Another phone is already using clicker mode.');
            return;
        }
        // Re-check OS permission on every request (prompts once on macOS).
        callMouseApi('mouse_status', [true], function(status) {
            if (!clones[uuid]) return;
            if (status && status.available === false) {
                reply(status.message || 'Mouse control is not available.');
                return;
            }
            setOutputMode(clone, 'mouse');
            reply();
        });
    }

    function handleMouseButton(uuid, button, down) {
        var clone = clones[uuid];
        if (!clone || clone.outputMode !== 'mouse' || (button !== 'left' && button !== 'right')) return;
        var isDown = !!clone.buttons[button];
        if (down === isDown) return;
        if (down && (!clone.calibrated || clone.paused)) return;

        if (down) clone.buttons[button] = true;
        else delete clone.buttons[button];
        // Hold the cursor still around the tap, then follow again.
        mouse.frozenUntil = Date.now() + MOUSE_CLICK_FREEZE_MS;
        queueMouseEvent([down ? 'down' : 'up', button]);
    }

    function handleMouseScroll(uuid, lines) {
        var clone = clones[uuid];
        lines = Math.round(Number(lines));
        if (!clone || clone.outputMode !== 'mouse' || clone.paused || !clone.calibrated) return;
        if (!lines || !isFinite(lines)) return;
        queueMouseEvent(['scroll', Math.max(-50, Math.min(50, lines))]);
    }

    function startCalibration(uuid, conn) {
        var clone = clones[uuid];
        if (!clone) return;

        releaseMouseButtons(clone);
        clone.calibrationState = 'calibrating';
        clone.calibration = null;
        clone.calibrated = false;
        clone.laserOn = false;
        clone.samples = [];
        clone.calibrationIndex = 0;
        clone.motionPackets = 0; // orientation updates since this calibration began
        clearPauseState(clone);

        hideAllSpots();
        ghostElements.forEach(function(ghost) { ghost.classList.remove('visible'); });
        // Clear the overlay hide state explicitly. Relying solely on the
        // one-argument setCalibrationStatus() call is fragile: any other code
        // path that re-adds `calibrated` would leave targets invisible.
        document.body.classList.remove('calibrated');
        setCalibrationStatus('Point at target 1 of 5, then press Mark on the phone.');
        updateCalibrationVisuals(performance.now());
        if (conn) conn.send(JSON.stringify({type: 'calibration_point', index: 0}));
    }

    function handleMark(uuid, conn) {
        var clone = clones[uuid];
        if (!clone) return;

        // Self-heal: if the phone thinks it is recalibrating but the
        // `recalibrate` message was lost or ignored, the first Mark tap puts
        // the host back into calibration and counts as point 1.
        if (clone.calibrationState !== 'calibrating') {
            startCalibration(uuid, conn);
        }

        clone.samples.push({
            q: clone.group.quaternion.clone(),
            uv: CALIBRATION_POINTS[clone.calibrationIndex].clone()
        });

        ghostElements[clone.calibrationIndex].classList.add('visible');
        clone.calibrationIndex++;

        if (clone.calibrationIndex < CALIBRATION_POINTS.length) {
            setCalibrationStatus('Point at target ' + (clone.calibrationIndex + 1) + ' of 5, then press Mark.');
            conn.send(JSON.stringify({type: 'calibration_point', index: clone.calibrationIndex}));
            return;
        }

        var fit = fitCalibration(clone.samples);
        if (!fit) {
            // Say why, and keep it on screen: startCalibration resets the text.
            var reason = clone.motionPackets
                ? 'Those points were too close together: aim at each target in turn.'
                : 'No motion data is coming from the phone. Reload the page on the phone and allow motion access.';
            startCalibration(uuid, conn);
            setCalibrationStatus(reason + ' Point at target 1 of 5, then press Mark.');
            return;
        }

        clone.calibration = fit;
        clone.calibrated = true;
        clone.calibrationState = 'ready';
        clone.laserOn = false;
        clone.referenceCenterDir = findCenterDirection(clone.samples);

        ghostElements.forEach(function(ghost) { ghost.classList.remove('visible'); });
        setCalibrationStatus(readyStatusText(clone), true);
        conn.send(JSON.stringify({type: 'calibration_done', rms: fit.rms}));
    }

    function readyStatusText(clone) {
        return 'Calibrated, average error ' + (clone.calibration.rms * 100).toFixed(1) + '%. Hold the centre button to point.';
    }

    function handlePause(uuid, conn) {
        var clone = clones[uuid];
        if (!clone || !clone.calibrated) return;

        clone.paused = true;
        clone.laserOn = false;
        releaseMouseButtons(clone);
        // Keep `ready` styling so the overlay panel stays hidden mid-talk;
        // body.paused (set in updateCalibrationVisuals) brings back only the
        // centre target.
        setCalibrationStatus('Paused. Aim at the centre target, then press Resume.', true);
        updateCalibrationVisuals(performance.now());
        if (conn) conn.send(JSON.stringify({type: 'paused'}));
    }

    function handleResumeMark(uuid, conn, id) {
        var clone = clones[uuid];
        // Not calibrated (or calibrated by an older flow): nothing to anchor to.
        if (!clone || !clone.calibrated || !clone.referenceCenterDir) return;

        // A resend of a tap we already applied: only re-ack. Re-anchoring
        // now would use wherever the phone points by the time it arrived.
        if (id !== undefined && id === clone.lastResumeId) {
            if (conn) conn.send(JSON.stringify({type: 'resumed'}));
            return;
        }
        clone.lastResumeId = id;

        // Accept a resume even if the `pause` message was lost: re-centering
        // is harmless when nothing drifted.
        var initial = initial_matrices[uuid];
        var vertical = initial
            ? new THREE.Vector3(0, 0, 1).transformDirection(initial.clone().invert())
            : null;

        clone.correction.copy(computeResumeCorrection(
            getRawPointingDirection(clone), clone.referenceCenterDir, vertical));
        clone.paused = false;
        clone.laserOn = false;

        setCalibrationStatus(readyStatusText(clone), true);
        updateCalibrationVisuals(performance.now());
        if (conn) conn.send(JSON.stringify({type: 'resumed'}));
    }

    var shownTargetColor = null;

    function updateCalibrationVisuals(now) {
        var active = null;
        Object.values(clones).some(function(clone) {
            if (clone.calibrationState === 'calibrating') {
                active = clone;
                return true;
            }
            return false;
        });

        // A calibrating phone owns the markers; otherwise a paused phone shows
        // only the centre target it must point at to resume.
        var anyPaused = !active && Object.values(clones).some(function(clone) {
            return clone.paused;
        });
        document.body.classList.toggle('paused', anyPaused);

        // Targets take the color of the phone they belong to, like the
        // phone's own calibration map.
        var owner = active || (anyPaused && Object.values(clones).filter(function(clone) {
            return clone.paused;
        })[0]);
        var targetColor = owner ? owner.color : '';
        if (targetColor !== shownTargetColor && laserOverlay.style.setProperty) {
            laserOverlay.style.setProperty('--target', targetColor || '#E9EBED');
            document.body.style.setProperty('--target', targetColor || '#8A9096');
        }
        shownTargetColor = targetColor;

        markerElements.forEach(function(marker, i) {
            var visible = active
                ? active.calibrationIndex === i
                : anyPaused && i === CENTER_POINT_INDEX;
            marker.classList.toggle('visible', visible);
            if (visible) {
                var pulse = 1 + 0.12 * Math.sin(now * 0.006);
                marker.style.transform = 'translate(-50%, -50%) scale(' + pulse + ')';
            } else {
                marker.style.transform = 'translate(-50%, -50%)';
            }
        });
    }

    // --- Pointer pipeline -------------------------------------------------
    // Each frame, per clone: decide whether it is actively pointing, compute
    // the normalized page position it points at, then hand that position to
    // the clone's output sink. The mapping math is identical for every sink;
    // sinks only decide how a position is shown (DOM laser spot, OS cursor…).

    // Pointing direction from the orientation stream, before any correction.
    function getRawPointingDirection(clone) {
        return upLocal.clone().applyQuaternion(clone.group.quaternion);
    }

    // Pointing direction in the frame the calibration was fitted in: the raw
    // direction with the put-down resume correction applied (identity until
    // the first resume).
    function getPointingDirection(clone) {
        return getRawPointingDirection(clone).applyQuaternion(clone.correction);
    }

    // Normalized page position, or null when unmappable or off the page.
    function computePointerUv(clone) {
        var uv = mapDirectionToPage(clone.calibration, getPointingDirection(clone));
        if (!uv || uv.x < -0.01 || uv.x > 1.01 || uv.y < -0.01 || uv.y > 1.01) {
            return null;
        }
        return uv;
    }

    // Whether the clone currently wants its pointer shown. Expires the laser
    // heartbeat as a side effect.
    function isPointerActive(clone, now) {
        if (clone.laserOn && now - clone.lastLaserOn > LASER_TIMEOUT_MS) {
            clone.laserOn = false;
        }
        return clone.calibrated && clone.laserOn && !clone.paused;
    }

    // Output sinks. update(clone, uv, active, now): uv is the mapped position
    // or null (inactive or off the page).
    var outputSinks = {
        laser: {
            update: function(clone, uv) {
                if (!uv) {
                    clone.spotElement.classList.remove('visible');
                    return;
                }
                clone.spotElement.style.left = (uv.x * 100) + '%';
                clone.spotElement.style.top = (uv.y * 100) + '%';
                clone.spotElement.classList.add('visible');
            }
        },

        // Moves the OS cursor instead of drawing the spot. The cursor stays
        // where it is while the phone is not "holding" or points off-page.
        mouse: {
            update: function(clone, uv, active, now) {
                clone.spotElement.classList.remove('visible');
                if (clone.uuid !== mouse.owner) return;

                if (!active) {
                    // Buttons are only held while the phone's heartbeat is
                    // alive; if it lapsed (tab asleep, lost link) let go.
                    releaseMouseButtons(clone);
                    mouse.following = false;
                    return;
                }
                if (!uv || clone.follow === false) {
                    // A tap: click where the cursor is. When the press turns
                    // into a hold, following starts fresh at the aim.
                    if (uv) mouse.following = false;
                    return;
                }

                if (!mouse.following) {
                    // Fresh hold: start the filter at the current aim instead
                    // of gliding from wherever the last hold ended.
                    mouse.filterU.reset();
                    mouse.filterV.reset();
                    mouse.following = true;
                }
                var u = MOUSE_SMOOTHING.enabled ? mouse.filterU.filter(uv.x, now) : uv.x;
                var v = MOUSE_SMOOTHING.enabled ? mouse.filterV.filter(uv.y, now) : uv.y;
                if (now < mouse.frozenUntil) return;
                mouse.pendingUv = {
                    x: Math.min(1, Math.max(0, u)),
                    y: Math.min(1, Math.max(0, v))
                };
            }
        }
    };

    function updatePointers() {
        var now = Date.now();

        Object.values(clones).forEach(function(clone) {
            var sink = outputSinks[clone.outputMode] || outputSinks.laser;
            var active = isPointerActive(clone, now);
            sink.update(clone, active ? computePointerUv(clone) : null, active, now);
        });
        flushMouse(now);
    }

    function updateReadout(data) {
        document.getElementById('readout').textContent =
            'α ' + (data.alpha === null ? '–' : data.alpha.toFixed(1)) +
            '   β ' + (data.beta === null ? '–' : data.beta.toFixed(1)) +
            '   γ ' + (data.gamma === null ? '–' : data.gamma.toFixed(1));
    }

    // --- Phone connections ------------------------------------------------
    // Every open phone connection, even before its Connect tap.
    var openConns = [];

    function sendToAll(message) {
        var text = JSON.stringify(message);
        openConns.forEach(function(conn) {
            try { if (conn.open) conn.send(text); } catch (e) {}
        });
    }

    // The phone shows "Screen closed" once these stop (HOST_ALIVE_MS).
    if (typeof setInterval === 'function') {
        setInterval(function() { sendToAll({type: 'host_alive'}); }, HOST_ALIVE_MS);
    }
    if (typeof window.addEventListener === 'function') {
        ['pagehide', 'beforeunload'].forEach(function(name) {
            window.addEventListener(name, function() { sendToAll({type: 'bye'}); });
        });
    }

    // A phone left: it closed, or said bye (its power button).
    function dropPhone(conn) {
        openConns = openConns.filter(function(other) { return other !== conn; });
        if (conn.uuid in clones) {
            setOutputMode(clones[conn.uuid], 'laser'); // releases buttons, frees the mouse
            clones[conn.uuid].spotElement.remove();
            delete clones[conn.uuid];
        }
        delete initial_matrices[conn.uuid];
        var n = Object.keys(clones).length;
        setStatus(n ? 'Phone connected (' + n + ')' : 'Waiting for a phone to connect…');
        if (!n) {
            setCalibrationStatus('Not calibrated');
            document.body.classList.add('awaiting-connection');
            document.getElementById('qr-panel').classList.remove('connected');
        }
    }

    peer.on('open', function(id) {
        makeQR(getPhoneUrl().split('#')[0] + '#hid=' + id);
        document.body.classList.add('awaiting-connection');
        setStatus('Waiting for a phone to connect…');

        peer.on('connection', function(conn) {
            conn.uuid = uuidv4();
            openConns.push(conn);

            conn.on('data', function(data) {
                data = JSON.parse(data);
                if (!data || typeof data !== 'object') return;

                if (conn.gone) return;
                if (data.type === 'bye') {
                    conn.gone = true;
                    dropPhone(conn);
                } else if (data.type === 'recalibrate') {
                    // Handle first so no other branch can swallow it.
                    startCalibration(conn.uuid, conn);
                } else if (data.type === 'set_color') {
                    var colorClone = clones[conn.uuid];
                    if (colorClone && typeof data.color === 'string') {
                        colorClone.color = data.color;
                        setSpotColor(colorClone.spotElement, data.color);
                    }
                } else if ('color' in data) {
                    document.body.classList.remove('awaiting-connection');
                    document.getElementById('qr-panel').classList.add('connected');

                    if (!(conn.uuid in clones)) {
                        clones[conn.uuid] = makeCloneState(data.color);
                        clones[conn.uuid].uuid = conn.uuid;
                        clones[conn.uuid].conn = conn;
                        sendHostInfo(conn);
                        startCalibration(conn.uuid, conn);
                    }

                    setStatus('Phone connected (' + Object.keys(clones).length + ')');
                } else if (data.type === 'calibration_mark') {
                    handleMark(conn.uuid, conn);
                } else if (data.type === 'laser_on') {
                    var laserClone = clones[conn.uuid];
                    if (laserClone && laserClone.calibrated) {
                        laserClone.laserOn = true;
                        laserClone.lastLaserOn = Date.now();
                        // Clicker: follow:false = a press still short enough
                        // to be a tap; keep buttons held, don't move. Older
                        // phones send no field and always follow.
                        laserClone.follow = data.follow !== false;
                    }
                } else if (data.type === 'laser_off') {
                    if (clones[conn.uuid]) clones[conn.uuid].laserOn = false;
                } else if (data.type === 'mode') {
                    handleModeRequest(conn.uuid, conn, data.mode);
                } else if (data.type === 'btn') {
                    handleMouseButton(conn.uuid, data.button, !!data.down);
                } else if (data.type === 'scroll') {
                    handleMouseScroll(conn.uuid, data.lines);
                } else if (data.type === 'pause') {
                    handlePause(conn.uuid, conn);
                } else if (data.type === 'resume_mark') {
                    handleResumeMark(conn.uuid, conn, data.id);
                } else if ('reset_mirror' in data) {
                    // Reference-compatible, though the phone UI no longer exposes reset.
                    delete initial_matrices[conn.uuid];
                } else if (typeof data.type === 'string') {
                    // Unknown typed message from a newer phone: ignore rather
                    // than misread it as an orientation packet.
                } else {
                    if (!(conn.uuid in clones)) return;

                    const q = euler2quaternion(data.alpha, data.beta, data.gamma);
                    const rotMatrix = new THREE.Matrix4();
                    rotMatrix.makeRotationFromQuaternion(q);

                    if (!(conn.uuid in initial_matrices)) {
                        if (CALIBRATION_TIME_MS < data.dt_ms) {
                            initial_matrices[conn.uuid] = rotMatrix;
                        }
                    } else {
                        rotMatrix.premultiply(initial_matrices[conn.uuid].clone().invert());
                        clones[conn.uuid].group.setRotationFromMatrix(rotMatrix);
                        clones[conn.uuid].motionPackets++;
                    }

                    updateReadout(data);
                }
            });

            conn.on('close', function() {
                if (conn.gone) return;
                conn.gone = true;
                dropPhone(conn);
            });

            conn.on('error', function(err) {
                console.error('Connection error', err);
            });
        });
    });

    peer.on('error', function(err) {
        setStatus('PeerJS error: ' + err.type);
        console.error(err);
    });

    function animate() {
        requestAnimationFrame(animate);
        updateCalibrationVisuals(performance.now());
        updatePointers();
    }
    animate();
};
