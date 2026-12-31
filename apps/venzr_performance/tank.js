'use strict';
// SPDX-License-Identifier: MIT
/**
 * tank.js - what the fuel level the instrument cluster reports (KombiIF statusRangeTankStatus.fluidLevelFuelTank, whole
 * litres) says about the tank: when it was filled, whether it is full, and whether the size entered can be right. The
 * size itself is entered by hand (flex.js): the car reports none, and its level stops short of it, because the float is
 * at its top before the tank is full (seen: 53 of a G22's 59 litres).
 *
 *   - A level the cluster holds (within SAME_L for HOLD_MS, at least 2 readings) counts; sloshing doesn't.
 *   - maxL: the highest such level ever seen. A fill-up: a held level FILL_L or more above the one held before it (also
 *     across restarts: the last held level is kept).
 *   - full(l, size): l is where the float stops: at maxL after a fill-up, and that is near enough to the size (TOP).
 *   - doubt(size): 'small' (the car showed more than the size) or 'large' (TOPS fill-ups all ended at the same level far
 *     below it), until agree(size) says the size is right all the same.
 *
 *   const t = new TankLearner(file, { fs, log, now }).load()
 *   t.feed(litres, at)   -> true when a level was held (full may have changed)
 *   t.full(litres, size) -> true: as full as the car can show
 *   t.doubt(size), t.agree(size)
 *   t.state()            -> { maxL, filled, lastL, tops }
 *   opts.onFill({ at, from, to })  at every fill-up seen (the held levels before and after it, litres)
 */
const Store = require('./store');
const SAME_L = 1.5;            // a level within this of the held one is the same level (sloshing, rounding)
const HOLD_MS = 20 * 1000;     // ... for this long, to count
const FILL_L = 8;              // a rise this big between two held levels is a fill-up
const MAX_L = 150;             // a level over this isn't believed
const TOP = 0.88;              // the float's top is at least this much of the tank
const LARGE = 0.8, TOPS = 3;   // this many fill-ups, all to the same level under this much of the size: is the size right?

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
        this.okL = null; this.okS = null;   // the highest level when a size (okS) was said to be right all the same
        this.tops = [];         // where the last TOPS fill-ups ended
        this.run = null;        // the level being watched: { lo, hi, from, last, n, held }
    }

    load() {
        try {
            const d = JSON.parse(this.fs.readFileSync(this.file, 'utf8'));
            const ok = (x) => typeof x === 'number' && x > 0 && x < MAX_L;
            this.maxL = ok(d.maxL) ? d.maxL : null;
            this.filled = d.filled === true;
            this.lastL = ok(d.lastL) ? d.lastL : null;
            this.okL = ok(d.okL) ? d.okL : null;
            this.okS = ok(d.okS) ? d.okS : null;
            this.tops = Array.isArray(d.tops) ? d.tops.filter(ok).slice(-TOPS) : [];
        } catch (e) { /* first start */ }
        return this;
    }

    save() {
        try { Store.write(this.file, JSON.stringify({ v: 2, maxL: this.maxL, filled: this.filled, lastL: this.lastL, tops: this.tops, okL: this.okL, okS: this.okS }), this.fs); } catch (e) {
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

    doubt(size) {
        const l = this.maxL;
        if (l === null || !(size > 0) || (this.okL !== null && Math.abs(l - this.okL) <= 1 && Math.abs(size - this.okS) < 0.2)) return null;
        if (l > size + 1) return 'small';
        return this.tops.length >= TOPS && this.tops.every((x) => Math.abs(l - x) <= SAME_L) && l < size * LARGE ? 'large' : null;
    }
    agree(size) { this.okL = this.maxL; this.okS = size; this.save(); }

    full(l, size) { return !!size && (l >= size || (this.filled && l >= this.maxL - 1 && this.maxL >= size * TOP)); }

    state() { return { maxL: this.maxL, filled: this.filled, lastL: this.lastL, tops: this.tops.slice() }; }
}

module.exports = { TankLearner, SAME_L, HOLD_MS, FILL_L, TOPS };
