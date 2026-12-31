'use strict';
// SPDX-License-Identifier: MIT
/**
 * fills.js - what went into the tank, for a car without an ethanol sensor. There the E% is a number set by hand, and it is
 * wrong from the moment the tank is filled. So after a fill-up (tank.js) it isn't used until the driver has said what was
 * pumped; the pump's own numbers then give the new one.
 *
 *   const f = new Fills(file, { log, now }).load()
 *   f.planned({ e85, pump, l })   litres the Fill-up page asks for now, with l in the tank (kept, to have them ready after
 *                                 the fill-up; not replaced while the fuel goes in)
 *   f.fill({ from, to, small })   a fill-up was seen: litres before and after it; small: it may not have been one;  f.rise(to)  the level climbed on after it
 *   f.pending()                   { at, from, to, e85, pump } : asked about it (e85, pump: litres to start from), or null
 *   f.sure()                      a small one was one
 *   f.done()                      answered
 *   f.known, f.know()             the E% set by hand was somebody's choice, not the number the app starts with
 *   Fills.after({ now, nowE, e85, pump, e85E, pumpE })   the tank's E% with now litres in it, e85 + pump of them just added
 */
const Store = require('./store');
const PLAN_MS = 6 * 3600 * 1000;       // a plan older than this wasn't for this fill-up
const NEAR = 0.25;                     // the plan is taken when the level rose by about as much as it asked for
const isNum = (x) => typeof x === 'number' && isFinite(x) && x >= 0;

class Fills {
    constructor(file, o) { this.file = file; this.log = o && o.log; this.now = (o && o.now) || Date.now; this.plan = null; this.open = null; this.known = false; this.timer = null; }
    load() {
        this.plan = null; this.open = null; this.known = false;
        try {
            const d = JSON.parse(require('fs').readFileSync(this.file, 'utf8')), ok = (x, k) => x && typeof x === 'object' && k.every((q) => isNum(x[q]));
            if (ok(d.plan, ['at', 'e85', 'pump', 'l'])) this.plan = d.plan;
            if (ok(d.open, ['at', 'from', 'to', 'e85', 'pump'])) this.open = d.open;
            this.known = d.known === true;
        } catch (e) { /* nothing yet */ }
        return this;
    }
    save() {
        if (this.timer) { clearTimeout(this.timer); this.timer = null; }
        try { Store.write(this.file, JSON.stringify({ v: 1, plan: this.plan, open: this.open, known: this.known })); } catch (e) { if (this.log) this.log.warn('fills: ' + e.message); }
    }
    planned(p) {
        const q = this.plan;
        if (q && p.l > q.l + 4 && Math.abs(this.now() - q.at) < PLAN_MS) return;
        if (q && Math.abs(q.e85 - p.e85) < 0.05 && Math.abs(q.pump - p.pump) < 0.05 && Math.abs(q.l - p.l) < 1 && this.now() - q.at < PLAN_MS / 4) return;
        this.plan = { at: this.now(), e85: p.e85, pump: p.pump, l: p.l };
        // (stepping through the numbers is one write)
        if (!this.timer) { this.timer = setTimeout(() => this.save(), 3000); if (this.timer.unref) this.timer.unref(); }
    }
    fill(f) {
        const rise = f.to - f.from, p = this.plan, sum = p ? p.e85 + p.pump : 0;
        const mine = p && Math.abs(this.now() - p.at) < PLAN_MS && Math.abs(sum - rise) <= Math.max(3, rise * NEAR);
        this.open = { at: this.now(), from: f.from, to: f.to, e85: mine ? p.e85 : 0, pump: mine ? p.pump : rise, small: f.small === true };
        this.save();
        if (this.log) this.log.info('fill-up: ' + f.from.toFixed(1) + ' to ' + f.to.toFixed(1) + ' l, ' + (mine ? 'as planned?' : 'no plan'));
    }
    rise(to) { if (this.open && to > this.open.to) this.fill({ from: this.open.from, to, small: false }); }
    sure() { if (this.open) { this.open.small = false; this.save(); } }
    pending() { return this.open; }
    done() { if (this.open) { this.open = null; this.plan = null; this.save(); } }
    know() { if (!this.known) { this.known = true; this.save(); } }
    static after(o) {
        const add = o.e85 + o.pump, was = Math.max(0, o.now - add), all = was + add;
        return all > 0 ? (was * o.nowE + o.e85 * o.e85E + o.pump * o.pumpE) / all : o.nowE;
    }
}
module.exports = { Fills };
