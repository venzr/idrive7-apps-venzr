'use strict';
/**
 * scan.js - the control units' fault memories: read, and cleared when asked, then read again by itself.
 *
 *   const s = new Scanner({ signals, log, dir, now })
 *   await s.scan()        every unit at once: UDS 19 02 (faults), then once the type of each unit with a fault (22 F1 50), for its texts
 *   await s.clear()       UDS 14 FF FF FF to all units at once, then alone to each with faults that didn't confirm, then scan()
 *   s.last      { at, units: [{ addr, faults: [{ code, status }], refused }], most, few } or null (few: many control units that answered before didn't);   s.phase   'idle' 'scanning' 'clearing' 'settling'
 *   s.again   what goes on is a clear, or the scan that follows it
 *   s.count, s.message, s.result    units answered so far; a line for the page; { cleared, of, back: [addr], failed: [{ addr, why }], silent: [addr] } after a clear
 *   s.first(addr, code)   { at, back }: when it was first found; back: it was cleared and has come again
 *   s.unsure(addr)        its faults were cleared, but no scan has come through since
 *   s.fresh   the last scan is of this drive: its "now" is now;   s.stop(on)   Stop all: nothing more is sent
 *   s.why()               why nothing can be done now, or null;   s.onChange
 * The only thing here that changes the car is clear(): nothing else is ever written.
 */
const fs = require('fs');
const path = require('path');
const { Diag, parseDtcReply, hex, NRC } = require('./kit/diag');
const Store = require('./store');
const Clock = require('./clock');
const T = require('./texts');

const MASK = 0x0C, SETTLE_MS = 3000, KEEP_FIRST = 400, FEW = 0.6;
const RETRY = [0x22, 0x31, 0x33, 0x7E, 0x7F], MOVING = 0x88;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const isObj = (o) => !!o && typeof o === 'object' && !Array.isArray(o);
const good = (s) => (isObj(s) && typeof s.at === 'number' && Array.isArray(s.units) ? Object.assign(s, { units: s.units.filter((u) => isObj(u) && typeof u.addr === 'number' && Array.isArray(u.faults)).map((u) => Object.assign(u, { faults: u.faults.filter((f) => isObj(f) && f.code && typeof f.status === 'number') })) }) : null);

class Scanner {
    constructor(o) {
        this.o = o; this.log = o.log; this.onChange = () => {}; this.speed = o.speed || (() => null); this.state = o.state || (() => undefined);
        this.phase = 'idle'; this.again = false; this.fresh = false; this.stopped = false; this.count = 0; this.message = ''; this.result = null; this.diag = null; this.opening = null;
        const read = (f) => { try { return JSON.parse(fs.readFileSync(path.join(o.dir, f), 'utf8')); } catch (e) { return null; } };
        this.last = good(read('faults.json'));
        const ids = read('unit_types.json'); this.ids = isObj(ids) ? ids : {}; T.setIds(this.ids);
        const h = read('fault_history.json'); this.history = isObj(h) ? h : {};
    }
    get busy() { return this.phase !== 'idle'; }
    faults() { return this.last ? [].concat(...this.last.units.map((u) => u.faults.map((f) => Object.assign({ addr: u.addr }, f)))) : []; }
    /** cleared, and not scanned again since */
    unsure(addr) { return !!this.last && Array.isArray(this.last.cleared) && this.last.cleared.indexOf(addr) >= 0; }
    _key(addr, code) { return hex(addr) + ':' + T.norm(code); }
    first(addr, code) { const h = this.history[this._key(addr, code)]; return isObj(h) ? h : null; }

    /** the link is opened when it is first needed */
    open() {
        if (this.diag && this.diag.error) this.opening = null;       // (the car's link wasn't there yet: tried again)
        return this.opening || (this.opening = new Diag(this.o.signals, this.log).init().then((d) => { this.diag = d; this._tell(); return d; }));
    }
    stop(on) { this.stopped = !!on; this._tell(); }
    why() {
        if (this.stopped) return 'Stopped by Stop all';
        if (this.diag && !this.diag.available) return 'Waiting for the car\'s diagnostic link';
        if (this.state() <= 3 || (this.diag && this.diag.parked())) return 'The car is off';
        return null;
    }
    _tell() { try { this.onChange(); } catch (e) { this.log.warn('scan: ' + e); } }
    _save(file, what) { try { Store.write(path.join(this.o.dir, file), JSON.stringify(what)); } catch (e) { this.log.warn('save ' + file + ': ' + e); } }

    async scan() {
        if (this.busy) return false;
        this.phase = 'scanning'; this.count = 0; this.result = null; this.message = ''; this._tell();
        try { return await this._scan(); } finally { this.phase = 'idle'; this._tell(); }
    }
    async _scan() {
        this.count = 0;
        const d = await this.open(), no = this.why();
        if (no) { this.message = no; return false; }
        const got = new Map(), params = [0x02, MASK];
        let res;
        try { res = await d.functional(0x19, params, { onReply: (e, n) => { this.count = Math.max(this.count, n); this._tell(); } }); } catch (e) {
            this.log.warn('scan: ' + e); this.message = 'The scan failed. Try again in a moment.'; return false;
        }
        res.forEach((uds, addr) => { const p = parseDtcReply(uds, params); got.set(addr, { addr, faults: p.dtcs.map((f) => ({ code: T.norm(f.code), status: f.status })), refused: p.ok ? undefined : true }); });
        const units = Array.from(got.values());
        if (!units.length) { this.message = 'No control unit answered. Is the ignition on?'; return false; }
        units.sort((a, b) => b.faults.length - a.faults.length || a.addr - b.addr);
        // (most of them sleep with the ignition off: what only a few say isn't "no faults")
        const most = Math.max(units.length, (this.last && this.last.most) || (this.last ? this.last.units.length : 0)), few = units.length < most * FEW;
        const now = { at: Clock.wall(Date.now()), units, most: few ? most : units.length };
        if (few) now.few = true;
        this._remember(now);
        this.last = now; this.fresh = true; this._save('faults.json', now);
        this.log.info('scan: ' + units.length + ' units, ' + this.faults().length + ' faults');
        this._tell();
        await this._types(units.filter((u) => u.faults.length).map((u) => u.addr));
        return true;
    }

    /** when each fault was first found; one that was cleared and is there again says so */
    _remember(now) {
        const h = this.history;
        now.units.forEach((u) => u.faults.forEach((f) => {
            const k = this._key(u.addr, f.code), q = isObj(h[k]) ? h[k] : (h[k] = { at: now.at });
            if (q.cleared) { q.back = true; delete q.cleared; }
            q.seen = now.at;
        }));
        const keys = Object.keys(h);
        if (keys.length > KEEP_FIRST) keys.sort((a, b) => (h[a].seen || 0) - (h[b].seen || 0)).slice(0, keys.length - KEEP_FIRST).forEach((k) => { delete h[k]; });
        this._save('fault_history.json', h);
    }

    /** the type of each unit with a fault, asked once: it picks the right texts */
    async _types(addrs) {
        const todo = T.known() ? addrs.filter((a) => this.ids[hex(a)] === undefined) : [];
        if (!todo.length) return;
        let n = 0;
        for (const a of todo) {
            if (this.why()) break;
            this.message = 'Looking up the texts,  ' + (++n) + ' of ' + todo.length; this._tell();
            try {
                // (a refusal may be the answer to another app's question: asked once more, and never kept)
                for (let i = 0; i < 2 && this.ids[hex(a)] === undefined; i++) {
                    const r = await this.diag.physical(a, 0x22, [0xF1, 0x50], 3000, (u) => (u[0] === 0x62 && u[1] === 0xF1 && u[2] === 0x50) || (u[0] === 0x7F && u[1] === 0x22));
                    if (!r) break;
                    if (r[0] === 0x62 && r.length >= 6) this.ids[hex(a)] = hex(((r[3] << 16) | (r[4] << 8) | r[5]) >>> 0, 6);
                }
            } catch (e) { this.log.warn('type of ' + hex(a) + ': ' + e); }
        }
        this.message = '';
        T.setIds(this.ids); this._save('unit_types.json', this.ids);
    }

    /** One unit alone: { ok, why }. Refused for its session or conditions: once more in the extended session, then back. */
    async _clearOne(addr) {
        const d = this.diag, ask = () => d.physical(addr, 0x14, [0xFF, 0xFF, 0xFF], 8000, (u) => u[0] === 0x54 || (u[0] === 0x7F && u[1] === 0x14));
        const session = (n) => d.physical(addr, 0x10, [n], 3000, (u) => (u[0] === 0x50 && u[1] === n) || (u[0] === 0x7F && u[1] === 0x10));
        let r = await ask();
        if (!r) r = await ask();
        if (r && r[0] === 0x7F && RETRY.indexOf(r[2]) >= 0) {
            const x = await session(0x03);
            if (x && x[0] === 0x50) { r = (await ask()) || r; await session(0x01); }
        }
        if (r && r[0] === 0x54) return { ok: true };
        const why = !r ? 'no answer' : r[2] === MOVING ? 'stop the car first' : r[2] === 0x22 ? 'turn the engine off, ignition on' : NRC[r[2]] || 'refused';
        this.log.warn('clear ' + hex(addr) + ': ' + why);
        return { ok: false, why };
    }

    async clear() {
        if (this.busy) return false;
        const targets = this.last ? this.last.units.filter((u) => u.faults.length) : [];
        if (!targets.length) return false;
        const v = this.speed();
        if (v !== null && v > 3) { this.result = null; this.message = 'Stop the car first, then clear.'; this._tell(); return false; }
        this.phase = 'clearing'; this.again = true; this.result = null; this.message = ''; this._tell();
        try {
            const cleared = [], failed = [];
            const d = await this.open(), no = this.why();
            if (no) { this.message = no; return false; }
            let all = new Map();
            try { all = await d.functional(0x14, [0xFF, 0xFF, 0xFF], { idleMs: 5000 }); } catch (e) { this.log.warn('clear all: ' + e); }
            for (const u of targets) {
                const r = all.get(u.addr);
                if (r && r[0] === 0x54) { cleared.push(u.addr); continue; }
                const why = this.speed() > 3 ? 'stop the car first' : this.why();
                if (why) { failed.push({ addr: u.addr, why }); continue; }
                this.message = 'Clearing ' + T.unit(u.addr); this._tell();
                let one; try { one = await this._clearOne(u.addr); } catch (e) { one = { ok: false, why: String(e && e.message || e) }; }
                if (one.ok) cleared.push(u.addr); else failed.push({ addr: u.addr, why: one.why });
            }
            this.log.info('cleared ' + cleared.length + ' of ' + targets.length + ' units');
            const h = this.history, at = Clock.wall(Date.now());
            targets.forEach((u) => { if (cleared.indexOf(u.addr) >= 0) u.faults.forEach((f) => { const q = h[this._key(u.addr, f.code)]; if (isObj(q)) q.cleared = at; }); });
            // (saved now: the car may be switched off before the new scan)
            if (cleared.length) { this.last.cleared = cleared; this._save('fault_history.json', h); this._save('faults.json', this.last); }
            // the units need a moment before they answer again; then the scan, by itself
            this.phase = 'settling'; this.message = ''; this._tell();
            await wait(SETTLE_MS);
            if (this.why()) { this.result = { cleared: cleared.length, of: targets.length, back: [], failed, silent: [], scanned: false }; return true; }
            this.phase = 'scanning'; this._tell();
            let ok = await this._scan();
            if (!ok && !this.why()) { await wait(SETTLE_MS); ok = await this._scan(); }
            const back = ok ? this.last.units.filter((u) => cleared.indexOf(u.addr) >= 0 && u.faults.length).map((u) => u.addr) : [];
            const silent = ok ? cleared.filter((a) => !this.last.units.some((u) => u.addr === a)) : [];
            this.result = { cleared: cleared.length, of: targets.length, back, failed, silent, scanned: ok };
            return true;
        } finally { this.phase = 'idle'; this.again = false; this._tell(); }
    }
}
module.exports = { Scanner };
