'use strict';
/**
 * items.js - your own service list: when each thing was done, at what mileage, and when it is due again, all as you put it in.
 *
 *   KINDS                          what can be on the list: [{ key, name, short, km, months }] (km, months: a common interval, only a suggestion)
 *   const B = new Book({ file, log })     B.get(key) -> { at, km, dueKm, dueAt } or null: done on (ms), at (km), due at (km), due by (ms)
 *   B.set(key, item)               kept, with the one before it in the history;  B.remove(key);  B.undo(entry)
 *   B.history                      [{ key, at, km }] newest first
 *   status(item, odo, now)         { state: 'none' 'ok' 'soon' 'due', leftKm, leftDays, frac }
 *   nextFrom(item, odo, now)       the same item done now: due again after the interval it had
 * Mileage is kept in km as typed (not rounded), so that miles come back as they were put in.
 */
const fs = require('fs');
const Store = require('./store');
const MI = 1.609344, DAY = 86400000, SOON_KM = 1000 * MI, SOON_DAYS = 30, MONTH = 30.44 * DAY;
const KINDS = [
    { key: 'oil', short: 'oil change', name: 'Engine oil and filter', km: 5000 * MI, months: 12 }, { key: 'brakeFluid', short: 'brake fluid', name: 'Brake fluid', months: 24 }, { key: 'plugs', short: 'spark plugs', name: 'Spark plugs', km: 30000 * MI },
    { key: 'airFilter', short: 'air filter', name: 'Engine air filter', km: 30000 * MI }, { key: 'cabinFilter', short: 'cabin filter', name: 'Cabin filter', km: 20000 * MI, months: 24 }, { key: 'gearbox', short: 'trans fluid', name: 'Transmission fluid', km: 60000 * MI },
    { key: 'diff', short: 'diff fluid', name: 'Differential fluid', km: 60000 * MI }, { key: 'coolant', short: 'coolant', name: 'Coolant', months: 48 }, { key: 'padsFront', short: 'front pads', name: 'Front brake pads', km: 40000 * MI }, { key: 'padsRear', short: 'rear pads', name: 'Rear brake pads', km: 40000 * MI },
    { key: 'tires', short: 'tires', name: 'Tires', km: 30000 * MI }, { key: 'rotation', short: 'tire rotation', name: 'Tire rotation', km: 5000 * MI }, { key: 'coils', short: 'coils', name: 'Ignition coils', km: 60000 * MI }, { key: 'battery', short: 'battery', name: '12 V battery', months: 60 }, { key: 'inspection', short: 'inspection', name: 'State inspection', months: 12 },
];
const isNum = (x) => typeof x === 'number' && isFinite(x);
const some = (x, lo, hi) => (isNum(x) && x >= lo && x <= hi ? x : null);
function clean(i) {
    if (!i || typeof i !== 'object') return null;
    const o = { at: some(i.at, 0, 4e12), km: some(i.km, 0, 3e6), dueKm: some(i.dueKm, 0, 3e6), dueAt: some(i.dueAt, 0, 4e12) };
    return o.at === null && o.km === null && o.dueKm === null && o.dueAt === null ? null : o;
}

/** a service done again, or the same one put right (the same mileage, or a few days / km apart)? */
function isNew(was, i) {
    const dt = was.at !== null && i.at !== null ? Math.abs(i.at - was.at) : null, dk = was.km !== null && i.km !== null ? Math.abs(i.km - was.km) : null;
    if (was.at === null && was.km === null) return true;
    return dk === 0 ? false : dt !== null ? dt > 5 * DAY : dk !== null && dk > 500;
}

class Book {
    constructor(o) {
        this.file = o.file; this.log = o.log; this.items = {}; this.history = [];
        let d = null, text = null;
        try { text = fs.readFileSync(o.file, 'utf8'); d = JSON.parse(text); } catch (e) {
            // (there but not readable: typed in by hand, so a copy is kept before anything is written over it)
            if (text) try { fs.writeFileSync(o.file + '.damaged', text); o.log.warn('service: the list could not be read, kept as ' + o.file + '.damaged'); } catch (x) { /* no room */ }
        }
        if (d && typeof d === 'object') {
            KINDS.forEach((k) => { const i = clean(d.items && d.items[k.key]); if (i) this.items[k.key] = i; });
            this.history = (Array.isArray(d.history) ? d.history : []).filter((h) => h && KINDS.some((k) => k.key === h.key) && (isNum(h.at) || isNum(h.km))).map((h) => ({ key: h.key, at: some(h.at, 0, 4e12), km: some(h.km, 0, 3e6) }));
        }
    }
    get(key) { return this.items[key] || null; }
    set(key, item) {
        const i = clean(item), was = this.items[key];
        if (!i) { this.remove(key); return; }
        this.items[key] = i;
        // one line of history for each service: the same one put right (a few days, or the same mileage) is changed, not added
        if (i.at !== null || i.km !== null) {
            const same = was && this.history.find((h) => h.key === key && h.at === was.at && h.km === was.km), again = !was || isNew(was, i);
            if (same && !again) { same.at = i.at; same.km = i.km; } else if (!this.history.some((h) => h.key === key && h.at === i.at && h.km === i.km)) this.history.push({ key, at: i.at, km: i.km });
            this.history.sort((a, b) => (b.at || 0) - (a.at || 0) || (b.km || 0) - (a.km || 0)); this.history = this.history.slice(0, 300);
        }
        this.save();
    }
    remove(key) { delete this.items[key]; this.save(); }
    undo(h) { this.history = this.history.filter((x) => x !== h); this.save(); }
    save() { try { Store.write(this.file, JSON.stringify({ items: this.items, history: this.history })); } catch (e) { this.log.warn('service: save: ' + e); } }
}
const midnight = (ms) => new Date(ms).setHours(0, 0, 0, 0);
function status(i, odo, now) {
    if (!i) return { state: 'none', leftKm: null, leftDays: null, frac: null };
    const leftKm = isNum(i.dueKm) && isNum(odo) ? i.dueKm - odo : null, leftDays = isNum(i.dueAt) ? Math.round((midnight(i.dueAt) - midnight(now)) / DAY) : null;
    const by = [];
    if (leftKm !== null && isNum(i.km) && i.dueKm > i.km) by.push((odo - i.km) / (i.dueKm - i.km));
    if (leftDays !== null && isNum(i.at) && i.dueAt > i.at) by.push((now - i.at) / (i.dueAt - i.at));
    const due = (leftKm !== null && leftKm <= 0) || (leftDays !== null && leftDays <= 0), soon = (leftKm !== null && leftKm <= SOON_KM) || (leftDays !== null && leftDays <= SOON_DAYS);
    return { state: due ? 'due' : soon ? 'soon' : 'ok', leftKm, leftDays, frac: by.length ? Math.max(0, Math.min(1, Math.max.apply(null, by))) : null };
}
/** months on, same day (the last one of a shorter month) */
function addMonths(ms, n) { const d = new Date(ms), day = d.getDate(); d.setDate(1); d.setMonth(d.getMonth() + n); d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate())); return d.getTime(); }
function nextFrom(kind, i, odo, now) {
    const every = i && isNum(i.dueKm) && isNum(i.km) && i.dueKm > i.km ? i.dueKm - i.km : i && (isNum(i.dueKm) || isNum(i.dueAt)) ? null : kind.km || null;
    const months = i && isNum(i.dueAt) && isNum(i.at) && i.dueAt > i.at ? Math.max(1, Math.round((i.dueAt - i.at) / MONTH)) : i && (isNum(i.dueKm) || isNum(i.dueAt)) ? null : kind.months || null;
    return { at: now, km: isNum(odo) ? odo : null, dueKm: every && isNum(odo) ? odo + every : null, dueAt: months ? addMonths(now, months) : null };
}
module.exports = { KINDS, Book, status, nextFrom, addMonths, MI, DAY };
