'use strict';
/**
 * clock.js - a steady Date.now for the app. The car sets its clock now and then; a time that jumps back made every wait
 * ("not before ...") last until the clock had caught up, and a run timed over the change came out wrong.
 *
 * Loaded first (main.js): from then on Date.now() never goes back in this process, and goes on evenly when the clock is set
 * back. Set ahead, it follows (the car may as well have slept), and Clock.jumps counts up: what was being timed is thrown away.
 *   Clock.jumps        how often the time jumped ahead
 *   Clock.wall(ms)     a Date.now() as the car's own clock has it: for dates that are saved or shown
 * `new Date()` is still the car's clock.
 */
const BACK_MS = 20, AHEAD_MS = 250;
const real = Date.now, Clock = { jumps: 0, shift: 0, wall: (ms) => Math.round(ms - Clock.shift) };
let w0 = null, m0 = 0, last = 0;

function steady() {
    const w = real.call(Date), h = process.hrtime(), m = h[0] * 1000 + h[1] / 1e6;
    if (w0 !== null) {
        const d = (w - w0) - (m - m0);           // how far the clock moved by itself
        if (d < -BACK_MS) Clock.shift -= d;
        else if (d > BACK_MS && Clock.shift > 0) { const k = Math.min(d, Clock.shift); Clock.shift -= k; if (d - k > AHEAD_MS) Clock.jumps++; } else if (d > AHEAD_MS) Clock.jumps++;
    }
    w0 = w; m0 = m;
    last = Math.max(last, Math.round(w + Clock.shift));
    return last;
}
if (typeof process !== 'undefined' && typeof process.hrtime === 'function' && !real.steady) { steady.steady = true; Date.now = steady; }
/** a moment, and the ms since it: asleep or not, and whichever way the car's clock was set meanwhile */
Clock.moment = () => ({ even: Date.now(), clock: new Date().getTime() });
Clock.since = (m) => Math.max(Date.now() - m.even, new Date().getTime() - m.clock);
module.exports = Clock;
