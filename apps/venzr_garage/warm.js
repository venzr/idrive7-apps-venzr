'use strict';
/**
 * warm.js - is the engine ready to be driven hard, and what each drive did to it. From Warm-Up (apps/warmup), its estimate, rev
 * limit and cool-down kept; works with or without the screen, from what the car sends by itself: nothing is asked here.
 *
 *   const W = new Warm({ car, engine, settings, dir, log, trans, starts })
 *   W.now()      { key, word, why, eta (min), oil, coolant, trans (each { v, target, state, min }), limit, redline, cool }
 *                key: 'off' 'none' 'cold' 'ready' 'hot' 'cool';   state: 'none' 'off' 'ready' 'warming' 'stalled' 'high' 'hot'
 *   W.hist       this drive: [t (even ms), oil, coolant, trans] every 5 s, 20 minutes
 *   W.drives     oldest first: [{ at, secs, moving, km, vMax, oil0, oilMax, coolMax, warm (s to warm oil, from a cold start), rev, hot }]
 *                rev: the highest rpm over the limit with cold oil, or null;   hot: s of cool-down left when switched off
 *   W.cur        the drive going on, or null;   W.record() -> as in drives
 *   limitFor(oil, target, cold, redline)
 */
const fs = require('fs');
const path = require('path');
const Store = require('./store');
const Clock = require('./clock');

const isNum = (x) => typeof x === 'number' && isFinite(x);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
/** ms that only ever run on evenly, whatever the car does to its clock */
const mono = () => { const h = process.hrtime(); return h[0] * 1000 + h[1] / 1e6; };
const FILE = 'drives.json', KEEP = 120;
const JOIN_MS = 3 * 60000;                      // off for less than this: the same drive
const FIRST_SAVE_MS = 60000, SAVE_MS = 5 * 60000, MIN_S = 20, OIL_WAIT_MS = 30000;
const COLD_C = 40, COOLANT_C = 75;              // a cold start; coolant counts as warm
const HIGH = { oil: 120, coolant: 110, trans: 110 }, HOT = { oil: 135, coolant: 118, trans: 125 };
// it warms up ever slower towards what it settles at (deg C); the share of what is left that a minute takes, driving and standing, until enough is measured
const END = { oil: 100, coolant: 95, trans: 85 }, TYPICAL = { oil: [0.09, 0.04], coolant: [0.18, 0.08], trans: [0.06, 0.02] };
const AT = { oil: 1, coolant: 2, trans: 3 };
const HARD_RPM = 3800, HARD_KW = 90, GENTLE_RPM = 2800, GENTLE_KW = 40, COOL_MIN = 30, COOL_MAX = 180;
const OVER_MS = 400, FASTEST_KMH = 420, STEP_KMH = 60, JUMP_C = 15, LEAST = 0.15;

/** The rev limit for the oil's temperature: the cold limit up to 30 deg C, climbing to the redline when it is warm. */
function limitFor(oil, target, cold, red) {
    if (!isNum(oil)) return null;
    if (oil >= target) return red;
    const c = Math.min(cold, red);
    return Math.round((c + (red - c) * clamp((oil - 30) / (target - 30), 0, 1)) / 100) * 100;
}
const some = (x, lo, hi) => (isNum(x) && x >= lo && x <= hi ? x : null);
/** a reading that moves as a temperature does: one far from the last has to stay for a few seconds before it counts */
const steady = () => { let a = null, n = 0, first = true; return (v) => { if (!isNum(v)) return null; if (a === null || Math.abs(v - a) <= JUMP_C) n = 0; else if (++n < 5) return null; a = v; n = 0; if (first) { first = false; return null; } return v; }; };
function clean(d) {
    if (!d || typeof d !== 'object' || some(d.at, 1, 4e12) === null) return null;
    return { at: d.at, secs: some(d.secs, 0, 1e6) || 0, moving: some(d.moving, 0, 1e6) || 0, km: some(d.km, 0, 1e5), vMax: some(d.vMax, 0, FASTEST_KMH), oil0: some(d.oil0, -50, 210), oilMax: some(d.oilMax, -50, 210),
        coolMax: some(d.coolMax, -50, 210), warm: some(d.warm, 0, 1e5), rev: some(d.rev, 0, 15000), hot: some(d.hot, 0, COOL_MAX), open: d.open === true ? true : undefined };
}

class Warm {
    constructor(o) {
        this.begun = false; this.o = o; this.car = o.car; this.log = o.log; this.file = path.join(o.dir, FILE);
        let d = null; try { d = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch (e) { /* none yet */ }
        this.drives = (d && Array.isArray(d.drives) ? d.drives : []).map(clean).filter(Boolean).slice(-KEEP);
        this.cur = null; this.hist = []; this.last = mono(); this._coolReset();
        o.car.on((what) => { if (what === 'rpm') this._rpm(o.car.rpm); });
        // (switched off: saved within the 2 s that the head unit leaves its apps)
        o.starts.listen({ stop: () => this._tick(), slept: (ms) => { const c = this.cur; if (!c) return; if (c.at === null) c.at = this.record().at - Math.round(ms); if (!c.offAt) { c.offAt = Clock.moment(); c.dirty = true; } this._end(); } });
        const t = setInterval(() => this._tick(), 1000); if (t.unref) t.unref();
        process.on('exit', () => { if (this.cur && this.cur.dirty) this._save(); });
    }
    get target() { return { oil: this.o.settings.get('warmOil') || 80, coolant: COOLANT_C, trans: this.o.settings.get('warmTrans') || 60 }; }
    get redline() { return this.o.engine.redline(); }
    limit(oil) { return limitFor(oil, this.target.oil, this.o.engine.value('coldLimit', { diesel: 3000, petrol: 3500 }), this.redline); }
    get engineOn() { return this.o.starts.on; }
    /** the drive goes on: the engine runs, or it is stopped at a light or drives electrically */
    get active() { return this.engineOn || (!!this.cur && this.car.state === 10); }
    _coolReset() { this.hard = 0; this.need = 0; this.done = 0; this.doneAt = 0; }

    /* ---------- a drive ---------- */
    _begin() {
        this.hist = []; this._coolReset(); this.over = 0;
        this.cur = { t0: mono(), at: null, secs: 0, moving: 0, km: 0, odo0: this.car.odo, vMax: null, v: null, oil0: null, oilMax: null, coolMax: null, warm: null, rev: null, hot: null, savedAt: mono(), offAt: 0, dirty: false, index: null, okOil: steady(), okCool: steady() };
        // the screen restarted on the way: the same drive goes on
        const d = this.begun ? null : this.drives[this.drives.length - 1], gap = d ? Clock.wall(Date.now()) - d.at - d.secs * 1000 : -1; this.begun = true;
        if (d && gap >= -60000 && gap < JOIN_MS + (d.open ? SAVE_MS : 0)) Object.assign(this.cur, { index: d, t0: mono() - (Clock.wall(Date.now()) - d.at), secs: d.secs, moving: d.moving, km: d.km || 0, seen: d.km !== null, vMax: d.vMax, oil0: d.oil0, oilMax: d.oilMax, coolMax: d.coolMax, warm: d.warm, rev: d.rev });
        this.log.info('drive: ' + (this.cur.index ? 'goes on' : 'begins') + ', oil ' + this.car.oil);
    }
    /** the drive as it is kept */
    record() {
        const c = this.cur; if (!c) return null;
        const odo = isNum(c.odo0) && isNum(this.car.odo) ? this.car.odo - c.odo0 : null, r1 = (x, n) => (isNum(x) ? Math.round(x * n) / n : null);
        // (when it began: by the clock as it is now, which the car may have set since; fixed once the engine was off)
        const at = c.at !== null ? c.at : Clock.wall(Date.now()) - Math.round(mono() - c.t0);
        return { at, secs: Math.round(c.secs), moving: Math.round(c.moving), km: r1(c.seen ? c.km : odo, 100), vMax: r1(c.vMax, 10), oil0: r1(c.oil0, 1), oilMax: r1(c.oilMax, 1), coolMax: r1(c.coolMax, 1), warm: r1(c.warm, 1), rev: r1(c.rev, 1), hot: c.hot, open: c.offAt ? undefined : true };       // (open: saved on the way)
    }
    _save() {
        const c = this.cur, r = this.record(); if (!r) return;
        c.dirty = false; c.savedAt = mono();
        if (r.secs < MIN_S) return;
        if (c.index === null) { this.drives.push(r); this.drives = this.drives.slice(-KEEP); c.index = r; } else { this.drives[this.drives.indexOf(c.index)] = r; c.index = r; }
        try { Store.write(this.file, JSON.stringify({ drives: this.drives })); } catch (e) { this.log.warn('drive: save: ' + e); }
    }
    _end() { if (this.cur && this.cur.dirty) this._save(); if (this.cur) this.log.info('drive: over ' + JSON.stringify(this.record())); this.cur = null; }

    /** past the rev limit with cold oil, for longer than a slip of the signal */
    _rpm(r) {
        const c = this.cur, lim = c && this._fresh() ? this.limit(this.car.oil) : null;
        if (!c || lim === null || this.car.oil >= this.target.oil || !(r > lim + 50)) { this.over = 0; return; }
        const now = mono();
        if (!this.over) { this.over = now; this.overMax = r; return; }
        this.overMax = Math.min(this.overMax, r);
        if (now - this.over >= OVER_MS) { c.rev = Math.max(c.rev || 0, this.overMax); c.dirty = true; this.over = now; this.overMax = r; }
    }
    /** the oil's temperature is of this drive, not one left from the last */
    _fresh() { const c = this.cur; return !!c && isNum(this.car.oil) && (this.car.oilAt >= c.d0 || mono() - c.t0 > OIL_WAIT_MS); }

    _tick() {
        const now = mono(), dt = clamp((now - this.last) / 1000, 0, 3), car = this.car; this.last = now;
        if (this.engineOn && this.cur && this.cur.offAt && Clock.since(this.cur.offAt) > JOIN_MS) this._end();
        if (this.engineOn && !this.cur) { this._begin(); this.cur.d0 = Date.now() - 3000; }
        const c = this.cur; if (!c) return;
        if (!this.active) {
            if (!c.offAt) {
                c.at = this.record().at; c.offAt = Clock.moment(); c.dirty = true;
                const left = this.need > 0 ? Math.ceil(this.need - this.done) : 0; c.hot = this.o.settings.get('cooldown') !== false && left >= 15 ? left : null;
                this._coolReset();
            }
            if (c.dirty) this._save();
            if (Clock.since(c.offAt) > JOIN_MS) this._end();
            return;
        }
        if (c.offAt) { c.offAt = 0; c.hot = null; }
        c.dirty = true; c.secs += dt;
        const v = car.speed;
        if (isNum(v)) {
            // (one wrong reading is neither a top speed nor a distance: it has to be borne out by the next)
            const ok = v <= FASTEST_KMH && isNum(c.v) && Math.abs(v - c.v) <= STEP_KMH;
            if (ok) { c.seen = true; c.km += v * dt / 3600; if (v > 3) c.moving += dt; c.vMax = Math.max(c.vMax || 0, v); }
            c.v = v;
        }
        const oil = c.okOil(this._fresh() ? car.oil : null), cool = c.okCool(car.coolantAt >= c.d0 ? car.coolant : null);
        if (oil !== null) {
            if (c.oil0 === null) c.oil0 = oil;
            if (now - c.t0 > 5000) c.oilMax = Math.max(c.oilMax === null ? -99 : c.oilMax, oil);
            if (c.warm === null && c.oil0 < COLD_C && oil >= this.target.oil) c.warm = c.secs;
        }
        if (cool !== null) c.coolMax = Math.max(c.coolMax === null ? -99 : c.coolMax, cool);
        this._cool(dt, now);
        if (!this.hist.length || now - this.hist[this.hist.length - 1][0] >= 5000) {
            const p = [now, this._fresh() ? car.oil : null, car.coolantAt >= c.d0 ? car.coolant : null, this.o.trans ? this.o.trans.temp() : null], was = this.hist[this.hist.length - 1];
            // (no oil changes this fast: what came before was a wrong or an old reading, and says nothing about how fast it warms up)
            if (was && now - was[0] < 15000 && [1, 2, 3].some((i) => isNum(p[i]) && isNum(was[i]) && Math.abs(p[i] - was[i]) > JUMP_C)) this.hist = [];
            this.hist.push(p); if (this.hist.length > 240) this.hist.shift();
        }
        if (now - c.savedAt > (c.index ? SAVE_MS : FIRST_SAVE_MS)) this._save();       // (the first time soon)
    }
    /** hard driving asks for 30 s to 3 min of gentle driving before it is switched off */
    _cool(dt, now) {
        const r = this.car.rpm, kw = isNum(this.car.torque) && isNum(r) ? Math.max(0, this.car.torque * r / 9549) : 0;
        if (!isNum(r)) return;
        if (r > HARD_RPM || kw > HARD_KW) { this.hard += dt; this.done = 0; this.doneAt = 0; if (this.hard > 8) this.need = clamp(COOL_MIN + this.hard * 3, COOL_MIN, COOL_MAX); } else if (this.need > 0) {
            if (this.engineOn && r < GENTLE_RPM && kw < GENTLE_KW) this.done = Math.min(this.need, this.done + dt);
            if (this.done >= this.need && !this.doneAt) this.doneAt = now;
        } else this.hard = Math.max(0, this.hard - dt * 0.2);
        if (this.doneAt && now - this.doneAt > 20000) this._coolReset();
    }

    /* ---------- how long it still takes ---------- */
    _rate(key) {
        const i = AT[key], end = this.hist.length ? this.hist[this.hist.length - 1][0] : 0, p = this.hist.filter((h) => isNum(h[i]) && end - h[0] < 180000);
        if (p.length < 4) return { rate: null, span: 0 };
        const mx = p.reduce((a, q) => a + q[0], 0) / p.length, my = p.reduce((a, q) => a + q[i], 0) / p.length;
        let n = 0, d = 0; p.forEach((q) => { n += (q[0] - mx) * (q[i] - my); d += (q[0] - mx) * (q[0] - mx); });
        return { rate: d ? n / d * 60000 : null, span: p[p.length - 1][0] - p[0][0] };
    }
    one(key) {
        const target = this.target[key], v = key === 'trans' ? (this.o.trans ? this.o.trans.temp() : null) : key === 'oil' ? (this._fresh() || !this.cur ? this.car.oil : null) : !this.cur || this.car.coolantAt >= this.cur.d0 || mono() - this.cur.t0 > OIL_WAIT_MS ? this.car.coolant : null, out = { v, target, min: null, rate: null };
        if (!isNum(v)) return Object.assign(out, { v: null, state: 'none' });
        if (v >= HOT[key]) return Object.assign(out, { state: 'hot' });
        if (v >= HIGH[key]) return Object.assign(out, { state: 'high' });
        if (v >= target) return Object.assign(out, { state: 'ready' });
        if (!this.engineOn) return Object.assign(out, { state: 'off' });
        const m = this._rate(key), end = Math.max(END[key], target + 12), typ = TYPICAL[key][this.car.speed > 10 ? 0 : 1] * (end - v), w = clamp(m.span / 120000, 0, 1), rate = isNum(m.rate) ? w * m.rate + (1 - w) * typ : typ;
        if (w > 0.8 && rate < LEAST) return Object.assign(out, { state: 'stalled', rate });
        out.rate = Math.max(LEAST, rate); return Object.assign(out, { state: 'warming', min: (end - v) / out.rate * Math.log((end - v) / (end - target)), end });
    }
    now() {
        const oil = this.one('oil'), coolant = this.one('coolant'), trans = this.one('trans'), all = [['engine oil', oil], ['coolant', coolant], ['transmission oil', trans]], L = all.map((a) => a[1]);
        const names = (st) => all.filter((a) => st.indexOf(a[1].state) >= 0).map((a) => a[0]), list = (a) => (a.length > 2 ? a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1] : a.join(' and '));
        const out = { oil, coolant, trans, limit: this.active || this.engineOn ? this.limit(oil.v) : null, redline: this.redline, eta: null, cool: null };
        const say = (key, word, why) => Object.assign(out, { key, word, why });
        if (!this.active) return say('off', 'Engine off', 'It starts by itself with the engine.');
        const hot = names(['hot']), high = names(['high']), cold = names(['warming', 'stalled', 'off']);
        if (hot.length) out.limit = GENTLE_RPM;
        if (hot.length) return say('hot', 'Too hot', 'Drive gently until the ' + list(hot) + (hot.length > 1 ? ' cool down.' : ' cools down.'));
        if (this.need > 0 && this.o.settings.get('cooldown') !== false) {
            out.cool = { left: Math.max(0, Math.ceil(this.need - this.done)), need: this.need, gentle: this.engineOn && this.car.rpm < GENTLE_RPM, stopped: !this.engineOn };
            if (out.cool.left) out.limit = Math.min(GENTLE_RPM, out.limit || GENTLE_RPM);
            return say('cool', out.cool.left ? 'Cool it down' : 'Cooled down', out.cool.left ? 'Drive gently before you switch it off.' : 'It can be switched off now.');
        }
        if (oil.state === 'none') return say('none', 'No reading', 'The car hasn\'t sent the oil temperature yet.');
        if (cold.length) {
            const t = L.filter((x) => x.state === 'warming').map((x) => x.min); if (t.length && !L.some((x) => x.state === 'stalled')) out.eta = Math.max(1, Math.round(Math.max.apply(null, t)));
            return say('cold', 'Not yet', 'Keep it gentle: the ' + list(cold) + (cold.length > 1 ? ' are' : ' is') + ' still cold.');
        }
        return say('ready', 'Ready', high.length ? 'It runs warm: watch the ' + list(high) + '.' : 'Everything is warm enough.');
    }
    /** the drives since then: { starts, cold, early, warm (median s) } */
    stats(since) {
        const c = this.cur, live = c && c.secs >= MIN_S ? this.record() : null, d = this.drives.filter((x) => !c || x !== c.index).concat(live ? [live] : []).filter((x) => x.at >= since), w = d.map((x) => x.warm).filter(isNum).sort((a, b) => a - b);
        return { starts: d.length, cold: d.filter((x) => isNum(x.oil0) && x.oil0 < COLD_C).length, early: d.filter((x) => isNum(x.rev)).length, warm: w.length ? w[w.length >> 1] : null };
    }
}
module.exports = { Warm, limitFor, COLD_C, HIGH, HOT, GENTLE_RPM };
