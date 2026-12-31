'use strict';
/**
 * starts.js - the engine starting and stopping, told apart from an automatic stop at a light and from this app being started
 * again on the way. One for the app: the battery's starts (batt.js) and the drives (warm.js) both go by it.
 *
 *   const S = new Starts({ car, dir, log })
 *   S.on      the engine runs (by its speed; a car that never sends that: ready to drive for READY_MS)
 *   S.next    the engine turning now would be a new start
 *   S.listen({ start(isNew, off), stop(), slept(ms) })      off: when it was last off or last seen running (the car's clock), or null
 *
 * The head unit stops its apps about 2 s after the car is switched off and starts them again with, or well after, the engine. So
 * when the engine was last seen running, and when it stopped, are kept in a small file: every SEEN_MS, and at once when it stops.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const Store = require('./store');
const Clock = require('./clock');

const FILE = 'engine_last.json', RUN_RPM = 400, READY_MS = 10000, SILENT_MS = 60000;
const SEEN_MS = 2 * 60000, SAME_MS = 8 * 60000;           // seen running this short ago, and no stop noted: the app was started again on the way
const OFF_MS = 5000, OFF_UNSURE_MS = 3 * 60000, OFF_LONG_MS = 20 * 60000;       // off this long is a new start: the car says it was switched off / says nothing / says it stayed ready
const FROZEN_MS = 60000;
const isNum = (x) => typeof x === 'number' && isFinite(x);
const mono = () => { const h = process.hrtime(); return h[0] * 1000 + h[1] / 1e6; };
const up = () => { try { return os.uptime() * 1000; } catch (e) { return 0; } };       // (goes on while the head unit sleeps, and isn't set by the clock)
const wall = () => Clock.wall(Date.now());

class Starts {
    constructor(o) {
        this.car = o.car; this.log = o.log; this.file = path.join(o.dir, FILE); this.fns = [];
        let d = null; try { d = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch (e) { /* the first time */ }
        d = d && typeof d === 'object' ? d : {};
        this.kept = { seen: isNum(d.seen) ? d.seen : null, off: isNum(d.off) ? d.off : null, sure: d.sure === true };
        this.on = false; this.first = true; this.offAt = null; this.sure = false; this.readyAt = 0; this.savedAt = 0; this.wokeAt = 0; this.last = mono(); this.lastUp = up();
        o.car.on((what) => { if (what === 'rpm' || what === 'state') this._look(what); });
        const t = setInterval(() => this._tick(), 1000); if (t.unref) t.unref();
        process.on('exit', () => { if (this.on) { this.kept = { seen: wall(), off: null, sure: false }; this._save(); } });
    }
    listen(fn) { this.fns.push(fn); }
    _tell(k, a, b) { this.fns.forEach((f) => { if (f[k]) try { f[k](a, b); } catch (e) { this.log.warn('starts: ' + (e && e.stack || e)); } }); }
    _save() { this.savedAt = mono(); try { Store.write(this.file, JSON.stringify(this.kept)); } catch (e) { this.log.warn('starts: save: ' + e); } }

    /** the engine runs, as far as the car says */
    _running() {
        const c = this.car;
        if (c.rpm === null) return c.state === 10 && !!this.readyAt && mono() - this.readyAt >= READY_MS;
        return c.rpm >= RUN_RPM && c.rpmAt >= this.wokeAt && (c.state !== undefined || Date.now() - c.rpmAt < SILENT_MS);
    }
    get next() {
        if (this.on) return false;
        if (this.offAt) { const ms = Clock.since(this.offAt); return ms > (this.sure ? OFF_MS : this.car.state === undefined ? OFF_UNSURE_MS : OFF_LONG_MS); }
        const k = this.kept, at = k.off !== null ? k.off : k.seen;
        if (at === null) return true;
        // (the clock may not be right yet when the head unit has just started: a stop that was certain doesn't need it)
        if (k.off !== null && k.sure) return true;
        return Math.abs(wall() - at) > (k.off !== null ? OFF_UNSURE_MS : SAME_MS);
    }
    _look(what) {
        const c = this.car;
        if (what === 'state') {
            this.readyAt = c.state === 10 ? this.readyAt || mono() : 0;
            // (7 or less with the engine stopped: switched off, not an automatic stop)
            if (!this.on && this.offAt && !this.sure && c.state <= 7) { this.sure = true; this.kept.sure = true; this._save(); }
        }
        const on = this._running(); if (on === this.on) return;
        if (on) {
            const isNew = this.next, off = this.kept.off !== null ? this.kept.off : this.kept.seen;
            this.on = true; this.kept = { seen: wall(), off: null, sure: false };
            this.log.info('engine: ' + (isNew ? 'started' : this.first ? 'running, the same drive goes on' : 'on again') + ', state ' + c.state + ', rpm ' + c.rpm);
            this.first = false; this.offAt = null; this.sure = false; this._save(); this._tell('start', isNew, off);
        } else this._stop(wall());
    }
    _stop(at) {
        this.on = false; this.offAt = Clock.moment(); this.sure = this.car.state !== undefined && this.car.state <= 7;
        this.kept = { seen: at, off: at, sure: this.sure }; this._save(); this._tell('stop');
    }
    _tick() {
        const now = mono(), u = up(), gone = Math.max(now - this.last, u - this.lastUp); this.last = now; this.lastUp = u;
        // the head unit slept with the engine's last speed still in mind: it was off meanwhile
        if (gone > FROZEN_MS) {
            this.wokeAt = Date.now(); this.readyAt = this.car.state === 10 ? now : 0;
            if (this.on) { this.log.info('engine: off while the head unit slept for ' + Math.round(gone / 60000) + ' min'); this._tell('slept', gone); this._stop(wall() - gone); this.sure = true; this.offAt = { even: this.offAt.even - gone, clock: this.offAt.clock - gone }; this.kept.sure = true; this._save(); }
            return;
        }
        this._look('');
        if (this.on && now - this.savedAt > SEEN_MS) { this.kept.seen = wall(); this._save(); }
    }
}
module.exports = { Starts };
