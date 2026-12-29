'use strict';
/**
 * live.js - Live: the engine's own values, large, opened with the Live panel on the menu.
 *
 *   Gauges      engine speed along the top; intake air, boost, timing, fuel pressures, mixture, knock retard ...
 *   Cylinders   misfires of each cylinder this drive (the engine unit's own count); timing of each cylinder, knock
 *   Temps       oil, coolant, intake and charge air, gearbox, radiator, exhaust ...
 *   Fuel        both fuel pressures, mixture and its target, fuel trims, load, battery
 *
 * A tile whose value this car doesn't give is left out and the next one takes its place. Lowest and highest are kept
 * until Reset or the app ends. What is read and how: livevalues.js, livereader.js. Nothing is written to the car, and
 * nothing is asked while another page or app is on screen.
 */
const G = require('./look');
const Car = require('./kit/car');
const { withAlpha } = require('./kit/canvas');
const { ReadOnlyDiag } = require('./kit/readonly-diag');
const TwinDme = require('./kit/twin_dme');
const { LiveReader } = require('./livereader');

const isNum = G.isNum, GO = G.GO, MPH = 1.609344, PSI = 14.5038, SPARK = 60;
const F = (c) => c * 1.8 + 32;

/* The tiles. from: the values it is made of (the first ones must be there), of(v): what it shows, u: unit (us), [lo, hi]: its
   bar, warn / crit: coloured from there on; note(v): a second value beside it; sign: its bar starts at 0 in the middle.
   Kept in °C, bar, %, °; show: to the units set. */
const TEMP = { u: (us) => (us ? '°F' : '°C'), show: (v, us) => (us ? F(v) : v), d: 0 };
const PRESS = { u: (us) => (us ? 'psi' : 'bar'), show: (v, us) => (us ? v * PSI : v), d: (us) => (us ? 0 : 1) };
const temp = (name, key, range, warn, crit) => Object.assign({ name, from: [key], range, warn, crit }, TEMP);
const LAM = { u: () => '', show: (v) => Math.min(v, 2), d: 2, range: [0.7, 1.3] };
const TILES = {
    iat: temp('Intake air (IAT)', 'iat', [0, 80], 55, 70),
    chargeAir: temp('Charge air', 'chargeAir', [0, 80], 60, 75),
    oil: temp('Oil', 'oil', [40, 140], 125, 140),
    coolant: temp('Coolant', 'coolant', [40, 125], 112, 120),
    gearbox: temp('Gearbox', 'gearbox', [20, 130], 115, 125),
    outside: temp('Outside', 'outside', [-20, 45]),
    radiator: temp('Radiator outlet', 'radiator', [20, 110]),
    exhaust: temp('Exhaust', 'exhaust', [0, 950]),
    ecu: temp('Engine computer', 'ecu', [0, 110]),
    boost: Object.assign({ name: 'Boost', from: ['charge', 'ambient'], of: (v) => (v.charge - v.ambient) / 100, range: [-1, 2], sign: true,
        target: (v) => (isNum(v.chargeTarget) ? (v.chargeTarget - v.ambient) / 100 : null), also: ['chargeTarget'] }, PRESS, { d: 1 }),
    rail: Object.assign({ name: 'Fuel pressure, high', from: ['rail'], range: [0, 350], also: ['railTarget'], target: (v) => v.railTarget }, PRESS, { d: 0 }),
    low: Object.assign({ name: 'Fuel pressure, low', from: ['low'], range: [0, 8] }, PRESS),
    timing: { name: 'Ignition timing', from: ['timing'], range: [-10, 45], u: () => '°', d: 1, sign: true },
    retard: { name: 'Knock retard', from: ['retard'], range: [-10, 10], u: () => '°', d: 1, sign: true },
    lambda: Object.assign({ name: 'Lambda', from: ['lambda'], also: ['lambdaTarget'], target: (v) => (isNum(v.lambdaTarget) ? Math.min(v.lambdaTarget, 2) : null), note: (v) => (v.lambda > 1.9 ? 'fuel cut' : 'AFR ' + (v.lambda * 14.7).toFixed(1)) }, LAM),
    trimShort: { name: 'Fuel trim, short', from: ['trimShort'], range: [-25, 25], u: () => '%', d: 1, sign: true },
    trimLong: { name: 'Fuel trim, long', from: ['trimLong'], range: [-25, 25], u: () => '%', d: 1, sign: true },
    load: { name: 'Air charge', from: ['load'], range: [0, 200], u: () => '%', d: 0 },
    throttle: { name: 'Throttle', from: ['throttle'], range: [0, 100], u: () => '%', d: 0 },
    volt: { name: 'Battery', from: ['volt'], range: [10, 16], u: () => 'V', d: 1 },
};
const PAGES = [
    { name: 'Gauges', tiles: ['iat', 'boost', 'timing', 'rail', 'lambda', 'low', 'retard', 'load', 'throttle', 'chargeAir', 'volt'] },
    { name: 'Cylinders', tiles: [] },
    { name: 'Temps', tiles: ['oil', 'coolant', 'iat', 'chargeAir', 'gearbox', 'outside', 'radiator', 'exhaust', 'ecu'] },
    { name: 'Fuel', tiles: ['rail', 'low', 'lambda', 'trimShort', 'trimLong', 'load', 'throttle', 'volt'] },
];
const CYL = 1, MAX = 8, IGN = [1, 2, 3, 4, 5, 6].map((n) => 'ign' + n);
// as M Vitals judges them: a healthy engine counts a few each drive
const MIS_WARN = 100, MIS_CRIT = 500, CYL_WARN = 50;

module.exports = {
    async start(ctx) {
        const { ui, settings, log } = ctx;
        const car = new Car(ctx, ['rpm', 'speed', 'temps']);
        const us = () => settings.get('speedUnit') === 'mph';
        const link = new ReadOnlyDiag(ctx.signals, log);
        link.init().catch((e) => log.warn('live: diagnostic link: ' + e));
        const reader = new LiveReader(link, { twin: new TwinDme(link, { dataDir: ctx.dataDir, log }), log });

        let page = 0, shown = false, running = false;
        const t0 = Date.now();
        const demo = () => { const m = settings.get('demo'); return m === 'on' || (m !== 'off' && Date.now() - t0 > 6000 && !link.available); };

        /** The car's own signals; none (never the sample drive) until they come, unless the whole page is a sample. */
        const carNow = () => { const d = car.data(); return d.demo && !demo() ? {} : d; };

        /* ---------- reading: only while a page of this is on screen ---------- */
        const wanted = () => {
            const keys = page === CYL ? ['timing', 'retard', 'knock'].concat(IGN) : PAGES[page].tiles.reduce((a, id) => a.concat(TILES[id].from, TILES[id].also || []), []);
            // (oil and coolant come from the car by themselves, the engine unit is asked only without them)
            const d = carNow();
            return keys.filter((k, i) => keys.indexOf(k) === i && !(k === 'oil' && isNum(d.oil)) && !(k === 'coolant' && isNum(d.coolant)));
        };
        async function read() {
            if (running) return;
            running = true;
            try {
                while (shown) {
                    if (demo() || !link.available || link.parked) { reader.want([], false); await new Promise((r) => setTimeout(r, 500)); continue; }
                    reader.want(wanted(), page === CYL);
                    await reader.round();
                    take();
                    await new Promise((r) => setTimeout(r, 60));
                }
            } catch (e) { log.warn('live: ' + (e && e.stack || e)); } finally { running = false; reader.want([], false); }
            // (shown again while the last round ended, or a round that failed: on in a moment)
            if (shown) setTimeout(read, 1000);
        }
        const show = (on) => { if (on === shown) return; shown = on; if (on) read(); else reader.want([], false); };
        ui.onVisible((name, on) => { if (name === 'MAIN') show(!!on && ui.isVisible('MAIN')); });

        /* ---------- values, lowest and highest ---------- */
        const wave = (s, a, b, p) => a + (b - a) * (0.5 + 0.5 * Math.sin((Date.now() - t0) / 1000 / s + (p || 0)));
        /** Sample values: a car driven briskly. */
        function sample(k) {
            const g = 0.5 + 0.5 * Math.sin((Date.now() - t0) / 2600), n = /^ign(\d)$/.exec(k);
            if (n) return Math.round((9 + 15 * (1 - g) + (n[1] === '3' ? -1.5 : 0) + 0.4 * Math.sin(Date.now() / 700 + +n[1])) * 10) / 10;
            return { iat: wave(19, 31, 44), chargeAir: wave(17, 36, 52), coolant: 92, oil: 98, outside: 17.5, gearbox: 84, radiator: 61, exhaust: wave(9, 480, 760), ecu: 52, ambient: 100.6, charge: 70 + 155 * g, chargeTarget: 74 + 156 * g,
                rail: 90 + 210 * g, railTarget: 95 + 210 * g, low: 5.2 + 0.2 * g, timing: 10 + 15 * (1 - g), retard: g > 0.93 ? -1.5 : 0, knock: 0, lambda: 1 - 0.19 * g, lambdaTarget: 1 - 0.2 * g, trimShort: wave(3, -3, 4), trimLong: 1.6,
                load: 25 + 135 * g, throttle: 12 + 86 * g, volt: 14.2 }[k];
        }
        const raw = (k) => {
            const d = carNow();
            if (k === 'oil' && isNum(d.oil)) return d.oil;
            if (k === 'coolant' && isNum(d.coolant)) return d.coolant;
            if (demo()) return sample(k);
            return reader.get(k);
        };
        /** { v, target, note } of a tile, v null without a value */
        function valueOf(id) {
            const q = TILES[id], v = {};
            q.from.concat(q.also || []).forEach((k) => { v[k] = raw(k); });
            if (!q.from.every((k) => isNum(v[k]))) return { v: null };
            return { v: q.of ? q.of(v) : v[q.from[0]], target: q.target ? q.target(v) : null, note: q.note ? q.note(v) : null };
        }
        const gone = (id) => !demo() && TILES[id].from.some((k) => raw(k) === null && reader.state(k) === 'none');
        let ends = {}, trace = [], traceAt = 0;
        const reset = () => { ends = {}; trace = []; return render(); };
        function take() {
            PAGES[page].tiles.forEach((id) => {
                const x = valueOf(id).v;
                if (!isNum(x)) return;
                const e = ends[id] || (ends[id] = { lo: x, hi: x });
                if (x < e.lo) e.lo = x;
                if (x > e.hi) e.hi = x;
            });
            const now = Date.now();
            if (page === CYL && now - traceAt >= 200) {
                traceAt = now;
                const v = raw('timing');
                if (isNum(v)) trace.push([now, v]);
                while (trace.length && now - trace[0][0] > SPARK * 1000) trace.shift();
            }
        }

        /* ---------- drawing ---------- */
        const text = (q, v) => { const d = typeof q.d === 'function' ? q.d(us()) : q.d, s = (q.show ? q.show(v, us()) : v).toFixed(d); return /^-0(\.0+)?$/.test(s) ? s.slice(1) : s; };
        const colour = (q, v, t) => (q.crit !== undefined && v >= q.crit ? t.crit : q.warn !== undefined && v >= q.warn ? t.warn : t.text);

        function tile(cv, t, x, y, w, h, id) {
            const q = TILES[id], r = valueOf(id), has = isNum(r.v), c = has ? colour(q, r.v, t) : t.dim, tint = G.tone(t, 'gforce'), hot = has && c !== t.text;
            G.card(cv, x, y, w, h, undefined, hot ? c : undefined);
            const right = has && isNum(r.target) ? 'target ' + text(q, r.target) : has && r.note ? r.note : '';
            const rw = right ? cv.textWidth(right, 20) + 14 : 0;
            G.put(cv, q.name, x + 20, y + 36, 24, w - 40 - (q.note ? 0 : rw), t.dim);
            if (!has) {
                cv.text('--', x + 20, y + h - 58, 52, withAlpha(t.dim, 0.6), { font: 'num' });
                cv.text(gone(id) ? 'not from this car' : 'reading ...', x + w - 20, y + h - 58, 20, t.dim, { align: 'right' });
                return;
            }
            const base = y + h - (h > 165 ? 58 : 52), end = G.big(cv, t, x + 20, base, text(q, G.hold('live-' + id, r.v, 150)), q.u(us()), h > 165 ? 78 : 58, c);
            // the AFR beside lambda, a target beside the name
            if (right) G.put(cv, q.note ? r.note : right, x + w - 20, q.note ? base : y + 35, q.note ? 24 : 20, q.note ? x + w - 34 - end : rw, q.note ? t.text : t.dim, { align: 'right', font: q.note ? 'bold' : 'label' });
            // the bar: from the left, or from 0 where it can be either way; the highest as a mark
            const bx = x + 20, bw = w - 40, by = y + h - 40, [lo, hi] = q.range, at = (v) => bx + G.clamp((v - lo) / (hi - lo), 0, 1) * bw, z = q.sign ? at(0) : bx, p = at(r.v);
            G.slant(cv, bx, by, bw, 10, withAlpha('#ffffff', 0.13), 3);
            const fw = Math.max(6, Math.abs(p - z));
            G.slant(cv, Math.min(z, p), by, Math.min(fw, bx + bw - Math.min(z, p)), 10, hot ? c : tint, 3);
            const e = ends[id];
            if (isNum(r.target)) cv.fillRect(at(r.target) - 1, by - 4, 3, 18, t.sel || t.accent);
            if (e) {
                cv.text('Low ' + text(q, e.lo), bx, y + h - 11, 18, t.dim);
                cv.text('High ' + text(q, e.hi), bx + bw, y + h - 11, 18, t.dim, { align: 'right' });
            }
        }

        /** Engine speed along the top, with the speed. */
        function revs(cv, t, x, y, w, h) {
            const d = carNow(), top = 8000, red = 6500, has = isNum(d.rpm), n = 40, a = t.sel || t.accent;
            G.card(cv, x, y, w, h);
            const bx = x + 250, bw = w - 250 - 220, seg = bw / n, on = has ? G.clamp(d.rpm / top, 0, 1) * n : 0;
            G.big(cv, t, x + 20, y + h - 17, has ? String(Math.round(G.hold('live-rpm', d.rpm, 120) / 10) * 10) : '--', 'rpm', 46, has ? t.text : t.dim);
            for (let i = 0; i < n; i++) {
                const hot = (i + 0.5) / n * top >= red, lit = i < on;
                G.slant(cv, bx + i * seg, y + 16, seg - 4, h - 32, lit ? (hot ? a : i / n > 0.6 ? t.text : G.tone(t, 'gforce')) : hot ? withAlpha(a, 0.22) : withAlpha('#ffffff', 0.1), 6);
            }
            const s = isNum(d.speed) ? String(Math.round(G.hold('live-speed', us() ? d.speed / MPH : d.speed, 150))) : '--', u = us() ? 'mph' : 'km/h';
            const uw = cv.textWidth(u, 22) + 10;
            cv.text(s, x + w - 20 - uw, y + h - 17, 46, isNum(d.speed) ? t.text : t.dim, { font: 'num', align: 'right' });
            cv.text(u, x + w - 20, y + h - 17, 22, t.dim, { align: 'right' });
        }

        const says = () => (demo() ? 'Sample data' : !link.available ? 'Waiting for the car\'s diagnostic link' : link.parked ? 'The car is off' : link.silent(0x12) ? 'The engine computer is not answering. Is the ignition on?' : null);
        function foot(cv, t, y, note, plain) {
            G.card(cv, 24, y, 1552, 52);
            const s = says();
            cv.circle(48, y + 26, 7, demo() ? t.warn : s ? t.dim : GO);
            G.put(cv, (s || 'Live from the engine computer') + (note ? '.  ' + note : ''), 68, y + 34, 22, 1230, t.dim);
            if (!plain) G.button(cv, t, G.X1 - 8 - 220, y + 5, 220, 42, page === CYL ? 'Clear chart' : 'Reset low, high', reset, { key: 'live-reset' });
        }

        function grid(cv, t) {
            const B = G.bottom(cv), fy = B - 52, top = page === 0 ? 48 + 64 + 12 : 48, all = PAGES[page].tiles, there = all.filter((id) => !gone(id)), list = there.slice(0, MAX);
            if (page === 0) revs(cv, t, 24, 48, 1552, 64);
            if (!list.length) G.empty(cv, t, 24, top, 1552, fy - 12 - top, 'This engine computer gave no values', ['They are asked for again every half minute.']);
            const tw = (1552 - 3 * 12) / 4, th = Math.min(200, (fy - 12 - top - 12) / 2);
            list.forEach((id, i) => tile(cv, t, 24 + (i % 4) * (tw + 12), top + Math.floor(i / 4) * (th + 12), tw, th, id));
            const none = all.filter(gone).map((id) => TILES[id].name.toLowerCase());
            foot(cv, t, fy, none.length ? 'Not from this car: ' + none.join(', ') : '');
        }

        function misfires(cv, t, x, y, w, h) {
            const m = demo() ? { counts: [0, 2, 1, 0, 3, 0] } : reader.misfires, has = !!m, none = !demo() && !has && reader.misState === 'none';
            const total = has ? m.counts.reduce((a, c) => a + (c || 0), 0) : 0, c = total >= MIS_CRIT ? t.crit : total >= MIS_WARN || (has && m.counts.some((v) => v >= CYL_WARN)) ? t.warn : GO;
            G.card(cv, x, y, w, h, undefined, has ? c : undefined);
            G.heading(cv, t, 'Misfires', x + 24, y + 42);
            cv.text('this drive', x + w - 24, y + 41, 22, t.dim, { align: 'right' });
            if (!has) {
                cv.text(none ? 'This engine computer doesn\'t give them' : 'Asking the engine computer ...', x + w / 2, y + h / 2 + 10, 28, t.dim, { align: 'center' });
                return;
            }
            const end = G.big(cv, t, x + 24, y + 122, String(total), 'total', 76, c);
            G.put(cv, total === 0 ? 'No misfires' : c === GO ? 'A few are normal' : c === t.warn ? 'More than usual' : 'Far too many: have it checked', end + 30, y + 118, 30, x + w - 24 - end - 30, c, { font: 'bold' });
            const n = m.counts.length, gap = 10, cw = (w - 48 - gap * (n - 1)) / n, y0 = y + 146, ch = h - 146 - 18, top = Math.max.apply(null, [10].concat(m.counts.map((v) => v || 0)));
            m.counts.forEach((v, i) => {
                const cx = x + 24 + i * (cw + gap), hit = isNum(v) && v >= CYL_WARN, bh = isNum(v) ? (ch - 74) * v / top : 0;
                cv.roundRect(cx, y0, cw, ch, 8, withAlpha('#ffffff', 0.07));
                if (v) cv.roundRect(cx, y0 + ch - Math.max(6, bh + 34), cw, Math.max(6, bh + 34), 8, withAlpha(hit ? t.warn : G.tone(t, 'gforce'), 0.35));
                cv.text(isNum(v) ? String(v) : '-', cx + cw / 2, y0 + 44, G.fit(cv, String(v), 40, cw - 12, { font: 'num' }), hit ? t.warn : v ? t.text : t.dim, { font: 'num', align: 'center' });
                cv.text((cw > 90 ? 'Cyl ' : '') + (i + 1), cx + cw / 2, y0 + ch - 12, 22, t.dim, { align: 'center' });
            });
        }

        function cylinders(cv, t) {
            const B = G.bottom(cv), fy = B - 52, h = fy - 12 - 48, lw = 760, x = 24 + lw + 12, w = G.X1 - x;
            misfires(cv, t, 24, 48, lw, h);
            const count = reader.misfires && !demo() ? Math.min(6, reader.misfires.counts.length) : 6, vals = IGN.slice(0, count).map(raw), each = vals.some(isNum);
            // timing: each cylinder's where the engine unit gives it, else the engine's over the last minute
            const kn = isNum(raw('retard')) || isNum(raw('knock')), hh = kn ? h - 116 - 12 : h, now = raw('timing');
            G.card(cv, x, 48, w, hh);
            G.heading(cv, t, 'Ignition timing', x + 24, 48 + 42);
            if (isNum(now)) { const s = G.hold('live-t', now, 150).toFixed(1) + '°'; cv.text(s, x + w - 24, 48 + 46, 40, t.text, { font: 'num', align: 'right' }); }
            if (each) {
                const n = vals.length, gap = 10, cw = (w - 48 - gap * (n - 1)) / n, y0 = 48 + 66, ch = hh - 66 - 18, got = vals.filter(isNum), lo = Math.min(-5, Math.min.apply(null, got)), hi = Math.max(35, Math.max.apply(null, got));
                vals.forEach((v, i) => {
                    const cx = x + 24 + i * (cw + gap), full = ch - 34;
                    cv.roundRect(cx, y0, cw, full, 8, withAlpha('#ffffff', 0.07));
                    if (isNum(v)) { const bh = Math.max(6, full * (v - lo) / (hi - lo)); cv.roundRect(cx, y0 + full - bh, cw, bh, 8, withAlpha(G.tone(t, 'gforce'), 0.45)); }
                    cv.text(isNum(v) ? G.hold('live-ign' + i, v, 150).toFixed(1) : '--', cx + cw / 2, y0 + 36, 28, isNum(v) ? t.text : t.dim, { font: 'num', align: 'center' });
                    cv.text((cw > 90 ? 'Cyl ' : '') + (i + 1), cx + cw / 2, y0 + ch - 4, 22, t.dim, { align: 'center' });
                });
            } else {
                const T = Date.now();
                G.chart(cv, t, x + 10, 48 + 60, w - 20, hh - 70, { xMin: -SPARK, xMax: 0, xStep: 20, xUnit: 's', yMin: -10, yMax: 45, yStep: 10, series: [{ pts: trace.map((p) => [(p[0] - T) / 1000, p[1]]), color: G.tone(t, 'gforce'), fill: 0.18 }],
                    empty: reader.state('timing') === 'none' ? 'Not from this car' : 'Reading ...' });
            }
            if (!kn) { foot(cv, t, fy, demo() ? '' : 'Knock retard and each cylinder\'s timing: only from the newer engine computers', each); return; }
            const y = 48 + hh + 12, k = raw('retard'), knock = raw('knock') === 1, half = (w - 12) / 2;
            [['Knock retard', isNum(k) ? text(TILES.retard, G.hold('live-k', k, 150)) : '--', '°', t.text], ['Knock right now', raw('knock') === null ? '--' : knock ? 'Yes' : 'No', '', raw('knock') === null ? t.dim : knock ? t.crit : GO]].forEach((q, i) => {
                const bx = x + i * (half + 12);
                G.card(cv, bx, y, half, 116, undefined, knock && i ? t.crit : undefined);
                cv.text(q[0], bx + 20, y + 36, 24, t.dim);
                G.big(cv, t, bx + 20, y + 94, q[1], q[2], 50, q[3]);
            });
            foot(cv, t, fy, '', each);
        }

        async function render() {
            const t = ctx.theme(), cv = G.backdrop(ctx.canvas(1600, 520).clear(t.bg), t);
            if (demo()) take();
            if (page === CYL) cylinders(cv, t); else grid(cv, t);
            G.frame(cv, t, PAGES.map((p) => p.name), page, [demo() && { text: 'DEMO' }]);
            await ui.image('MAIN_GFX', cv);
        }

        const go = (n) => { page = (n + PAGES.length) % PAGES.length; trace = []; return render(); };
        ctx.onTab((i) => i !== page && go(i));
        ui.onClick('BTN_PAGE', () => go(page + 1));
        ui.onClick('BTN_PREV', () => go(page - 1));
        ui.onClick('BTN_ACTION', reset);
        // (on the page itself where the app runs the screen)
        ctx.hideButton('BTN_ACTION');
        ctx.loop('MAIN', 10, render);
        render().catch((e) => log.warn('live, first render: ' + e));
    },
};
