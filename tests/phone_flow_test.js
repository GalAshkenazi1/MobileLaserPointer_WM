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
        flush: () => new Promise(r => setImmediate(r)),
        body: document.body,
        fireWindow: evt => (windowListeners[evt] || []).forEach(fn => fn({}))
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

    // --- Clicker mode.
    p = runPhone();
    await p.flush();
    const ev = extra => Object.assign({ preventDefault() {}, pointerId: 1 }, extra);
    const since = i => p.sent().slice(i);
    const types = list => list.map(m => m.type + (m.type === 'btn' ? ':' + m.button + ':' + (m.down ? 'down' : 'up') : '') +
        (m.type === 'scroll' ? ':' + m.lines : '') + (m.type === 'mode' ? ':' + m.mode : ''));

    p.host({ type: 'host_info', features: { pause: true, mouse: false } });
    p.host({ type: 'calibration_point', index: 0 });
    p.host({ type: 'calibration_done', rms: 0.01 });
    expect('no mouse feature: no mode toggle', !p.visible('mode_toggle'));
    p.host({ type: 'host_info', features: { pause: true, mouse: true } });
    expect('mouse feature: mode toggle shown', p.visible('mode_toggle') &&
        p.el('mode_toggle').textContent === 'Switch to clicker');

    let mark = p.sent().length;
    p.el('mode_toggle').fire('click');
    p.advance(500);
    expect('mode request resent until acked', types(since(mark)).filter(t => t === 'mode:mouse').length > 1,
        types(since(mark)));
    p.host({ type: 'mode', mode: 'mouse', message: '' });
    expect('clicker layout shown', p.body.classList.contains('clicker-mode') && !p.visible('hold_laser') &&
        !p.visible('change_color') && p.el('mode_toggle').textContent === 'Switch to laser');
    mark = p.sent().length;
    p.advance(2000);
    expect('mode resends stop after ack', !types(since(mark)).includes('mode:mouse'));

    // Move hold, then Left while moving.
    mark = p.sent().length;
    p.el('hold_move').fire('pointerdown', ev());
    expect('move hold starts heartbeat, no button', JSON.stringify(types(since(mark))) === '["laser_on"]');
    p.el('btn_left').fire('pointerdown', ev({ pointerId: 2 }));
    p.el('btn_left').fire('pointerup', ev({ pointerId: 2 }));
    p.el('btn_left').fire('lostpointercapture', ev({ pointerId: 2 }));
    expect('left click while moving', JSON.stringify(types(since(mark))) ===
        '["laser_on","btn:left:down","btn:left:up"]', types(since(mark)));
    p.advance(1000);
    expect('heartbeat continues while holding', types(since(mark)).filter(t => t === 'laser_on').length >= 5);
    p.el('hold_move').fire('pointerup', ev());
    expect('releasing the last hold sends laser_off', types(since(mark)).slice(-1)[0] === 'laser_off');

    // Left alone: heartbeat + down, up + laser_off.
    mark = p.sent().length;
    p.el('btn_left').fire('pointerdown', ev());
    p.el('btn_left').fire('pointerup', ev());
    expect('left alone', JSON.stringify(types(since(mark))) ===
        '["laser_on","btn:left:down","btn:left:up","laser_off"]', types(since(mark)));

    // Right.
    mark = p.sent().length;
    p.el('btn_right').fire('pointerdown', ev());
    p.el('btn_right').fire('pointercancel', ev());
    expect('right press, cancel releases', JSON.stringify(types(since(mark))) ===
        '["laser_on","btn:right:down","btn:right:up","laser_off"]', types(since(mark)));

    // Scroll strip: 24 px per line, drag up = positive.
    mark = p.sent().length;
    p.el('scroll_strip').fire('pointerdown', ev({ clientY: 300 }));
    p.el('scroll_strip').fire('pointermove', ev({ clientY: 250 })); // 50 px → 2 lines, 2 px carried
    p.el('scroll_strip').fire('pointermove', ev({ clientY: 230 })); // 22 px carried → none
    p.el('scroll_strip').fire('pointermove', ev({ clientY: 228 })); // 24 → 1
    p.el('scroll_strip').fire('pointermove', ev({ clientY: 300 })); // -72 → -3
    p.el('scroll_strip').fire('pointerup', ev());
    p.el('scroll_strip').fire('pointermove', ev({ clientY: 100 })); // after release: ignored
    expect('scroll lines', JSON.stringify(types(since(mark))) === '["scroll:2","scroll:1","scroll:-3"]',
        types(since(mark)));

    // Pause while holding Left releases it and hides the clicker.
    p.el('btn_left').fire('pointerdown', ev());
    mark = p.sent().length;
    p.el('pause').fire('click');
    expect('pause releases held button', JSON.stringify(types(since(mark)).slice(0, 2)) ===
        '["btn:left:up","laser_off"]', types(since(mark)));
    expect('paused hides clicker', !p.body.classList.contains('clicker-mode') && p.visible('resume'));
    p.host({ type: 'paused' });
    p.el('btn_left').fire('pointerdown', ev());
    expect('buttons dead while paused', !types(since(mark)).includes('btn:left:down'));
    p.el('resume').fire('click');
    p.host({ type: 'resumed' });
    expect('resume returns to clicker layout', p.body.classList.contains('clicker-mode'));

    // Losing focus while holding releases.
    p.el('btn_right').fire('pointerdown', ev());
    mark = p.sent().length;
    p.fireWindow('blur');
    expect('blur releases held button', JSON.stringify(types(since(mark))) === '["btn:right:up","laser_off"]',
        types(since(mark)));

    // Back to laser.
    p.el('mode_toggle').fire('click');
    p.host({ type: 'mode', mode: 'laser', message: '' });
    expect('back to laser layout', !p.body.classList.contains('clicker-mode') && p.visible('hold_laser') &&
        p.visible('change_color'));

    // Host refuses clicker (e.g. Accessibility not granted).
    p.el('mode_toggle').fire('click');
    p.host({ type: 'mode', mode: 'laser', message: 'Allow mouse control: System Settings' });
    expect('refusal keeps laser and shows reason', p.visible('hold_laser') &&
        /Allow mouse control/.test(p.el('status').textContent), p.el('status').textContent);

    process.exit(failures ? 1 : 0);
})();
