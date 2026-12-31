'use strict';
/**
 * livereader.js - reads the Live pages' values (livevalues.js) over the read-only link, only those the page shown needs.
 *
 *   const r = new LiveReader(link, { twin, log, now })
 *   r.want(keys, misfires, groups)   what the page shows; [] = nothing is asked. groups (the logger): the keys as lists of up
 *                            to 8, each asked in one request, so its values are from one moment. The first is the one that
 *                            counts: read in every round, last, and then onLine() is called. The others: all in every
 *                            round where the unit answers quickly, else one of them every other round
 *   r.ms                     how long a request takes, about (null: not known yet)
 *   await r.round()          one round: what isn't known yet asked one at a time, the rest up to 8 in a request
 *   r.get(key)               the value, or null (not read, or too old)
 *   r.state(key)             'ok', 'asking' or 'none' (this car doesn't give it: so until it does, also while it is asked again)
 *   r.misfires               { counts: [per cylinder], at } or null;  r.misState: 'asking' / 'ok' / 'none'
 */
const { split } = require('./kit/sgbd');
const { DidReader } = require('./kit/dids');
const TwinDme = require('./kit/twin_dme');
const { READ, TYPES, LEN, known, value } = require('./livevalues');

const DME = 0x12, BATCH = 8;
const SLOW_MS = 2000, AGAIN_MS = 30000, AGAIN_LOG_MS = 600000, MIS_MS = 4000, MIS_AGAIN_MS = 60000, OLD_MS = 6000, WAKE_MS = 20000, QUIET_MS = 4000;
const SLOW_LINK_MS = 6000, SLOW_OLD_MS = 15000, QUICK_MS = 250;      // slow values over a slow link; a round with all groups takes at most this

class LiveReader {
    constructor(link, opts) {
        this.link = link; this.twin = opts.twin; this.log = opts.log; this.now = opts.now || Date.now;
        this.ch = {}; this.lens = {}; this.alone = {}; this.noes = {}; this.keys = []; this.wantMis = false; this.woken = 0;
        this.misfires = null; this.misState = 'asking'; this.mis = { mode: null, units: null, next: 0 };
        this.rd = new DidReader(link, { ecu: DME });
        this.index = undefined;             // the engine unit's type is asked first (undefined: not yet)
        this.type = null; this.gen = 0;
        this.heardAt = this.now();          // the last time the engine unit answered (or a page began to ask)
        this.groups = null; this.turn = 0; this.at = 0; this.ms = null; this.onLine = null;
        this.missedAt = 0; this.lost = false; // the last time it didn't, since then
    }

    want(keys, misfires, groups) {
        const now = keys.join() + (misfires ? '+m' : '') + (groups ? '|' + groups.join('|') : '');
        if (now === this.wanted) return;
        this.wanted = now; this.keys = keys.slice(); this.wantMis = !!misfires; this.groups = groups || null;
        this.gen++; this.link.cancel();
        if (this.idle && now) { this.heardAt = this.now(); this.missedAt = 0; }
        this.idle = !now;
    }

    _ch(key) {
        const c = this.ch[key];
        if (c) return c;
        const r = READ[key], own = known(this.type);
        return (this.ch[key] = { key, r, list: r.c.filter((q) => q.b === undefined || own), i: 0, misses: 0, state: 'asking', v: null, at: 0, next: 0 });
    }
    /** What counted as "not from this car" while nothing answered is asked afresh. */
    _afresh() {
        this.lost = false;
        Object.keys(this.ch).forEach((k) => { const c = this.ch[k]; if ((c.state === 'none' || c.absent) && c.list.length) { c.state = 'asking'; c.absent = false; c.i = 0; c.misses = 0; c.next = 0; } });
        if (!this.mis.units) { this.misState = 'asking'; this.mis.next = 0; }
    }
    _heard() { this.heardAt = this.now(); this.missedAt = 0; if (this.lost) this._afresh(); }
    _silence() { this.missedAt = this.now(); if (this.quiet()) this.lost = true; }
    /** The car is in use again: asked at once, not at the next look. */
    wake() { this.woken = this.now(); this.link.wake(); this._afresh(); }
    /** Asked, and nothing answered for a while. */
    quiet() { return this.missedAt > 0 && this.missedAt - this.heardAt > QUIET_MS; }
    get(key) { const c = this.ch[key]; return c && c.v !== null && this.now() - c.at < (c.r.slow && this.groups && this.ms > 150 ? SLOW_OLD_MS : OLD_MS) ? c.v : null; }
    state(key) { const c = this.ch[key]; return !c ? 'asking' : c.absent ? 'none' : c.state; }
    /** when it was last read */
    readAt(key) { const c = this.ch[key]; return c ? c.at : 0; }
    /** how many cylinders the engine unit counts misfires of, null: not asked yet */
    get cylinders() { return this.mis.units ? this.mis.units.reduce((a, x) => a + x[1].length, 0) : null; }

    /** Which engine unit: BMW's own identifiers are only asked where they are known. No answer yet: asked again next time. */
    async _type() {
        await this.twin.detect();
        // (one that doesn't say: the standard values meanwhile)
        const index = this.twin.index || null;
        if (this.index !== index) {
            this.index = index; this.type = TYPES[index] || null;
            this.ch = {}; this.lens = {}; this.alone = {}; this.noes = {}; this.mis = { mode: null, units: null, next: 0 }; this.misState = 'asking';
            if (this.log) this.log.info('live: engine unit ' + this.index + ' ' + (this.type || 'of another type') + (known(this.type) ? '' : ', standard values only'));
        }
    }

    _took(c, q, data) {
        const v = value(q, c.r, data);
        c.next = this.now() + (!c.r.slow ? 0 : this.groups && this.ms > 150 ? SLOW_LINK_MS : SLOW_MS);
        if (v === null) return false;
        c.v = v; c.at = this.now(); c.state = 'ok'; c.misses = 0; c.absent = false;
        return true;
    }
    /** This candidate didn't give a value: the next one, and after the last a while later from the first again. */
    _next(c) {
        c.misses = 0; c.i++;
        if (c.i < c.list.length) { c.state = 'asking'; return; }
        c.i = 0; c.state = 'none'; c.absent = true;
        // (over a slow link each try would leave a hole in the log, so one this car never gave is left alone for long)
        c.next = this.now() + (this.groups && this.ms > 150 && c.v === null ? AGAIN_LOG_MS : AGAIN_MS);
    }
    _missed(c, refused) {
        c.misses++;
        // (one that has answered before gets a few tries: a value can be missing for a moment)
        if (c.misses >= (c.state === 'ok' ? 6 : refused ? 1 : 2)) this._next(c);
    }

    /**
     * Ask, and once more when refused: every app hears every answer, and a refusal doesn't say of what, so it may be the answer to
     * what another app asked (Garage works beside this one).
     */
    async _twice(ask) {
        const u = await ask();
        return u && u[0] === 0x7F && u[2] !== 0x21 && u[2] !== 0x78 ? ask() : u;
    }

    async _one(c) {
        const t0 = this.now(), q = c.list[c.i], ecu = q.ecu || DME, obd = q.p !== undefined, did = q.b === undefined ? q.f : q.b;
        const u = await this._twice(() => (obd ? this.link.physical(ecu, 0x01, [q.p], 1000, (x) => (x[0] === 0x41 && x[1] === q.p) || (x[0] === 0x7F && x[1] === 0x01)) : this.link.read(ecu, did, 1000)));
        if (u === undefined) return;                                    // the page was left
        if (!u) { this._silence(); this._missed(c, false); return; }
        this._heard(); this._timed(t0);
        if (u[0] === 0x7F) { if (u[2] !== 0x21 && u[2] !== 0x78) this._missed(c, true); return; }
        const data = Array.prototype.slice.call(u, obd ? 2 : 3);
        if (!obd) this.lens[did] = data.length;
        if (!this._took(c, q, data)) this._missed(c, true);
    }

    _timed(t0) { const d = this.now() - t0; this.ms = this.ms === null ? d : this.ms * 0.75 + d * 0.25; }
    /** How long a value's data is: seen, or for BMW's own identifiers known from its type. */
    _len(q, did) { return this.lens[did] !== undefined ? this.lens[did] : q.b !== undefined ? q.len || LEN[q.t] : undefined; }
    /** Can it be asked together with others? */
    _joins(c) {
        const q = c.list[c.i], did = q.b === undefined ? q.f : q.b;
        return did !== undefined && !q.ecu && !this.alone[did] && this._len(q, did) !== undefined && (c.state === 'ok' || q.b !== undefined);
    }

    async _many(list) {
        const qs = list.map((c) => c.list[c.i]), dids = qs.map((q) => (q.b === undefined ? q.f : q.b)), lens = {};
        const uniq = dids.filter((d, i) => dids.indexOf(d) === i);
        dids.forEach((d, i) => { lens[d] = this._len(qs[i], d); });
        const t0 = this.now(), set = uniq.join(), u = await this._twice(() => this.link.readMany(DME, uniq, 1000));
        if (u === undefined) return;
        if (!u) { this._silence(); list.forEach((c) => this._missed(c, false)); return; }
        this._heard(); this._timed(t0);
        if (u[0] === 0x7F && (u[2] === 0x21 || u[2] === 0x78)) return;       // busy: the next round
        const got = u[0] === 0x62 ? split(u, lens) : null;
        if (!got) {
            // (only when it goes on like this: read one by one, the logger is many times slower)
            if ((this.noes[set] = (this.noes[set] || 0) + 1) < 3) return;
            // not this way: the ones never seen alone are, first; when all were, this unit doesn't take several at once
            const fresh = uniq.filter((d) => this.lens[d] === undefined);
            (fresh.length ? fresh : uniq).forEach((d) => { this.alone[d] = true; });
            return;
        }
        delete this.noes[set];
        list.forEach((c, i) => {
            const r = got[dids[i]];
            if (r) this.lens[dids[i]] = r.length - 3;
            if (!r || !this._took(c, qs[i], r.slice(3))) this._missed(c, true);
        });
    }

    /** One round for the logger: the other groups' turn, then the first group, all in one request, and its line. */
    async _paced(left) {
        const now = this.now(), chan = (k) => this._ch(k);
        const due = (g) => g.map(chan).filter((c) => (c.list.length ? now >= c.next : (c.state = 'none') && false)).map((c) => { if (c.state === 'none') c.state = 'asking'; return c; });
        const in1 = {}; this.groups.forEach((g) => g.forEach((k) => { in1[k] = true; }));
        const more = this.keys.filter((k) => !in1[k]), groups = this.groups.slice();
        for (let i = 0; i < more.length; i += BATCH) groups.push(more.slice(i, i + BATCH));      // (a page that shows values as well)
        const ask = async (g) => {
            const cs = due(g), many = cs.filter((c) => this._joins(c)), one = cs.filter((c) => many.indexOf(c) < 0);
            for (let i = 0; i < many.length && !left(); i += BATCH) await this._many(many.slice(i, i + BATCH));
            for (const c of one) { if (left()) return; await this._one(c); }
        };
        const others = groups.slice(1).filter((g) => due(g).length), all = this.ms === null || this.ms * (others.length + 1) <= QUICK_MS || others.some((g) => g.some((k) => chan(k).state === 'asking'));
        this.turn++;
        if (all) for (const g of others) { if (left()) return; await ask(g); } else if (others.length && this.turn % 2) {
            // the one that waited longest
            const age = (g) => Math.min.apply(null, due(g).map((c) => c.at));
            await ask(others.reduce((a, g) => (age(g) < age(a) ? g : a)));
        }
        if (left()) return;
        const missed = this.missedAt;
        await ask(groups[0]);
        if (!left() && this.missedAt === missed && this.onLine) this.onLine();
    }

    /** One round for the page shown. */
    async round() {
        const gen = this.gen, left = () => gen !== this.gen;
        if (!this.keys.length && !this.wantMis) return;
        if (this.link.silent(DME) && this.now() - this.woken > WAKE_MS) { this.woken = this.now(); this.link.wake(); }
        await this._type();
        if (left()) return;
        if (this.groups) {
            await this._paced(left);
            if (this.wantMis && !left() && this.now() >= this.mis.next) await this._misfires(left);
            return;
        }
        const now = this.now(), due = this.keys.map((k) => this._ch(k)).filter((c) => c.list.length ? now >= c.next : (c.state = 'none') && false);
        const many = [], one = [];
        due.forEach((c) => {
            if (c.state === 'none') c.state = 'asking';
            if (this._joins(c)) many.push(c); else one.push(c);
        });
        for (let i = 0; i < many.length && !left(); i += BATCH) await this._many(many.slice(i, i + BATCH));
        for (const c of one) { if (left()) return; await this._one(c); }
        if (this.wantMis && !left() && this.now() >= this.mis.next) await this._misfires(left);
    }

    /* Misfires of this driving cycle, counted by the engine unit itself: OBD service 06, test 0C of each cylinder's
       monitor (A2 = cylinder 1 ..), or the same as 22 F6xx, as M Vitals and Live Data read them. */
    async _misfires(left) {
        const m = this.mis;
        m.next = this.now() + MIS_MS;
        if (!m.units) {
            for (const mode of [false, true]) {
                const ids = await this._monitors(DME, mode);
                if (left()) { m.next = 0; return; }
                if (!ids.length) continue;
                m.mode = mode; m.units = [[DME, ids]];
                // a V8's second bank has an engine unit of its own
                if (ids.length <= 4 && TwinDme.isTwinIndex(this.index)) {
                    const two = await this._monitors(TwinDme.SLAVE, mode);
                    if (two.length) m.units.push([TwinDme.SLAVE, two]);
                }
                if (this.log) this.log.info('live: misfires of ' + m.units.reduce((a, x) => a + x[1].length, 0) + ' cylinders' + (mode ? ' (22 F6xx)' : ' (OBD 06)'));
                break;
            }
            if (!m.units) { this.misState = 'none'; m.next = this.now() + MIS_AGAIN_MS; return; }
        }
        const counts = [];
        for (const [ecu, ids] of m.units) {
            for (const id of ids) {
                const res = await this.rd.monitor(ecu, id, m.mode);
                if (left()) { m.next = 0; return; }
                if (res && ecu === DME) this._heard();
                const t = res && res.find((x) => x.tid === 0x0C);
                if (!t && ecu === DME) return;                          // a missed round, not no misfires
                counts.push(t && t.value < 65535 ? t.value : null);
            }
        }
        this.misfires = { counts, at: this.now() }; this.misState = 'ok';
    }
    /** The misfire monitors a unit has, one per cylinder. */
    async _monitors(ecu, mode) {
        const has = await this.rd.supported(ecu, 0xA0, mode), ids = [];
        for (let i = 0; i < 12 && has && has.indexOf(0xA2 + i) >= 0; i++) ids.push(0xA2 + i);
        return ids;
    }
}

module.exports = { LiveReader };
