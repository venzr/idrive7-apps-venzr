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
 *   - A fill-up: a held level above the one before it. SMALL_L is enough in the first START_MS after a stop (against the
 *     level before it, which is kept across restarts; under FILL_L it is said to be a small one, which the driver confirms),
 *     on the way it takes FILL_L over the lowest of the last CLIMB_MS. The level may climb on for a while after it (CLIMB_MS,
 *     until it falls): still the same one, unless settle() said that the driver has answered for what went in so far.
 *   - top(size): what the car shows with a full tank: the highest of the last TOPS fill-ups that ended near enough to the
 *     size (TOP; filling up halfway a few times doesn't make it forget). null until the tank was filled up once; amount() then is the car's own number, which can be too low.
 *   - doubt(size): 'small' (the car showed more than the size) or 'large' (TOPS fill-ups all ended at the same level far
 *     below it), until agree(size) says the size is right all the same.
 *
 *   const t = new TankLearner(file, { fs, log, now }).load()
 *   t.feed(litres, at)      -> true when a level was held (top may have changed)
 *   t.level(at)             -> the level now without the sloshing: the middle one of the last WINDOW_MS, or null
 *   t.amount(litres, size)  -> { l: litres in the tank, part: 0 to 1, full, exact: the top is known }
 *   t.doubt(size), t.agree(size)
 *   t.stopped(again)        the engine is off: what comes now is held against the level before; again: still off
 *   t.fallen()              asked now and then on the way: the level has fallen (while it sloshes too)
 *   t.settle()              what went in up to now has been answered for
 *   t.state()               -> { maxL, filled, lastL, tops }
 *   opts.onFill({ at, from, to, small })  at every fill-up seen (the held levels before and after it, as the car has them)
 *   opts.onRise({ to })            the level climbed on after it
 */
const Store = require('./store');
const SAME_L = 1.5;            // a level within this of the held one is the same level (sloshing, rounding)
const HOLD_MS = 20 * 1000;     // ... for this long, to count
const FILL_L = 8, SMALL_L = 5;  // a rise this big between two held levels is a fill-up; after a stop
const START_MS = 10 * 60 * 1000;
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
        this.settledL = null;   // the level up to which it has been answered for
        this.startL = null; this.startAt = null; this.fresh = true;      // the level before the stop, and when it was over
        this.lows = [];         // [at, level] held in the last CLIMB_MS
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
            this.settledL = ok(d.settledL) ? d.settledL : null;
            this.tops = Array.isArray(d.tops) ? this._kept(d.tops.filter(ok)) : [];
        } catch (e) { /* first start */ }
        return this;
    }

    /** the last TOPS fill-ups, and the last TOPS that ended near the highest level */
    _kept(tops) { const near = tops.map((x, i) => (x >= this.maxL * TOP ? i : -1)).filter((i) => i >= 0).slice(-TOPS); return tops.filter((x, i) => i >= tops.length - TOPS || near.indexOf(i) >= 0); }
    stopped(again) { if (!again) { this.fresh = true; this.recent = []; this.run = null; } else if (this.startAt !== null) this.startAt = this.now(); }
    /** on the way: the sloshing may never let a level be held, so a fall counts by the middle one of the last WINDOW_MS */
    fallen(at) {
        at = at || this.now(); const q = this.recent, l = q.length && at - q[q.length - 1][0] < HOLD_MS && at - q[0][0] >= HOLD_MS * 1.5 ? Math.round(this.level(at)) : null;
        if (l === null || this.lastL === null || l > this.lastL - 1) return;
        this.lastL = l; this.lows.push([at, l]); this.save();
    }
    settle() { this.settledL = this.lastL; this.save(); }

    save() {
        try { Store.write(this.file, JSON.stringify({ v: 2, maxL: this.maxL, filled: this.filled, lastL: this.lastL, tops: this.tops, okL: this.okL, okS: this.okS, fillAt: this.fillAt, settledL: this.settledL }), this.fs); } catch (e) {
            if (this.log) this.log.warn('tank: ' + e.message);
        }
    }

    feed(l, at) {
        if (typeof l !== 'number' || !isFinite(l) || l <= 0 || l >= MAX_L) return false;
        at = at || this.now();
        // (the clock was set, or nothing was heard for a while: those before are no part of it)
        const past = this.recent[this.recent.length - 1];
        if (past && (at < past[0] || at - past[0] > WINDOW_MS)) this.recent = [];
        // (sent many times a second: a change, or one a second, says it all)
        const end = this.recent[this.recent.length - 1];
        if (!end || end[1] !== l || at - end[0] >= 1000) this.recent.push([at, l]);
        while (this.recent.length > 1 && (this.recent[1][0] <= at - WINDOW_MS || this.recent.length > 1000)) this.recent.shift();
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
        if (this.fresh) { this.fresh = false; this.startL = this.lastL; this.startAt = at; this.lows = []; }
        this.lows = this.lows.filter((x) => at >= x[0] && at - x[0] < CLIMB_MS);
        const n = this.tops.length, climbing = this.climbing(at), low = this.lows.reduce((m, x) => Math.min(m, x[1]), this.lastL === null ? level : this.lastL);
        const start = this.startL !== null && at - this.startAt < START_MS, from = start ? Math.min(this.startL, low) : low;
        const fill = !climbing && this.lastL !== null && (level - low >= FILL_L || (start && level - from >= SMALL_L));
        if (this.maxL === null || level > this.maxL) this.maxL = level;
        this.lows.push([at, level]);
        if (fill) this._filled(at, from, level); else if (climbing && level > this.tops[n - 1]) this.climb(level);
        this.lastL = level;
        this.save();
        return true;
    }
    _filled(at, from, to) {
        const small = to - from < FILL_L;
        if (this.log) this.log.info('tank: fill-up seen (' + from + ' -> ' + to + ' l)');
        this.filled = true; this.fillAt = at; this.settledL = null; this.startL = null; this.lows = [[at, to]];
        this.tops = this._kept(this.tops.concat(to));
        this.lastL = to;
        if (this.onFill) { try { this.onFill({ at, from, to, small }); } catch (e) { if (this.log) this.log.warn('tank: ' + e.message); } }
    }

    /** still the last fill-up: the level hasn't fallen since */
    climbing(at) { const n = this.tops.length; return n > 0 && this.fillAt !== null && this.lastL !== null && at >= this.fillAt && at - this.fillAt < CLIMB_MS && this.lastL >= this.tops[n - 1] - 1; }
    climb(l) {
        this.tops[this.tops.length - 1] = l;
        if (this.maxL === null || l > this.maxL) this.maxL = l;
        if (this.settledL !== null) {
            // (answered for: more of it is another fill-up, at the next station say)
            if (l - this.settledL >= SMALL_L) { const from = this.settledL; this.tops.pop(); this._filled(this.now(), from, l); }
            return;
        }
        if (this.onRise) { try { this.onRise({ to: l }); } catch (e) { if (this.log) this.log.warn('tank: ' + e.message); } }
    }

    doubt(size) {
        const l = this.maxL;
        if (l === null || !(size > 0) || (this.okL !== null && Math.abs(l - this.okL) <= 1 && Math.abs(size - this.okS) < 0.2)) return null;
        if (l > size + 1) return 'small';
        const last = this.tops.slice(-TOPS);
        return last.length >= TOPS && last.every((x) => Math.abs(l - x) <= SAME_L) && l < size * LARGE ? 'large' : null;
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
        const near = this.tops.filter((x) => x >= size * TOP).slice(-TOPS);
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

module.exports = { TankLearner, SAME_L, HOLD_MS, FILL_L, SMALL_L, TOPS };
