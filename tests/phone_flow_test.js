// Headless test of phone.js UI states: connect, calibration, pause/resume,
// clicker (double-tap, ring scroll), color box, hand and auto-pause toggles.
// Stubs DOM, PeerJS, NoSleep and timers. Run: node tests/phone_flow_test.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');

// opts.motion: 'live' (default: the sensor sends readings) or 'silent' (no
// events, like Android with motion sensors blocked). opts.ios: 'granted' |
// 'denied' gives DeviceOrientationEvent.requestPermission (iPhone).
// opts.ua: navigator.userAgent.
function runPhone(storage, opts) {
    opts = opts || {};
    const elements = {};
    const windowListeners = {};
    let timers = [];
    let nowMs = 0;

    function makeElement(id) {
        const listeners = {};
        const classes = new Set();
        const attrs = {};
        return {
            id, style: {}, textContent: '', listeners, children: [], attrs,
            classList: {
                add: c => classes.add(c), remove: c => classes.delete(c),
                contains: c => classes.has(c),
                toggle: (c, f) => ((f === undefined ? !classes.has(c) : f) ? classes.add(c) : classes.delete(c))
            },
            setAttribute(k, v) { attrs[k] = String(v); },
            getAttribute(k) { return k in attrs ? attrs[k] : null; },
            appendChild(child) { this.children.push(child); },
            addEventListener(evt, fn) { (listeners[evt] = listeners[evt] || []).push(fn); },
            getBoundingClientRect: () => ({ left: 0, top: 0, width: 240, height: 240 }),
            fire(evt, arg) { (listeners[evt] || []).forEach(fn => fn(arg || { preventDefault() {} })); }
        };
    }

    const rootProps = {};
    const document = {
        body: makeElement('body'),
        documentElement: { style: { setProperty: (k, v) => { rootProps[k] = v; } } },
        getElementById: id => (elements[id] = elements[id] || makeElement(id)),
        querySelector: sel => (elements[sel] = elements[sel] || makeElement(sel)),
        createElement: tag => makeElement(tag),
        addEventListener() {},
        hidden: false
    };

    let conn = null;
    class FakePeer {
        constructor() { this.h = {}; FakePeer.instance = this; FakePeer.count = (FakePeer.count || 0) + 1; }
        on(e, fn) { this.h[e] = fn; }
        destroy() { this.destroyed = true; }
        connect() {
            conn = { h: {}, open: true, sent: [], on(e, fn) { this.h[e] = fn; },
                orient: [],
                send(m) {
                    if (!this.open) return;
                    const msg = JSON.parse(m);
                    ('alpha' in msg && !msg.type ? this.orient : this.sent).push(msg);
                },
                close() { this.open = false; this.closed = true; } };
            return conn;
        }
    }

    const sandbox = {
        console, Math, JSON, document, Promise, Number, String, Object,
        NoSleep: class { enable() { return Promise.resolve(); } disable() {} },
        DeviceMotionEvent: class {}, // Android-style: no permission prompt
        navigator: { userAgent: opts.ua || 'Mozilla/5.0 (Linux; Android 14) Chrome/131 Mobile' },
        Peer: FakePeer,
        Date: class { constructor() { this.v = nowMs; } valueOf() { return this.v; } },
        performance: { now: () => nowMs },
        setInterval: (fn, ms) => { const t = { fn, ms, next: nowMs + ms, live: true }; timers.push(t); return t; },
        clearInterval: t => { if (t) t.live = false; },
        setTimeout: (fn, ms) => { const t = { fn: () => { t.live = false; fn(); }, ms, next: nowMs + ms, live: true }; timers.push(t); return t; },
        clearTimeout: t => { if (t) t.live = false; },
        localStorage: storage || { store: {}, getItem(k) { return this.store[k] || null; }, setItem(k, v) { this.store[k] = v; } }
    };
    sandbox.window = sandbox;
    sandbox.window.location = { hash: '#hid=HOST', reload() { this.reloaded = (this.reloaded || 0) + 1; } };
    const permission = { answer: opts.ios, asked: 0 };
    if (opts.ios) {
        sandbox.DeviceOrientationEvent = class {};
        sandbox.DeviceOrientationEvent.requestPermission = () => { permission.asked++; return Promise.resolve(permission.answer); };
    }
    // Fake sensor: a reading every 50 ms to whoever listens, while live.
    const sensor = { live: opts.motion !== 'silent' };
    timers.push({ fn: () => { if (sensor.live) (windowListeners.deviceorientation || []).forEach(fn => fn({ alpha: 10, beta: 20, gamma: 0 })); },
        ms: 50, next: 50, live: true });
    sandbox.window.addEventListener = (evt, fn) => { (windowListeners[evt] = windowListeners[evt] || []).push(fn); };
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'phone.js'), 'utf8'), sandbox);
    sandbox.window.onload();

    const states = ['connecting', 'connect', 'waiting', 'calibrating', 'ready', 'paused', 'off'];
    const api = {
        el: id => document.getElementById(id),
        q: sel => document.querySelector(sel),
        body: document.body,
        has: c => document.body.classList.contains(c),
        state: () => states.filter(s => document.body.classList.contains('state-' + s)).join(','),
        sent: () => conn.sent,
        conn: () => conn,
        peers: () => FakePeer.count,
        reconnect() { FakePeer.instance.h.open('PHONE'); conn.h.open(); },
        sentTypes: () => conn.sent.map(m => m.type).filter(Boolean),
        host: msg => conn.h.data(JSON.stringify(msg)),
        advance(ms) {
            const end = nowMs + ms;
            for (; nowMs < end; nowMs++) {
                timers.filter(t => t.live && t.next <= nowMs).forEach(t => { t.next += t.ms; t.fn(); });
            }
        },
        windowListeners,
        rootProps,
        sensor,
        permission,
        location: sandbox.window.location,
        storage: sandbox.localStorage,
        flush: () => new Promise(r => setImmediate(r)),
        fireWindow: evt => (windowListeners[evt] || []).forEach(fn => fn({}))
    };

    api.stateBeforeOpen = api.state();
    FakePeer.instance.h.open('PHONE');
    conn.h.open();
    api.stateAfterOpen = api.state();
    api.el('trigger').fire('click');
    return api;
}

let failures = 0;
function expect(name, ok, detail) {
    console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail !== undefined ? '  (' + JSON.stringify(detail) + ')' : ''));
    if (!ok) failures++;
}

const ev = extra => Object.assign({ preventDefault() {}, pointerId: 1 }, extra);
const types = list => list.map(m => m.type + (m.type === 'btn' ? ':' + m.button + ':' + (m.down ? 'down' : 'up') : '') +
    (m.type === 'scroll' ? ':' + m.lines : '') + (m.type === 'mode' ? ':' + m.mode : ''));

function calibrate(p, features) {
    if (features) p.host({ type: 'host_info', features });
    p.host({ type: 'calibration_point', index: 0 });
    p.host({ type: 'calibration_done', rms: 0.01 });
}

(async () => {
    // --- Connect and calibrate.
    let p = runPhone();
    await p.flush();
    expect('starts connecting, then offers Connect on the centre button',
        p.stateBeforeOpen === 'connecting' && p.stateAfterOpen === 'connect');
    expect('Connect tap sends color and waits', p.state() === 'waiting' && 'color' in p.sent()[0]);
    expect('devicemotion listener added after orientation start', (p.windowListeners.devicemotion || []).length === 1);

    p.host({ type: 'host_info', features: { pause: true } });
    p.host({ type: 'calibration_point', index: 0 });
    expect('calibrating: centre button is Mark, point 1', p.state() === 'calibrating' &&
        p.el('trigger_title').textContent === 'Mark' && p.el('trigger_sub').textContent === 'point 1 of 5');
    p.host({ type: 'calibration_point', index: 2 });
    expect('calibration map: two done, third current',
        p.q('#calib_map .t0').classList.contains('done') && p.q('#calib_map .t1').classList.contains('done') &&
        p.q('#calib_map .t2').classList.contains('current') && !p.q('#calib_map .t3').classList.contains('done'));
    p.el('trigger').fire('click');
    expect('Mark tap sends calibration_mark', p.sentTypes().slice(-1)[0] === 'calibration_mark');
    p.host({ type: 'calibration_done', rms: 0.01 });
    expect('ready: laser state with pause available', p.state() === 'ready' && p.has('has-pause') &&
        !p.has('clicker-mode') && p.el('mode_name').textContent === 'Laser');

    // Laser hold on the centre button.
    p.el('trigger').fire('pointerdown', ev());
    expect('hold starts the laser', p.sentTypes().slice(-1)[0] === 'laser_on' && p.el('trigger').classList.contains('active'));
    p.advance(450);
    p.el('trigger').fire('pointerup', ev());
    expect('heartbeat while held, laser_off on release',
        p.sentTypes().filter(t => t === 'laser_on').length >= 3 && p.sentTypes().slice(-1)[0] === 'laser_off');

    // Pause button.
    p.el('pause').fire('click');
    expect('pause sends pause', p.sentTypes().slice(-1)[0] === 'pause');
    expect('paused: centre button is Resume, pause slot offers Recalibrate', p.state() === 'paused' &&
        p.el('trigger_title').textContent === 'Resume' && p.el('pause').textContent === 'Recalibrate');
    p.advance(1000);
    const pauseResends = p.sentTypes().filter(t => t === 'pause').length;
    expect('pause resent until acked', pauseResends > 1, pauseResends);
    p.host({ type: 'paused' });
    p.advance(2000);
    expect('pause resends stop after ack', p.sentTypes().filter(t => t === 'pause').length === pauseResends);

    let mark = p.sent().length;
    p.el('trigger').fire('pointerdown', ev());
    expect('laser blocked while paused', !p.sentTypes().slice(mark).includes('laser_on'));

    p.el('trigger').fire('click');
    expect('Resume tap sends resume_mark', p.sentTypes().slice(-1)[0] === 'resume_mark');
    p.host({ type: 'resumed' });
    expect('resumed: back to ready', p.state() === 'ready');

    // Resume with no ack gives up with a message after retries.
    p.el('pause').fire('click');
    p.host({ type: 'paused' });
    p.el('trigger').fire('click');
    p.advance(5000);
    const resumeIds = p.sent().filter(m => m.type === 'resume_mark').map(m => m.id);
    const lastId = resumeIds[resumeIds.length - 1];
    expect('resume resends reuse one id; a new tap gets a new id',
        resumeIds.length > 2 && resumeIds[0] !== lastId &&
        resumeIds.filter(i => i === lastId).length === resumeIds.length - 1, resumeIds);
    expect('resume gives up with message', /did not respond/.test(p.el('status').textContent),
        p.el('status').textContent);
    expect('still paused after failed resume', p.state() === 'paused');

    // Recalibrate from the paused pause slot.
    p.el('pause').fire('click');
    expect('Recalibrate from paused: calibrating, recalibrate sent',
        p.state() === 'calibrating' && p.sentTypes().slice(-1)[0] === 'recalibrate');
    calibrate(p);

    // Auto-pause toggle: label, class, hint, persisted.
    p.el('auto_pause').fire('click');
    expect('auto-pause off: label, class and hint', p.el('auto_label').textContent === 'Auto-pause off' &&
        p.has('auto-off') && /Auto-pause is off/.test(p.el('status').textContent) &&
        p.storage.getItem('autoPause') === 'off');

    // Hand toggle, persisted for the next visit.
    p.el('hand_toggle').fire('click');
    expect('left hand: class, label, stored', p.has('left-handed') &&
        p.el('hand_label').textContent === 'Use right hand' && p.storage.getItem('hand') === 'left');
    const again = runPhone(p.storage);
    await again.flush();
    expect('hand and auto-pause remembered', again.has('left-handed') && again.has('auto-off'));

    // Color box.
    p.el('change_color').fire('click');
    expect('Color opens the box', p.has('color-open') && p.el('change_color').getAttribute('aria-expanded') === 'true');
    const hues = p.el('hue_grid').children;
    mark = p.sent().length;
    hues[8].fire('click');
    const colorMsg = p.sent().slice(mark).find(m => m.type === 'set_color');
    expect('12 hues; picking one sends set_color and updates the dot',
        hues.length === 12 && colorMsg && colorMsg.color === 'hsl(240, 90%, 55%)' &&
        p.rootProps['--laser'] === 'hsl(240, 90%, 55%)' && hues[8].classList.contains('selected') &&
        hues.filter(h => h.classList.contains('selected')).length === 1, colorMsg);
    p.el('color_done').fire('click');
    expect('Done closes the box', !p.has('color-open'));
    p.el('change_color').fire('click');
    p.el('color_scrim').fire('click');
    expect('tapping outside closes the box', !p.has('color-open'));

    // --- Old host (no host_info): no pause controls.
    p = runPhone();
    await p.flush();
    calibrate(p);
    expect('old host: no pause, no clicker', !p.has('has-pause') && !p.has('has-mouse') && p.state() === 'ready');
    p.el('pause').fire('click');
    expect('old host: pause never sent', !p.sentTypes().includes('pause'));
    p.host({ type: 'host_info', features: { pause: true } });
    expect('late host_info reveals pause', p.has('has-pause'));

    // --- Clicker mode.
    p = runPhone();
    await p.flush();
    const since = i => p.sent().slice(i);
    calibrate(p, { pause: true, mouse: false });
    expect('no mouse feature: no mode switch', !p.has('has-mouse'));
    p.el('mode_clicker').fire('click');
    expect('no mouse feature: switch does nothing', !p.sentTypes().includes('mode'));
    p.host({ type: 'host_info', features: { pause: true, mouse: true } });
    expect('mouse feature: mode switch shown', p.has('has-mouse'));

    mark = p.sent().length;
    p.el('mode_clicker').fire('click');
    p.advance(500);
    expect('mode request resent until acked', types(since(mark)).filter(t => t === 'mode:mouse').length > 1,
        types(since(mark)));
    p.host({ type: 'mode', mode: 'mouse', message: '' });
    expect('clicker layout shown', p.has('clicker-mode') && p.el('mode_name').textContent === 'Clicker' &&
        p.el('trigger_sub').textContent === 'double-tap to click' &&
        p.el('mode_clicker').getAttribute('aria-pressed') === 'true');
    mark = p.sent().length;
    p.advance(2000);
    expect('mode resends stop after ack', !types(since(mark)).includes('mode:mouse'));

    // Hold the centre button: move only.
    p.advance(1000);
    mark = p.sent().length;
    p.el('trigger').fire('pointerdown', ev());
    p.advance(400);
    p.el('trigger').fire('pointerup', ev());
    p.el('trigger').fire('lostpointercapture', ev());
    expect('hold moves, no click', !types(since(mark)).some(t => t.startsWith('btn')) &&
        types(since(mark))[0] === 'laser_on' && types(since(mark)).slice(-1)[0] === 'laser_off', types(since(mark)));
    // Tap vs hold: the cursor follows only once a press outlasts a tap.
    const follows = list => list.filter(m => m.type === 'laser_on').map(m => m.follow);
    expect('hold: still at first, follows after a tap\'s length',
        follows(since(mark))[0] === false && follows(since(mark)).includes(true) &&
        follows(since(mark)).indexOf(true) > 0, follows(since(mark)));
    p.advance(1000);
    mark = p.sent().length;
    p.el('trigger').fire('pointerdown', ev());
    p.advance(240);
    const beforeThreshold = follows(since(mark));
    p.advance(20);
    p.el('trigger').fire('pointerup', ev());
    expect('follow starts right at 250 ms, not at the next heartbeat',
        !beforeThreshold.includes(true) && follows(since(mark)).slice(-1)[0] === true, follows(since(mark)));

    // Double-tap: tap, then a second press within 300 ms holds left.
    p.advance(1000);
    mark = p.sent().length;
    p.el('trigger').fire('pointerdown', ev());
    p.advance(60);
    p.el('trigger').fire('pointerup', ev());
    p.el('trigger').fire('lostpointercapture', ev());
    p.advance(120);
    p.el('trigger').fire('pointerdown', ev());
    p.advance(60);
    p.el('trigger').fire('pointerup', ev());
    expect('double-tap clicks', JSON.stringify(types(since(mark))) ===
        '["laser_on","laser_off","laser_on","btn:left:down","btn:left:up","laser_off"]', types(since(mark)));
    expect('double-tap never moves the cursor', follows(since(mark)).every(f => f === false), follows(since(mark)));

    // The tap after a double-tap starts fresh (no triple-click).
    p.advance(100);
    mark = p.sent().length;
    p.el('trigger').fire('pointerdown', ev());
    p.el('trigger').fire('pointerup', ev());
    expect('third tap is a move, not a click', !types(since(mark)).some(t => t.startsWith('btn')), types(since(mark)));

    // Double-tap and hold drags: left stays down while held.
    p.advance(1000);
    p.el('trigger').fire('pointerdown', ev());
    p.advance(50);
    p.el('trigger').fire('pointerup', ev());
    p.advance(100);
    mark = p.sent().length;
    p.el('trigger').fire('pointerdown', ev());
    p.advance(900);
    const dragging = types(since(mark));
    p.el('trigger').fire('pointerup', ev());
    expect('double-tap and hold drags', dragging[1] === 'btn:left:down' && !dragging.includes('btn:left:up') &&
        dragging.filter(t => t === 'laser_on').length >= 4 && types(since(mark)).slice(-2).join() === 'btn:left:up,laser_off',
        dragging);
    const dragFollow = follows(p.sent().slice(mark));
    expect('drag: clicks in place, then follows', dragFollow[0] === false && dragFollow.includes(true), dragFollow);

    // Too slow a second tap, or a long first press: no click.
    p.advance(1000);
    mark = p.sent().length;
    p.el('trigger').fire('pointerdown', ev());
    p.advance(50);
    p.el('trigger').fire('pointerup', ev());
    p.advance(400);
    p.el('trigger').fire('pointerdown', ev());
    p.el('trigger').fire('pointerup', ev());
    p.advance(1000);
    p.el('trigger').fire('pointerdown', ev());
    p.advance(400);
    p.el('trigger').fire('pointerup', ev());
    p.advance(100);
    p.el('trigger').fire('pointerdown', ev());
    p.el('trigger').fire('pointerup', ev());
    expect('slow second tap or long first press: no click', !types(since(mark)).some(t => t.startsWith('btn')),
        types(since(mark)));

    // L while moving with the centre button.
    p.advance(1000);
    mark = p.sent().length;
    p.el('trigger').fire('pointerdown', ev());
    p.el('btn_left').fire('pointerdown', ev({ pointerId: 2 }));
    p.el('btn_left').fire('pointerup', ev({ pointerId: 2 }));
    p.el('btn_left').fire('lostpointercapture', ev({ pointerId: 2 }));
    expect('L click while moving', JSON.stringify(types(since(mark))) ===
        '["laser_on","btn:left:down","btn:left:up"]', types(since(mark)));
    p.el('trigger').fire('pointerup', ev());
    expect('releasing the last hold sends laser_off', types(since(mark)).slice(-1)[0] === 'laser_off');

    // L tap clicks in place; L held drags.
    p.advance(1000);
    mark = p.sent().length;
    p.el('btn_left').fire('pointerdown', ev({ pointerId: 2 }));
    p.advance(80);
    p.el('btn_left').fire('pointerup', ev({ pointerId: 2 }));
    expect('L tap never moves the cursor', follows(since(mark)).every(f => f === false) &&
        JSON.stringify(types(since(mark))) === '["laser_on","btn:left:down","btn:left:up","laser_off"]',
        types(since(mark)));
    p.advance(1000);
    mark = p.sent().length;
    p.el('btn_left').fire('pointerdown', ev({ pointerId: 2 }));
    p.advance(400);
    p.el('btn_left').fire('pointerup', ev({ pointerId: 2 }));
    expect('L held: follows (drag)', follows(since(mark))[0] === false && follows(since(mark)).includes(true),
        follows(since(mark)));

    // R press, cancel releases.
    p.advance(1000);
    mark = p.sent().length;
    p.el('btn_right').fire('pointerdown', ev());
    p.el('btn_right').fire('pointercancel', ev());
    expect('R press, cancel releases', JSON.stringify(types(since(mark))) ===
        '["laser_on","btn:right:down","btn:right:up","laser_off"]', types(since(mark)));

    // Scroll ring: 15° per line, clockwise positive. Ring centre is (120,120).
    const at = deg => ev({ clientX: 120 + 100 * Math.cos(deg * Math.PI / 180), clientY: 120 + 100 * Math.sin(deg * Math.PI / 180) });
    mark = p.sent().length;
    p.el('scroll_ring').fire('pointerdown', at(0));
    p.el('scroll_ring').fire('pointermove', at(40));   // +40 → 2 lines, 10 carried
    p.el('scroll_ring').fire('pointermove', at(50));   // +10 → 20 → 1 line, 5 carried
    p.el('scroll_ring').fire('pointermove', at(-10));  // -60 → -55 → -3 lines
    p.el('scroll_ring').fire('pointermove', at(170));
    p.el('scroll_ring').fire('pointermove', at(-170)); // across ±180: +20, not -340
    p.el('scroll_ring').fire('pointerup', ev());
    p.el('scroll_ring').fire('pointermove', at(90));   // after release: ignored
    const scrolls = types(since(mark));
    expect('ring scroll lines', JSON.stringify(scrolls.slice(0, 3)) === '["scroll:2","scroll:1","scroll:-3"]' &&
        !scrolls.some(t => t === 'scroll:-22' || t === 'scroll:-23'), scrolls);

    // Pause while holding L releases it and leaves the clicker.
    p.el('btn_left').fire('pointerdown', ev());
    mark = p.sent().length;
    p.el('pause').fire('click');
    expect('pause releases held button', JSON.stringify(types(since(mark)).slice(0, 2)) ===
        '["btn:left:up","laser_off"]', types(since(mark)));
    expect('paused leaves clicker layout', !p.has('clicker-mode') && p.state() === 'paused');
    p.host({ type: 'paused' });
    p.el('btn_left').fire('pointerdown', ev());
    p.el('trigger').fire('pointerdown', ev());
    expect('buttons dead while paused', !types(since(mark)).includes('btn:left:down'));
    p.el('trigger').fire('click');
    p.host({ type: 'resumed' });
    expect('resume returns to clicker layout', p.has('clicker-mode') && p.state() === 'ready');

    // Losing focus while holding releases.
    p.el('btn_right').fire('pointerdown', ev());
    mark = p.sent().length;
    p.fireWindow('blur');
    expect('blur releases held button', JSON.stringify(types(since(mark))) === '["btn:right:up","laser_off"]',
        types(since(mark)));

    // Back to laser.
    p.el('mode_laser').fire('click');
    p.host({ type: 'mode', mode: 'laser', message: '' });
    expect('back to laser layout', !p.has('clicker-mode') && p.el('mode_name').textContent === 'Laser');

    // Host refuses clicker (e.g. Accessibility not granted).
    p.el('mode_clicker').fire('click');
    p.host({ type: 'mode', mode: 'laser', message: 'Allow mouse control: System Settings' });
    expect('refusal keeps laser and shows reason', !p.has('clicker-mode') &&
        /Allow mouse control/.test(p.el('status').textContent), p.el('status').textContent);

    // --- Leaving -----------------------------------------------------------
    {
        const p = runPhone();
        calibrate(p, { pause: true, mouse: true });
        const first = p.conn();

        // Power: one tap only arms it.
        p.el('power').fire('click');
        expect('power: first tap only arms', p.state() === 'ready' && p.el('power').classList.contains('armed') &&
            /again to turn off/.test(p.el('status').textContent));
        p.advance(3100);
        expect('power: disarms after 3 s', !p.el('power').classList.contains('armed') && p.state() === 'ready' &&
            p.el('status').textContent === 'Hold the centre button to point.');

        // Two taps: says bye, closes, shows Off.
        p.el('trigger').fire('pointerdown', ev());
        p.el('power').fire('click');
        p.el('power').fire('click');
        const tail = types(first.sent.slice(-2));
        expect('power: stops the laser, then says bye', JSON.stringify(tail) === '["laser_off","bye"]', tail);
        expect('power: off screen', p.state() === 'off' && p.el('mode_name').textContent === 'Off' &&
            p.el('trigger_title').textContent === 'Turn on');
        p.advance(200);
        expect('power: connection closed', first.closed === true);
        first.h.close();
        expect('power: our own close is not an error', p.el('mode_name').textContent === 'Off');

        // Turn on: a fresh connection, then Connect as usual.
        const peersBefore = p.peers();
        p.el('trigger').fire('click');
        expect('turn on: reconnects', p.peers() === peersBefore + 1 && p.state() === 'connecting');
        p.reconnect();
        expect('turn on: back to Connect', p.state() === 'connect' && p.conn() !== first);
        p.el('trigger').fire('click');
        expect('turn on: sends the same color again', p.sent()[0].color === first.sent[0].color);
        p.host({ type: 'host_info', features: { pause: true } });
        p.host({ type: 'calibration_point', index: 0 });
        expect('turn on: calibrates from point 1', p.state() === 'calibrating' &&
            p.el('mode_name').textContent === 'Calibrating');
    }
    {
        // The screen quits: an explicit bye.
        const p = runPhone();
        calibrate(p, { pause: true });
        p.el('trigger').fire('pointerdown', ev());
        p.host({ type: 'bye' });
        expect('screen bye: shows Screen closed', p.state() === 'off' &&
            p.el('mode_name').textContent === 'Screen closed' && /closed on the computer/.test(p.el('status').textContent));
    }
    {
        // The screen goes silent (killed, crashed): heartbeat stops.
        const p = runPhone();
        calibrate(p, { pause: true });
        p.host({ type: 'host_alive' });
        p.advance(4000);
        p.host({ type: 'host_alive' });
        p.advance(4000);
        expect('silence: still connected while heartbeats arrive', p.state() === 'ready');
        p.advance(2500);
        expect('silence: Screen closed after 5 s without one', p.state() === 'off' &&
            p.el('mode_name').textContent === 'Screen closed');
    }
    {
        // An older screen never sends host_alive: no false alarm.
        const p = runPhone();
        calibrate(p, { pause: true });
        p.advance(20000);
        expect('old screen: no heartbeat, no false alarm', p.state() === 'ready');
        p.conn().h.close();
        expect('old screen: a closed connection still shows', p.state() === 'off' &&
            p.el('mode_name').textContent === 'Disconnected' && p.el('trigger_title').textContent === 'Retry');
    }
    {
        // Long messages switch to smaller type so the remote never moves.
        const p = runPhone();
        calibrate(p, { pause: true, mouse: true });
        p.el('mode_clicker').fire('click');
        p.host({ type: 'mode', mode: 'laser', message: 'Allow mouse control: System Settings › Privacy & Security › Accessibility › enable the app running the launcher.' });
        expect('long message uses small type', p.el('status').classList.contains('long'));
        p.el('pause').fire('click');
        expect('short message uses normal type', !p.el('status').classList.contains('long'));
    }

    // --- Motion access: the warning stays and Mark is off until data flows.
    {
        // Android with motion sensors blocked: no readings at all.
        const p = runPhone(null, { motion: 'silent' });
        p.host({ type: 'calibration_point', index: 0 });
        p.advance(1000);
        expect('silent sensor: not flagged before the check time', !p.has('state-motion') && p.has('state-calibrating'));
        p.advance(2000);
        expect('silent sensor: motion-off state', p.has('state-motion') && p.has('motion-blocked') &&
            p.el('mode_name').textContent === 'Motion off' && p.el('trigger_title').textContent === 'Reload',
            p.state());
        expect('silent sensor: hint explains', /no motion data/i.test(p.el('status').textContent), p.el('status').textContent);
        p.host({ type: 'calibration_point', index: 1 });
        expect('warning survives the next calibration step', p.has('state-motion') &&
            /no motion data/i.test(p.el('status').textContent), p.el('status').textContent);
        const mark = p.sent().length;
        p.el('trigger').fire('click');
        expect('no Mark while motion is off; Reload reloads the page',
            !p.sent().slice(mark).some(m => m.type === 'calibration_mark') && p.location.reloaded === 1);
        p.sensor.live = true;
        p.advance(100);
        expect('readings arrive: back to calibrating at the host\'s point', p.has('state-calibrating') &&
            !p.has('motion-blocked') && p.el('trigger_sub').textContent === 'point 2 of 5' &&
            /lit target/.test(p.el('status').textContent), p.el('status').textContent);
        p.el('trigger').fire('click');
        expect('Mark works again', p.sent().slice(-1)[0].type === 'calibration_mark');
    }
    {
        // iPhone, motion access denied.
        const p = runPhone(null, { ios: 'denied', ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' });
        await p.flush();
        p.host({ type: 'calibration_point', index: 0 });
        expect('denied: motion-off state with Allow', p.has('state-motion') &&
            p.el('trigger_title').textContent === 'Allow' && p.permission.asked === 1, p.state());
        expect('denied: hint says so', /motion access is off/i.test(p.el('status').textContent), p.el('status').textContent);
        p.advance(5000);
        expect('denied: no readings are sent', p.conn().orient.length === 0);
        p.el('trigger').fire('click');
        await p.flush();
        expect('Allow asks again; still denied keeps the warning', p.permission.asked === 2 &&
            p.has('state-motion') && /still/i.test(p.el('status').textContent), p.el('status').textContent);
        p.permission.answer = 'granted';
        p.el('trigger').fire('click');
        await p.flush();
        p.advance(100);
        expect('granted: readings flow, back to calibrating', p.permission.asked === 3 &&
            p.conn().orient.length > 0 && p.has('state-calibrating') && !p.has('motion-blocked'), p.state());
    }
    {
        // A live sensor never shows the warning.
        const p = runPhone();
        calibrate(p, { pause: true, mouse: true });
        p.advance(5000);
        expect('live sensor: never motion-off', !p.has('state-motion') && p.has('state-ready'));
    }
    {
        // Info sheet: opens on the phone's own platform; tabs switch.
        const android = runPhone();
        android.el('info').fire('click');
        expect('info opens the help sheet', android.has('help-open') &&
            android.el('info').getAttribute('aria-expanded') === 'true');
        expect('Android phone: Android steps first', android.el('help_android').getAttribute('aria-pressed') === 'true' &&
            android.body.getAttribute('data-help') === 'android');
        android.el('help_ios').fire('click');
        expect('iPhone tab switches', android.el('help_ios').getAttribute('aria-pressed') === 'true' &&
            android.el('help_android').getAttribute('aria-pressed') === 'false' &&
            android.body.getAttribute('data-help') === 'ios');
        android.el('help_done').fire('click');
        expect('Done closes it', !android.has('help-open') && android.el('info').getAttribute('aria-expanded') === 'false');
        android.el('info').fire('click');
        android.el('help_scrim').fire('click');
        expect('tapping outside closes it', !android.has('help-open'));
        const iphone = runPhone(null, { ios: 'granted', ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' });
        iphone.el('info').fire('click');
        expect('iPhone: iPhone steps first', iphone.body.getAttribute('data-help') === 'ios');
    }

    process.exit(failures ? 1 : 0);
})();
