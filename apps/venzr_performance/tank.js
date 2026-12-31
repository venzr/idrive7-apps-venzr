'use strict';
// SPDX-License-Identifier: MIT
/**
 * tank.js - how much fuel is in the tank, from the level the instrument cluster reports (KombiIF
 * statusRangeTankStatus.fluidLevelFuelTank, whole litres). That number stops short of the tank's size: the floats are at
 * their top before the tank is full (seen: 53 of a G22's 59 litres). So it says how full the tank is, not how much is in it:
 * 50 of the 53 it shows at most is 94 %, as BMW's own app has it, and 94 % of the size is what is in the tank. The size is
 * entered by hand (flex.js), the car reports none.
 *
 *   - A level the cluster holds (within SAME_L for HOLD_MS, at least 2 readings) counts; sloshing doesn't.
 *   - A fill-up: a held level FILL_L or more above the one held before it (also across restarts: the last held level is
 *     kept). The level may climb on for a while after it (CLIMB_MS, until it falls): still the same one.
 *   - top(size): what the car shows with a full tank: the highest of the last TOPS fill-ups that ended near enough to the
 *     size (TOP). null until the tank was filled up once; amount() then is the car's own number, which can be too low.
 *   - doubt(size): 'small' (the car showed more than the size) or 'large' (TOPS fill-ups all ended at the same level far
 *     below it), until agree(size) says the size is right all the same.
 *
 *   const t = new TankLearner(file, { fs, log, now }).load()
 *   t.feed(litres, at)      -> true when a level was held (top may have changed)
 *   t.level(at)             -> the level now without the sloshing: the middle one of the last WINDOW_MS, or null
 *   t.amount(litres, size)  -> { l: litres in the tank, part: 0 to 1, full, exact: the top is known }
 *   t.doubt(size), t.agree(size)
 *   t.state()               -> { maxL, filled, lastL, tops }
 *   opts.onFill({ at, from, to })  at every fill-up seen (the held levels before and after it, as the car has them)
 *   opts.onRise({ to })            the level climbed on after it
 */
const Store = require('./store');
const SAME_L = 1.5;            // a level within this of the held one is the same level (sloshing, rounding)
const HOLD_MS = 20 * 1000;     // ... for this long, to count
const FILL_L = 8;              // a rise this big between two held levels is a fill-up
const MAX_L = 150;             // a level over this isn't believed
const TOP = 0.88;              // the float's top is at least this much of the tank
const CLIMB_MS = 30 * 60 * 1000, WINDOW_MS = 45 * 1000;
const LARGE = 0.8, TOPS = 3;   // this many fill-ups, all to the same level under this much of the size: is the size right?

class TankLearner {
    constructor(file, opts) {
        this.file = file;
        this.fs = (opts && opts.fs) || require('fs');
        this.log = opts && opts.log;
        this.now = (opts && opts.now) || Date.now;
        this.onFill = (opts && opts.onFill) || null;    // ({ at, from, to }) at every fill-up seen (Station Truth)
        this.onRise = (opts && opts.onRise) || null;
        this.maxL = null;       // highest held level
        this.filled = false;    // a fill-up was seen
        this.lastL = null;      // the last held level (kept across restarts)
        this.okL = null; this.okS = null;   // the highest level when a size (okS) was said to be right all the same
        this.tops = [];         // where the last TOPS fill-ups ended
        this.fillAt = null;     // the last fill-up
        this.recent = [];       // [at, l] of the last WINDOW_MS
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
            this.fillAt = typeof d.fillAt === 'number' ? d.fillAt : null;
            this.okS = ok(d.okS) ? d.okS : null;
            this.tops = Array.isArray(d.tops) ? d.tops.filter(ok).slice(-TOPS) : [];
        } catch (e) { /* first start */ }
        return this;
    }

    save() {
        try { Store.write(this.file, JSON.stringify({ v: 2, maxL: this.maxL, filled: this.filled, lastL: this.lastL, tops: this.tops, okL: this.okL, okS: this.okS, fillAt: this.fillAt }), this.fs); } catch (e) {
            if (this.log) this.log.warn('tank: ' + e.message);
        }
    }

    feed(l, at) {
        if (typeof l !== 'number' || !isFinite(l) || l <= 0 || l >= MAX_L) return false;
        at = at || this.now();
        // (the clock was set, or nothing was heard for a while: those before are no part of it)
        const past = this.recent[this.recent.length - 1];
        if (past && (at < past[0] || at - past[0] > WINDOW_MS)) this.recent = [];
        this.recent.push([at, l]);
        while (this.recent.length > 1 && (this.recent[1][0] <= at - WINDOW_MS || this.recent.length > 400)) this.recent.shift();
        const r = this.run;
        if (r && Math.max(r.hi, l) - Math.min(r.lo, l) <= SAME_L && at >= r.last) {
            r.lo = Math.min(r.lo, l); r.hi = Math.max(r.hi, l); r.last = at; r.n++;
        } else this.run = { lo: l, hi: l, from: at, last: at, n: 1, held: false };
        const h = this.run;
        if (h.held) {
            // (one litre more is still the same level, but a fill-up's top is where it ends)
            const now = this.level(at), n = this.tops.length;
            if (!n || now <= this.tops[n - 1] || this.lastL === null || !this.climbing(at)) return false;
            this.climb(now); this.lastL = now; this.save();
            return true;
        }
        if (h.n < 2 || h.last - h.from < HOLD_MS) return false;
        // the level is held: count it once
        h.held = true;
        const level = Math.round(h.lo);
        const from = this.lastL, n = this.tops.length, climbing = this.climbing(at);
        const fill = from !== null && level - from >= FILL_L && !climbing;
        if (this.maxL === null || level > this.maxL) this.maxL = level;
        if (fill) {
            if (this.log) this.log.info('tank: fill-up seen (' + from + ' -> ' + level + ' l)');
            this.filled = true; this.fillAt = at;
            this.tops = this.tops.concat(level).slice(-TOPS);
        } else if (climbing && level > this.tops[n - 1]) this.climb(level);
        this.lastL = level;
        this.save();
        if (fill && this.onFill) { try { this.onFill({ at, from, to: level }); } catch (e) { if (this.log) this.log.warn('tank: ' + e.message); } }
        return true;
    }

    /** still the last fill-up: the level hasn't fallen since */
    climbing(at) { const n = this.tops.length; return n > 0 && this.fillAt !== null && this.lastL !== null && at >= this.fillAt && at - this.fillAt < CLIMB_MS && this.lastL >= this.tops[n - 1] - 1; }
    climb(l) {
        this.tops[this.tops.length - 1] = l;
        if (this.maxL === null || l > this.maxL) this.maxL = l;
        if (this.onRise) { try { this.onRise({ to: l }); } catch (e) { if (this.log) this.log.warn('tank: ' + e.message); } }
    }

    doubt(size) {
        const l = this.maxL;
        if (l === null || !(size > 0) || (this.okL !== null && Math.abs(l - this.okL) <= 1 && Math.abs(size - this.okS) < 0.2)) return null;
        if (l > size + 1) return 'small';
        return this.tops.length >= TOPS && this.tops.every((x) => Math.abs(l - x) <= SAME_L) && l < size * LARGE ? 'large' : null;
    }
    agree(size) { this.okL = this.maxL; this.okS = size; this.save(); }

    level(at) {
        const q = this.recent, end = at || this.now();
        if (!q.length) return null;
        // each level for as long as it lasted; the middle of that time
        const part = q.map((x, i) => [x[1], Math.max(1, (i + 1 < q.length ? q[i + 1][0] : Math.max(end, x[0])) - Math.max(x[0], end - WINDOW_MS))]).sort((a, b) => a[0] - b[0]);
        let left = part.reduce((n, x) => n + x[1], 0) / 2;
        for (let i = 0; i < part.length; i++) { left -= part[i][1]; if (left <= 0) return part[i][0]; }
        return q[q.length - 1][1];
    }

    top(size) {
        if (!(size > 0) || !this.filled) return null;
        const near = this.tops.filter((x) => x >= size * TOP);
        if (near.length) return Math.max.apply(null, near);
        return !this.tops.length && this.maxL >= size * TOP ? this.maxL : null;      // (a file from before the tops were kept)
    }

    amount(l, size) {
        const top = this.top(size);
        if (!(size > 0)) return { l, part: null, full: false, exact: false };
        const part = Math.max(0, Math.min(1, l / (top === null ? size : top)));
        return { l: part * size, part, full: top !== null && l >= top, exact: top !== null };
    }

    state() { return { maxL: this.maxL, filled: this.filled, lastL: this.lastL, tops: this.tops.slice() }; }
}

module.exports = { TankLearner, SAME_L, HOLD_MS, FILL_L, TOPS };
