'use strict';
/**
 * log.js - Logger: the engine's values as a table for a tuner, to upload at datazap.me.
 *
 *   Record        Start and Stop, the time, and every value as it is written; after Stop the log as a QR code (logqr.js)
 *   Saved logs    show its QR code, copy one to a USB stick, delete it (logbook.js)
 *   What to log   sixteen switches; fewer values are read more often
 *
 * A line is written when the values that matter most (FIRST) have just come in one reply, so that they are from one
 * moment; the others are read in between and stay in the lines until the next time (groups(), livereader.js).
 * It goes on while another page is on screen, and stops by itself once the car is off, the engine unit stops answering
 * for half a minute, or after an hour. Reading only (feed.js). Column names as MHD's logs on datazap.me have them.
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const G = require('./look');
const Feed = require('./feed');
const { READ } = require('./livevalues');
const { withAlpha } = require('./kit/canvas');
const { Logbook } = require('./logbook');
const Codes = require('./logqr');

const isNum = G.isNum, MPH = 1.609344, PSI = 14.5038, REC = '#e7222e';
const CODE_MS = 1000, QUIET_MS = 30000, SETTLE_MS = 5000, PACE_MS = 5, CELLS = 30, REC_FRAME_MS = 250;
const GOOD = 5, POOR = 3;               // lines a second: enough for a pull, too few for one
// read in every line, in one request (8 fit); then what fills the places left, most important first
const FIRST = ['charge', 'chargeTarget', 'throttle', 'timing', 'retard', 'lambda', 'rail', 'low'];
const FILL = ['pedal', 'lambdaTarget', 'railTarget', 'knock', 'wgDuty', 'wgPos', 'load', 'torque', 'airflow', 'trimShort'], ONE = 8;
const TABS = ['Record', 'Saved logs', 'What to log'];

/* one column: name, what it needs from the engine unit (keys), of(us, get, car): the number written; u: unit, d: decimals */
const col = (name, keys, u, d, of) => ({ name, keys, u, d, of });
const plain = (name, k, u, d) => col(name, [k], () => u, d, (us, get) => get(k));
const temp = (name, k) => col(name, [k], (us) => (us ? '*F' : '*C'), 0, (us, get) => { const v = get(k); return isNum(v) && us ? v * 1.8 + 32 : v; });
const press = (name, k) => col(name, [k], (us) => (us ? 'PSI' : 'bar'), (us) => (us ? 0 : 1), (us, get) => { const v = get(k); return isNum(v) && us ? v * PSI : v; });
/** over the air outside, from kPa absolute */
const boost = (name, k) => col(name, [k, 'ambient'], (us) => (us ? 'PSI' : 'bar'), 2, (us, get) => { const v = get(k), a = get('ambient'); return isNum(v) && isNum(a) ? (v - a) / 100 * (us ? PSI : 1) : null; });
const afr = (name, k) => col(name, [k], () => 'AFR', 2, (us, get) => { const v = get(k); return isNum(v) ? Math.min(v, 2) * 14.7 : null; });

const RPM = col('RPM', ['rpm'], () => 'rpm', 0, (us, get, car) => (isNum(car.rpm) ? car.rpm : get('rpm')));      // (the car sends it by itself, many times a second)
/* the switches: title, a note, on at first (what a tuner asks for), columns */
const GROUPS = [
    { id: 'speed', name: 'Speed and gear', on: true, cols: [col('Speed', [], (us) => (us ? 'mph' : 'km/h'), 1, (us, get, car) => (isNum(car.speed) ? car.speed / (us ? MPH : 1) : null)), col('Gear', [], () => '-', 0, (us, get, car) => (isNum(car.gear) ? Math.max(0, car.gear) : null))] },
    { id: 'pedal', name: 'Pedal and throttle', on: true, cols: [plain('Accel Ped. Pos.', 'pedal', '%', 1), plain('Throttle Position', 'throttle', '%', 1)] },
    { id: 'boost', name: 'Boost', note: 'and its target', on: true, cols: [boost('Boost', 'charge'), boost('Boost target', 'chargeTarget')] },
    { id: 'wastegate', name: 'Wastegate', note: 'position, duty', on: true, cols: [plain('WGDC', 'wgDuty', '%', 1), plain('Wastegate position', 'wgPos', '%', 0)] },
    { id: 'timing', name: 'Timing', note: 'each cylinder', on: true, cols: [1, 2, 3, 4, 5, 6].map((n) => plain('Timing Cyl. ' + n, 'ign' + n, '*', 1)).concat(plain('Timing', 'timing', '*', 1)) },
    { id: 'knock', name: 'Knock', note: 'retard, detected', on: true, cols: [plain('Knock retard', 'retard', '*', 2), plain('Knock detected', 'knock', '-', 0)] },
    { id: 'lambda', name: 'Air/fuel (AFR)', note: 'and its target', on: true, cols: [afr('Lambda bank 1', 'lambda'), afr('Lambda target', 'lambdaTarget')] },
    { id: 'rail', name: 'Fuel, high pressure', note: 'and its target', on: true, cols: [press('Rail pressure', 'rail'), press('Rail pressure req.', 'railTarget')] },
    { id: 'low', name: 'Fuel, low pressure', on: true, cols: [press('Fuel low pressure sensor', 'low')] },
    { id: 'iat', name: 'Intake temps', note: 'IAT, charge air', on: true, cols: [temp('IAT', 'iat'), temp('Charge air before throttle', 'chargeAir')] },
    { id: 'ethanol', name: 'Ethanol', on: true, cols: [Object.assign(plain('Ethanol content', 'e', '%', 0), { keys: [] })] },
    { id: 'air', name: 'Air flow and load', on: false, cols: [plain('Load act.', 'load', '%', 0), col('MAF', ['airflow'], () => 'g/s', 1, (us, get) => { const v = get('airflow'); return isNum(v) ? v / 3.6 : null; })] },
    { id: 'torque', name: 'Engine torque', on: false, cols: [col('Torque act. clutch', ['torque'], (us) => (us ? 'lb-ft' : 'Nm'), 0, (us, get) => { const v = get('torque'); return isNum(v) && us ? v * 0.73756 : v; })] },
    { id: 'trims', name: 'Fuel trims', note: 'short, long', on: false, cols: [plain('STFT 1', 'trimShort', '%', 1), plain('LTFT 1', 'trimLong', '%', 1)] },
    { id: 'oil', name: 'Oil and coolant', on: false, cols: [temp('Oil temp.', 'oil'), temp('Coolant', 'coolant')] },
    { id: 'exhaust', name: 'Exhaust and battery', on: false, cols: [temp('Exhaust gas temp.', 'exhaust'), plain('Battery voltage', 'volt', 'V', 1)] },
];

const clock = (ms) => { const s = Math.floor(ms / 1000), m = Math.floor(s / 60); return m + ':' + (s % 60 < 10 ? '0' : '') + s % 60; };

module.exports = {
    async start(ctx) {
        const { ui, settings, log } = ctx;
        const us = () => settings.get('speedUnit') === 'mph';
        const { link, reader, need, speed, raw, carNow, demo, says } = Feed.of(ctx);
        const book = new Logbook({ dir: path.join(ctx.dataDir, 'logs'), log,
            space: (cb) => execFile('df', ['-kP', ctx.dataDir], { timeout: 5000 }, (e, out) => { const m = e ? null : /\s(\d+)\s+\d+%\s/.exec(String(out).split('\n')[1] || ''); cb(m ? Number(m[1]) / 1024 : null); }) });

        /* ---------- what to log ---------- */
        const FILE = path.join(ctx.dataDir, 'log_values.json');
        let on = {};
        const first = () => GROUPS.reduce((o, g) => { o[g.id] = g.on; return o; }, {});
        try { on = Object.assign(first(), JSON.parse(fs.readFileSync(FILE, 'utf8'))); } catch (e) { on = first(); }
        function choose(next) {
            on = next;
            try { fs.writeFileSync(FILE, JSON.stringify(on)); } catch (e) { log.warn('log values: ' + e); }
            return render();
        }
        const none = (k) => !demo() && reader.state(k) === 'none';
        /** The columns chosen; the ones this car doesn't give are left out once that is known. */
        const columns = () => [RPM].concat(GROUPS.reduce((a, g) => (on[g.id] ? a.concat(g.cols) : a), []))
            .filter((c) => !(c !== RPM && c.keys.some(none)) && !(c.name === 'Ethanol content' && ethanol() === null));
        const keysOf = (cols) => cols.reduce((a, c) => a.concat(c.keys), []).filter((k, i, a) => a.indexOf(k) === i);
        /** all that is chosen, so that what a car doesn't give is found out too (engine speed, oil and coolant come from the car) */
        const wanted = () => { const d = carNow(); return keysOf([RPM].concat(GROUPS.reduce((a, g) => (on[g.id] ? a.concat(g.cols) : a), []))).filter((k) => !((k === 'oil' || k === 'coolant' || k === 'rpm') && isNum(d[k]))); };
        /** What is asked together: [the ones in every line, others ...], up to 8 each; the cylinders stay together. */
        function groups() {
            const keys = wanted(), slow = keys.filter((k) => READ[k].slow), cyl = keys.filter((k) => /^ign/.test(k));
            let quick = keys.filter((k) => !READ[k].slow);
            if (quick.length <= ONE) return [quick].concat(slow.length ? [slow] : []);
            const first = FIRST.concat(FILL).filter((k) => quick.indexOf(k) >= 0).slice(0, ONE);
            quick = quick.filter((k) => first.indexOf(k) < 0 && cyl.indexOf(k) < 0);
            const out = [first], rest = quick.concat(slow);
            if (cyl.length) out.push(cyl.concat(rest.splice(0, Math.max(0, ONE - cyl.length))));
            while (rest.length) out.push(rest.splice(0, ONE));
            return out;
        }
        /** About how many lines a second that gives, or null (as livereader.js spreads the groups). */
        function expected() {
            const ms = speed().ms, g = groups(), n = g.filter((x) => x.some((k) => !READ[k].slow)).length;
            return ms === null || demo() ? null : 1000 / (ms * n <= 250 ? ms * n + PACE_MS : ms * (n > 1 ? 1.5 : 1) + PACE_MS);
        }
        const ethanol = () => { const f = ctx.peek('flex'); return f && isNum(f.value) && !f.doubt && !(f.demo && !demo()) ? f.value : null; };      // (doubt: a 0 % that only means the car keeps it to itself)
        const get = (k) => (k === 'e' ? ethanol() : raw(k));
        const valueOf = (c, mi, d) => { const v = c.of(mi, get, d); return isNum(v) ? v : null; };
        const places = (c, mi) => (typeof c.d === 'function' ? c.d(mi) : c.d);

        /* ---------- recording ---------- */
        let page = 0, shown = false, rec = null, starting = 0, heardAt = 0, rate = [];
        const busy = () => !!starting || book.on;
        function begin() {
            starting = 0;
            const mi = us(), cols = columns();
            if (book.start(cols.map((c) => ({ name: c.name, u: c.u(mi), d: places(c, mi) })), demo())) return;
            rec = { cols, mi }; heardAt = Date.now(); rate = [];
        }
        function step() {
            const now = Date.now(), quiet = !demo() && (link.parked || !link.available || reader.quiet());
            // started: once every value has come, or is known not to (a few seconds at most)
            if (starting && !quiet && (now - starting > SETTLE_MS || wanted().every((k) => reader.state(k) !== 'asking'))) begin();
            if (starting && now - starting > SETTLE_MS * 2) { starting = 0; book.message = 'Not started: ' + (says() || 'nothing was read'); sync(); }
            if (!book.on) return;
            if (link.parked && !demo()) { finish('the car is off'); return; }
            if (quiet) { if (now - heardAt > QUIET_MS) finish('the engine computer stopped answering'); return; }
            heardAt = now;
            if (demo()) line();
        }
        /** The values of one moment have just come: a line. */
        function line() {
            if (!book.on) return;
            const now = Date.now(), d = carNow();
            book.row(rec.cols.map((c) => valueOf(c, rec.mi, d)));
            rate.push(now);
            while (rate.length > 2 && now - rate[0] > 5000) rate.shift();
            if (!book.on) finish();
        }
        function finish(why) {
            starting = 0;
            if (book.on) { const s = speed(); log.info('log speed: ' + Math.round(s.ms || 0) + ' ms a request' + (s.direct ? ', direct link: ' + s.direct : '')); book.stop(why || ''); }
            rec = null; sync();
        }
        const perSecond = () => (rate.length > 2 ? (rate.length - 1) / ((rate[rate.length - 1] - rate[0]) / 1000) : null);

        const ask = () => ({ keys: wanted(), groups: groups(), logging: busy(), pace: busy() ? PACE_MS : 150, line, then: step, idle: step });
        function sync() { need('log', busy() || (shown && page !== 1) ? ask : null); }
        function toggle() {
            if (book.on) { const file = book.cur.file; finish(); showCode(file); } else if (starting) finish(); else { qr = null; book.message = ''; if (demo()) begin(); else starting = Date.now(); sync(); }
            ui.text('BTN_ACTION', busy() ? 'Stop log' : 'Start log');
            return render();
        }
        /* ---------- a log as a QR code ---------- */
        let qr = null, drawnAt = 0;           // qr: { log, what, rows, secs, size, runs }
        function showCode(file) {
            const l = book.list().find((x) => x.file === file);
            qr = null;
            if (!l) return;
            try {
                const p = Codes.pack(fs.readFileSync(path.join(ctx.dataDir, 'logs', file), 'utf8'), l.at);
                if (p) {
                    // the dark stretches of the code, row by row: [x, y, length]
                    const q = Codes.code(p), runs = [];
                    for (let y = 0; y < q.size; y++) for (let x = 0; x < q.size; x++) if (q.get(x, y)) { let e = x; while (e < q.size && q.get(e, y)) e++; runs.push([x, y, e - x]); x = e; }
                    qr = Object.assign(p, { log: l, size: q.size, runs });
                }
            } catch (e) { log.warn('log ' + file + ' as a QR code: ' + (e && e.stack || e)); }
            if (qr) log.info('log ' + file + ' as a QR code: ' + qr.what.toLowerCase() + ', ' + qr.rows + ' lines, ' + qr.bytes + ' bytes');
            else book.message = 'No QR code for this log: use a USB stick';
        }

        process.on('exit', () => book.stop('the app closed'));
        ui.onVisible((name, v) => { if (name !== 'MAIN') return; const was = shown; shown = !!v && ui.isVisible('MAIN'); if (shown !== was) sync(); });
        ctx.share(() => ({ saved: book.list().length, on: busy(), ms: book.on && book.cur.t0 !== null ? Date.now() - book.cur.t0 : 0 }));

        /* ---------- pages ---------- */
        function foot(cv, t, y, text, c) {
            G.card(cv, 24, y, 1552, 52);
            cv.circle(48, y + 26, 7, c);
            G.put(cv, text, 68, y + 34, 22, 1480, t.dim);
        }

        /** The code, as large as fits (a module is a whole number of screen pixels), and what to do with it. */
        function drawCode(cv, t, x, y, w, h) {
            const sc = cv.textScale || 1, n = qr.size + 8, dev = Math.max(1, Math.floor(h * sc / n)), side = dev * n / sc, box = Math.max(side, h);
            const ox = Math.round((x + (box - side) / 2) * sc), oy = Math.round((y + (h - side) / 2) * sc), at = (o, k) => (o + k * dev) / sc;
            cv.fillRect(at(ox, 0), at(oy, 0), side, side, '#ffffff');
            qr.runs.forEach(([a, b, l]) => cv.fillRect(at(ox, a + 4), at(oy, b + 4), l * dev / sc, dev / sc, '#000000'));
            const tx = x + box + 40, tw = x + w - tx;
            G.heading(cv, t, 'Scan with your phone', tx, y + 40, 36);
            ['Point your phone\'s camera at the code', 'and open the link.', 'Save the file there, then upload it to Datazap.'].forEach((s, i) => G.put(cv, s, tx, y + 90 + i * 36, 25, tw, t.text));
            G.put(cv, 'In it: ' + qr.what.charAt(0).toLowerCase() + qr.what.slice(1), tx, y + 222, 23, tw, t.dim);
            G.put(cv, qr.rows + ' lines,  ' + qr.secs.toFixed(0) + ' seconds', tx, y + 254, 23, tw, t.dim);
            if (qr.what !== 'The whole log') G.put(cv, 'The whole log is under Saved logs, for a USB stick.', tx, y + 286, 23, tw, t.dim);
            const bh = 64, by = y + h - bh, bw = Math.min(250, (tw - 14) / 2);
            G.button(cv, t, tx, by, bw, bh, 'Done', () => { qr = null; return render(); }, { key: 'code-done' });
            G.button(cv, t, tx + bw + 14, by, bw, bh, 'Saved logs', () => { qr = null; return go(1); }, { key: 'code-saved' });
        }

        function drawRecord(cv, t) {
            const B = G.bottom(cv), lw = 420, h = B - 48, x = 24, live = book.on, d = carNow(), mi = rec ? rec.mi : us(), why = says();
            G.card(cv, x, 48, lw, h, undefined, live ? REC : G.tone(t, 'log'));
            G.heading(cv, t, live ? 'Recording' : starting ? 'Starting' : qr ? 'Log saved' : 'Ready to log', x + 24, 92, 30);
            if (live && Date.now() % 1200 < 700) cv.circle(x + lw - 40, 82, 10, REC);
            const ms = live && book.cur.t0 !== null ? Date.now() - book.cur.t0 : qr ? qr.log.ms || 0 : 0;
            cv.text(clock(ms), x + 24, 200, 104, live || qr ? t.text : withAlpha(t.dim, 0.6), { font: 'num' });
            const r = live ? perSecond() : null, cols = rec ? rec.cols : columns(), likely = !live && !qr && !starting && !why ? expected() : null;
            G.put(cv, live ? book.cur.rows + ' lines' + (r ? ',  ' + pace(r) + ' a second' : '') : qr ? qr.log.rows + ' lines' + (qr.log.ms ? ',  ' + pace((qr.log.rows - 1) / qr.log.ms * 1000) + ' a second' : '')
                : cols.length + ' values' + (likely ? ',  about ' + pace(likely) + ' lines a second' : ' chosen'), x + 24, 244, 26, lw - 48, r || likely ? tint(t, r || likely) : t.dim);
            const slow = (r || likely) && (r || likely) < POOR ? ['Slow for a full pull. Turn off', 'values you don\'t need' + (speed().direct === null ? ', or try' : '.')].concat(speed().direct === null ? ['the direct link in Settings.'] : []) : null;
            const note = slow && !book.message ? slow : live ? ['It goes on while you use', 'the other pages.'] : qr ? [G.when(qr.log.at, us())] : book.message ? null : why && !demo() ? null : ['Start it before your pull,', 'stop it after.'];
            if (note) note.forEach((s, i) => cv.text(s, x + 24, 298 + i * 32, 24, t.dim));
            else lines(cv, book.message || why, lw - 48, 24).slice(0, 4).forEach((s, i) => cv.text(s, x + 24, 298 + i * 32, 24, t.warn));
            G.button(cv, t, x + 24, 48 + h - 100, lw - 48, 76, live ? 'Stop' : starting ? 'Cancel' : qr ? 'New log' : 'Start', toggle, { key: 'log-run', primary: true, color: live ? '#ffffff' : REC });

            // (the direct link's state, while it is switched on)
            const link2 = speed().direct;
            if (link2 !== null && !qr) G.put(cv, link2 === 'on' ? 'Direct link on' : 'Direct link: ' + link2, x + 24, 48 + h - 118, 21, lw - 48, link2 === 'on' ? G.GO : t.dim);
            if (qr) { drawCode(cv, t, x + lw + 24, 48, G.X1 - x - lw - 24, h); return; }
            // every value as it goes into the file
            const gx = x + lw + 12, n = 5, rows = cols.length > 25 ? 6 : 5, gap = 8, cw = (G.X1 - gx - (n - 1) * gap) / n, ch = (h - (rows - 1) * gap) / rows;
            cols.slice(0, CELLS).forEach((c, i) => {
                const cx = gx + (i % n) * (cw + gap), cy = 48 + Math.floor(i / n) * (ch + gap), v = valueOf(c, mi, d), k = places(c, mi);
                G.card(cv, cx, cy, cw, ch);
                G.put(cv, c.name, cx + 14, cy + 28, 20, cw - 28, t.dim);
                const s = v === null ? '--' : G.hold('log-' + c.name, v, 150).toFixed(k).replace(/^-(0(\.0*)?)$/, '$1');
                G.big(cv, t, cx + 14, cy + ch - 14, s, v === null ? '' : c.u(mi).replace('*', '°').replace(/^-$/, ''), 38, v === null ? withAlpha(t.dim, 0.6) : t.text);
            });
        }
        const pace = (r) => (r < 9.5 ? r.toFixed(1) : r.toFixed(0)), tint = (t, r) => (r >= GOOD ? G.GO : r < POOR ? t.warn : t.dim);
        /** s in lines of w px */
        function lines(cv, s, w, size) {
            return String(s).split(' ').reduce((a, word) => {
                const last = a[a.length - 1], next = last ? last + ' ' + word : word;
                if (last && cv.textWidth(next, size) > w) a.push(word); else a[a.length - 1] = next;
                return a;
            }, ['']);
        }

        let copying = false;
        const saved = G.list();
        function drawSaved(cv, t) {
            const B = G.bottom(cv), fy = B - 52, all = book.list();
            foot(cv, t, fy, book.message || 'Scan a log\'s QR code with your phone, or copy it to a USB stick. Then upload the file at datazap.me.', book.message ? (/^Copied/.test(book.message) ? G.GO : t.warn) : t.dim);
            if (!all.length) { G.empty(cv, t, 24, 48, 1552, fy - 60, 'No logs yet', ['Press Start on the Record page before a pull.', 'Your logs are kept here until you delete them.']); return; }
            saved.draw(cv, t, 24, 48, 1552, fy - 60, all.length, 92, (i, y, whole) => {
                const l = all[i], top = (name) => { const c = l.cols.find((q) => q.name === name); return c && isNum(c.max) ? [c.max.toFixed(name === 'Boost' ? 1 : 0), c.u] : null; };
                G.card(cv, 24, y, 1552, 82);
                cv.text(G.when(l.at, us()), 48, y + 36, 25, t.text, { font: 'bold' });
                cv.text(l.ms === null ? 'cut off when the app closed' : clock(l.ms) + ' min,  ' + l.rows + ' lines' + (l.ms > 1000 ? ',  ' + pace((l.rows - 1) / l.ms * 1000) + ' a second' : '') + (l.demo ? ',  sample data' : ''), 48, y + 65, 21, l.demo ? t.warn : t.dim);
                [['RPM', 400], ['Boost', 625], ['Speed', 835]].forEach(([name, x]) => { const v = top(name); if (!v) return; const end = G.big(cv, t, x, y + 56, v[0], v[1].toLowerCase(), 40); cv.text('max', end + 8, y + 56, 20, t.dim); });
                if (!cv.own || !whole) return;
                G.button(cv, t, 1036, y + 14, 160, 54, 'QR code', () => { showCode(l.file); return qr ? go(0) : render(); }, { key: 'qr-' + l.file, busy: busy() });
                G.button(cv, t, 1206, y + 14, 200, 54, copying === l.file ? 'Copying' : 'Copy to USB', () => { copying = l.file; book.toUsb(l.file, () => { copying = false; render(); }); return render(); }, { key: 'usb-' + l.file, busy: !!copying });
                G.button(cv, t, 1416, y + 14, 142, 54, 'Delete', () => { book.remove(l.file); return render(); }, { key: 'del-' + l.file, confirm: true });
            });
        }
        ctx.onScroll((dy) => page === 1 && saved.scroll(dy));

        function drawChoose(cv, t) {
            const B = G.bottom(cv), fy = B - 52, n = 4, gap = 10, w = (1552 - (n - 1) * gap) / n, h = (fy - 12 - 48 - 3 * gap) / 4, off = busy();
            GROUPS.forEach((g, i) => {
                const missing = on[g.id] && g.cols.every((c) => c.keys.length && c.keys.some(none));
                G.toggle(cv, t, 24 + (i % n) * (w + gap), 48 + Math.floor(i / n) * (h + gap), w, h, g.name, missing ? 'not from this car' : g.note || '', !!on[g.id], off ? null : () => choose(Object.assign({}, on, { [g.id]: !on[g.id] })), 'log-' + g.id, off);
            });
            const same = GROUPS.every((g) => !!on[g.id] === g.on);
            foot(cv, t, fy, off ? 'Stop the log to change this.' : 'RPM is always in. Fewer values means more readings a second.', off ? t.warn : t.dim);
            if (!off) G.button(cv, t, G.X1 - 8 - 250, fy + 5, 250, 42, 'For a tuner', () => choose(first()), { key: 'log-first', busy: same });
        }

        async function render() {
            drawnAt = Date.now();
            const t = ctx.theme(), cv = G.backdrop(ctx.canvas(1600, 520).clear(t.bg), t);
            [drawRecord, drawSaved, drawChoose][page](cv, t);
            G.frame(cv, t, TABS, page, [demo() && { text: 'DEMO' }, busy() && page && { text: 'REC', color: 'crit' }]);
            await ui.image('MAIN_GFX', cv);
        }

        const go = (n) => { page = (n + TABS.length) % TABS.length; if (page !== 1 || !/^(Stopped|Copied)/.test(book.message)) book.message = page === 0 ? book.message : ''; sync(); return render(); };
        ctx.onTab((i) => i !== page && go(i));
        ui.onClick('BTN_PAGE', () => go(page + 1));
        ui.onClick('BTN_PREV', () => go(page - 1));
        ui.onClick('BTN_ACTION', toggle);
        ctx.hideButton('BTN_ACTION');
        G.onAsk(() => { if (shown) render(); });
        // (a code stands still: drawn once a second)
        // (while a log is written the page is drawn less often: the time goes to the reading)
        ctx.loop('MAIN', 10, () => (Date.now() - drawnAt < (qr && page === 0 ? CODE_MS : busy() ? REC_FRAME_MS : 0) ? null : render()));
        render().catch((e) => log.warn('log, first render: ' + e));
    },
};
