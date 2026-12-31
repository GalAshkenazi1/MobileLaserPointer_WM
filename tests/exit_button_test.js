// Tests for host-exit.js: the Exit button on the overlay's QR screen.
// Run: node tests/exit_button_test.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function run(withApi) {
    const classes = new Set();
    const listeners = {};
    const calls = [];
    let tick = null;
    let rect = { left: 900.4, top: 700.2, width: 120.3, height: 40 };
    const button = {
        listeners: {},
        addEventListener(evt, fn) { this.listeners[evt] = fn; },
        getBoundingClientRect: () => rect
    };
    const sandbox = {
        document: {
            body: { classList: {
                add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c)
            } },
            getElementById: id => (id === 'exit-button' ? button : null)
        },
        setInterval: (fn, ms) => { tick = fn; return 1; },
        devicePixelRatio: 1.25,
        JSON, Math
    };
    sandbox.window = sandbox;
    sandbox.addEventListener = (evt, fn) => { listeners[evt] = fn; };
    if (withApi) {
        sandbox.pywebview = { api: {
            set_hit_rect: (...args) => calls.push(['set_hit_rect'].concat(args)),
            exit_overlay: () => calls.push(['exit_overlay'])
        } };
    }
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'host-exit.js'), 'utf8'), sandbox);
    return {
        classes, calls, button, tick: () => tick(),
        setRect: r => { rect = r; }
    };
}

let failed = 0;
function check(name, ok, detail) {
    console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || detail === undefined ? '' : ' — ' + JSON.stringify(detail)));
    if (!ok) failed++;
}

// Browser host page or test pattern: no launcher api, nothing happens.
let t = run(false);
t.classes.add('awaiting-connection');
t.tick();
check('no api: button stays hidden', !t.classes.has('can-exit'));
check('no api: no calls', t.calls.length === 0, t.calls);

// Overlay on the QR screen.
t = run(true);
t.classes.add('awaiting-connection');
t.tick();
check('api: button can show', t.classes.has('can-exit'));
const rects = t.calls.filter(c => c[0] === 'set_hit_rect' && c.length > 1);
check('QR screen reports the button rect with devicePixelRatio',
    rects.length === 1 && JSON.stringify(rects[0]) === JSON.stringify(['set_hit_rect', 900, 700, 121, 40, 1.25]),
    t.calls);

let n = t.calls.length;
t.tick();
check('unchanged rect is not sent again', t.calls.length === n, t.calls);

t.setRect({ left: 800, top: 600, width: 120, height: 40 });
t.tick();
check('moved rect is sent', JSON.stringify(t.calls[t.calls.length - 1]) === JSON.stringify(['set_hit_rect', 800, 600, 120, 40, 1.25]), t.calls);

t.classes.delete('awaiting-connection');  // a phone connected
t.tick();
check('leaving the QR screen clears the rect',
    JSON.stringify(t.calls[t.calls.length - 1]) === JSON.stringify(['set_hit_rect']), t.calls);
n = t.calls.length;
t.tick();
check('cleared rect is not sent again', t.calls.length === n, t.calls);

t.button.listeners.click();
check('click exits', JSON.stringify(t.calls[t.calls.length - 1]) === JSON.stringify(['exit_overlay']), t.calls);

process.exit(failed ? 1 : 0);
