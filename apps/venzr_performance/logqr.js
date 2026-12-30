'use strict';
/**
 * logqr.js - a saved log as one QR code: it opens PAGE on the phone, which puts the table back together and saves it as
 * a file for datazap.me (docs/log, its decode.js reads this). The log is in the code itself, after the address's #,
 * which a browser never sends anywhere.
 *
 *   pack(csv, at)     { digits, version, what, rows, secs } or null (nothing in it).  what: which part of the log this is
 *   code(p)           the QR code of that (qrdigits.js)
 *
 * Always one code. A log that doesn't fit: only its full throttle pulls; then the longest one; then fewer lines.
 * The table goes column by column, each value as a step (Column), through a range coder as LZMA's; [1, check (3), data]
 * is then written as digits, 13 bits to 4.
 */
const { encode, digitsFit } = require('./qrdigits');

const PAGE = 'https://venzr.github.io/idrive7-apps-venzr/log/#';
// the sizes used, the smallest that fits: up to 125 modules, 4 pixels each on the car's screen (23: some readers get it wrong)
const VERSIONS = [12, 14, 16, 18, 20, 21, 22, 24, 25, 26, 27];
const HEAD = 4, room = (v) => Math.floor(Math.floor(digitsFit(PAGE, v) / 4) * 13 / 8) - HEAD, ROOM = room(27);
const MOST_ROWS = 600;              // (more than ever fits: not even tried)
const FULL = 85, BEFORE = 1.5, AFTER = 1, SHORTEST = 1.5, JOIN = 1.5;       // a pull: pedal %, seconds
// the column titles by number, as in docs/log/decode.js: only ever added to, at the end
const TITLES = ['RPM (rpm)', 'Speed (mph)', 'Speed (km/h)', 'Gear (-)', 'Accel Ped. Pos. (%)', 'Throttle Position (%)', 'Boost (PSI)', 'Boost (bar)', 'Boost target (PSI)', 'Boost target (bar)', 'WGDC (%)', 'Wastegate position (%)', 'Timing Cyl. 1 (*)', 'Timing Cyl. 2 (*)', 'Timing Cyl. 3 (*)', 'Timing Cyl. 4 (*)', 'Timing Cyl. 5 (*)', 'Timing Cyl. 6 (*)', 'Timing (*)', 'Knock retard (*)', 'Knock detected (-)', 'Lambda bank 1 (AFR)', 'Lambda target (AFR)', 'Rail pressure (PSI)', 'Rail pressure (bar)', 'Rail pressure req. (PSI)', 'Rail pressure req. (bar)', 'Fuel low pressure sensor (PSI)', 'Fuel low pressure sensor (bar)', 'IAT (*F)', 'IAT (*C)', 'Charge air temp. (*F)', 'Charge air temp. (*C)', 'Ethanol content (%)', 'Load act. (%)', 'MAF (g/s)', 'Torque act. clutch (lb-ft)', 'Torque act. clutch (Nm)', 'STFT 1 (%)', 'LTFT 1 (%)', 'Oil temp. (*F)', 'Oil temp. (*C)', 'Coolant (*F)', 'Coolant (*C)', 'Exhaust gas temp. (*F)', 'Exhaust gas temp. (*C)', 'Battery voltage (V)', 'Charge air before throttle (*F)', 'Charge air before throttle (*C)'];

// ---- how one column is written, the same on both sides: every value as its step from what was expected (mode 0: the line
// before; 1: going on as it did; 2: moving with the column before it), in yes / no questions whose odds are learned on the way
function Odds() { this.p = 2048; this.n = 0; }
function learn(m, bit) {
    m.p += Math.trunc((bit ? 0 - m.p : 4096 - m.p) * 2 / (2 * m.n + 3));
    if (m.n < 14) m.n++;
    m.p = Math.max(40, Math.min(4056, m.p));
}
function Column(mode, before) {
    this.mode = mode; this.before = before; this.odds = {}; this.last = 0; this.last2 = 0; this.seen = 0; this.size = 0; this.gap = 0;
}
Column.prototype.ask = function (name) { return this.odds[name] || (this.odds[name] = new Odds()); };
Column.prototype.guess = function (r) {
    if (this.mode === 1 && this.seen > 1) return 2 * this.last - this.last2;
    const b = this.before;
    if (this.mode === 2 && this.seen && r && b[r] !== null && b[r - 1] !== null) return this.last + b[r] - b[r - 1];
    return this.last;
};
Column.prototype.took = function (v) { this.last2 = this.seen ? this.last : v; this.last = v; this.seen++; };
/** value v at line r (null: none). bit(odds or null, the bit) writes it; reading, bit() gives it and v is not looked at. */
Column.prototype.code = function (bit, v, r) {
    const g = this.gap;
    this.gap = bit(this.ask('gap' + g), v === null ? 1 : 0);
    if (this.gap) return null;
    const step = v === undefined ? 0 : v - this.guess(r), size = Math.abs(step), c = this.seen ? Math.min(3, this.size) : 'first';
    if (!bit(this.ask('move' + c), size ? 1 : 0)) { this.size = 0; const same = this.guess(r); this.took(same); return same; }
    const minus = bit(this.ask('minus'), step < 0 ? 1 : 0);
    let k = 0;
    while (bit(this.ask('long' + (c === 'first' ? c : c > 2 ? 'b' : 'a') + Math.min(k, 12)), size >= Math.pow(2, k + 1) ? 1 : 0)) k++;
    let m = 1;
    for (let i = k - 1; i >= 0; i--) m = m * 2 + bit(i === k - 1 ? this.ask('top' + k) : null, Math.floor(size / Math.pow(2, i)) % 2);
    this.size = k + 1;
    const out = this.guess(r) + (minus ? -m : m);
    this.took(out);
    return out;
};

/** The range coder, writing. */
function Writer() {
    let low = 0, range = 0xFFFFFFFF, cache = 0, size = 1;
    const out = [];
    const shift = () => {
        if (low < 0xFF000000 || low >= 0x100000000) {
            const carry = low >= 0x100000000 ? 1 : 0;
            do { out.push((cache + carry) & 255); cache = 255; } while (--size);
            cache = Math.floor(low / 0x1000000) & 255;
        }
        size++;
        low = (low % 0x1000000) * 256;
    };
    this.bit = (m, b) => {
        const bound = (range >>> 12) * (m ? m.p : 2048);
        if (b) { low += bound; range -= bound; } else range = bound;
        if (m) learn(m, b);
        while (range < 0x1000000) { range = (range * 256) >>> 0; shift(); }
        return b;
    };
    this.number = (v, n) => { for (let i = n - 1; i >= 0; i--) this.bit(null, Math.floor(v / Math.pow(2, i)) % 2); };
    this.end = () => { for (let i = 0; i < 5; i++) shift(); let n = out.length; while (n > 1 && !out[n - 1]) n--; return out.slice(1, n); };
}
/** how many bits a column takes in a mode */
function cost(mode, values, before) {
    const c = new Column(mode, before);
    let bits = 0;
    values.forEach((v, r) => c.code((m, b) => { const p = (m ? m.p : 2048) / 4096; bits -= Math.log2(b ? 1 - p : p); if (m) learn(m, b); return b; }, v, r));
    return bits;
}

function crc24(bytes) {
    let c = -1;
    for (let i = 0; i < bytes.length; i++) { c ^= bytes[i]; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xEDB88320 : c >>> 1; }
    return (c ^ -1) & 0xFFFFFF;
}
function digitsOf(bytes) {
    let hold = 0, n = 0, out = '';
    const put = (v) => { out += ('000' + v).slice(-4); };
    for (const b of bytes) {
        hold = (hold << 8) | b; n += 8;
        if (n >= 13) { n -= 13; put(hold >>> n); hold &= (1 << n) - 1; }
    }
    if (n) put(hold << (13 - n));
    return out;
}

/** rows (of texts) as bytes */
function table(head, rows, at) {
    const w = new Writer(), used = head.map((h, c) => c).filter((c) => c > 0 && rows.some((r) => r[c]));
    const places = (c) => rows.reduce((d, r) => Math.max(d, r[c] && r[c].indexOf('.') >= 0 ? r[c].length - r[c].indexOf('.') - 1 : 0), 0);
    const whole = (c, d) => rows.map((r) => (r[c] ? Math.round(Number(r[c]) * Math.pow(10, d)) : null));
    const p = new Date(at);
    w.number(Date.UTC(p.getFullYear(), p.getMonth(), p.getDate(), p.getHours(), p.getMinutes(), p.getSeconds()) / 1000, 32);
    w.number(rows.length, 12); w.number(used.length, 6);
    let before = null;
    const put = (values, modes) => {
        const mode = modes.map((m) => [cost(m, values, before), m]).sort((a, b) => a[0] - b[0])[0][1], c = new Column(mode, before);
        w.number(mode, 2);
        values.forEach((v, r) => c.code(w.bit, v, r));
        before = values;
    };
    put(whole(0, 3), [0, 1]);
    used.forEach((c, i) => {
        const t = TITLES.indexOf(head[c]) + 1, d = places(c);
        w.number(t, 8); w.number(d, 3);
        if (!t) { const s = head[c].slice(0, 63); w.number(s.length, 6); for (let k = 0; k < s.length; k++) w.number(s.charCodeAt(k) & 127, 7); }
        put(whole(c, d), i ? [0, 1, 2] : [0, 1]);
    });
    return w.end();
}

/** the stretches at full throttle: [first row, last row], with a little before and after */
function pulls(head, rows) {
    const c = ['Accel Ped. Pos. (%)', 'Throttle Position (%)'].map((h) => head.indexOf(h)).find((i) => i > 0);
    if (!c) return [];
    const t = (i) => Number(rows[i][0]), found = [];
    rows.forEach((r, i) => {
        if (!(Number(r[c]) >= FULL)) return;
        const last = found[found.length - 1];
        if (last && t(i) - t(last[1]) <= JOIN) last[1] = i; else found.push([i, i]);
    });
    return found.filter(([a, b]) => t(b) - t(a) >= SHORTEST).map(([a, b]) => {
        const from = t(a) - BEFORE, to = t(b) + AFTER;
        while (a > 0 && t(a - 1) >= from) a--;
        while (b < rows.length - 1 && t(b + 1) <= to) b++;
        return [a, b];
    });
}

function pack(csv, at) {
    const lines = String(csv).split('\n').filter(Boolean).map((l) => l.split(',')), head = lines[0] || [], width = head.length;
    const rows = lines.slice(1).filter((r) => r.length === width && r[0] !== '');       // (a last line cut off when the unit went off)
    if (!rows.length) return null;
    const cut = (list) => list.reduce((a, [x, y], i) => a.concat(rows.slice(i ? Math.max(x, list[i - 1][1] + 1) : x, y + 1)), []);
    const all = pulls(head, rows), long = all.slice().sort((a, b) => (rows[b[1]][0] - rows[b[0]][0]) - (rows[a[1]][0] - rows[a[0]][0]))[0];
    const tries = [[rows, 'The whole log']];
    if (all.length > 1) tries.push([cut(all), 'Your ' + all.length + ' full throttle pulls']);
    if (long) tries.push([rows.slice(long[0], long[1] + 1), all.length > 1 ? 'Your longest full throttle pull' : 'Your full throttle pull']);
    const attempt = ([list, what]) => (list.length > MOST_ROWS ? null : { list, what, data: table(head, list, at) }), fits = (x) => !!x && x.data.length <= ROOM;
    let got = null;
    for (let i = 0; i < tries.length && !fits(got); i++) got = attempt(tries[i]);
    const [most, name] = tries[tries.length - 1];
    for (let n = 2; !fits(got); n++) got = attempt([most.filter((r, i) => i % n === 0), name + ', 1 line in ' + n]);
    const id = crc24(got.data), last = got.list[got.list.length - 1];
    return { digits: digitsOf([1, id >>> 16, (id >>> 8) & 255, id & 255].concat(got.data)), version: VERSIONS.find((v) => got.data.length <= room(v)),
        what: got.what, rows: got.list.length, secs: Number(last[0]) - Number(got.list[0][0]), bytes: got.data.length };
}
const code = (p) => encode(PAGE, p.digits, p.version);

module.exports = { pack, code, pulls, digitsOf, crc24, PAGE, TITLES, ROOM };
