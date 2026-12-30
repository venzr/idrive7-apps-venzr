/* A log from the Performance app's QR code, back as a CSV. The app's side: apps/venzr_performance/logqr.js. */
(function (root) {
  'use strict';
  // the column titles by number, as in logqr.js: only ever added to, at the end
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

  /** The range coder, reading. */
  function Reader(b) {
    let at = 0, code = 0, range = 0xFFFFFFFF;
    const next = () => { if (at > b.length + 8) throw new Error('The log is cut short'); return at < b.length ? b[at++] : (at++, 0); };
    for (let i = 0; i < 4; i++) code = code * 256 + next();
    this.bit = (m) => {
      const bound = (range >>> 12) * (m ? m.p : 2048), bit = code >= bound ? 1 : 0;
      if (bit) { code -= bound; range -= bound; } else range = bound;
      if (m) learn(m, bit);
      while (range < 0x1000000) { range = (range * 256) >>> 0; code = code * 256 + next(); }
      return bit;
    };
    this.number = (n) => { let v = 0; while (n--) v = v * 2 + this.bit(null); return v; };
  }

  /** the number after the # of the address: 4 digits are 13 bits */
  function bytesOf(digits) {
    if (!/^\d+$/.test(digits) || digits.length % 4) return null;
    const out = []; let hold = 0, n = 0;
    for (let i = 0; i < digits.length; i += 4) {
      const v = Number(digits.slice(i, i + 4));
      if (v > 8191) return null;
      hold = (hold << 13) | v; n += 13;
      while (n >= 8) { n -= 8; out.push((hold >>> n) & 255); hold &= (1 << n) - 1; }
    }
    return out;
  }
  function crc24(bytes) {
    let c = -1;
    for (let i = 0; i < bytes.length; i++) { c ^= bytes[i]; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xEDB88320 : c >>> 1; }
    return (c ^ -1) & 0xFFFFFF;
  }
  /** the number after the # -> { name, when, titles, rows, csv }, or null when it is not a log; throws for one it can't read */
  function log(digits) {
    const all = bytesOf(digits);
    if (!all || all.length < 12) return null;
    if (all[0] !== 1) throw new Error('This log is from a newer app. Reload this page');
    // (the digits can end with a byte of nothing, and the app leaves out zeros at the end)
    const id = all[1] << 16 | all[2] << 8 | all[3], b = all.slice(4);
    if (crc24(b) !== id && crc24(b.slice(0, -1)) !== id) return null;
    const r = new Reader(b), at = r.number(32), rows = r.number(12), cols = r.number(6), titles = [];
    let before = null;
    const column = () => { const c = new Column(r.number(2), before), out = []; for (let i = 0; i < rows; i++) out.push(c.code(r.bit, undefined, i)); before = out; return out; };
    const text = (values, d) => values.map((v) => (v === null ? '' : (v / Math.pow(10, d)).toFixed(d)));
    const time = text(column(), 3), table = [];
    for (let i = 0; i < cols; i++) {
      const t = r.number(8), d = r.number(3);
      if (t && !TITLES[t - 1]) throw new Error('This log is from a newer app. Reload this page');
      let s = '';
      if (!t) for (let n = r.number(6); n > 0; n--) s += String.fromCharCode(r.number(7));
      titles.push(t ? TITLES[t - 1] : s);
      table.push(text(column(), d));
    }
    const p = (n) => (n < 10 ? '0' : '') + n, when = new Date(at * 1000);      // (the car's own clock, kept as if it were UTC)
    const day = when.getUTCFullYear() + '-' + p(when.getUTCMonth() + 1) + '-' + p(when.getUTCDate());
    const lines = time.map((t, r) => [t].concat(table.map((c) => c[r])));
    return { name: 'Performance_' + day + '_' + [when.getUTCHours(), when.getUTCMinutes(), when.getUTCSeconds()].map(p).join('-') + '.csv', when, titles, rows: lines,
      csv: ['Time'].concat(titles).join(',') + '\n' + lines.map((l) => l.join(',') + '\n').join('') };
  }
  const api = { TITLES, log };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.LogCode = api;
})(typeof self !== 'undefined' ? self : this);
