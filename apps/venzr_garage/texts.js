'use strict';
/**
 * texts.js - a fault code in words, from Fault Scanner's text database (dtc_db.pack, made by kit/tools/dtc_texts.py and
 * dtc_tables.py; the order of its sources is described in apps/dtc_scanner/main.js).
 *   T.setIds({ '12': '0F26E8' })    the units' type numbers (UDS 22 F1 50): they pick the right text
 *   T.fault(addr, code) -> { text, sure }     text null: not in the database; sure false: may be another unit type's
 *   T.unit(addr) -> the control unit's name;   T.known() -> the database is there
 */
const path = require('path');
const { hex } = require('./kit/diag');
const { ECU } = require('./kit/ecus');
const OWN = require('./known_texts');
const DB = require('./kit/pack').open(path.join(__dirname, 'dtc_db'));
const SGBD = DB.json('sgbd_index.json'), UNITS = DB.json('unit_names.json');
let ids = {};

const text = (key) => OWN[key] || DB.get('dtc_texts.json', key);
const variant = (a) => { const v = ids[hex(a)] ? SGBD[hex(a) + ' ' + ids[hex(a)]] : null; return v && /^[A-Za-z0-9_]+$/.test(v) ? v : null; };
const clean = (s) => String(s).replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/Ä/g, 'Ae').replace(/Ö/g, 'Oe').replace(/Ü/g, 'Ue').replace(/ß/g, 'ss').replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2010-\u2015]/g, '-').replace(/\u2192/g, '->').replace(/\u00a0/g, ' ').replace(/[\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g, '').replace(/[\x00-\x1f\x7f]/g, '').trim();
const norm = (c) => String(c).trim().toUpperCase().replace(/^0X/, '').padStart(6, '0');
// (BMW's own shorthand in front of a text, as "DME: ...", says what the unit's name already does)
const cache = new Map();

function find(addr, code) {
    const at = hex(addr), v = variant(addr), own = text(at + ':' + code);
    if (own) return { text: clean(own), sure: true };
    const exact = (v && DB.get('tables/variant/' + v.toLowerCase() + '.json', code)) || DB.get('tables/addr/' + at + '.json', code) || (v && DB.get('texts/' + v + '.json', code));
    if (exact) return { text: clean(exact), sure: true };
    const c = DB.get('code_texts.json', code);
    if (c && typeof c === 'object' && c[at]) return { text: clean(c[at]), sure: true };
    const any = text('*:' + code) || (typeof c === 'string' && c) || DB.get('tables/codes.json', code);
    return any ? { text: clean(any), sure: !!v } : { text: null, sure: false };
}
function fault(addr, raw) {
    const code = norm(raw), key = addr + ':' + code + ':' + (ids[hex(addr)] || '');
    if (!cache.has(key)) { if (cache.size > 500) cache.clear(); cache.set(key, find(addr, code)); }
    return cache.get(key);
}
// plain names for the units people know; the database's or the table's for the rest
const PLAIN = { 0x12: 'Engine', 0x13: 'Engine, bank 2', 0x18: 'Transmission', 0x29: 'Brakes, stability', 0x01: 'Airbags', 0x10: 'Gateway', 0x40: 'Body', 0x60: 'Instrument cluster', 0x63: 'Head unit', 0x78: 'Climate control', 0x30: 'Steering', 0x61: 'Telephone, SOS', 0x07: 'High-voltage battery', 0x14: 'Charger' };
function unit(addr) {
    if (PLAIN[addr]) return PLAIN[addr];
    const v = variant(addr);
    return v && UNITS[v] ? clean(UNITS[v]) : ECU[addr] || 'Unit 0x' + hex(addr);
}
module.exports = { setIds: (o) => { ids = o || {}; cache.clear(); }, fault, unit, norm, variant, known: () => Object.keys(SGBD).length > 0 };
