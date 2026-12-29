// From apps/brake_test/main.js: exports the app for main.js here instead of running it.
'use strict';
/**
 * Brake Test - stopping distance the way magazines measure it.
 *
 *   Get above the test speed, then brake hard. Timing starts the instant the
 *   speed crosses 100 (or 200) km/h while decelerating harder than the trigger,
 *   distance is integrated from the speed signal until the car stops.
 *   One stop from 200 also gives the 100-0 result.
 *
 * Every stop is saved (data/brake_runs.json). The fade chart compares the
 * last stops: distance growing stop after stop = hot brakes.
 *
 * Slope: once the car stands still after a stop (SETTLE_MS, the car rocking on
 * its springs first), the acceleration sensor's reading over STAND_MS is the
 * road's slope (it reads gravity's share along the road; standing, nothing
 * else). With "Stops corrected to a flat road" distances and times are shown
 * as on a flat road (flatStop), with best stops of their own: uphill, gravity
 * helped the brakes, so the flat stop is longer; downhill, shorter. The slope
 * is read at the end of the stop, not during it: braking pitches the body
 * forward, which the sensor would read as a downhill.
 */
const fs = require('fs');
const path = require('path');
const mgu = require('./kit/mgu');
const { withAlpha } = require('./kit/canvas');
const G = require('./look');
const { qrLogSheet } = require('./kit/qrlog');
const Car = require('./kit/car');

const SPEED_MS = 100;   // speed readout: 10 times a second
const SETTLE_MS = 700, STAND_MS = 1000, G0 = 9.80665;

/** A stop of m metres in s seconds from v km/h on a road of pct % (+ uphill) as on a flat road: gravity's share along
 * the road (g * sin(slope)) taken out of the average deceleration. null without a slope or past belief. */
function flatStop(r, v, pct) {
    if (!r || typeof pct !== 'number' || !isFinite(pct) || !(v > 0)) return null;
    const v0 = v / 3.6, ga = G0 * Math.sin(Math.atan(pct / 100));
    const kd = 1 - 2 * ga * r.m / (v0 * v0), ks = 1 - ga * r.s / v0;
    return kd > 0.5 && kd < 2 && ks > 0.5 && ks < 2 ? { m: r.m / kd, s: r.s / ks } : null;
}

const W = 1600, H = 520;
const MPH = 1.609344, FT = 3.28084;
const GO = '#2fd27a';
const TESTS = {
    kmh: [{ key: '200-0', label: '200-0 km/h', v: 200 }, { key: '100-0', label: '100-0 km/h', v: 100 }],
    mph: [{ key: '100-0mph', label: '100-0 mph', v: 100 * MPH }, { key: '60-0mph', label: '60-0 mph', v: 60 * MPH }],
};

module.exports = {
    async start(ctx) {
        const { ui, settings, log } = ctx;
        const car = new Car(ctx, ['speed', 'accel']);

        const FILE = path.join(ctx.dataDir, 'brake_runs.json');
        const saved = { best: {}, bestFlat: {}, runs: [] };
        const readSaved = () => {
            try { Object.assign(saved, JSON.parse(fs.readFileSync(FILE, 'utf8'))); } catch (e) { /* first start */ }
            if (!saved.bestFlat || typeof saved.bestFlat !== 'object') saved.bestFlat = {};
        };
        readSaved();
        if (ctx.onHistory) ctx.onHistory({ load: readSaved });         // the old Brake Test's stops were added to the file
        const demoStore = { best: {}, bestFlat: {}, runs: [] };
        let store = saved;
        const save = () => { if (store === saved) try { fs.writeFileSync(FILE, JSON.stringify(saved)); } catch (e) { log.warn('save: ' + e); } };

        const tests = () => TESTS[settings.get('speedUnit')];
        // stops as on a flat road (setting): a run's own (r.flat) once its slope is read; best stops of their own
        const flatOn = () => settings.get('flat') === true;
        const bests = () => (flatOn() ? store.bestFlat : store.best);
        /** a run's result for test k as shown: { m, s, noSlope } */
        const shown = (r, k) => {
            const x = r.result[k];
            if (!x || !flatOn()) return x;
            return r.flat && r.flat[k] ? r.flat[k] : Object.assign({ noSlope: true }, x);
        };
        const isNewBest = (r, k) => !!(flatOn() ? r.newBestFlat && r.newBestFlat[k] : r.newBest && r.newBest[k]);
        // the slope read after a stop: { r, from, sum, n }
        let settle = null;
        function slopeRead(pct) {
            const r = settle.r;
            settle = null;
            r.slope = Math.round(Math.max(-30, Math.min(30, pct)) * 10) / 10;
            r.flat = {}; r.newBestFlat = {};
            tests().forEach((x) => {
                const f = flatStop(r.result[x.key], x.v, r.slope);
                if (!f) return;
                r.flat[x.key] = f;
                const b = store.bestFlat[x.key];
                if (!b || f.m < b.m) { store.bestFlat[x.key] = { m: f.m, s: f.s, at: r.at, slope: r.slope }; r.newBestFlat[x.key] = true; }
            });
            save();
            log.info('stop slope ' + r.slope + ' % ' + JSON.stringify(r.flat));
        }
        const mainTest = () => tests()[1];

        /* ---------- measurement ---------- */
        let state = 'arm', prev = null, run = null, last = null, msg = null, msgUntil = 0;
        // the speed lost since the last speed sample (or since the braking began; till then the held speed was
        // still true), by the measured deceleration: [t, km/h]. Speed comes at ~10 Hz, accel at ~50 Hz: this
        // places the 100 km/h crossing between speed samples, also while the brake pressure still builds.
        let curve = [];
        const KMH_PER_G = 9.80665 * 3.6;      // km/h per second at 1 g
        /** When the speed had dropped by need: on the curve scaled to the drop measured by t (lost); without
         * a deceleration on it, straight from its start. */
        function crossAt(need, lost, t) {
            const t1 = curve.length ? curve[0][0] : prev.t, end = curve.length ? curve[curve.length - 1][1] : 0;
            if (!(end > 0)) return t1 + need / lost * (t - t1);
            const k = lost / end;
            for (let i = 1; i < curve.length; i++) {
                const [ta, a] = curve[i - 1], [tb, b] = curve[i];
                if (k * b >= need) return ta + (need - k * a) / (k * (b - a)) * (tb - ta);
            }
            return t;
        }
        // run: { t0, dist, cross: {key: {t, d}}, trace: [[d, v, g]], peakG, released }

        function finish(t) {
            const res = {};
            tests().forEach((x) => {
                const c = run.cross[x.key];
                if (c) res[x.key] = { m: run.dist - c.d, s: (t - c.t) / 1000 };
            });
            const r = { at: Date.now(), unit: settings.get('speedUnit'), result: res, peakG: run.peakG, trace: run.trace.filter((_, i) => i % 2 === 0), vStart: run.vStart };
            const newBest = {};
            Object.keys(res).forEach((k) => {
                const b = store.best[k];
                if (!b || res[k].m < b.m) { store.best[k] = { m: res[k].m, s: res[k].s, at: r.at }; newBest[k] = true; }
            });
            r.newBest = newBest;
            store.runs.unshift(r); store.runs = store.runs.slice(0, 40);
            save();
            last = r; run = null; state = 'done';
            settle = { r, from: t + SETTLE_MS, sum: 0, n: 0 };
            log.info('stop ' + JSON.stringify(res));
        }

        car.onSample((d, t) => {
            const v = d.speed, g = d.gLong;
            if (!G.isNum(v)) return;
            store = d.demo ? demoStore : saved;
            const top = tests()[0], low = mainTest();
            if (settle) {
                if (v >= 0.5 || state !== 'done') settle = null;          // moving again: no slope for that stop
                else if (t >= settle.from && G.isNum(g)) {
                    settle.sum += g; settle.n++;
                    if (t - settle.from >= STAND_MS && settle.n >= 5) slopeRead(settle.sum / settle.n * 100);
                }
            }
            // accel samples come in between with the last speed held (speed is sent on change): prev is the
            // last speed sample, distance and crossings go from speed sample to speed sample only
            const fresh = !prev || v !== prev.v, braking = G.isNum(g) && -g >= 0.1;
            const c = curve[curve.length - 1];
            if (c && t > c[0]) curve.push([t, c[1] + (braking ? -g * KMH_PER_G * (t - c[0]) / 1000 : 0)]);
            if (state === 'braking') {
                const dt = (t - prev.t) / 1000;
                if (dt <= 0) return;
                if (G.isNum(g)) run.peakG = Math.max(run.peakG, -g);
                if (fresh) {
                    run.dist += (prev.v + v) / 2 / 3.6 * dt;
                    // later (lower) test speeds crossed during the same stop
                    tests().forEach((x) => {
                        if (!run.cross[x.key] && prev.v >= x.v && v < x.v) {
                            const f = (prev.v - x.v) / (prev.v - v);
                            run.cross[x.key] = { t: prev.t + f * (t - prev.t), d: run.dist - (1 - f) * (prev.v + v) / 2 / 3.6 * dt };
                        }
                    });
                    run.trace.push([run.dist, v, G.isNum(g) ? -g : null]);
                }
                if (G.isNum(g) && -g < 0.1) { run.released = run.released || t; } else run.released = 0;
                if (v < 0.5) finish(t);
                else if (run.released && t - run.released > 1200) { state = 'arm'; run = null; msg = 'Brake released - stop not counted'; msgUntil = Date.now() + 4000; }
            } else {
                if (v > low.v + 3) state = 'ready';
                else if (state === 'ready' && v < low.v - 3) state = 'arm';
                if (state === 'ready' && prev && G.isNum(g) && -g >= settings.get('trigger')) {
                    const hit = [top, low].find((x) => prev.v >= x.v && v < x.v);
                    if (hit) {
                        // on the deceleration since the speed was last known (a steady cruise sends none: prev.t is old)
                        const t0 = crossAt(prev.v - hit.v, prev.v - v, t), d0 = (hit.v + v) / 2 / 3.6 * (t - t0) / 1000;
                        run = { t0, dist: d0, cross: { [hit.key]: { t: t0, d: 0 } }, trace: [[0, hit.v, -g], [d0, v, -g]], peakG: -g, vStart: hit.v };
                        state = 'braking'; last = null;
                    }
                }
                if (state === 'done' && v > 5) state = v > low.v + 3 ? 'ready' : 'arm';
            }
            if (fresh || !braking) curve = [[t, 0]];
            if (fresh) prev = { t, v };
        }, () => { state = 'arm'; run = null; prev = null; });

        /* ---------- format ---------- */
        const ftU = () => settings.get('distUnit') === 'ft';
        const D = (m) => (G.isNum(m) ? (ftU() ? m * FT : m) : null);
        const dU = () => (ftU() ? 'ft' : 'm');
        const mph = () => settings.get('speedUnit') === 'mph';
        const V = (k) => (mph() ? k / MPH : k);
        /* ---------- drawing (look.js) ---------- */
        let page = 0;
        const stopsList = G.list(), vU = () => (mph() ? 'mph' : 'km/h');

        function drawLive(cv, t, now) {
            const d = car.data(), low = mainTest(), B = G.bottom(cv), c = G.tone(t, 'brake'), lw = 452, mid = Math.round((B - 506) / 2);
            const showKey = last ? (last.result[low.key] ? low.key : Object.keys(last.result)[0]) : low.key, lab = tests().find((x) => x.key === showKey) || low;
            const r = last && shown(last, showKey), v = V(G.hold('speed', d.speed, SPEED_MS));

            /* left: the speed until a stop, then its distance; what to do */
            G.card(cv, 24, 48, lw, B - 48, undefined, c);
            G.button(cv, t, 24 + lw - 20 - 112, 62, 112, 48, 'Clear', act, { key: 'cancel', busy: !run && !last });
            if (run || r) {
                cv.text(run ? 'Stopping from ' + Math.round(V(run.vStart)) : lab.label, 48, 94, 25, t.dim);
                G.big(cv, t, 44, 224 + mid / 2, G.fmt(D(run ? run.dist : r.m), run ? 0 : 1), dU(), 130, run ? t.text : c);
            } else {
                cv.text('Speed', 48, 94, 25, t.dim);
                G.big(cv, t, 44, 224 + mid / 2, G.fmt(v, 0), vU(), 150, G.isNum(v) ? t.text : t.dim);
            }
            cv.fillRect(48, 254 + mid / 2, lw - 48, 1, withAlpha('#ffffff', 0.12));
            const pair = (x, label, value, unit) => { cv.text(label, x, 292 + mid, 23, t.dim); G.big(cv, t, x, 344 + mid, value, unit, 50, t.text); };
            if (r) { pair(48, 'Time', r.s.toFixed(2), 's'); pair(250, 'Hardest', last.peakG.toFixed(2), 'g'); } else { if (run) pair(48, 'Speed', G.fmt(v, 0), vU()); pair(run ? 250 : 48, 'Braking', G.isNum(d.gLong) ? Math.max(0, -d.gLong).toFixed(2) : '--', 'g'); }
            const b = bests()[showKey];
            const line = !r ? null : isNewBest(last, showKey) ? ['New best', G.GO] : !b ? null : D(r.m - b.m) < 0.05 ? ['Same as your best', G.GO] : [D(r.m - b.m).toFixed(1) + ' ' + dU() + ' longer than your best', t.dim];
            if (line) cv.text(line[0], 48, 384 + mid, 24, line[1], { font: 'bold' });
            const m = msg && now < msgUntil;
            const [text, col] = m ? ['Released early, not counted', t.warn] : state === 'arm' ? ['Get above ' + Math.ceil(V(low.v + 3)) + ' ' + vU(), t.dim]
                : state === 'ready' ? ['Brake hard', G.GO] : state === 'braking' ? ['Keep braking', t.crit] : ['Stopped', t.text];
            G.status(cv, t, 44, B - 20 - 76, lw - 40, 76, text, col, state === 'ready' && !m);

            /* right: the best stops and how the brakes hold up */
            const x = 24 + lw + G.GAP, w = G.X1 - x, tw = (w - 2 * G.GAP) / 3, th = 150;
            tests().slice().reverse().forEach((q, i) => {
                const best = bests()[q.key], one = last && shown(last, q.key);
                G.tile(cv, t, x + i * (tw + G.GAP), 48, tw, th, { label: 'Best ' + q.label, value: best ? D(best.m).toFixed(1) : null, unit: dU(), sub: one ? 'Now ' + D(one.m).toFixed(1) : best ? null : 'Not yet' });
            });
            const fx = x + 2 * (tw + G.GAP), runs = store.runs.filter((q) => q.unit === settings.get('speedUnit') && q.result[low.key]).slice(0, 8).reverse(), ms = runs.map((q) => q.result[low.key].m), n = ms.length;
            const least = n > 1 ? Math.min.apply(null, ms.slice(0, n - 1)) : 0, fade = n >= 3 ? (ms[n - 1] - least) / least : 0, col2 = (f) => (f > 0.08 ? t.crit : f > 0.04 ? t.warn : G.GO);
            G.card(cv, fx, 48, tw, th);
            cv.text('Brake fade', fx + 22, 86, 25, t.dim);
            G.put(cv, n < 3 ? (3 - n) + ' more to check' : (fade > 0.08 ? 'Fading' : fade > 0.04 ? 'Warming up' : 'Holding up') + (fade > 0.04 ? ' +' + Math.round(fade * 100) + ' %' : ''), fx + tw - 22, 86, 23, tw - 170, n < 3 ? t.dim : col2(fade), { align: 'right', font: 'bold' });
            if (n) {
                const lo = Math.min.apply(null, ms), hi = Math.max.apply(null, ms), bw = (tw - 44 - 7 * 8) / 8;
                ms.forEach((q, i) => { const h = 26 + (hi > lo ? (q - lo) / (hi - lo) : 0.4) * 48; cv.roundRect(fx + 22 + i * (bw + 8), 180 - h, bw, h, 6, col2((q - lo) / lo)); });
            }

            /* under them: how hard, over the distance */
            const cy = 48 + th + G.GAP, tr = run ? run.trace : last ? last.trace : [], dMax = nice20(D(tr.length ? tr[tr.length - 1][0] : 0));
            G.card(cv, x, cy, w, B - cy);
            cv.roundRect(x + 26, cy + 26, 26, 6, 3, c); cv.text('How hard you braked', x + 62, cy + 38, 23, t.text);
            cv.roundRect(x + 316, cy + 26, 26, 6, 3, withAlpha(t.text, 0.4)); cv.text('Speed', x + 352, cy + 38, 23, t.text);
            if (last && flatOn()) cv.text(r && r.noSlope ? (settle ? 'Stand still for the slope' : 'No slope: as measured') : 'Corrected to a flat road', G.X1 - 24, cy + 38, 21, t.dim, { align: 'right' });
            G.chart(cv, t, x + 6, cy + 50, w - 20, B - cy - 54, { xMax: dMax, yMax: 1.5, yStep: 0.5, xStep: dMax / 5, xUnit: dU(), yFmt: (g) => g.toFixed(1) + (g > 1.4 ? ' g' : ''), padLeft: 76,
                series: [{ pts: tr.map((p) => [D(p[0]), p[1] / Math.max(1, tr[0][1]) * 1.5]), color: withAlpha(t.text, 0.4), width: 3 }, { pts: tr.map((p) => [D(p[0]), p[2]]), color: c, fill: 0.18, width: 4 }],
                empty: 'Get above ' + Math.ceil(V(low.v + 3)) + ' ' + vU() + ' on a clear, closed road, then brake hard to a stop' });
        }
        const nice20 = (x) => { const s = ftU() ? 100 : 25; return Math.max(ftU() ? 200 : 50, Math.ceil((x + 1) / s) * s); };

        function drawHistory(cv, t) {
            const B = G.bottom(cv), foot = B - 72, runs = store.runs;        // (those measured in the other unit too)
            if (!runs.length) { G.empty(cv, t, 24, 48, 1552, B - 48, 'No stops yet', ['Every full stop you test is saved here by itself.']); return; }
            stopsList.draw(cv, t, 24, 48, 1552, foot - 48 - 4, runs.length, 92, (i, y) => {
                const r = runs[i];
                G.card(cv, 24, y, 1552, 82);
                cv.text(G.when(r.at, mph()), 48, y + 36, 25, t.text, { font: 'bold' });
                cv.text('From ' + Math.round(V(r.vStart)) + ' ' + vU(), 48, y + 65, 21, t.dim);
                TESTS[r.unit === 'mph' ? 'mph' : 'kmh'].slice().reverse().forEach((q, j) => {
                    const v = shown(r, q.key), x = 400 + j * 400;
                    if (!v) return;
                    // * : shown as measured (its slope isn't known)
                    G.big(cv, t, x, y + 44, D(v.m).toFixed(1), dU() + ' in ' + v.s.toFixed(2) + ' s' + (v.noSlope ? ' *' : ''), 40, isNewBest(r, q.key) ? G.GO : t.text);
                    cv.text(q.label + (isNewBest(r, q.key) ? ', was a new best' : ''), x, y + 70, 20, t.dim);
                });
                cv.text(r.peakG.toFixed(2) + ' g', 1552, y + 36, 25, G.tone(t, 'brake'), { align: 'right', font: 'bold' });
                cv.text('hardest', 1552, y + 65, 20, t.dim, { align: 'right' });
            });
            G.card(cv, 24, foot, 1552, 72);
            cv.text(runs.length + (runs.length === 1 ? ' stop' : ' stops') + (flatOn() ? ', corrected to a flat road' : ''), 48, foot + 45, 24, t.dim);
            G.button(cv, t, G.X1 - 12 - 240, foot + 12, 240, 48, clearArmed ? 'Sure? Erase all' : 'Erase all stops', act, { key: 'clear', color: clearArmed ? t.crit : null, primary: !!clearArmed });
        }
        ctx.onScroll((dy) => page === 1 && stopsList.scroll(dy));

        function header(cv, t) {
            G.frame(cv, t, ['Braking', 'History'], page, [car.data().demo && { text: 'DEMO' }]);
        }

        async function render() {
            const t = ctx.theme(), cv = G.backdrop(ctx.canvas(W, H).clear(t.bg), t);
            if (page === 0) drawLive(cv, t, Date.now()); else drawHistory(cv, t);
            header(cv, t);
            await ui.image('MAIN_GFX', cv);
        }

        /* ---------- buttons ---------- */
        let clearArmed = null;
        const actionLabel = () => ui.text('BTN_ACTION', page === 0 ? 'Clear' : clearArmed ? 'Yes, erase' : 'Erase stops');
        const flip = () => { page = 1 - page; actionLabel(); return render(); };
        ui.onClick('BTN_PAGE', flip);
        ui.onClick('BTN_PREV', flip);
        ctx.onTab((i) => i !== page && flip());
        // Cancel run (Brake test) / Clear log, pressed twice (History): on the page, or the bar's button
        function act() {
            if (page === 0) { run = null; last = null; state = 'arm'; return render(); }
            if (!clearArmed) { clearArmed = setTimeout(() => { clearArmed = null; actionLabel(); }, 5000); return actionLabel(); }
            clearTimeout(clearArmed); clearArmed = null;
            store.best = {}; store.bestFlat = {}; store.runs = []; save(); actionLabel();
            return render();
        }
        ui.onClick('BTN_ACTION', act);
        ctx.hideButton('BTN_ACTION');
        // every screen refresh (60 fps) with the GPU renderer; 8 fps in software (PNG frames)
        /** Settings > Results as QR: best stops and the latest runs as plain text a phone camera reads (kit/qrlog.js plainPages). */
        function resultsText() {
            const qrDate = (ms) => G.stamp(ms, mph());
            const lab = (k) => ((TESTS.kmh.concat(TESTS.mph)).find((x) => x.key === k) || { label: k }).label;
            const out = ['Best stops' + (store === saved ? '' : ' (demo data)')];
            const keys = Object.keys(store.best);
            if (!keys.length) out.push('none yet');
            keys.forEach((k) => { const b = store.best[k]; out.push(lab(k) + ': ' + D(b.m).toFixed(1) + ' ' + dU() + ', ' + b.s.toFixed(2) + ' s, ' + qrDate(b.at)); });
            (store.runs || []).slice(0, 10).forEach((r, i) => {
                if (!i) out.push('', 'Latest runs');
                const res = Object.keys(r.result || {}).map((k) => lab(k) + ' ' + D(r.result[k].m).toFixed(1) + ' ' + dU()).join(', ');
                out.push(qrDate(r.at) + ': ' + (res || '-') + (G.isNum(r.peakG) ? ', peak ' + Math.abs(r.peakG).toFixed(2) + ' g' : ''));
            });
            return out.join('\n');
        }
        if (ctx.settingsRow) {
            ctx.settingsRow({
                label: 'Results as QR', value: 'For a phone camera, as plain text',
                open: () => qrLogSheet({ title: 'Results as QR', plain: true, text: resultsText, app: 'Brake Test', version: ctx.spec.version,
                    help: ['Point the phone camera at the code:', 'it reads as plain text, no app needed.', 'Several pages: one photo each.'] }),
            });
        }
        ctx.loop('MAIN', 8, render);
        render().then(() => log.info('first frame done')).catch((e) => log.warn('first render: ' + e));
    },
};
