// Tests for createPutDownDetector() in phone.js, using synthetic devicemotion
// streams. Run: node tests/putdown_detector_test.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const sandbox = { console, Math, window: {} };
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'phone.js'), 'utf8'), sandbox);
const { createPutDownDetector, PUTDOWN } = vm.runInContext(
    '({ createPutDownDetector, PUTDOWN })', sandbox);

// Deterministic pseudo-random noise.
let seed = 42;
function rand() { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; }
function noise(amp) { return (rand() * 2 - 1) * amp; }

const DT = 16; // ~60 Hz devicemotion

// One sample. gravityDir: unit-ish vector for where gravity points in device
// axes ([0,0,1] = lying flat). linearAmp m/s², rateAmp deg/s.
function sample(t, { linearAmp, rateAmp, gravityDir = [0, 0.3, 0.95], spike = 0, nullRate = false, nullLinear = false }) {
    const n = Math.hypot(...gravityDir);
    const g = gravityDir.map(c => c / n * 9.81);
    const lin = [noise(linearAmp) + spike, noise(linearAmp), noise(linearAmp)];
    return {
        t,
        acceleration: nullLinear ? { x: null, y: null, z: null } : { x: lin[0], y: lin[1], z: lin[2] },
        accelerationIncludingGravity: { x: g[0] + lin[0], y: g[1] + lin[1], z: g[2] + lin[2] },
        rotationRate: nullRate ? null : { alpha: noise(rateAmp), beta: noise(rateAmp), gamma: noise(rateAmp) }
    };
}

// Run phases [{ms, ...sampleOpts}], return the time (ms) of the first trigger or null.
function run(phases, detector = createPutDownDetector(PUTDOWN), t0 = 0) {
    let t = t0;
    for (const phase of phases) {
        const end = t + phase.ms;
        for (; t < end; t += DT) {
            const opts = Object.assign({}, phase);
            if (phase.spikeAt !== undefined && Math.abs(t - (end - phase.ms + phase.spikeAt)) < DT) opts.spike = 16;
            if (detector.update(sample(t, opts))) return t;
        }
    }
    return null;
}

const HAND = { linearAmp: 1.2, rateAmp: 8 };          // pointing, moving around
const STEADY_HAND = { linearAmp: 0.15, rateAmp: 2.5 }; // holding as still as possible
const TABLE = { linearAmp: 0.04, rateAmp: 0.2 };       // lying on a table
const FLAT = [0, 0, 1];
const ON_SIDE = [1, 0, 0.2];

let failures = 0;
function expect(name, ok, detail) {
    console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail !== undefined ? '  (' + detail + ')' : ''));
    if (!ok) failures++;
}

// 1. Normal pointing for a minute never pauses.
let r = run([{ ms: 60000, ...HAND }]);
expect('hand-held pointing never triggers', r === null, r);

// 2. Holding very steady, flat (laser posture) never pauses.
r = run([{ ms: 30000, ...STEADY_HAND, gravityDir: FLAT }]);
expect('steady hand held flat never triggers', r === null, r);

// 3. Hand movement with jolts (gestures) but no rest never pauses.
r = run([{ ms: 3000, ...HAND, spikeAt: 1000 }, { ms: 3000, ...HAND, spikeAt: 500 }]);
expect('gesture jolts without rest never trigger', r === null, r);

// 4. Firm put-down on its side: impact, then rest → pauses shortly after.
r = run([{ ms: 2000, ...HAND }, { ms: 100, ...HAND, spikeAt: 50 }, { ms: 3000, ...TABLE, gravityDir: ON_SIDE }]);
expect('put-down with impact triggers', r !== null && r >= 2100 + PUTDOWN.STILL_MS && r < 2100 + PUTDOWN.STILL_MS + 200, r);

// 5. Gentle put-down flat (no impact) → pauses via the resting-flat path.
r = run([{ ms: 2000, ...HAND }, { ms: 5000, ...TABLE, gravityDir: FLAT }]);
expect('gentle flat put-down triggers', r !== null && r >= 2000 + PUTDOWN.FLAT_STILL_MS && r < 2000 + PUTDOWN.FLAT_STILL_MS + 200, r);

// 6. Gentle put-down on its side (no impact, not flat): known limitation.
r = run([{ ms: 2000, ...HAND }, { ms: 5000, ...TABLE, gravityDir: ON_SIDE }]);
expect('gentle put-down on its side does not trigger (documented limit)', r === null, r);

// 7. Impact long before the rest does not count.
r = run([{ ms: 100, ...HAND, spikeAt: 50 }, { ms: 3000, ...HAND }, { ms: 3000, ...TABLE, gravityDir: ON_SIDE }]);
expect('stale impact does not trigger', r === null, r);

// 8. Grace period after resume: lying flat right after reset waits for the grace.
let d = createPutDownDetector(PUTDOWN);
d.reset(0);
r = run([{ ms: 5000, ...TABLE, gravityDir: FLAT }], d, 0);
expect('grace period delays trigger after resume',
    r !== null && r >= PUTDOWN.GRACE_AFTER_RESUME_MS + PUTDOWN.FLAT_STILL_MS, r);

// 9. Fires once per put-down, not continuously.
d = createPutDownDetector(PUTDOWN);
const first = run([{ ms: 2000, ...HAND }, { ms: 100, ...HAND, spikeAt: 50 }, { ms: 1000, ...TABLE, gravityDir: ON_SIDE }], d);
const again = run([{ ms: 3000, ...TABLE, gravityDir: ON_SIDE }], d, 3100);
expect('fires once per put-down', first !== null && again === null, first + ' / ' + again);

// 10. Device without gyroscope rate never triggers (no false pauses).
r = run([{ ms: 2000, ...HAND, nullRate: true }, { ms: 5000, ...TABLE, gravityDir: FLAT, nullRate: true }]);
expect('no rotationRate → never triggers', r === null, r);

// 11. Device without gravity-free acceleration still works via fallback.
r = run([{ ms: 2000, ...HAND, nullLinear: true }, { ms: 100, ...HAND, nullLinear: true, spikeAt: 50 },
         { ms: 3000, ...TABLE, gravityDir: ON_SIDE, nullLinear: true }]);
expect('fallback without gravity-free acceleration triggers', r !== null, r);

process.exit(failures ? 1 : 0);
