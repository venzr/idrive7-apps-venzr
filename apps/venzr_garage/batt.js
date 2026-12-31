'use strict';
/**
 * batt.js - the 12 V battery: a few readings around each start of the car, kept, and what they say together.
 *
 *   const W = Batt.of({ signals, log, dir, car, starts })     one for the app; works with or without the screen
 *   W.live      { v, amps, temp, soc, soh, at }: the last readings (V, A in +, \u00b0C, %, %)
 *   W.entries   the starts, oldest first: [{ at, stood, rest, crank, run, soc, soh, temp }]
 *       stood  hours since the engine was last off;  rest  V before the start (engine off);  crank  the lowest V seen while starting;
 *       run    V with the engine running (middle of three)
 *       A start is in the list as soon as the engine runs, whatever the engine computer answers; the readings are added as they come (null: none).
 *   W.view(on)  the Battery page shows: read every 2 s with the engine running, for VIEW_OFF_MS after it opened with the engine off;   W.hold = fn   true: something else needs the link (a fault scan)
 *   verdict(entries, live, now) -> { key, word, lines, soh, rest, crank }   key: 'good' 'watch' 'charge' 'bad' 'learn'
 *
 * What is asked, over a link that can only read (kit/readonly-diag.js): one reading when the car wakes, the voltage once a second while the
 * ignition is on and the engine isn't yet (WAIT_MS at most) and until CRANK_MS after it turned, three with it running, then
 * nothing until the next start. Nothing is sent once the car is locked.
 * The identifiers are BMW's for the DME8FF engine units (their battery sensor); other engine units give the standard voltage only.
 */
const fs = require('fs');
const path = require('path');
const { ReadOnlyDiag } = require('./kit/readonly-diag');
const TwinDme = require('./kit/twin_dme');
const Store = require('./store');
const Clock = require('./clock');

const DME = 0x12, KEEP = 200, FILE = 'battery_starts.json';
const WAIT_MS = 45000, CRANK_MS = 8000, VIEW_MS = 2000, VIEW_OFF_MS = 12000, RUN_AT = [70000, 100000, 130000], PARKED_MS = 20 * 60000, REFUSALS = 3, ENGINE_RPM = 400;
const u = (d) => (d[0] << 8) | d[1], s8 = (d) => (d[0] > 127 ? d[0] - 256 : d[0]);
const BMW = {
    v: [0x5853, 2, (d) => u(d) * 0.001, 6, 18], amps: [0x5852, 2, (d) => u(d) * 0.02 - 200, -200, 1000], temp: [0x5854, 1, (d) => d[0] * 0.75 - 48, -45, 110],
    soc: [0x56F0, 1, s8, 1, 100], soh: [0x59AA, 1, s8, 1, 100],
};
const TYPES = ['0F2422', '0F2424', '0F2426', '0F2427', '0F2428', '0F2429', '0F242A', '0F242C', '0F242E', '0F2460', '0F25A0', '0F25A2', '0F26B4', '0F26B8', '0F26BC', '0F26E0', '0F26E4', '0F26E8', '0F2930'];      // DME8FF: apps/live_data/builtin/sgbd_index.json
const CHARGING_V = 13.2, OBD_V = 0xF442;
/** ms that only ever run on evenly: the car may set its clock while a start is being measured */
const mono = () => { const h = process.hrtime(); return h[0] * 1000 + h[1] / 1e6; };
const { moment, since } = Clock;
const isNum = (x) => typeof x === 'number' && isFinite(x);
const median = (a) => { const s = a.filter(isNum).sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };
const two = (x) => (isNum(x) ? Math.round(x * 100) / 100 : null);

/** 62 <DID> <data> <DID> <data> ... -> { key: value } */
function parse(r, keys) {
    const out = {};
    if (!r || r[0] !== 0x62) return out;
    let i = 1;
    while (i + 2 <= r.length) {
        const did = (r[i] << 8) | r[i + 1], k = keys.find((x) => BMW[x][0] === did);
        if (!k) break;
        const [, n, of, lo, hi] = BMW[k], d = r.slice(i + 2, i + 2 + n);
        if (d.length < n) break;
        const x = of(d);
        if (x >= lo && x <= hi) out[k] = x;
        i += 2 + n;
    }
    return out;
}

class Watch {
    constructor(o) {
        this.o = o; this.log = o.log; this.car = o.car; this.file = path.join(o.dir, FILE);
        this.live = { v: null, amps: null, temp: null, soc: null, soh: null, at: 0 };
        let d = null; try { d = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch (e) { /* none yet */ }
        d = d && typeof d === 'object' ? d : {};
        this.entries = (Array.isArray(d.entries) ? d.entries : []).filter((e) => e && isNum(e.at)).slice(-KEEP);
        this.offAt = isNum(d.offAt) ? d.offAt : null; this.soh = isNum(d.soh) ? d.soh : null;
        this.starts = o.starts; this.entry = null; this.dirty = false; this.refused = new Set(); this.works = new Set(); this.noes = new Map(); this.shown = false; this.shownAt = 0; this.busy = false; this.hold = () => false; this.parkedAt = null; this.stoppedAt = null; this.askedAt = 0; this.tries = 0;
        this.link = new ReadOnlyDiag(o.signals, o.log); this.link.init().catch((e) => o.log.warn('battery: link: ' + e));
        this.twin = new TwinDme(this.link, { dataDir: o.dir, log: o.log });
        this._fresh();
        o.car.on((what) => { if (what === 'rpm') this._rpm(o.car.rpm); if (what === 'state') this._state(o.car.state); if (what === 'soc' && this.cur.soc === null) this.cur.soc = o.car.soc; });
        o.starts.listen({ start: (isNew, off) => this._start(isNew, off), stop: () => this._stop(), slept: () => { if (this.phase === 'run') this._keep(); } });
        const t = setInterval(() => this._tick(), 250); if (t.unref) t.unref();
        process.on('exit', () => { if (this.entry) this._keep(); });
    }
    _fresh() { this.phase = 'rest'; this.cur = { at: null, off: null, rest: null, crank: null, runs: [], soc: this.car.soc, soh: null, temp: null }; this.onAt = 0; this.turned = 0; this.ran = 0; this.runN = 0; this.tries = 0; this.stood = false; this.entry = null; }
    view(on) { this.shown = !!on; if (on) { this.link.wake(DME); this.shownAt = mono(); } }
    /** the battery's charge: the engine unit's number, else what the car sends by itself */
    get soc() { return isNum(this.live.soc) ? this.live.soc : isNum(this.car.soc) ? this.car.soc : null; }
    verdict() { return verdict(this.entries, { soc: this.soc }, this.soh); }
    /** the engine runs, or is about to again (an automatic stop at a light) */
    get running() { return this.car.rpm > 0 || this.car.state === 10; }
    /** the start that is still being measured is the last in the list */
    get now() { return this.entry && this.phase !== 'done' ? this.entry : null; }

    _state(n) {
        // (switched off, said a moment after the engine stopped: what this start has is kept now)
        if (n !== undefined && n !== 10 && !this.starts.on && this.phase === 'run' && this.entry) this._keep();
        if (n !== undefined && n <= 3) { if (!this.parkedAt) this.parkedAt = moment(); return; }
        // back in the car after it stood: the next start is a new one, and so is the voltage before it (started from
        // outside, the engine runs already: that start goes on)
        const stood = (this.parkedAt && since(this.parkedAt) > PARKED_MS) || (this.phase === 'done' && !this.starts.on && this.stoppedAt && since(this.stoppedAt) > PARKED_MS);
        if (stood && !this.starts.on) { if (this.phase === 'run') this._keep(); this._fresh(); this.link.wake(DME); }
        this.parkedAt = null;
        // (an engine unit that slept until now is asked again)
        if (n >= 7 && this.phase === 'rest' && !this.onAt) this.link.wake(DME);
        this.onAt = n >= 7 && this.phase === 'rest' ? this.onAt || mono() : 0;
    }
    _rpm(r) {
        const now = mono();
        if (r === 0) this.stood = true;
        // (a stop too short for a reading of the battery at rest: still a start of its own)
        if (r > 0 && !this.wasOn && this.phase !== 'rest' && this.starts.next) { if (this.phase === 'run') this._keep(); this._fresh(); this.stood = true; }
        if (r > 0 && this.phase === 'rest') this._turns(now);
        if (this.phase === 'crank' && r >= ENGINE_RPM) { this.phase = 'run'; this.ran = now; }
        if (this.phase === 'crank' && r === 0 && now - this.turned > CRANK_MS) this.phase = 'rest';        // (it didn't start: the next try counts)
        const on = r > 0;
        // (what was read with the engine running isn't the battery's voltage any more; an open page reads it again)
        if (this.wasOn && !on) { this.live.v = null; this.live.amps = null; this.live.at = 0; this.shownAt = now; this.stoppedAt = moment(); }
        this.wasOn = on;
    }
    _turns(now) {
        // (the app came up with the engine already running: that start's dip was missed)
        if (this.stood || this.car.state === 7 || this.car.state === 8) { this.phase = 'crank'; this.turned = now; } else { this.phase = 'run'; this.ran = now; }
        this.cur.at = now; this.link.wake(DME);
    }
    /** the engine runs (starts.js): in the list at once, before anything is asked */
    _start(isNew, off) {
        const now = mono(), last = this.entries[this.entries.length - 1];
        if (!isNew) {
            // (this app was started again on the way: what that start has no reading of yet is still added)
            if (!this.entry && this.phase !== 'done') { if (last && !isNum(last.run)) { this.entry = last; this.added = true; } else this.phase = 'done'; }
            if (this.phase === 'rest') this._turns(now);
            return;
        }
        if (this.phase === 'done') { this._fresh(); this.stood = true; }
        if (this.phase === 'rest') this._turns(now);
        if (this.phase === 'crank') { this.phase = 'run'; this.ran = now; }
        this.cur.off = isNum(off) ? off : this.offAt; this.added = false;
        this.entry = { at: 0, stood: null, rest: null, crank: null, run: null, soc: null, soh: null, temp: null };
        this.entries = this.entries.concat([this.entry]).slice(-KEEP);
        this._put(); this._save();
    }
    /** switched off, or an automatic stop: saved now, the head unit may stop this app within 2 s */
    _stop() {
        this.stoppedAt = moment();
        if (this.car.state !== 10 && this.phase === 'run') this._keep();
    }

    /** what to read now: keys, or null */
    _due(now) {
        const c = this.cur, all = ['v', 'amps', 'temp', 'soc', 'soh'];
        if (this.phase === 'rest' && c.rest === null && !(this.car.rpm > 0) && !this.starts.on && this.car.seen && this.tries < 3 && now - this.askedAt > 5000) { this.tries++; return all; }
        if (this.phase === 'rest' && this.onAt && now - this.onAt < WAIT_MS && (this.car.state === 8 || now - this.askedAt >= 1000)) return ['v'];
        if (this.turned && now - this.turned < CRANK_MS && (this.phase === 'crank' || this.phase === 'run')) return ['v'];
        if (this.phase === 'run' && this.runN < RUN_AT.length && now - this.ran >= RUN_AT[this.runN]) {
            // (not while it is stopped at a light)
            if (this.starts.on) { if (!this.runN) this.link.wake(DME); return all; }
        }
        if (this.shown && now - this.askedAt >= VIEW_MS && (this.running || now - this.shownAt < VIEW_OFF_MS)) return all;
        return null;
    }
    async _tick() {
        const now = mono();
        if (this.dirty && !(this.turned && now - this.turned < CRANK_MS)) { this._put(); this._save(); }
        // (locked and left: nothing, from the first moment; a car that doesn't say its state: only while its engine turns)
        if (this.busy || this.hold() || !this.link.available || this.link.parked || !(this.car.state > 3 || (this.car.state === undefined && this.car.rpm > 0 && Date.now() - this.car.rpmAt < 10000))) return;
        const keys = this._due(now);
        if (!keys) return;
        this.busy = true; this.askedAt = now;
        try {
            if (this.twin.index === null || this.twin.index === undefined) await this.twin.detect();
            this._took(await this._read(keys), now);
        } catch (e) { this.log.warn('battery: ' + (e && e.message || e)); } finally { this.busy = false; }
    }
    /**
     * One request for these identifiers: the reply, 'no' (refused) or null. Every app hears every answer, and a refusal doesn't say
     * of what: one that another app was given isn't ours. So what has answered before is waited for, and only REFUSALS in a row count.
     */
    async _ask(ids) {
        const key = ids.join(), known = ids.every((d) => this.works.has(d));
        const ours = (r) => r[0] === 0x62 && ids.indexOf((r[1] << 8) | r[2]) >= 0, bytes = ids.reduce((a, d) => a.concat(d >> 8, d & 0xFF), []);
        const r = await this.link.physical(DME, 0x22, bytes, 1500, (x) => ours(x) || (!known && x[0] === 0x7F && x[1] === 0x22));
        if (r && r[0] === 0x62) { const got = parse(r, Object.keys(BMW)); Object.keys(got).forEach((k) => this.works.add(BMW[k][0])); if (ids[0] === OBD_V) this.works.add(OBD_V); this.noes.delete(key); return r; }
        if (!r) return null;
        const n = (this.noes.get(key) || 0) + 1; this.noes.set(key, n);
        return n >= REFUSALS ? 'no' : null;
    }
    /** BMW's identifiers where the engine unit has them (one it refuses isn't asked again), else the standard voltage */
    async _read(keys) {
        if (TYPES.indexOf(this.twin.index) >= 0 && !this.refused.has('v')) {
            const ask = keys.filter((k) => !this.refused.has(k)), r = await this._ask(ask.map((k) => BMW[k][0])), got = r && r !== 'no' ? parse(r, ask) : {};
            if (r !== 'no') return got;
            if (ask.length === 1) this.refused.add(ask[0]);
            else for (const k of ask) {
                let one = null;
                for (let i = 0; i < REFUSALS && !one; i++) one = await this._ask([BMW[k][0]]);
                if (one === 'no') this.refused.add(k); else if (one) Object.assign(got, parse(one, [k]));
            }
            if (isNum(got.v) || !this.refused.has('v')) return got;
        }
        const r = await this._ask([OBD_V]), v = r && r !== 'no' && r[1] === 0xF4 && r[2] === 0x42 && r.length >= 5 ? u(r.slice(3)) * 0.001 : 0;
        return v > 6 && v < 18 ? { v } : {};
    }
    _took(g, asked) {
        const c = this.cur, L = this.live;
        Object.keys(g).forEach((k) => { L[k] = g[k]; });
        if (isNum(g.soh)) { c.soh = g.soh; this.soh = g.soh; }
        if (isNum(g.temp)) c.temp = g.temp;
        if (isNum(g.soc) && c.soc === null) c.soc = g.soc;
        if (isNum(g.v)) {
            L.at = Date.now();
            if (this.phase === 'rest') { if (c.rest === null && g.v < CHARGING_V) c.rest = g.v; } else if (this.turned && asked - this.turned < CRANK_MS) c.crank = c.crank === null ? g.v : Math.min(c.crank, g.v);
        }
        if (this.phase === 'run' && this.runN < RUN_AT.length && asked - this.ran >= RUN_AT[this.runN]) { this.runN++; if (isNum(g.v)) c.runs.push(g.v); if (this.runN === RUN_AT.length) this._keep(); }
        const e = this.entry; if (e && ((isNum(c.rest) && e.rest === null) || (isNum(c.crank) && e.crank === null) || (isNum(c.soh) && e.soh === null))) this.dirty = true;
    }
    /** what is known by now, into the list */
    _put() {
        const c = this.cur, e = this.entry; this.dirty = false; if (!e) return;
        if (!this.added) {
            // (by the clock as it is now: it may have been set since)
            e.at = Clock.wall(Date.now()) - Math.round(mono() - c.at);
            const h = isNum(c.off) ? (e.at - c.off) / 3600000 : null; e.stood = h !== null && h > -0.05 ? Math.max(0, Math.round(h * 100) / 100) : null;
        }
        if (c.crank !== null && c.crank >= CHARGING_V) c.crank = null;
        const set = (k, v) => { if (isNum(v)) e[k] = v; };
        set('rest', two(c.rest)); set('crank', two(c.crank)); set('run', two(median(c.runs))); if (!isNum(e.soc)) set('soc', isNum(c.soc) ? Math.round(c.soc) : null); set('soh', isNum(c.soh) ? Math.round(c.soh) : null); set('temp', isNum(c.temp) ? Math.round(c.temp) : null);
    }
    _keep() {
        this.phase = 'done'; if (!this.entry) return;
        const was = JSON.stringify(this.entry); this._put();
        if (JSON.stringify(this.entry) === was && !this.dirty) return;
        this.log.info('battery: start ' + JSON.stringify(this.entry)); this._save();
    }
    _save() { try { Store.write(this.file, JSON.stringify({ entries: this.entries, soh: this.soh })); } catch (e) { this.log.warn('battery: save: ' + e); } }
}

/* general guidance for a 12 V lead-acid (AGM) battery, not BMW's limits */
const REST = { good: 12.4, low: 12.1 }, CRANK = { good: 10, low: 9.4 }, SOH = { good: 75, low: 55 }, SOC_LOW = 60, STOOD_H = 3, NEED = 3, LAST = 5, DROP_V = 0.15;
const restWord = (v) => (!isNum(v) ? null : v >= REST.good ? 'good' : v >= REST.low ? 'watch' : 'bad');
const crankWord = (v) => (!isNum(v) ? null : v >= CRANK.good ? 'good' : v >= CRANK.low ? 'watch' : 'bad');
/** volts lost from the older half of the last 30 rests to the newer one; null with too few */
function drop(entries) {
    const r = entries.filter((e) => isNum(e.rest) && e.stood >= STOOD_H).slice(-30).map((e) => e.rest);
    if (r.length < 10) return null;
    const h = r.length >> 1; return median(r.slice(0, h)) - median(r.slice(-h));
}
function verdict(entries, live, soh) {
    const stood = entries.filter((e) => isNum(e.rest) && e.stood >= STOOD_H).slice(-LAST), cr = entries.filter((e) => isNum(e.crank)).slice(-LAST);
    const rest = median(stood.map((e) => e.rest)), crank = median(cr.map((e) => e.crank)), rw = restWord(stood.length >= NEED ? rest : null), cw = crankWord(cr.length >= NEED ? crank : null), d = drop(entries);
    const h = isNum(soh) ? soh : null, hw = h === null ? null : h >= SOH.good ? 'good' : h >= SOH.low ? 'watch' : 'bad', soc = live && isNum(live.soc) ? live.soc : null;
    const signs = [hw, rw, cw].filter(Boolean), bad = signs.filter((x) => x === 'bad').length, weak = signs.filter((x) => x !== 'good').length, out = { soh: h, rest, crank, drop: d };
    // low charge explains a low voltage: charge it before blaming the battery
    if (soc !== null && soc < SOC_LOW && hw !== 'bad' && cw !== 'bad') return Object.assign(out, { key: 'charge', word: 'Needs charging', lines: ['It is only ' + Math.round(soc) + ' % charged. Take a longer drive or use a charger,', 'then see if it holds.'] });
    if (bad >= 2 || (hw === 'bad' && weak >= 2)) return Object.assign(out, { key: 'bad', word: 'Have it tested soon', lines: ['More than one sign says this battery is worn.', 'A new one has to be registered to the car.'] });
    if (bad || weak >= 2 || (d !== null && d >= DROP_V)) return Object.assign(out, { key: 'watch', word: 'Getting weaker', lines: [d !== null && d >= DROP_V && !bad ? 'It holds less than it did some weeks ago.' : 'One sign is weak. Keep an eye on it.', 'A load test at a shop gives a clear answer.'] });
    if (hw === 'good' || (rw === 'good' && cw === 'good')) return Object.assign(out, { key: 'good', word: 'Battery is healthy', lines: weak ? ['One reading is a little low. The others are good.'] : ['Everything it can measure looks good.'] });
    return Object.assign(out, { key: 'learn', word: 'Still learning', lines: ['It needs ' + NEED + ' starts after standing ' + STOOD_H + ' hours or more.', Math.min(stood.length, NEED) + ' of ' + NEED + ' so far.'] });
}

const made = new WeakMap();
function of(o) { if (!made.has(o.signals)) made.set(o.signals, new Watch(o)); return made.get(o.signals); }
module.exports = { of, verdict, restWord, crankWord, REST, CRANK, SOH, STOOD_H, parse };
