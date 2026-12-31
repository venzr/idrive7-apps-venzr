'use strict';
/**
 * plausible.js - what a car can't do isn't timed or saved.
 *   new SpeedGate(feed, broken)   .take(t, kmh): feed(t, kmh) for each speed that can follow the one before. One reading far off is held
 *                                 back until the next: a single wrong one is dropped; a real jump (readings were missing) goes on, after
 *                                 broken() when even that can't explain it
 *   possible(result, dist)        every time of a run is one a car can drive (dist(key): metres of a distance split, or null)
 *   hardStart(result)             a launch, not an ordinary start: 0-30 mph / 0-50 km/h in about 3.6 s, or (a small engine) 0-60 mph / 0-100 km/h in
 *                                 about 10.5 s, or quicker
 *   topSpeed(list)                the highest of these speeds, a single wrong one left out
 *   hardPull(result)              the same for rolling windows that begin at everyday speeds
 *   guard(signals)                the codes a car sends for "no value yet" (just under the one for "invalid"), and anything as far off, reach
 *                                 every page as "invalid": 636 mph or 403 \u00b0F of oil otherwise; an empty message reaches none
 */
const { watchCondition, isParked } = require('./kit/condition');
const G0 = 9.80665, MPH = 1.609344;
const MOST_G = 3, SLACK_KMH = 8, QUICK_MS = 300;        // a reading may be off by this much, over at most this time
const RUN_G = 2.2, START_G = 0.38, FAR_G = 0.26, ROLL_G = 0.2, EVERYDAY_KMH = 90;
const isNum = (x) => typeof x === 'number' && isFinite(x);

class SpeedGate {
    constructor(feed, broken) { this.feed = feed; this.broken = broken || (() => {}); this.last = null; this.held = null; }
    _near(a, t, v, most) { return Math.abs(v - a.v) <= MOST_G * G0 * 3.6 * Math.min(Math.max(0, t - a.t), most) / 1000 + SLACK_KMH; }
    _pass(t, v) { this.last = { t, v }; this.feed(t, v); }
    /** true when this reading went on */
    take(t, v) {
        if (!isNum(v)) return false;
        if (!this.last || this._near(this.last, t, v, QUICK_MS)) { this.held = null; this._pass(t, v); return true; }
        const h = this.held;
        if (h && this._near(h, t, v, QUICK_MS)) {
            this.held = null;
            if (!this._near(this.last, h.t, h.v, 1e9)) this.broken();
            this._pass(h.t, h.v); this._pass(t, v);
            return true;
        }
        this.held = { t, v };
        return false;
    }
}

const span = (k) => { const m = /^(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)(mph)?$/.exec(k); return m ? { from: m[1] * (m[3] ? MPH : 1), to: m[2] * (m[3] ? MPH : 1) } : null; };
function possible(result, dist) {
    const keys = Object.keys(result || {});
    return keys.length > 0 && keys.every((k) => {
        const s = result[k], m = dist(k), w = span(k);
        if (!isNum(s) || s <= 0 || s > 3600) return false;
        return s >= (m ? Math.sqrt(2 * m / (RUN_G * G0)) : w ? (w.to - w.from) / 3.6 / (RUN_G * G0) : 0);
    });
}
const average = (w, s) => (w.to - w.from) / 3.6 / s / G0;
function hardStart(result) {
    const by = [['0-30mph', START_G], ['0-50', START_G], ['0-60mph', FAR_G], ['0-100', FAR_G]].filter((x) => isNum((result || {})[x[0]]));
    return !by.length || by.some(([k, g]) => average(span(k), result[k]) >= g);
}
const hardPull = (result) => Object.keys(result || {}).some((k) => { const w = span(k); return !w || w.from >= EVERYDAY_KMH || average(w, result[k]) >= ROLL_G; });

const FASTEST_KMH = 420, SPIKE_KMH = 40;       // no car it runs in is faster
/** The highest of a recording's speeds (km/h, null where there is none), without one that neither neighbour bears out. */
function topSpeed(list) {
    const v = list.filter(isNum), near = (i, j) => j < 0 || j >= v.length ? v.length === 1 : Math.abs(v[i] - v[j]) <= SPIKE_KMH;
    return v.reduce((m, x, i) => (x <= FASTEST_KMH && (near(i, i - 1) || near(i, i + 1)) ? Math.max(m || 0, x) : m), null);
}

// field: [from, up to (raw, both still possible), the code for "invalid"]
const POSSIBLE = {
    actualValueRPMEngineCrankshaft: [0, 48000, 65535], speedVehicleCentreOfGravity: [0, 32000, 65535], actualValueTorqueCrankshaft: [0, 4093, 4095],
    longitudinalAccelerationCentreOfGravity: [10000, 55000, 65535], lateralAccelerationCentreOfGravity: [10000, 55000, 65535],
    temperatureEngineDrive: [0, 218, 255], temperatureEngineOilDrive: [0, 218, 255], temperatureExterior: [0, 220, 255],
};
function sane(x) {
    if (!x || typeof x !== 'object') return x;
    let out = x;
    Object.keys(x).forEach((k) => { const p = Object.prototype.hasOwnProperty.call(POSSIBLE, k) ? POSSIBLE[k] : null; if (p && isNum(x[k]) && (x[k] < p[0] || x[k] > p[1])) { if (out === x) out = Object.assign({}, x); out[k] = p[2]; } });
    return out;
}
function guard(signals) {
    const was = signals && signals.watch;
    if (typeof was !== 'function' || was.sane) return;
    const watch = function (iface, instance, handlers, ...rest) {
        const h = {}; Object.keys(handlers || {}).forEach((k) => { h[k] = typeof handlers[k] === 'function' ? (v, ...more) => (v && typeof v === 'object' ? handlers[k](sane(v), ...more) : undefined) : handlers[k]; });
        return was.call(signals, iface, instance, h, ...rest);
    };
    watch.sane = true; signals.watch = watch;
}
/** fn() when the car is locked and left: the next drive doesn't begin with this one's temperatures */
const onParked = (signals, log, fn) => watchCondition(signals, log, (n) => { if (isParked(n)) fn(); }, { strict: true });
module.exports = { guard, onParked, topSpeed, FASTEST_KMH, SpeedGate, possible, hardStart, hardPull };
