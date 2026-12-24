// Headless test of phone.js UI states for pause/resume. Stubs DOM, PeerJS,
// NoSleep and timers. Run: node tests/phone_flow_test.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function runPhone() {
    const elements = {};
    const windowListeners = {};
    let timers = [];
    let nowMs = 0;

    function makeElement(id) {
        const listeners = {};
        const classes = new Set();
        return {
            id, style: {}, textContent: '', width: 240, height: 240, listeners,
            classList: {
                add: c => classes.add(c), remove: c => classes.delete(c),
                contains: c => classes.has(c),
                toggle: (c, f) => ((f === undefined ? !classes.has(c) : f) ? classes.add(c) : classes.delete(c))
            },
            setAttribute() {},
            addEventListener(evt, fn) { (listeners[evt] = listeners[evt] || []).push(fn); },
            getContext() {
                return new Proxy({}, {
                    get: (_, k) => k === 'createImageData'
                        ? (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) })
                        : () => {}
                });
            },
            getBoundingClientRect: () => ({ left: 0, top: 0, width: 240, height: 240 }),
            fire(evt, arg) { (listeners[evt] || []).forEach(fn => fn(arg || { preventDefault() {} })); }
        };
    }

    const document = {
        body: makeElement('body'),
        getElementById: id => (elements[id] = elements[id] || makeElement(id)),
        createElement: () => makeElement('canvas'),
        addEventListener() {},
        hidden: false
    };

    let conn = null;
    class FakePeer {
        constructor() { this.h = {}; FakePeer.instance = this; }
        on(e, fn) { this.h[e] = fn; }
        connect() {
            conn = { h: {}, open: true, sent: [], on(e, fn) { this.h[e] = fn; }, send(m) { this.sent.push(JSON.parse(m)); } };
            return conn;
        }
    }

    const sandbox = {
        console, Math, JSON, document, Promise,
        NoSleep: class { enable() { return Promise.resolve(); } },
        DeviceMotionEvent: class {}, // Android-style: no permission prompt
        Peer: FakePeer,
        Date: class { constructor() { this.v = nowMs; } valueOf() { return this.v; } },
        performance: { now: () => nowMs },
        setInterval: (fn, ms) => { const t = { fn, ms, next: nowMs + ms, live: true }; timers.push(t); return t; },
        clearInterval: t => { if (t) t.live = false; },
        localStorage: { store: {}, getItem(k) { return this.store[k] || null; }, setItem(k, v) { this.store[k] = v; } }
    };
    sandbox.window = sandbox;
    sandbox.window.location = { hash: '#hid=HOST' };
    sandbox.window.addEventListener = (evt, fn) => { (windowListeners[evt] = windowListeners[evt] || []).push(fn); };
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'phone.js'), 'utf8'), sandbox);
    sandbox.window.onload();

    FakePeer.instance.h.open('PHONE');
    conn.h.open();
    elements.connect.fire('click');

    return {
        el: id => elements[id],
        visible: id => elements[id].style.display === 'block',
        sent: () => conn.sent,
        sentTypes: () => conn.sent.map(m => m.type).filter(Boolean),
        host: msg => conn.h.data(JSON.stringify(msg)),
        advance(ms) {
            const end = nowMs + ms;
            for (; nowMs <= end; nowMs++) {
                timers.filter(t => t.live && t.next <= nowMs).forEach(t => { t.next += t.ms; t.fn(); });
            }
        },
        windowListeners,
        flush: () => new Promise(r => setImmediate(r))
    };
}

let failures = 0;
function expect(name, ok, detail) {
    console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail !== undefined ? '  (' + JSON.stringify(detail) + ')' : ''));
    if (!ok) failures++;
}

(async () => {
    // --- New host (announces pause).
    let p = runPhone();
    await p.flush();
    expect('devicemotion listener added after orientation start', (p.windowListeners.devicemotion || []).length === 1);

    p.host({ type: 'host_info', features: { pause: true } });
    p.host({ type: 'calibration_point', index: 0 });
    expect('calibrating: pause hidden', !p.visible('pause') && p.visible('mark_point'));
    p.host({ type: 'calibration_done', rms: 0.01 });
    expect('ready: laser, pause, auto-pause, recalibrate shown',
        p.visible('hold_laser') && p.visible('pause') && p.visible('auto_pause') && p.visible('recalibrate'));
    expect('ready: resume hidden', !p.visible('resume'));

    // Pause button.
    p.el('pause').fire('click');
    expect('pause sends pause', p.sentTypes().slice(-1)[0] === 'pause');
    expect('paused: resume shown, laser + pause hidden',
        p.visible('resume') && !p.visible('hold_laser') && !p.visible('pause'));
    p.advance(1000);
    const pauseResends = p.sentTypes().filter(t => t === 'pause').length;
    expect('pause resent until acked', pauseResends > 1, pauseResends);
    p.host({ type: 'paused' });
    p.advance(2000);
    expect('pause resends stop after ack', p.sentTypes().filter(t => t === 'pause').length === pauseResends);

    // Laser cannot start while paused.
    p.el('hold_laser').fire('pointerdown');
    expect('laser blocked while paused', !p.sentTypes().includes('laser_on'));

    // Resume.
    p.el('resume').fire('click');
    expect('resume sends resume_mark', p.sentTypes().slice(-1)[0] === 'resume_mark');
    p.host({ type: 'resumed' });
    expect('resumed: back to ready', p.visible('hold_laser') && p.visible('pause') && !p.visible('resume'));
    p.el('hold_laser').fire('pointerdown');
    expect('laser works after resume', p.sentTypes().includes('laser_on'));
    p.el('hold_laser').fire('pointerup');

    // Resume with no ack gives up with a message after retries.
    p.el('pause').fire('click');
    p.host({ type: 'paused' });
    p.el('resume').fire('click');
    p.advance(5000);
    const resumeIds = p.sent().filter(m => m.type === 'resume_mark').map(m => m.id);
    const lastId = resumeIds[resumeIds.length - 1];
    expect('resume resends reuse one id; a new tap gets a new id',
        resumeIds.length > 2 && resumeIds[0] !== lastId &&
        resumeIds.filter(i => i === lastId).length === resumeIds.length - 1, resumeIds);
    expect('resume gives up with message', /did not respond/.test(p.el('status').textContent),
        p.el('status').textContent);
    expect('still paused after failed resume', p.visible('resume'));

    // Recalibrate from paused leaves the paused state.
    p.el('recalibrate').fire('click');
    expect('recalibrate from paused shows mark', p.visible('mark_point') && !p.visible('resume'));

    // Auto-pause toggle persists.
    p.el('auto_pause').fire('click');
    expect('auto-pause toggles off', p.el('auto_pause').textContent === 'Auto-pause: off');

    // --- Old host (no host_info): no pause controls.
    p = runPhone();
    await p.flush();
    p.host({ type: 'calibration_point', index: 0 });
    p.host({ type: 'calibration_done', rms: 0.01 });
    expect('old host: pause controls hidden', !p.visible('pause') && !p.visible('auto_pause') && p.visible('hold_laser'));
    p.el('pause').fire('click');
    expect('old host: pause never sent', !p.sentTypes().includes('pause'));

    // host_info arriving after calibration_done still reveals pause.
    p.host({ type: 'host_info', features: { pause: true } });
    expect('late host_info reveals pause', p.visible('pause'));

    process.exit(failures ? 1 : 0);
})();
