'use strict';
/**
 * livereader.js - reads the Live pages' values (livevalues.js) over the read-only link, only those the page shown needs.
 *
 *   const r = new LiveReader(link, { twin, log, now })
 *   r.want(keys, misfires)   what the page shows; [] = nothing is asked
 *   await r.round()          one round: what isn't known yet asked one at a time, the rest up to 8 in a request
 *   r.get(key)               the value, or null (not read, or too old)
 *   r.state(key)             'ok', 'asking' or 'none' (this car doesn't give it)
 *   r.misfires               { counts: [per cylinder], at } or null;  r.misState: 'asking' / 'ok' / 'none'
 */
const { split } = require('./kit/sgbd');
const { DidReader } = require('./kit/dids');
const TwinDme = require('./kit/twin_dme');
const { READ, TYPES, known, value } = require('./livevalues');

const DME = 0x12, BATCH = 8;
const SLOW_MS = 2000, AGAIN_MS = 30000, MIS_MS = 4000, MIS_AGAIN_MS = 60000, OLD_MS = 6000, WAKE_MS = 20000, QUIET_MS = 4000;

class LiveReader {
    constructor(link, opts) {
        this.link = link; this.twin = opts.twin; this.log = opts.log; this.now = opts.now || Date.now;
        this.ch = {}; this.lens = {}; this.alone = {}; this.keys = []; this.wantMis = false; this.woken = 0;
        this.misfires = null; this.misState = 'asking'; this.mis = { mode: null, units: null, next: 0 };
        this.rd = new DidReader(link, { ecu: DME });
        this.index = undefined;             // the engine unit's type is asked first (undefined: not yet)
        this.type = null; this.gen = 0;
        this.heardAt = this.now();          // the last time the engine unit answered (or a page began to ask)
        this.missedAt = 0; this.lost = false; // the last time it didn't, since then
    }

    want(keys, misfires) {
        const now = keys.join() + (misfires ? '+m' : '');
        if (now === this.wanted) return;
        this.wanted = now; this.keys = keys.slice(); this.wantMis = !!misfires;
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
        Object.keys(this.ch).forEach((k) => { const c = this.ch[k]; if (c.state === 'none' && c.list.length) { c.state = 'asking'; c.i = 0; c.misses = 0; c.next = 0; } });
        if (!this.mis.units) { this.misState = 'asking'; this.mis.next = 0; }
    }
    _heard() { this.heardAt = this.now(); this.missedAt = 0; if (this.lost) this._afresh(); }
    _silence() { this.missedAt = this.now(); if (this.quiet()) this.lost = true; }
    /** The car is in use again: asked at once, not at the next look. */
    wake() { this.woken = this.now(); this.link.wake(); this._afresh(); }
    /** Asked, and nothing answered for a while. */
    quiet() { return this.missedAt > 0 && this.missedAt - this.heardAt > QUIET_MS; }
    get(key) { const c = this.ch[key]; return c && c.v !== null && this.now() - c.at < OLD_MS + (c.r.slow ? SLOW_MS : 0) ? c.v : null; }
    state(key) { const c = this.ch[key]; return c ? c.state : 'asking'; }

    /** Which engine unit: BMW's own identifiers are only asked where they are known. No answer yet: asked again next time. */
    async _type() {
        await this.twin.detect();
        // (one that doesn't say: the standard values meanwhile)
        const index = this.twin.index || null;
        if (this.index !== index) {
            this.index = index; this.type = TYPES[index] || null;
            this.ch = {}; this.lens = {}; this.alone = {}; this.mis = { mode: null, units: null, next: 0 }; this.misState = 'asking';
            if (this.log) this.log.info('live: engine unit ' + this.index + ' ' + (this.type || 'of another type') + (known(this.type) ? '' : ', standard values only'));
        }
    }

    _took(c, q, data) {
        const v = value(q, c.r, data);
        c.next = this.now() + (c.r.slow ? SLOW_MS : 0);
        if (v === null) return false;
        c.v = v; c.at = this.now(); c.state = 'ok'; c.misses = 0;
        return true;
    }
    /** This candidate didn't give a value: the next one, and after the last a while later from the first again. */
    _next(c) {
        c.misses = 0; c.i++;
        if (c.i < c.list.length) { c.state = 'asking'; return; }
        c.i = 0; c.state = 'none'; c.next = this.now() + AGAIN_MS;
    }
    _missed(c, refused) {
        c.misses++;
        // (one that has answered before gets a few tries: a value can be missing for a moment)
        if (c.misses >= (c.state === 'ok' ? 6 : refused ? 1 : 2)) this._next(c);
    }

    async _one(c) {
        const q = c.list[c.i], ecu = q.ecu || DME, obd = q.p !== undefined, did = q.b === undefined ? q.f : q.b;
        const u = obd ? await this.link.physical(ecu, 0x01, [q.p], 1000, (x) => (x[0] === 0x41 && x[1] === q.p) || (x[0] === 0x7F && x[1] === 0x01)) : await this.link.read(ecu, did, 1000);
        if (u === undefined) return;                                    // the page was left
        if (!u) { this._silence(); this._missed(c, false); return; }
        this._heard();
        if (u[0] === 0x7F) { if (u[2] !== 0x21 && u[2] !== 0x78) this._missed(c, true); return; }
        const data = Array.prototype.slice.call(u, obd ? 2 : 3);
        if (!obd) this.lens[did] = data.length;
        if (!this._took(c, q, data)) this._missed(c, true);
    }

    async _many(list) {
        const dids = list.map((c) => { const q = c.list[c.i]; return q.b === undefined ? q.f : q.b; });
        const uniq = dids.filter((d, i) => dids.indexOf(d) === i);
        const u = await this.link.readMany(DME, uniq, 1000);
        if (u === undefined) return;
        if (u) this._heard(); else this._silence();
        const got = u && u[0] === 0x62 ? split(u, this.lens) : null;
        if (!got) { if (u) uniq.forEach((d) => { this.alone[d] = true; }); else list.forEach((c) => this._missed(c, false)); return; }       // (not this way on this unit: one at a time)
        list.forEach((c, i) => { const r = got[dids[i]]; if (!r || !this._took(c, c.list[c.i], r.slice(3))) this._missed(c, true); });
    }

    /** One round for the page shown. */
    async round() {
        const gen = this.gen, left = () => gen !== this.gen;
        if (!this.keys.length && !this.wantMis) return;
        if (this.link.silent(DME) && this.now() - this.woken > WAKE_MS) { this.woken = this.now(); this.link.wake(); }
        await this._type();
        if (left()) return;
        const now = this.now(), due = this.keys.map((k) => this._ch(k)).filter((c) => c.list.length ? now >= c.next : (c.state = 'none') && false);
        const many = [], one = [];
        due.forEach((c) => {
            const q = c.list[c.i], did = q.b === undefined ? q.f : q.b;
            if (c.state === 'none') c.state = 'asking';
            if (c.state === 'ok' && did !== undefined && !q.ecu && this.lens[did] !== undefined && !this.alone[did]) many.push(c); else one.push(c);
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
