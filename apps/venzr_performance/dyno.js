// From apps/dyno/main.js: exports the app for main.js here instead of running it.
'use strict';
/**
 * Virtual Dyno - power and torque from a full-throttle pull.
 *
 *   wheel power = (m_eff * a + m * g * slope) * v  +  air drag  +  rolling resistance
 *   crank power = wheel power / (1 - drivetrain loss)
 *   torque      = power / engine angular speed
 *
 * physics.js has the model: the acceleration from the wheel speed (centred, so no lag and no body squat), the spinning
 * parts in m_eff (by the gear's ratio, from rpm / speed), the road's slope from the cruise before the pull, the air's
 * density from the outside temperature and pressure, and the correction to standard air (SAE J1349 or DIN 70020). The
 * pressure is read from the engine unit (OBD PID 0x33, as Drag Timer), never during a pull.
 *
 * A pull is recorded automatically: accelerate hard (> 0.12 g) in one gear
 * (rpm/speed ratio steady) across at least 1500 rpm. 3rd gear on a flat road
 * gives the best numbers. Runs are saved in data/dyno_runs.json; one can be
 * pinned as the baseline and is drawn behind every new run.
 */
const fs = require('fs');
const path = require('path');
const mgu = require('./kit/mgu');
const { withAlpha } = require('./kit/canvas');
const G = require('./look');
const { qrLogSheet } = require('./kit/qrlog');
const Car = require('./kit/car');
const Engine = require('./kit/engine');
const { Diag } = require('./kit/diag');
const { DidReader } = require('./kit/dids');
const Phys = require('./physics');

const W = 1600, H = 520;
const MIN_SPAN = 1500;
const CDA = { coupe: 0.62, wagon: 0.72, suv: 0.95 }, CRR = 0.013;
const CORR = { sae: 'SAE J1349', din: 'DIN 70020' };
const GO = '#2fd27a';

module.exports = {
    async start(ctx) {
        const { ui, settings, log } = ctx;
        // engine profile (diesel / petrol): the graph's rpm axis on Auto
        const engine = new Engine({ settings, dataDir: ctx.dataDir, log });
        const car = new Car(ctx, ['rpm', 'speed', 'accel', 'torque', 'gear'], { [Engine.SIGNAL[0]]: engine.handlers() });
        car.setRedline(engine.redline());
        engine.onChange(() => car.setRedline(engine.redline()));

        /* ---------- storage ---------- */
        const FILE = path.join(ctx.dataDir, 'dyno_runs.json');
        const saved = { runs: [], baseline: null };
        const readSaved = () => { try { Object.assign(saved, JSON.parse(fs.readFileSync(FILE, 'utf8'))); } catch (e) { /* first start */ } };
        readSaved();
        if (ctx.onHistory) ctx.onHistory({ load: readSaved });         // the old Virtual Dyno's pulls were added to the file
        const demoStore = { runs: [], baseline: null };
        const store = () => (car.data().demo ? demoStore : saved);
        const save = () => { try { fs.writeFileSync(FILE, JSON.stringify(saved)); } catch (e) { log.warn('save: ' + e); } };

        /* ---------- units ---------- */
        const PU = { hp: [745.7, 'hp'], ps: [735.5, 'PS'], kw: [1000, 'kW'] };
        const pw = (w) => (G.isNum(w) ? w / PU[settings.get('powerUnit')][0] : null);
        const pU = () => PU[settings.get('powerUnit')][1];
        // torque: [factor from Nm, unit, decimals, plot axis at least, axis rounded to] (1 Nm = 0.73756 lb-ft = 1 / 9.80665 kgm)
        const TU = { nm: [1, 'Nm', 0, 150, 50], lbft: [0.73756, 'lb-ft', 0, 150, 50], kgm: [1 / 9.80665, 'kgm', 1, 15, 5] };
        const tUnit = () => TU[settings.get('torqueUnit')] || TU.nm;
        const tq = (nm) => (G.isNum(nm) ? nm * tUnit()[0] : null);
        const tU = () => tUnit()[1];

        /* ---------- the outside air: temperature (sent on change), pressure from the engine unit ---------- */
        const air = { c: null, kPa: null, pT: 0 };
        const airMode = () => (CORR[settings.get('air')] ? settings.get('air') : 'off');
        const full = () => settings.get('calc') === 'full';
        let shown = false;          // the Dyno screen is on: the only time the engine unit is asked for the pressure
        if (ui.onVisible) ui.onVisible((name, v) => { if (name === 'MAIN') shown = !!v; });
        if (ui.isVisible && ui.isVisible('MAIN')) shown = true;
        ctx.signals.watch('de.bmw.infrastructure.EnvironmentalInformation', '1', {
            // 0.5 deg C per bit from -40, 255 = no value (as Drag Timer, Car Vitals)
            ExteriorTemperature: (v) => { const raw = v && v.temperatureExterior; if (typeof raw === 'number' && raw !== 255) air.c = raw * 0.5 - 40; },
        }, log);
        /** { c, kPa } now: demo air in the demo; a pressure older than an hour doesn't count */
        const airNow = () => (car.data().demo ? { c: 18, kPa: 100.2 } : { c: air.c, kPa: air.pT && Date.now() - air.pT < 3600000 ? air.kPa : null });
        const baroCfg = (ctx.spec.config && ctx.spec.config.baro) || [], baroEcu = (ctx.spec.config && ctx.spec.config.baroEcu) || 18;
        let link = null, rd = null, baroBusy = false, baroFails = 0, baroNext = Date.now() + 15000;
        async function readBaro() {
            // not with the setting off, not in the demo, only while the Dyno screen shows (it changes slowly; control unit
            // reads are kept to visible pages), never during a pull or while the car speeds up (one may start)
            if (airMode() === 'off' || !shown || car.data().demo || baroBusy || Date.now() < baroNext || !baroCfg.length) return;
            if (pull || (G.isNum(car.data().gLong) && car.data().gLong > 0.08)) return;
            baroBusy = true;
            try {
                if (!link) { link = new Diag(ctx.signals, log); link.quiet = true; link.busyLog = false; await link.init(); rd = new DidReader(link, { ecu: baroEcu }); }
                const b = await rd.value('baro', baroCfg);
                if (b !== null) { if (air.kPa === null || Math.abs(b - air.kPa) >= 0.5) log.info('outside air pressure ' + b + ' kPa'); air.kPa = b; air.pT = Date.now(); baroFails = 0; baroNext = Date.now() + 5 * 60000; }
                else { baroFails++; baroNext = Date.now() + (baroFails >= 3 ? 15 : 1) * 60000; }
            } catch (e) { baroFails++; baroNext = Date.now() + 15 * 60000; log.warn('outside air pressure: ' + e); } finally { baroBusy = false; }
        }
        setInterval(() => { readBaro(); }, 5000);

        /** The model's settings now (physics.js opts). */
        function model() {
            const a = airNow(), mode = airMode();
            const cf = mode === 'sae' ? Phys.sae(a.c, a.kPa) : mode === 'din' ? Phys.din(a.c, a.kPa) : null;
            return {
                m: settings.get('weight'), loss: settings.get('loss'), cda: CDA[settings.get('body')] || 0.65, crr: CRR,
                // Calculation: 'full' (1.7's model) or 'classic' (the sensor alone, no spinning parts, as before);
                // the air's density from the outside temperature and pressure with 1.7's model, 1.2 as before 1.7
                rho: full() ? Phys.airDensity(a.c, a.kPa) : 1.2, accel: full() ? 'fused' : 'sensor', calc: full() ? 'full' : 'classic',
                inertia: full() ? Phys.inertia(engine.profile()) : null, cf, air: a, mode,
            };
        }

        /* ---------- pull detection ---------- */
        let pull = null;            // { segs: [{k, pts: []}], start, pre }
        const recent = [];          // the last seconds' samples: the cruise before a pull (its road slope), the live power
        let live = { power: null, state: 'idle' };
        let lastRun = null;

        function finishPull() {
            const p = pull; pull = null;
            if (!p) return;
            const best = p.segs.map((s) => {
                const r = s.pts.map((x) => x.rpm);
                return { s, span: r.length ? Math.max.apply(null, r) - Math.min.apply(null, r) : 0 };
            }).filter((x) => x.span >= MIN_SPAN && x.s.pts.length > 15).sort((a, b) => a.s.k - b.s.k)[0];   // tallest gear: least wheelspin
            if (!best) { live.state = 'short'; live.until = Date.now() + 4000; return; }
            const run = analyse(best.s.pts, p.pre, p.start);
            if (!run) { live.state = 'short'; live.until = Date.now() + 4000; return; }
            const st = store();
            // the last 20, and the pull with the most wheel power however old (the menu's best)
            const wheelP = (r) => (r.peakP || 0) * (1 - (r.loss || 0) / 100);
            st.runs.unshift(run);
            const top = st.runs.reduce((a, r) => (wheelP(r) > wheelP(a) ? r : a));
            st.runs = st.runs.filter((r, i) => i < 20 || r === top);
            if (st === saved) save();
            lastRun = run; live.state = 'done'; live.until = Date.now() + 6000;
            log.info('dyno run ' + Math.round(run.peakP / 745.7) + ' hp @' + run.peakPrpm + ', ' + Math.round(run.peakT) + ' Nm @' + run.peakTrpm);
        }

        /** the gear a pull was made in (#355): what most of its samples say, null when the car sends none */
        function gearOf(pts) {
            const n = {};
            pts.forEach((x) => { if (x.gear) n[x.gear] = (n[x.gear] || 0) + 1; });
            const g = Object.keys(n).sort((a, b) => n[b] - n[a])[0];
            return g && n[g] * 2 > pts.length ? Number(g) : null;
        }

        /** one gear's samples through the model (physics.js): the curve, its peaks, and how it was measured */
        function analyse(pts, pre, start) {
            const o = model(), r = Phys.analyse(pts, pre, o);
            if (!r) return null;
            return Object.assign(r, {
                at: start, gear: gearOf(pts), weight: o.m, loss: o.loss, v0: pts[0].v, v1: pts[pts.length - 1].v,
                // how: 2 = this model (wheel speed or sensor, spinning parts, slope, air); runs before it have none
                method: 2, calc: o.calc, accel: r.accel, inertia: !!o.inertia, corr: o.cf ? o.mode : null, airC: o.air.c, airKPa: o.air.kPa,
            });
        }

        // every arrival is a sample (speed 10 times a second, the sensor and rpm 50): the model fits the speed at each one
        car.onSample((d, t) => {
            if (!G.isNum(d.rpm) || !G.isNum(d.speed) || !G.isNum(d.gLong)) return;
            const s = { t, rpm: d.rpm, v: d.speed, g: d.gLong, ecu: G.isNum(d.torque) ? d.torque : null, gear: d.gear > 0 ? d.gear : null };
            recent.push(s);
            while (recent.length && t - recent[0].t > Phys.PRE_MS + 1000) recent.shift();
            const hard = d.gLong > 0.12 && d.speed > 15 && d.rpm > 1200;
            if (hard) {
                // the cruise before: what came before the acceleration began (the last 3 s before this sample)
                if (!pull) { pull = { segs: [], start: Date.now(), pre: recent.filter((x) => x.t < t - 200 && x.t >= t - Phys.PRE_MS - 200) }; live.state = 'pull'; }
                const k = d.rpm / d.speed;
                let seg = pull.segs[pull.segs.length - 1];
                if (!seg || Math.abs(k - seg.k) / seg.k > 0.04) { seg = { k, pts: [] }; pull.segs.push(seg); }
                seg.k += (k - seg.k) * 0.1;
                seg.pts.push(s);
                pull.lastHard = t;
                // the power now: the speed's slope over the last half second (it trails the curve a little; the curve doesn't)
                const back = recent.filter((x) => t - x.t <= 500);
                const a = Phys.regress(back.map((x) => x.t), back.map((x) => x.v / 3.6), t - 250, 250);
                live.power = Phys.powerAt(s, a, 0, model());
            } else {
                live.power = null;
                if (pull && t - pull.lastHard > 500) finishPull();
            }
        }, () => { pull = null; recent.length = 0; live = { power: null, state: 'idle' }; });

        /* ---------- drawing (look.js) ---------- */
        let page = 0;
        const nice = (x, step) => Math.max(step, Math.ceil(x / step) * step);
        const runsList = G.list(), mph = () => settings.get('speedUnit') === 'mph';
        // power and torque at the wheels (as a chassis dyno shows them) or at the crank (setting)
        const wheels = () => settings.get('powerAt') !== 'crank';
        const share = (r) => (wheels() ? 1 - (r.loss || 0) / 100 : 1);
        const pName = () => (wheels() ? { hp: 'whp', PS: 'wPS', kW: 'wkW' }[pU()] || pU() : pU());
        const tName = () => (wheels() ? { 'lb-ft': 'wtq', Nm: 'wNm', kgm: 'wkgm' }[tU()] || tU() : tU());
        const kg = (x) => (mph() ? Math.round(x * 2.20462 / 10) * 10 + ' lb' : x + ' kg');
        const shownRun = () => { const st = store(); return lastRun && st.runs.indexOf(lastRun) >= 0 ? lastRun : st.runs[0] || null; };
        const torqueColour = (t) => ((t.stripes || []).length === 3 ? G.tone(t, 'launch') : t.accent2 !== t.accent ? t.accent2 : t.text);      // never the power's

        function plot(cv, t, x, y, w, h, cur, base) {
            const rMin = 1000, rMax = engine.value('maxRpm', { diesel: 6000, petrol: 8000 }), c = G.tone(t, 'dyno'), c2 = torqueColour(t);
            const all = [cur, base].filter(Boolean).reduce((a, r) => a.concat(r.curve.map((q) => ({ p: q.p * share(r), t: q.t * share(r), ecu: G.isNum(q.ecu) ? q.ecu * share(r) : null }))), []);
            const pMax = nice(Math.max(150, ...all.map((q) => pw(q.p) * 1.12)), 100);
            const tMax = nice(Math.max(tUnit()[3], ...all.map((q) => Math.max(tq(q.t), tq(q.ecu) || 0) * 1.12)), tUnit()[4] * 2);
            const X = (r) => x + (G.clamp(r, rMin, rMax) - rMin) / (rMax - rMin) * w, YP = (v) => y + h - (v / pMax) * h, YT = (v) => y + h - (v / tMax) * h;
            for (let i = 0; i <= 4; i++) {
                const yy = y + (i / 4) * h;
                cv.fillRect(x, yy, w, 1, withAlpha('#ffffff', i === 4 ? 0.25 : 0.1));
                cv.text(String(Math.round(pMax * (1 - i / 4))), x - 12, yy + 8, 22, c, { align: 'right' });
                cv.text(String(Math.round(tMax * (1 - i / 4))), x + w + 12, yy + 8, 22, c2);
            }
            for (let r = 1000; r <= rMax; r += 1000) cv.text(r / 1000 + (r === rMax ? 'k rpm' : 'k'), X(r), y + h + 31, 22, t.dim, { align: r === rMax ? 'right' : 'center' });
            const line = (run, key, Y, conv, col, width) => {
                const pts = run.curve.filter((q) => G.isNum(q[key])).map((q) => [X(q.rpm), Y(conv(q[key] * share(run)))]);
                if (pts.length > 1) cv.polyline(pts, width, col);
                return pts;
            };
            if (base && base !== cur) { line(base, 'p', YP, pw, withAlpha(t.dim, 0.8), 3); line(base, 't', YT, tq, withAlpha(t.dim, 0.5), 3); }
            if (!cur) return;
            const pts = line(cur, 'p', YP, pw, c, 5);
            if (pts.length > 1) cv.fillUnder(pts, y + h, withAlpha(c, 0.14));
            line(cur, 't', YT, tq, c2, 4);
            if (settings.get('ecuTorque')) line(cur, 'ecu', YT, tq, withAlpha(t.text, 0.4), 2);
            [[cur.peakPrpm, YP(pw(cur.peakP * share(cur))), c], [cur.peakTrpm, YT(tq(cur.peakT * share(cur))), c2]].forEach(([r, yy, col]) => { cv.circle(X(r), yy, 9, t.text); cv.circle(X(r), yy, 6, col); });
        }

        function setBaseline(r) {
            const st = store();
            st.baseline = st.baseline && st.baseline.at === r.at ? null : r;
            if (st === saved) save();
            log.info(st.baseline ? 'baseline pinned' : 'baseline cleared');
            return render();
        }

        function drawMain(cv, t) {
            const st = store(), cur = shownRun(), base = st.baseline, B = G.bottom(cv), c = G.tone(t, 'dyno'), now = Date.now(), d = car.data();
            const pulling = live.state === 'pull', lw = 452, ex = B - 506, X = 48;

            /* left: the numbers */
            G.card(cv, 24, 48, lw, B - 48, undefined, c);
            const put = (y, label, value, unit, sub, col, delta, dec) => {
                cv.text(label, X, y, 25, t.dim);
                const end = G.big(cv, t, X - 2, y + 92, G.fmt(value, dec || 0), unit, 96, G.isNum(value) ? col : withAlpha(t.dim, 0.6));
                if (G.isNum(delta) && Math.abs(delta) >= 0.5) cv.text((delta > 0 ? '+' : '') + delta.toFixed(dec || 0), 24 + lw - 24, y, 26, delta > 0 ? G.GO : t.crit, { align: 'right', font: 'bold' });
                if (sub) G.put(cv, sub, 24 + lw - 24, y + 92, 21, 24 + lw - 38 - end, t.dim, { align: 'right' });
            };
            const at = [['Wheels', true], ['Crank', false]].map(([label, w]) => ({ label, on: wheels() === w, key: 'at-' + label, run: () => { settings.set('powerAt', w ? 'wheels' : 'crank', 'user'); return render(); } }));
            G.segment(cv, t, 44, 64, lw - 40, 54, at);
            const y1 = 158 + Math.round(ex / 4), y2 = 288 + Math.round(ex * 0.6);
            if (pulling) {
                put(y1, 'Power now', pw(G.isNum(live.power) ? live.power * (wheels() ? 1 - settings.get('loss') / 100 : 1) : null), pName(), null, c);
                put(y2, 'Engine speed', G.isNum(d.rpm) ? Math.round(d.rpm / 10) * 10 : null, 'rpm', null, t.text);
            } else {
                const k = cur ? share(cur) : 1, cmp = cur && base && cur.at !== base.at ? base : null;
                put(y1, 'Peak power', cur ? pw(cur.peakP * k) : null, pName(), cur ? cur.peakPrpm + ' rpm' : null, c, cmp && pw(cur.peakP * k) - pw(cmp.peakP * share(cmp)));
                put(y2, 'Peak torque', cur ? tq(cur.peakT * k) : null, tName(), cur ? cur.peakTrpm + ' rpm' : null, torqueColour(t), cmp && tq(cur.peakT * k) - tq(cmp.peakT * share(cmp)), tUnit()[2]);
            }
            const [text, col] = pulling ? ['Recording: keep it floored', t.crit] : live.state === 'done' && now < live.until ? ['New pull saved', G.GO]
                : live.state === 'short' && now < live.until ? ['Too short, try again', t.warn] : [cur ? 'Ready for the next pull' : 'Ready for a pull', t.dim];
            G.status(cv, t, 44, B - 20 - 76, lw - 40, 76, text, col, pulling);

            /* right: the curves */
            const x = 24 + lw + G.GAP, w = G.X1 - x;
            if (!cur) {
                G.empty(cv, t, x, 48, w, B - 48, 'Make your first pull', ['On a flat, closed road:', '1. Hold a steady speed for 3 seconds, around 2000 rpm in 3rd gear', '2. Floor it until the rev limiter, then lift', 'It records and saves by itself.']);
                return;
            }
            G.card(cv, x, 48, w, B - 48);
            let lx = x + 26;
            const legend = (label, lc) => { cv.roundRect(lx, 74, 26, 6, 3, lc); lx += 36; lx += cv.text(label, lx, 86, 23, t.text) + 30; };
            legend('Power', c); legend('Torque', torqueColour(t));
            if (settings.get('ecuTorque') && cur.curve.some((q) => G.isNum(q.ecu))) legend('Car\'s own torque', withAlpha(t.text, 0.4));
            if (base && base.at !== cur.at) legend('Compared pull', withAlpha(t.dim, 0.8));
            const isBase = !!base && base.at === cur.at;
            G.button(cv, t, G.X1 - 16 - 236, 60, 236, 50, isBase ? 'Stop comparing' : 'Compare with this', () => setBaseline(cur), { key: 'baseline' });
            const how = [cur.gear ? 'Gear ' + cur.gear : null, kg(cur.weight), cur.loss + ' % drivetrain loss', cur.method === 2 && cur.corr ? 'corrected to ' + cur.corr.toUpperCase() : 'not corrected for weather',
                cur.method === 2 && cur.calc === 'full' && cur.slopeKnown ? 'slope ' + (cur.slope >= 0 ? '+' : '') + (cur.slope / 9.80665 * 100).toFixed(1) + ' %' : null].filter(Boolean).join('   ');
            G.put(cv, how, x + 26, 126, 21, w - 52, t.dim);
            plot(cv, t, x + 74, 152, w - 156, B - 152 - 48, cur, base);
        }

        function drawRuns(cv, t) {
            const st = store(), B = G.bottom(cv);
            if (!st.runs.length) { G.empty(cv, t, 24, 48, 1552, B - 48, 'No pulls yet', ['Every pull you make is saved here by itself.']); return; }
            const u = mph() ? 1.609344 : 1, best = st.runs.reduce((a, r) => (r.peakP * share(r) > a.peakP * share(a) ? r : a));
            rows = runsList.draw(cv, t, 24, 48, 1552, B - 48, st.runs.length, 92, (i, y, whole) => {
                const r = st.runs[i], open = () => { sel = i; lastRun = r; return flip(); };
                G.card(cv, 24, y, 1552, 82, i === sel && !cv.own ? 0.16 : 0.07);
                cv.text(G.when(r.at, mph()), 48, y + 36, 25, t.text, { font: 'bold' });
                cv.text([r.gear ? 'Gear ' + r.gear : null, G.isNum(r.v0) && G.isNum(r.v1) ? Math.round(r.v0 / u) + '-' + Math.round(r.v1 / u) + (mph() ? ' mph' : ' km/h') : null].filter(Boolean).join(',  '), 48, y + 65, 21, t.dim);
                G.big(cv, t, 400, y + 56, String(Math.round(pw(r.peakP * share(r)))), pName() + ' at ' + r.peakPrpm, 44, G.tone(t, 'dyno'));
                G.big(cv, t, 720, y + 56, G.fmt(tq(r.peakT * share(r)), tUnit()[2]), tName() + ' at ' + r.peakTrpm, 44, torqueColour(t));
                cv.text(kg(r.weight) + ',  ' + r.loss + ' % loss' + (r.corr ? ',  ' + r.corr.toUpperCase() : ''), 1120, y + 52, 21, t.dim);
                const tag = st.baseline && st.baseline.at === r.at ? ['Comparing', t.text] : r === best ? ['Best', G.GO] : null;
                if (tag) cv.text(tag[0], 1552, y + 52, 24, tag[1], { align: 'right', font: 'bold' });
                // tapped (or pressed with the controller): its curves
                if (cv.own && whole) cv.target(24, y, 1552, 82, open, 'run' + i, 14);
            }) || 1;
        }
        ctx.onScroll((dy) => page === 1 && runsList.scroll(dy));

        function header(cv, t) {
            G.frame(cv, t, ['Dyno', 'Saved pulls'], page, [car.data().demo && { text: 'DEMO' }]);
        }

        async function render() {
            const t = ctx.theme();
            const cv = G.backdrop(ctx.canvas(W, H).clear(t.bg), t);
            (page === 0 ? drawMain : drawRuns)(cv, t);
            header(cv, t);
            await ui.image('MAIN_GFX', cv);
        }

        /* ---------- buttons ---------- */
        let sel = 0, rows = 5;      // rows: the saved runs the list shows
        const labels = () => ui.text('BTN_ACTION', page ? 'Next pull' : 'Compare');
        const flip = () => { page = 1 - page; labels(); return render(); };
        ui.onClick('BTN_PAGE', flip);
        ui.onClick('BTN_PREV', flip);
        ctx.onTab((i) => i !== page && flip());
        // the bar's Baseline / Next run: where the HMI draws the bar (the kit's has neither)
        ctx.hideButton('BTN_ACTION');
        ui.onClick('BTN_ACTION', () => {
            const st = store();
            if (page === 1) { if (st.runs.length) sel = (sel + 1) % Math.min(rows, st.runs.length); lastRun = st.runs[sel] || null; return render(); }
            const r = shownRun();
            return r ? setBaseline(r) : null;
        });
        // every screen refresh (60 fps) with the GPU renderer; 6 fps in software (PNG frames)
        /** Settings > Results as QR: the runs' peaks as plain text a phone camera reads (kit/qrlog.js plainPages). */
        function resultsText() {
            const qrDate = (ms) => G.stamp(ms, mph());
            const st = store(), out = ['Dyno runs' + (st === saved ? '' : ' (demo data)'), wheels() ? 'at the wheels' : 'at the crank'];
            if (!st.runs.length) out.push('none yet');
            st.runs.forEach((r) => out.push(qrDate(r.at) + ': ' + Math.round(pw(r.peakP * share(r))) + ' ' + pName() + ' @ ' + r.peakPrpm + ' rpm, '
                + tq(r.peakT * share(r)).toFixed(tUnit()[2]) + ' ' + tName() + ' @ ' + r.peakTrpm + ' rpm' + (st.baseline && st.baseline.at === r.at ? ' (baseline)' : '')));
            return out.join('\n');
        }
        if (ctx.settingsRow) {
            ctx.settingsRow({
                label: 'Results as QR', value: 'For a phone camera, as plain text',
                open: () => qrLogSheet({ title: 'Results as QR', plain: true, text: resultsText, app: 'Virtual Dyno', version: ctx.spec.version,
                    help: ['Point the phone camera at the code:', 'it reads as plain text, no app needed.', 'Several pages: one photo each.'] }),
            });
        }
        ctx.loop('MAIN', 6, render);
        render().then(() => log.info('first frame done')).catch((e) => log.warn('first render: ' + e));
    },
};
