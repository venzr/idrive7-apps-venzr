'use strict';
/**
 * livevalues.js - what the Live pages read from the engine unit (0x12; the gearbox unit 0x18 for its oil), and how.
 *
 * READ[key] = { c: [candidates, best first], min, max, slow }. A candidate answers one identifier:
 *   b: BMW's own identifier. Its meaning is known on the DME8FF engine units only (B38, B48, B58, S58 and the V8s of
 *      the G series: apps/live_data/useful.js and its DME8FF_R table, from BMW's SGBD), so no other unit is asked it:
 *      an older one may keep something else under the same number
 *   f: the standard OBD value as an identifier (22 F4xx: several fit in one request);  p: the same with OBD service 01
 *   t, at, k, o: type, first byte after the identifier, value = raw * k + o;  bad: a raw value that means "no value";
 *   len: the answer's whole length, where there is more in it than this value
 * Values are kept in °C, bar, kPa, %, °, V, Nm and kg/h. min .. max: outside it the answer isn't believed. slow: every 2 s is enough.
 */
const c40 = { t: 'u8', k: 1, o: -40 };
const both = (pid, q) => [Object.assign({ f: 0xF400 + pid }, q), Object.assign({ p: pid }, q)];
const pct = { t: 'u8', k: 100 / 255 }, trim = { t: 'u8', k: 100 / 128, o: -100 };
const cyl = (dids, q) => dids.map((b) => Object.assign({ b }, q));

const READ = {
    iat: { c: [{ b: 0x580F, t: 'u8', k: 0.75, o: -48 }].concat(both(0x0F, c40)), min: -40, max: 150, slow: true },
    chargeAir: { c: [{ b: 0x59D4, t: 'u16', k: 0.0234375, o: -273.15 }, { f: 0xF477, t: 'u8', at: 1, k: 1, o: -40 }], min: -39, max: 200, slow: true },
    coolant: { c: [{ b: 0x4300, t: 's16', k: 0.1, o: -273.14 }].concat(both(0x05, c40)), min: -40, max: 160, slow: true },
    radiator: { c: [{ b: 0x5890, t: 'u8', k: 0.75, o: -48 }], min: -40, max: 140, slow: true },
    oil: { c: both(0x5C, c40), min: -39, max: 170, slow: true },
    outside: { c: [{ b: 0x5817, t: 's16', k: 0.1, o: -273.14 }].concat(both(0x46, c40)), min: -39, max: 70, slow: true },
    gearbox: { c: [{ ecu: 0x18, f: 0x6000, t: 'u8', k: 1, o: -40 }], min: -39, max: 160, slow: true },
    exhaust: { c: [{ b: 0x5896, t: 's16', k: 0.1, o: -273.14 }].concat(both(0x3C, { t: 'u16', k: 0.1, o: -40 })), min: -39, max: 1200, slow: true },
    ecu: { c: [{ b: 0x5821, t: 'u8', k: 0.75, o: -48 }], min: -40, max: 130, slow: true },
    ambient: { c: [{ b: 0x4201, t: 'u16', k: 0.00390625 }].concat(both(0x33, { t: 'u8', k: 1 })), min: 50, max: 115, slow: true },
    charge: { c: [{ b: 0x4205, t: 'u16', k: 0.0078125 }, { f: 0xF470, t: 'u16', at: 3, k: 0.03125 }, { f: 0xF487, t: 'u16', at: 1, k: 0.03125 }, { p: 0x70, t: 'u16', at: 3, k: 0.03125 }].concat(both(0x0B, { t: 'u8', k: 1 })), min: 10, max: 500 },
    chargeTarget: { c: [{ b: 0x4AB0, t: 'u16', k: 0.00390625 }, { f: 0xF470, t: 'u16', at: 1, k: 0.03125 }, { p: 0x70, t: 'u16', at: 1, k: 0.03125 }], min: 20, max: 500 },
    rail: { c: [{ b: 0x58EF, t: 'u16', k: 0.005 }, { b: 0x5658, t: 'u16', k: 0.02 }].concat(both(0x23, { t: 'u16', k: 0.1 }), [{ f: 0xF459, t: 'u16', k: 0.1, o: -1 }]), min: 0, max: 600 },
    // (5837: engines up to 250 bar; 56C1: its newer form, for the 350 bar ones)
    railTarget: { c: [{ b: 0x5837, t: 'u16', k: 0.005 }, { b: 0x56C1, t: 'u16', k: 0.02 }], min: 0, max: 600 },
    low: { c: [{ b: 0x58F3, t: 'u16', k: 0.001 }].concat(both(0x0A, { t: 'u8', k: 0.03 }), both(0x22, { t: 'u16', k: 0.00079 })), min: 0.3, max: 15 },
    timing: { c: [{ b: 0x59FA, t: 's8', k: 0.75 }].concat(both(0x0E, { t: 'u8', k: 0.5, o: -64 })), min: -64, max: 64 },
    retard: { c: [{ b: 0x554C, t: 's8', k: 0.375 }], min: -40, max: 40 },
    knock: { c: [{ b: 0x4A36, t: 'u8', k: 1 }], min: 0, max: 1 },
    lambda: { c: [{ b: 0x5889, t: 'u16', k: 1 / 4096, bad: 65535 }].concat(both(0x34, { t: 'u16', k: 2 / 65536, bad: 65535 }), both(0x24, { t: 'u16', k: 2 / 65536, bad: 65535 })), min: 0.4, max: 16 },
    lambdaTarget: { c: [{ b: 0x5816, t: 'u16', k: 1 / 4096, bad: 65535 }].concat(both(0x44, { t: 'u16', k: 2 / 65536, bad: 65535 })), min: 0.4, max: 16 },
    trimShort: { c: both(0x06, trim), min: -100, max: 99 },
    trimLong: { c: both(0x07, trim), min: -100, max: 99, slow: true },
    load: { c: [{ b: 0x5813, t: 'u8', k: 0.75 }].concat(both(0x43, { t: 'u16', k: 100 / 255 }), both(0x04, pct)), min: 0, max: 400 },
    throttle: { c: [{ b: 0x4600, t: 's16', k: 0.0078125 }].concat(both(0x11, pct)), min: -5, max: 105 },
    // for the logs (log.js)
    rpm: { c: [{ b: 0x4807, t: 's16', k: 0.5 }].concat(both(0x0C, { t: 'u16', k: 0.25 })), min: 0, max: 10000 },
    pedal: { c: [{ b: 0x5814, t: 's16', k: 0.01220703 }].concat(both(0x49, pct)), min: -5, max: 105 },
    torque: { c: [{ b: 0x5891, t: 's16', k: 0.5 }], min: -1000, max: 2000 },
    airflow: { c: [{ b: 0x5511, t: 's16', k: 0.1 }].concat(both(0x10, { t: 'u16', k: 0.036 })), min: 0, max: 4000 },
    wgPos: { c: [{ b: 0x5927, t: 'u8', k: 0.390625 }], min: 0, max: 100 },
    wgDuty: { c: [{ b: 0x4AAB, t: 'u16', k: 0.001525878906 }], min: 0, max: 100 },
    volt: { c: [{ b: 0x5853, t: 'u16', k: 0.001 }].concat(both(0x42, { t: 'u16', k: 0.001 })), min: 6, max: 18, slow: true },
};
/** each cylinder's ignition timing (the engine unit's own bank) */
cyl([0x4A49, 0x4A4A, 0x4A4C, 0x4A4D, 0x4A4E, 0x4A4F], { t: 's16', k: 0.1 }).forEach((q, i) => { READ['ign' + (i + 1)] = { c: [q], min: -64, max: 64 }; });

/** the engine unit types BMW's own identifiers above are for */
const known = (sgbd) => /^DME8FF_/.test(sgbd || '');
/** 0x12's type by its SGBD index (22 F1 50): apps/live_data/builtin/sgbd_index.json */
const TYPES = {};
['0F2422', '0F2424', '0F2426', '0F2427', '0F2428', '0F2429', '0F242A', '0F242C', '0F242E', '0F2460', '0F25A0', '0F25A2', '0F26B4', '0F26B8', '0F26BC', '0F26E0', '0F26E4', '0F26E8', '0F2930'].forEach((x) => { TYPES[x] = 'DME8FF_R'; });
['0F1D20', '0F1D22', '0F1D24', '0F1D26'].forEach((x) => { TYPES[x] = 'DME_BX8'; });
TYPES['0F28E0'] = 'DME9FF_R'; TYPES['0F2E00'] = 'DME98_R';

Object.assign(READ, require('./livemore'));

const LEN = { u8: 1, s8: 1, u16: 2, s16: 2, u32: 4 };
/** A candidate's value from the bytes after its identifier, or null. */
function value(q, r, data) {
    const at = q.at || 0, n = LEN[q.t];
    if (data.length < at + n) return null;
    let raw = 0;
    for (let i = 0; i < n; i++) raw = raw * 256 + data[at + i];
    if (raw === q.bad) return null;
    if (q.t === 's8' && raw > 127) raw -= 256;
    if (q.t === 's16' && raw > 32767) raw -= 65536;
    const v = raw * q.k + (q.o || 0);
    return v >= r.min && v <= r.max ? v : null;
}

module.exports = { READ, TYPES, LEN, known, value };
