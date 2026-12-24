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
        const actual = execFileSync(process.execPath, [__filename, name], { encoding: 'utf8' });
        const expected = fs.readFileSync(expectedPath(name), 'utf8');
        const ok = actual === expected;
        if (!ok) failed++;
        console.log((ok ? 'PASS ' : 'FAIL ') + name);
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
    trace.push({
        label,
        status: document.getElementById('status').textContent,
        calib: document.getElementById('calibration-status').textContent,
        body: document.body.classList.toString(),
        markers, ghosts, spots
    });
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

function aim(conn, dx, dy) { orient(conn, BASE[0] + dx, BASE[1] + dy, BASE[2]); }

function calibrate(conn) {
    AIMS.forEach(([dx, dy], i) => {
        aim(conn, dx, dy);
        frame();
        send(conn, { type: 'calibration_mark' });
        snapshot('mark ' + (i + 1));
    });
}

const scenarios = {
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
