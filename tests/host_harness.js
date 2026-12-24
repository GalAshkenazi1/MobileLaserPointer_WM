// Headless harness for host.js: stubs DOM + PeerJS, drives a scripted session,
// and prints a deterministic JSON trace of everything observable.
//
// Usage (from the repo root):
//   node tests/host_harness.js --check        run every scenario, compare to
//                                            tests/host_harness.<name>.expected.json
//   node tests/host_harness.js <scenario>     print one scenario's trace
//   node tests/host_harness.js <scenario> --update   rewrite its expected file
//
// Each scenario runs in a fresh child process so host.js state never leaks.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const projectDir = path.resolve(__dirname, '..');
const args = process.argv.slice(2);

function expectedPath(name) {
    return path.join(__dirname, 'host_harness.' + name + '.expected.json');
}

if (args[0] === '--check') {
    const names = fs.readdirSync(__dirname)
        .map(f => (f.match(/^host_harness\.(.+)\.expected\.json$/) || [])[1])
        .filter(Boolean);
    let failed = 0;
    for (const name of names) {
        let actual, checksOk = true;
        try {
            actual = execFileSync(process.execPath, [__filename, name],
                { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
        } catch (err) {
            actual = err.stdout || '';
            checksOk = false; // a check() inside the scenario failed
        }
        const expected = fs.readFileSync(expectedPath(name), 'utf8');
        const matches = actual === expected;
        const ok = checksOk && matches;
        if (!ok) failed++;
        console.log((ok ? 'PASS ' : 'FAIL ') + name +
            (checksOk ? '' : ' (checks failed)') + (matches ? '' : ' (trace differs from expected)'));
    }
    process.exit(failed ? 1 : 0);
}

const scenario = args[0] || 'basic';
const updateExpected = args.includes('--update');

function makeClassList() {
    const set = new Set();
    return {
        add: (...c) => c.forEach(x => set.add(x)),
        remove: (...c) => c.forEach(x => set.delete(x)),
        contains: c => set.has(c),
        toggle: (c, force) => {
            const on = force === undefined ? !set.has(c) : !!force;
            if (on) set.add(c); else set.delete(c);
            return on;
        },
        toString: () => [...set].sort().join(' ')
    };
}

function makeElement(tag, id) {
    const el = {
        tagName: tag, id: id || '', className: '', textContent: '', innerHTML: '',
        style: {}, children: [], classList: makeClassList(), removed: false,
        appendChild(child) { this.children.push(child); child.parent = this; return child; },
        remove() { this.removed = true; },
        addEventListener() {}
    };
    return el;
}

const elementsById = {};
const createdElements = [];
const document = {
    body: makeElement('body', 'body'),
    getElementById(id) {
        if (!elementsById[id]) elementsById[id] = makeElement('div', id);
        return elementsById[id];
    },
    createElement(tag) {
        const el = makeElement(tag);
        createdElements.push(el);
        return el;
    }
};

let nowMs = 1000;
let rafCallback = null;
const trace = [];

class FakeConn {
    constructor() { this.handlers = {}; this.sent = []; this.open = true; }
    on(evt, fn) { this.handlers[evt] = fn; }
    send(msg) { this.sent.push(JSON.parse(msg)); }
    emit(evt, arg) { if (this.handlers[evt]) this.handlers[evt](arg); }
}

let peerInstance = null;
class FakePeer {
    constructor() { this.handlers = {}; peerInstance = this; }
    on(evt, fn) { this.handlers[evt] = fn; }
    emit(evt, arg) { if (this.handlers[evt]) this.handlers[evt](arg); }
}

let uuidCounter = 0;
const sandbox = {
    console, Math, JSON, Date: { now: () => nowMs },
    document,
    performance: { now: () => nowMs },
    requestAnimationFrame: fn => { rafCallback = fn; },
    crypto: { getRandomValues: arr => { arr[0] = (uuidCounter++ * 37) & 255; return arr; } },
    URL, URLSearchParams,
    location: { search: '', href: 'https://host.example/index.html' },
    qrcode: () => ({ addData() {}, make() {}, createImgTag: () => '<img>' }),
    Peer: FakePeer
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
sandbox.self = sandbox;
vm.createContext(sandbox);

vm.runInContext(fs.readFileSync(path.join(projectDir, 'vendor/three.min.js'), 'utf8'), sandbox);
vm.runInContext(fs.readFileSync(path.join(projectDir, 'host.js'), 'utf8'), sandbox);
// Optional extra scripts (later steps may split host.js).
for (const extra of (process.env.EXTRA_SCRIPTS || '').split(',').filter(Boolean)) {
    vm.runInContext(fs.readFileSync(path.join(projectDir, extra), 'utf8'), sandbox);
}

sandbox.window.onload();
peerInstance.emit('open', 'HOSTID');

function round(x) { return typeof x === 'number' ? Math.round(x * 1e4) / 1e4 : x; }

function snapshot(label) {
    const spots = createdElements.filter(e => e.className === 'laser-spot').map(e => ({
        visible: e.classList.contains('visible'), removed: e.removed,
        left: e.style.left ? round(parseFloat(e.style.left)) : null,
        top: e.style.top ? round(parseFloat(e.style.top)) : null,
        bg: e.style.background
    }));
    const markers = createdElements.filter(e => e.className === 'calibration-marker')
        .map(e => e.classList.contains('visible') ? 1 : 0).join('');
    const ghosts = createdElements.filter(e => e.className === 'calibration-ghost')
        .map(e => e.classList.contains('visible') ? 1 : 0).join('');
    const entry = {
        label,
        status: document.getElementById('status').textContent,
        calib: document.getElementById('calibration-status').textContent,
        body: document.body.classList.toString(),
        markers, ghosts, spots
    };
    trace.push(entry);
    return entry;
}

function frame() { nowMs += 16; rafCallback(); }

function connectPhone() {
    const conn = new FakeConn();
    peerInstance.emit('connection', conn);
    return conn;
}

function send(conn, obj) { conn.emit('data', JSON.stringify(obj)); }

let phoneT = 0;
function orient(conn, alpha, beta, gamma) {
    phoneT += 50;
    send(conn, { alpha, beta, gamma, dt_ms: phoneT });
}

// Aim offsets in degrees for each calibration target (corners then centre).
const AIMS = [[12, 8], [-12, 8], [-12, -8], [12, -8], [0, 0]];
const BASE = [30, 5, 0];

// drift = [dAlpha, dBeta]: simulates fused-orientation drift after a put-down.
let drift = [0, 0];
function aim(conn, dx, dy) {
    orient(conn, BASE[0] + dx + drift[0], BASE[1] + dy + drift[1], BASE[2]);
}

function spot(i) {
    const e = createdElements.filter(x => x.className === 'laser-spot')[i || 0];
    return {
        visible: e.classList.contains('visible'),
        x: parseFloat(e.style.left), y: parseFloat(e.style.top)
    };
}

function check(name, ok, detail) {
    trace.push({ check: name, ok: !!ok, detail: detail === undefined ? null : detail });
    if (!ok) {
        console.error('CHECK FAILED: ' + name + ' ' + JSON.stringify(detail));
        process.exitCode = 1;
    }
}

// Aims spread over the page (degrees), used to compare mappings.
const PROBES = [[0, 0], [6, 4], [-6, -4], [10, -6], [-9, 7], [3, -2]];

// Laser positions (percent) for every probe, with the laser held.
function probePositions(conn) {
    return PROBES.map(([dx, dy]) => {
        send(conn, { type: 'laser_on' });
        aim(conn, dx, dy);
        frame();
        return spot();
    });
}

// Largest distance (percent of the page) between two probe position lists.
function maxError(a, b) {
    return round(Math.max(...a.map((p, i) => Math.hypot(p.x - b[i].x, p.y - b[i].y))));
}

function calibrate(conn) {
    AIMS.forEach(([dx, dy], i) => {
        aim(conn, dx, dy);
        frame();
        send(conn, { type: 'calibration_mark' });
        snapshot('mark ' + (i + 1));
    });
}

const scenarios = {
    // Put-down pause and one-point resume.
    pause() {
        const conn = connectPhone();
        send(conn, { color: 'hsl(10, 90%, 55%)' });
        for (let i = 0; i < 5; i++) orient(conn, ...BASE);
        check('host announces pause feature',
            conn.sent.some(m => m.type === 'host_info' && m.features && m.features.pause));

        // Pause/resume before calibration are ignored.
        send(conn, { type: 'pause' });
        send(conn, { type: 'resume_mark' });
        check('pause/resume ignored while calibrating',
            !conn.sent.some(m => m.type === 'paused' || m.type === 'resumed'));

        calibrate(conn);
        frame(); snapshot('calibrated');
        const reference = probePositions(conn);
        check('probes all on page', reference.every(p => p.visible));

        // --- Pause: spot hidden even while laser_on keeps arriving.
        send(conn, { type: 'pause' });
        check('host acks pause', conn.sent[conn.sent.length - 1].type === 'paused');
        send(conn, { type: 'laser_on' });
        aim(conn, 0, 0); frame();
        let snap = snapshot('paused');
        check('spot hidden while paused', !spot().visible);
        check('only centre marker shown while paused',
            snap.markers === '00001' && snap.body.includes('paused'));
        check('overlay stays in calibrated look while paused',
            snap.body.includes('calibrated'));

        // --- Put down, picked up with pure yaw drift.
        drift = [25, 0];
        aim(conn, 0, 0);
        send(conn, { type: 'resume_mark' });
        check('host acks resume', conn.sent[conn.sent.length - 1].type === 'resumed');
        frame();
        snap = snapshot('resumed (yaw drift)');
        check('centre marker hidden after resume', snap.markers === '00000'
            && !snap.body.includes('paused'));
        const yawErr = maxError(reference, probePositions(conn));
        check('yaw drift fully corrected (<0.05% of page)', yawErr < 0.05, yawErr);

        // Show what the error would have been without resume.
        send(conn, { type: 'pause' });
        drift = [25 + 8, 0];
        const uncorrected = (() => {
            // Resume while aiming 8° off-centre, i.e. no correction for the
            // extra 8° yaw: shows the probes really move when not corrected.
            aim(conn, 8, 0);
            send(conn, { type: 'resume_mark' });
            const off = maxError(reference, probePositions(conn));
            return off;
        })();
        check('resume anchors to where the phone points (sanity)', uncorrected > 5, uncorrected);

        // --- Yaw + pitch disturbance. Pitch error on the target is fixed;
        // the rest is the small non-linearity of beta vs. world pitch.
        send(conn, { type: 'pause' });
        drift = [-40, 4];
        aim(conn, 0, 0);
        send(conn, { type: 'resume_mark' });
        const yawPitchErr = maxError(reference, probePositions(conn));
        check('yaw+pitch drift corrected (<1% of page)', yawPitchErr < 1, yawPitchErr);

        // --- Lost pause message: resume alone still re-centres.
        drift = [12, 0];
        aim(conn, 0, 0);
        send(conn, { type: 'resume_mark' });
        const lostPauseErr = maxError(reference, probePositions(conn));
        check('resume without pause still corrects', lostPauseErr < 0.05, lostPauseErr);

        // --- Delayed duplicate of a resume tap: acked, but must not re-anchor
        // to where the phone points now.
        send(conn, { type: 'pause' });
        drift = [-20, 0];
        aim(conn, 0, 0);
        send(conn, { type: 'resume_mark', id: 7 });
        aim(conn, 9, -5); // user has moved on when the resend arrives
        const acksBefore = conn.sent.filter(m => m.type === 'resumed').length;
        send(conn, { type: 'resume_mark', id: 7 });
        check('duplicate resume re-acked',
            conn.sent.filter(m => m.type === 'resumed').length === acksBefore + 1);
        const dupErr = maxError(reference, probePositions(conn));
        check('duplicate resume does not re-anchor', dupErr < 0.05, dupErr);

        // A new tap (new id) does re-anchor.
        drift = [12, 0];
        aim(conn, 0, 0);
        send(conn, { type: 'resume_mark', id: 8 });
        const newTapErr = maxError(reference, probePositions(conn));
        check('new resume id re-anchors', newTapErr < 0.05, newTapErr);

        // --- Unknown future message type is ignored, mapping unchanged.
        send(conn, { type: 'some_future_message', alpha: 999 });
        check('unknown message ignored', maxError(reference, probePositions(conn)) < 0.05);

        // --- Recalibrate clears the correction: with drift removed and a
        // fresh calibration, positions match the original again.
        drift = [0, 0];
        send(conn, { type: 'recalibrate' });
        calibrate(conn);
        const recalErr = maxError(reference, probePositions(conn));
        check('recalibrate clears correction', recalErr < 0.05, recalErr);

        // --- Pause then disconnect: no stale paused class left behind.
        send(conn, { type: 'pause' });
        frame();
        conn.emit('close'); frame();
        snap = snapshot('closed while paused');
        check('paused class cleared on disconnect', !snap.body.includes('paused'));
    },

    basic() {
        snapshot('start');
        const conn = connectPhone();
        send(conn, { color: 'hsl(10, 90%, 55%)' });
        orient(conn, ...BASE); orient(conn, ...BASE); orient(conn, ...BASE);
        orient(conn, ...BASE); orient(conn, ...BASE); // passes 200ms baseline
        frame(); snapshot('connected');
        calibrate(conn);
        frame(); snapshot('calibrated');

        // Laser off: no spot even while moving.
        aim(conn, 3, 2); frame(); snapshot('moved, laser off');

        send(conn, { type: 'laser_on' });
        for (const [dx, dy] of [[0, 0], [6, 4], [-6, -4], [12, 8], [30, 0], [-3, 7]]) {
            aim(conn, dx, dy); frame(); snapshot('laser at ' + dx + ',' + dy);
            send(conn, { type: 'laser_on' });
        }

        send(conn, { type: 'set_color', color: 'hsl(200, 90%, 55%)' });
        frame(); snapshot('color');

        // Heartbeat timeout.
        nowMs += 700; frame(); snapshot('laser timed out');

        send(conn, { type: 'laser_on' }); frame(); snapshot('laser on again');
        send(conn, { type: 'laser_off' }); frame(); snapshot('laser off');

        // Recalibrate and orphan-mark self-heal.
        send(conn, { type: 'recalibrate' }); frame(); snapshot('recalibrate');
        calibrate(conn); frame(); snapshot('recalibrated');
        send(conn, { type: 'calibration_mark' }); frame(); snapshot('orphan mark');

        // Second phone + disconnects.
        const conn2 = connectPhone();
        send(conn2, { color: 'hsl(100, 90%, 55%)' }); frame(); snapshot('phone 2');
        conn.emit('close'); frame(); snapshot('phone 1 closed');
        conn2.emit('close'); frame(); snapshot('all closed');

        trace.push({ sent1: conn.sent, sent2: conn2.sent });
    }
};

if (!scenarios[scenario]) {
    console.error('Unknown scenario: ' + scenario + '. Known: ' + Object.keys(scenarios).join(', '));
    process.exit(2);
}
scenarios[scenario]();
const output = JSON.stringify(trace, null, 1) + '\n';
if (updateExpected) {
    fs.writeFileSync(expectedPath(scenario), output);
    console.error('Wrote ' + expectedPath(scenario));
} else {
    process.stdout.write(output);
}
