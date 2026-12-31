'use strict';
// SPDX-License-Identifier: MIT
/**
 * tank.js - the fuel tank's size and whether it is full, from the fuel level the instrument cluster reports (KombiIF
 * statusRangeTankStatus.fluidLevelFuelTank, whole litres). The car reports no capacity of its own, and its level stops
 * short of it: the float is at its top before the tank is full (seen: 53 of a G22's 59 litres). So the highest level seen
 * is not the tank's size, it is what a full tank reads as:
 *
 *   - A level the cluster holds (within SAME_L for HOLD_MS, at least 2 readings) counts; sloshing doesn't.
 *   - maxL: the highest such level ever seen. A fill-up: a held level FILL_L or more above the one held before it (also
 *     across restarts: the last held level is kept).
 *   - size(set): the size set, unless the car shows another: a level above it (then the next size BMW fits, SIZES), or
 *     TOPS fill-ups that all ended at the same level far below it (SMALL of it: a smaller tank).
 *   - full(l, size): l is where the float stops: at maxL after a fill-up, and that is near enough to the size (TOP).
 *
 *   const t = new TankLearner(file, { fs, log, now }).load()
 *   t.feed(litres, at)   -> true when a level was held (the size or full may have changed)
 *   t.size(set)          -> litres (set: the size to start from, litres)
 *   t.full(litres, size) -> true: as full as the car can show
 *   t.state()            -> { maxL, filled, lastL, tops }
 *   t.forget()           starts learning afresh (another car, a wrong value)
 *   opts.onFill({ at, from, to })  at every fill-up seen (the held levels before and after it, litres)
 */
const Store = require('./store');
const SAME_L = 1.5;            // a level within this of the held one is the same level (sloshing, rounding)
const HOLD_MS = 20 * 1000;     // ... for this long, to count
const FILL_L = 8;              // a rise this big between two held levels is a fill-up
const MIN_L = 25, MAX_L = 150; // tank sizes outside these aren't believed
const SIZES = [40, 52, 59, 65, 68, 78, 83];   // the tanks BMW fits, litres
const TOP = 0.88;              // the float's top is at least this much of the tank
const SMALL = 0.8, TOPS = 3;   // this many fill-ups, all to the same level under this much of the size set: a smaller tank
/** the tank a highest level of l belongs to */
const sizeOver = (l) => { const s = SIZES.filter((x) => x >= l)[0]; return s === undefined ? l : s; };

class TankLearner {
    constructor(file, opts) {
        this.file = file;
        this.fs = (opts && opts.fs) || require('fs');
        this.log = opts && opts.log;
        this.now = (opts && opts.now) || Date.now;
        this.onFill = (opts && opts.onFill) || null;    // ({ at, from, to }) at every fill-up seen (Station Truth)
        this.maxL = null;       // highest held level
        this.filled = false;    // a fill-up was seen
        this.lastL = null;      // the last held level (kept across restarts)
        this.old = true;        // no file of this version yet (v 2: sizes start from 15.6 gal / 59 l)
        this.tops = [];         // where the last TOPS fill-ups ended
        this.run = null;        // the level being watched: { lo, hi, from, last, n, held }
    }

    load() {
        try {
            const d = JSON.parse(this.fs.readFileSync(this.file, 'utf8'));
            this.old = !(d.v >= 2);
            const ok = (x) => typeof x === 'number' && x > 0 && x < MAX_L;
            this.maxL = ok(d.maxL) ? d.maxL : null;
            this.filled = d.filled === true;
            this.lastL = ok(d.lastL) ? d.lastL : null;
            this.tops = Array.isArray(d.tops) ? d.tops.filter(ok).slice(-TOPS) : [];
        } catch (e) { /* first start */ }
        return this;
    }

    save() {
        this.old = false;
        try { Store.write(this.file, JSON.stringify({ v: 2, maxL: this.maxL, filled: this.filled, lastL: this.lastL, tops: this.tops }), this.fs); } catch (e) {
            if (this.log) this.log.warn('tank: ' + e.message);
        }
    }

    feed(l, at) {
        if (typeof l !== 'number' || !isFinite(l) || l <= 0 || l >= MAX_L) return false;
        at = at || this.now();
        const r = this.run;
        if (r && Math.max(r.hi, l) - Math.min(r.lo, l) <= SAME_L && at >= r.last) {
            r.lo = Math.min(r.lo, l); r.hi = Math.max(r.hi, l); r.last = at; r.n++;
        } else this.run = { lo: l, hi: l, from: at, last: at, n: 1, held: false };
        const h = this.run;
        if (h.held || h.n < 2 || h.last - h.from < HOLD_MS) return false;
        // the level is held: count it once
        h.held = true;
        const level = Math.round(h.lo);
        if (this.lastL !== null && level - this.lastL >= FILL_L) {
            if (!this.filled && this.log) this.log.info('tank: fill-up seen (' + this.lastL + ' -> ' + level + ' l)');
            this.filled = true;
            this.tops = this.tops.concat(level).slice(-TOPS);
            if (this.onFill) { try { this.onFill({ at, from: this.lastL, to: level }); } catch (e) { if (this.log) this.log.warn('tank: ' + e.message); } }
        }
        if (this.maxL === null || level > this.maxL) this.maxL = level;
        this.lastL = level;
        this.save();
        return true;
    }

    size(set) {
        const l = this.maxL;
        if (!(l >= MIN_L)) return set;
        if (l > set) return sizeOver(l);
        const same = this.tops.length >= TOPS && this.tops.every((x) => l - x <= SAME_L);
        return same && l <= set * SMALL ? sizeOver(l) : set;
    }

    full(l, size) { return l >= size || (this.filled && l >= this.maxL - 1 && this.maxL >= size * TOP); }

    state() { return { maxL: this.maxL, filled: this.filled, lastL: this.lastL, tops: this.tops.slice() }; }

    forget() {
        this.maxL = null; this.filled = false; this.tops = []; this.run = null;   // (lastL stays: the next fill-up is seen from it)
        this.save();
        if (this.log) this.log.info('tank size forgotten: learning again');
    }
}

module.exports = { TankLearner, SAME_L, HOLD_MS, FILL_L, MIN_L, SIZES, TOPS };
