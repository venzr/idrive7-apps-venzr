'use strict';
/**
 * trans.js - the transmission oil temperature, from the first source that has it (as apps/warmup/gearbox.js, issue #164):
 *   the transmission's control unit, read only: 22 6000 (ZF 8HP, deg C + 40), else 22 DA12 (deg C + 48: only once it has moved)
 *   what the car sends by itself: BasicDataSet, deg C + 48, also only once it has moved
 *   T.temp()   deg C or null;   T.want = fn   true: ask (the page shows and the engine runs), every POLL_MS
 */
const { ReadOnlyDiag } = require('./kit/readonly-diag');
const EGS = 0x18, POLL_MS = 5000, SLOW_MS = 30000, FRESH_MS = 25000, ABSENT = [0x11, 0x12, 0x31], REFUSALS = 3;
const mono = () => { const h = process.hrtime(); return h[0] * 1000 + h[1] / 1e6; };

class Value {
    constructor(sure) { this.moved = sure; this.first = null; this.v = null; this.at = 0; }
    put(v) { if (!(v >= -40 && v <= 160)) return; if (this.first === null) this.first = v; if (Math.abs(v - this.first) >= 1) this.moved = true; this.v = v; this.at = mono(); }
    get() { return this.moved && this.v !== null && mono() - this.at < FRESH_MS ? this.v : null; }
}
class Trans {
    constructor({ signals, log }) {
        this.log = log; this.want = () => false; this.was = false; this.busy = false; this.next = 0; this.silent = 0;
        this.ids = [{ did: 0x6000, off: -40, val: new Value(true) }, { did: 0xDA12, off: -48, val: new Value(false) }].map((d) => Object.assign(d, { gone: false, noes: 0 }));
        this.sent = new Value(false);
        Promise.resolve(signals.watch('de.bmw.infrastructure.analytics.BasicDataSet', '1', { basicDataSet: (x) => { const r = x && x.valueTemperatureTransmissionOil; if (typeof r === 'number' && r !== 255) this.sent.put(r - 48); } }, log)).catch((e) => log.warn('transmission: ' + (e && e.message || e)));
        this.link = new ReadOnlyDiag(signals, log); this.link.init().catch((e) => log.warn('transmission: link: ' + e));
        const t = setInterval(() => this._tick(), 500); if (t.unref) t.unref();
    }
    temp() { for (const d of this.ids) { const v = d.val.get(); if (v !== null) return v; } return this.sent.get(); }
    async _tick() {
        const now = mono(), want = !!this.want();
        // (opened again: a unit that said no is asked again, what was heard may have been the answer to another app)
        if (want && !this.was) this.ids.forEach((x) => { x.gone = false; x.noes = 0; }); this.was = want;
        if (this.busy || now < this.next || !want || !this.link.available || this.link.parked) return;
        const d = this.ids.find((x) => !x.gone); if (!d) return;
        this.busy = true; this.next = now + POLL_MS;
        try {
            this.link.wake(EGS);
            // (what has answered before is waited for: a refusal heard here may be the answer to another app's question)
            const known = d.val.v !== null, r = await this.link.physical(EGS, 0x22, [d.did >> 8, d.did & 0xFF], 1500, (u) => (u[0] === 0x62 && ((u[1] << 8) | u[2]) === d.did && u.length >= 4) || (!known && u[0] === 0x7F && u[1] === 0x22));
            if (r && r[0] === 0x62) { d.val.put(r[3] + d.off); d.noes = 0; this.silent = 0; } else if (r) {
                if (ABSENT.indexOf(r[2]) >= 0 && ++d.noes >= REFUSALS) { d.gone = true; this.log.info('transmission: no ' + d.did.toString(16)); }
                this.next = mono() + 500;
            } else if (++this.silent >= 3) this.next = mono() + SLOW_MS;
        } catch (e) { this.next = mono() + SLOW_MS; this.log.info('transmission: ' + (e && e.message || e)); } finally { this.busy = false; }
    }
}
module.exports = { Trans };
