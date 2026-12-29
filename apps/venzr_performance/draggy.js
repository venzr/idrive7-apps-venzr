// From apps/draggy/main.js: exports the app for main.js here instead of running it.
'use strict';
/**
 * Drag Timer - a performance meter drawn in the HMI's style.
 *
 *   Standing:  stop the car -> READY. Launch -> the clock starts on the first movement (or after one foot with
 *              "one-foot rollout"). 0-50 / 0-100 / 100-200 / 0-200 km/h (0-30 / 0-60 / 60-130 / 0-100 mph), 1/8 and 1/4 mile
 *              (and 1000 m or 1/2 mile), trap speeds at the distances. The run ends when you lift (speed drops
 *              5 km/h below the run's top speed) or every split is done.
 *   Rolling:   100-200, 200-250 km/h (60-130, 130-160 mph), and with its setting 250-300 km/h (160-190 mph), as
 *              Dragy times 100-200 / 60-130: whenever the car accelerates through the window, from a roll or within a
 *              standing launch (roll_timer.js).
 *   Custom:    one more window of your own (settings): standing from 0, else rolling.
 *   Slope:     every result carries the road's slope under it (slope.js, from the car's acceleration sensor and
 *              speed); one that went downhill steeper than the limit (2 % by default) is marked DOWNHILL and sets
 *              no best time.
 *              With "Times corrected to a flat road" every time is shown as on a flat road (slope.js flatTime), with
 *              best times of its own; one without its slope shows as measured, "No slope".
 *   Valid:     as Dragy's: a run whose slope stays within the limit either way, without rollout, is VALID (tab bar,
 *              History); else INVALID with the reason (SLOPE, NO SLOPE, ROLLOUT). No limit set: not judged.
 *   Air:       the outside temperature (EnvironmentalInformation) and pressure (OBD PID 0x33 from the engine unit, at
 *              most every 5 min and never during a run) with each run, its density altitude, and with the setting
 *              "corrected" every time corrected to standard air, SAE J1349 (weather.js), with best times of its own.
 *   Details:   each run's top speed, the height it climbed or dropped, and its upshifts (shifts.js: the gear signal,
 *              else the rpm), marked on the trace and listed in History.
 *
 * Pages: standing  /  rolling  /  best times  /  history (saved in data/draggy_runs.json)
 * Speed: Vehicle2.statusCarSpeed2 (centre-of-gravity speed, BMW scaling). Splits are interpolated between samples.
 * Wheelspin: an estimate for the first seconds after the launch (wheelspin.js), from the speed and CDS2's acceleration.
 */
const fs = require('fs');
const path = require('path');
const mgu = require('./kit/mgu');
const { withAlpha } = require('./kit/canvas');
const G = require('./look');
const { qrLogSheet } = require('./kit/qrlog');
const { RunTimer } = require('./kit/run_timer');
const Demo = require('./demo');
const { Wheelspin } = require('./wheelspin');
const { RollTimer } = require('./roll_timer');
const { Slope, flatTime } = require('./slope');
const Weather = require('./weather');
const { ShiftLog } = require('./shifts');
const Car = require('./kit/car');
const { Diag } = require('./kit/diag');
const { DidReader } = require('./kit/dids');
const { t: tr } = require('./kit/i18n');

const W = 1600, H = 520;
const MPH = 1.609344, G0 = 9.80665;
const GO = '#2fd27a';

const sp = (from, to, unit) => ({ key: from + '-' + to + (unit === 'mph' ? 'mph' : ''), label: from + '-' + to + ' ' + (unit === 'mph' ? 'mph' : 'km/h'),
    from: unit === 'mph' ? from * MPH : from, to: unit === 'mph' ? to * MPH : to });
const STAND = {
    kmh: [sp(0, 50), sp(0, 100), sp(100, 200), sp(0, 200)],
    mph: [sp(0, 30, 'mph'), sp(0, 60, 'mph'), sp(60, 130, 'mph'), sp(0, 100, 'mph')],
};
const ROLL = {
    kmh: [sp(100, 200), sp(200, 250)],
    mph: [sp(60, 130, 'mph'), sp(130, 160, 'mph')],
};
// the top window, only with its setting on (off by default)
const ROLL_HIGH = { kmh: [sp(250, 300)], mph: [sp(160, 190, 'mph')] };
const D = {
    ft60: { key: 'ft60', label: '60 ft', dist: 18.288 },        // (no split any more: names it in older runs)
    em: { key: 'em', label: '1/8 mile', dist: 201.168 },
    qm: { key: 'qm', label: '1/4 mile', dist: 402.336 },
    m1000: { key: 'm1000', label: '1000 m', dist: 1000 },
    hm: { key: 'hm', label: '1/2 mile', dist: 804.672 },
};

module.exports = {
    async start(ctx) {
        const { ui, settings, log } = ctx;
        const S = (ctx.spec.config && ctx.spec.config.scaling) || {};
        const sc = (k, raw) => {
            const c = S[k];
            if (!c || raw === undefined || raw === null || raw === c.invalid) return null;
            return raw * c.factor + (c.offset || 0);
        };

        /* ---------- what is timed ---------- */
        const unit = () => (settings.get('speedUnit') === 'mph' ? 'mph' : 'kmh');
        const custom = () => {
            const f = Number(settings.get('customFrom')), to = Number(settings.get('customTo'));
            if (!settings.get('custom') || !isFinite(f) || !isFinite(to) || f < 0 || to <= f) return null;
            return Object.assign(sp(f, to, unit()), { custom: true });
        };
        // the custom window joins the standing splits (from 0) or the rolling ones, unless it is one of them already
        const withCustom = (list, standing) => { const c = custom(); return c && !c.from === standing && !list.some((x) => x.key === c.key) ? list.concat([c]) : list; };
        const standSplits = () => {
            const far = D[settings.get('distance')];
            return withCustom(STAND[unit()], true).concat([D.em, D.qm], far && far.dist > D.qm.dist ? [far] : []);
        };
        const rollWindows = () => withCustom(ROLL[unit()].concat(settings.get('highSpeed') ? ROLL_HIGH[unit()] : []), false);
        const limit = () => { const l = Number(settings.get('slopeLimit')); return l > 0 ? l : null; };
        // a run that went downhill steeper than the limit: shown, marked, no best
        const downhill = (pct) => limit() !== null && typeof pct === 'number' && pct < -limit();
        /** Dragy's verdict on a run: { ok, why } (why: 'ROLLOUT', 'NO SLOPE', 'SLOPE'), null with no limit set. */
        const verdict = (pct, rollout) => {
            if (rollout) return { ok: false, why: 'ROLLOUT' };
            if (limit() === null) return null;
            if (typeof pct !== 'number' || !isFinite(pct)) return { ok: false, why: 'NO SLOPE' };
            return Math.abs(pct) > limit() ? { ok: false, why: 'SLOPE' } : { ok: true };
        };
        // air: 'show' (with each run), 'sae' (and every time corrected to standard air), 'off'
        const airMode = () => (['show', 'sae', 'off'].indexOf(settings.get('air')) >= 0 ? settings.get('air') : 'show');
        const saeOn = () => airMode() === 'sae';
        const isDist = (k) => !!(D[k] || (standSplits().find((x) => x.key === k) || {}).dist);
        // times corrected to a flat road (setting): each with the slope it was timed on (slope.js flatTime)
        const flatOn = () => settings.get('flat') === true;
        const gainOf = (k) => { const m = /^(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)(mph)?$/.exec(k); return m ? (m[2] - m[1]) * (m[3] ? MPH : 1) / 3.6 : null; };
        /** a split's time on a flat road; trap: its end speed in km/h (distances) */
        const flatOf = (k, t, pct, trap) => (isDist(k) ? flatTime(t, pct, { trap: G.isNum(trap) ? trap / 3.6 : null }) : flatTime(t, pct, { dv: gainOf(k) }));
        // the best times and new-best marks of the way times are shown: as measured, standard air, flat, flat and standard air
        const modeKey = () => (flatOn() ? (saeOn() ? 'fstd' : 'flat') : (saeOn() ? 'std' : 'raw'));
        const STORE_OF = { raw: 'best', std: 'bestStd', flat: 'bestFlat', fstd: 'bestFlatStd' };
        const noBest = () => ({ raw: {}, std: {}, flat: {}, fstd: {} });

        /* ---------- saved runs ---------- */
        const FILE = path.join(ctx.dataDir, 'draggy_runs.json');
        const saved = { best: {}, bestStd: {}, bestFlat: {}, bestFlatStd: {}, runs: [] };
        const readSaved = () => {
            try { Object.assign(saved, JSON.parse(fs.readFileSync(FILE, 'utf8'))); } catch (e) { /* first start */ }
            ['bestStd', 'bestFlat', 'bestFlatStd'].forEach((n) => { if (!saved[n] || typeof saved[n] !== 'object') saved[n] = {}; });
        };
        readSaved();
        // A split from speed (100-200, 60-130 mph, a custom one from above 0) times the same with or without rollout (its
        // clock starts at its own start speed), standing or rolling: one best time, '<key>'. 2.6.0 kept a standing one
        // with rollout on as '<key>@ro': moved to '<key>' (where it is the faster one).
        const fromSpeed = (k) => /^[1-9]\d*-\d+(mph)?$/.test(k);
        const oneBest = () => [saved.best, saved.bestStd].forEach((bs) => Object.keys(bs).forEach((k) => {
            const base = k.replace(/@ro$/, '');
            if (base === k || !fromSpeed(base)) return;
            if (!bs[base] || bs[k].s < bs[base].s) bs[base] = bs[k];
            delete bs[k];
        }));
        oneBest();
        // the old Drag Timer's runs were added to the file (oldhistory.js)
        if (ctx.onHistory) ctx.onHistory({ load: () => { readSaved(); oneBest(); } });
        const demoStore = { best: {}, bestStd: {}, bestFlat: {}, bestFlatStd: {}, runs: [] };          // demo runs are shown but never saved
        let store = saved;
        const save = () => { if (store !== saved) return; try { fs.writeFileSync(FILE, JSON.stringify(saved)); } catch (e) { log.warn('save runs: ' + e); } };
        // rollout counts only for splits from a standstill (0-x, distances); rolling windows start at speed anyway
        const bestKey = (k, roll, ro) => k + (!roll && !fromSpeed(k) && (ro === undefined ? settings.get('rollout') : ro) ? '@ro' : '');

        /**
         * A finished run's results into the best times: as measured (best), where the run has its air corrected to
         * standard air (bestStd), where it has its slope on a flat road (bestFlat) and both (bestFlatStd). Returns
         * { raw, std, flat, fstd: { key: true } } for the new ones.
         */
        function keepBest(run, roll) {
            const nb = noBest(), cf = run.air && run.air.cf;
            Object.keys(run.result).forEach((k) => {
                if (downhill(run.slope[k])) return;
                const bk = bestKey(k, roll, run.rollout), trap = run.trap && run.trap[k], raw = run.result[k];
                const fl = flatOf(k, raw, run.slope[k], trap), stTrap = Weather.correctTrap(trap, cf);
                // (the same pull timed twice: a launch's 100-200 is a standing split and a rolling window. The one
                // counted second, the same time a moment later, is that new best too)
                const same = (x, v) => x && Math.abs(v - x.s) < 1e-6 && Math.abs(run.at - x.at) < 60000;
                const keep = (mode, v, extra) => {
                    if (v === null || v === undefined) return;
                    const bs = store[STORE_OF[mode]], b = bs[bk];
                    if (!b || v < b.s) { bs[bk] = Object.assign({ s: v, at: run.at, trap, slope: run.slope[k] }, extra); nb[mode][k] = true; } else if (same(b, v)) nb[mode][k] = true;
                };
                keep('raw', raw, {});
                keep('std', Weather.correctTime(raw, cf, isDist(k)), { trap: stTrap, cf });
                keep('flat', fl, {});
                keep('fstd', fl === null ? null : Weather.correctTime(fl, cf, isDist(k)), { trap: stTrap, cf });
            });
            return nb;
        }
        const bests = () => store[STORE_OF[modeKey()]];
        /** how times are shown, for panel titles */
        const modeTag = () => (flatOn() && saeOn() ? ' (flat, SAE)' : flatOn() ? ' (flat)' : saeOn() ? ' (SAE)' : '');
        function keepRun(run) {
            store.runs.unshift(Object.assign({ unit: unit() }, run));
            store.runs = store.runs.slice(0, 40);
            save();
        }

        /* ---------- timers ---------- */
        const slope = new Slope();
        const spin = new Wheelspin();
        const shifts = new ShiftLog();
        let lastNewBest = noBest(), rollNewBest = noBest(), standSlope = {}, rollSlope = {};
        // the last finished run of each kind (its verdict, air, details), and the air of each rolling window's time
        let standRec = null, rollRec = null, rollAir = {}, rollInLaunch = false;
        const shiftsOut = (list, t0) => list.map((x) => ({ t: Math.round((x.t - t0) / 10) / 100, from: x.from, to: x.to, rpm: x.rpm, kmh: x.kmh }));
        /** The slope under a standing split just timed: from the launch (speed splits from 0, distances) or its start speed. */
        const standSlopeOf = (s) => {
            if (timer.result[s.key] === undefined || timer.t0 === null) return undefined;
            const t0 = timer.t0, tl = timer.tLaunch !== undefined ? timer.tLaunch : t0;
            return slope.over(s.from ? t0 + timer.cross[s.from] * 1000 : tl, standEnd(s));
        };
        /** when a standing split was done (ms) */
        const standEnd = (s) => timer.t0 + (s.dist ? timer.cross['d' + s.dist] : timer.cross[s.to]) * 1000;
        const rollSlopeOf = (k) => (roll.start[k] !== undefined ? slope.over(roll.start[k], roll.end[k]) : undefined);
        const onDone = (r) => {
            const sl = {}, tl = timer.tLaunch !== undefined ? timer.tLaunch : timer.t0, tEnd = timer.t0 + (timer.endAt || 0) * 1000;
            const done = standSplits().filter((s) => r.result[s.key] !== undefined);
            done.forEach((s) => { sl[s.key] = standSlopeOf(s); });
            // the run's own slope and height: from the launch to its last split (not the lift after it)
            const tLast = Math.max.apply(null, done.map(standEnd)), all = slope.over(tl, tLast);
            const run = Object.assign({ kind: 'stand', slope: sl, slopeAll: all, valid: verdict(all, r.rollout), air: airNow(),
                top: r.vmax, height: slope.height(tl, tLast), shifts: shiftsOut(shifts.between(tl, tEnd, null), timer.t0) }, r);
            if (!feedDemo) run.spin = spin.result();
            standSlope = sl; standRec = run;
            lastNewBest = keepBest(run, false);
            keepRun(run);
            log.info('run done ' + JSON.stringify(run.result) + ' slope ' + JSON.stringify(sl) + ' (standing reading ' + slope.at(tl) + ' %, run ' + all
                + ' %) ' + JSON.stringify({ valid: run.valid, air: run.air, top: run.top, height: run.height, shifts: run.shifts }));
        };
        const onRoll = (r) => {
            const sl = {}, keys = Object.keys(r.result), tEnd = r.t0 + (roll.endAt || 0) * 1000;
            keys.forEach((k) => { sl[k] = rollSlopeOf(k); });
            const t1 = Math.min.apply(null, keys.map((k) => r.start[k])), t2 = Math.max.apply(null, keys.map((k) => r.end[k]));
            const all = slope.over(t1, t2), a = airNow();
            const run = { kind: 'roll', at: r.at, result: r.result, slope: sl, vmax: r.vmax, slopeAll: all, valid: verdict(all, false), air: a,
                top: r.vmax, height: slope.height(t1, t2), shifts: shiftsOut(shifts.between(r.t0, tEnd, null), r.t0) };
            rollSlope = Object.assign({}, rollSlope, sl); rollRec = run;
            keys.forEach((k) => { rollAir[k] = a; });
            rollNewBest = keepBest(run, true);
            // a pull within a standing launch (its 100-200 is a standing split too): History lists only the windows the
            // launch doesn't time (200-250 ...), and nothing when there are none
            if (rollInLaunch) {
                const own = keys.filter((k) => !standSplits().some((x) => x.key === k));
                if (own.length) {
                    const pick = (o) => { const x = {}; own.forEach((k) => { x[k] = o[k]; }); return x; };
                    keepRun(Object.assign({}, run, { result: pick(run.result), slope: pick(run.slope), launch: true }));
                }
            } else keepRun(run);
            log.info('rolling done ' + JSON.stringify(run.result) + ' slope ' + JSON.stringify(sl) + ' (pull ' + all + ' %) '
                + JSON.stringify({ valid: run.valid, air: run.air, top: run.top, height: run.height, shifts: run.shifts }));
        };
        let timer, roll;
        const newTimer = () => {
            store = feedDemo ? demoStore : saved;
            // a new launch: its own peak, and its splits compared with the best (not run 1's NEW BEST)
            timer = new RunTimer(standSplits(), { rollout: settings.get('rollout'), onDone,
                onLaunch: () => { peakG = 0; lastNewBest = noBest(); standSlope = {}; standRec = null; spin.launch(Date.now()); } });
            roll = new RollTimer(rollWindows(), { onDone: onRoll, onStart: () => { rollPeak = 0; rollInLaunch = timer.state === 'run'; } });
            lastNewBest = noBest(); rollNewBest = noBest(); standSlope = {}; rollSlope = {};
            standRec = null; rollRec = null; rollAir = {};
        };

        /* ---------- live data ---------- */
        const live = { speed: null, g: null, rpm: null };
        let lastCar = 0, feedDemo = false, peakG = 0, rollPeak = 0, speedSub = null;
        const demo = new Demo(), t0 = Date.now();
        // Auto: demo only until the car answers. A parked car sends no new speed for minutes; going by
        // "no speed for 5 s" switched to demo runs while standing (and back on the first real sample).
        const carPresent = () => lastCar > 0 || !!(speedSub && speedSub.available);
        const usingDemo = () => settings.get('demo') === 'on' || (settings.get('demo') === 'auto' && !carPresent() && Date.now() - t0 > 5000);
        newTimer();
        const feedSpeed = (t, kmh) => { slope.speed(t, kmh); shifts.speed(t, kmh); timer.feed(t, kmh); roll.feed(t, kmh); };
        const peaks = (g) => {
            if (timer.state === 'run') peakG = Math.max(peakG, g);
            if (roll.state === 'run') rollPeak = Math.max(rollPeak, g);
        };

        ctx.signals.watch('de.bmw.infotainment.vehicle.Vehicle2', '1', {
            statusCarSpeed2: (v) => {
                const kmh = sc('speed', v.speedVehicleCentreOfGravity);
                if (kmh === null) return;
                lastCar = Date.now(); live.speed = kmh;
                spin.speed(lastCar, kmh);
                if (!feedDemo) feedSpeed(lastCar, kmh);
            },
        }, log).then((s) => { speedSub = s; log.info('speed signal ' + (s.error ? 'error ' + s.error : 'subscribed')); return s; });
        ctx.signals.watch('de.bmw.infotainment.vehicle.CDS2', '1', {
            statusLongitudinalAccelerationMassCenter: (v) => {
                const a = sc('accel', v.longitudinalAccelerationCentreOfGravity);
                if (a === null) return;
                live.g = a / G0;
                spin.accel(Date.now(), a);
                if (!feedDemo) { slope.accel(Date.now(), a); peaks(live.g); }
            },
        }, log);
        ctx.signals.watch('de.bmw.infotainment.vehicle.CDS', '1', {
            statusEngineSpeed2: (v) => {
                live.rpm = sc('rpm', v.actualValueRPMEngineCrankshaft);
                if (!feedDemo && live.rpm !== null) shifts.rpm(Date.now(), live.rpm);
            },
        }, log);
        // the engaged gear (as kit/car.js reads it): the upshifts of a run
        ctx.signals.watch('de.bmw.infrastructure.VehicleInformation', '1', {
            statusGearboxDrive: (v) => { const g = Car.gearOf(v && v.statusActualGearDrive); if (g !== undefined && !feedDemo) shifts.gear(Date.now(), g); },
            DataPowerTrain2: (v) => { const sel = Car.selectionOf(v && v.statusGearSelectionDrive); if (sel && !feedDemo) shifts.gear(Date.now(), sel.gear); },
        }, log);

        /* ---------- the outside air ---------- */
        const air = { c: null, cT: 0, kPa: null, pT: 0 };
        ctx.signals.watch('de.bmw.infrastructure.EnvironmentalInformation', '1', {
            // 0.5 deg C per bit from -40, 255 = no value (as Car Vitals, Live Data, Redline)
            ExteriorTemperature: (v) => { const raw = v && v.temperatureExterior; if (typeof raw === 'number' && raw !== 255) { air.c = raw * 0.5 - 40; air.cT = Date.now(); } },
        }, log);
        /** The air now ({ c, kPa, da, cf }, parts null when not known lately), null with the setting off. */
        const airNow = () => {
            if (airMode() === 'off') return null;
            if (feedDemo) return Weather.air(demo.temp(), demo.kPa());
            // (the temperature is sent on change only: steady weather sends nothing for hours, the last one holds; the
            // pressure is asked every 5 min, an answer older than an hour no longer counts)
            const fresh = (t, ms) => t > 0 && Date.now() - t < ms;
            const a = Weather.air(air.cT > 0 ? air.c : null, fresh(air.pT, 60 * 60000) ? air.kPa : null);
            return a.c === null && a.kPa === null ? null : a;
        };
        // the pressure from the engine unit (OBD PID 0x33, as Car Vitals): only while the page is shown (it changes slowly, and
        // apps ask control units only while seen), at most every 5 min (15 after 3 failures in a row), so opening the page
        // reads it within seconds when the last answer is older; never during a run or while the car speeds up (a pull may be
        // about to start a run), and not at all with the setting off. The link opens on the first read.
        const baroCfg = (ctx.spec.config && ctx.spec.config.baro) || [];
        const baroEcu = (ctx.spec.config && ctx.spec.config.baroEcu) || 18;
        let link = null, rd = null, baroBusy = false, baroFails = 0, baroNext = Date.now() + 15000;
        async function readBaro() {
            if (airMode() === 'off' || feedDemo || baroBusy || Date.now() < baroNext || !baroCfg.length) return;
            if (ui.isVisible && !ui.isVisible('MAIN')) return;
            if (timer.state === 'run' || roll.state === 'run' || (G.isNum(live.g) && live.g > 0.15)) return;
            baroBusy = true;
            try {
                if (!link) { link = new Diag(ctx.signals, log); link.quiet = true; link.busyLog = false; await link.init(); rd = new DidReader(link, { ecu: baroEcu }); }
                const b = await rd.value('baro', baroCfg);
                if (b !== null) {
                    if (air.kPa === null || Math.abs(b - air.kPa) >= 0.5) log.info('outside air pressure ' + b + ' kPa');
                    air.kPa = b; air.pT = Date.now(); baroFails = 0; baroNext = Date.now() + 5 * 60000;
                } else {
                    baroFails++; baroNext = Date.now() + (baroFails >= 3 ? 15 : 1) * 60000;
                    if (baroFails === 3) log.info('outside air pressure: no answer from the engine unit (' + JSON.stringify(rd.raws) + ')');
                }
            } catch (e) {
                baroFails++; baroNext = Date.now() + 15 * 60000; log.warn('outside air pressure: ' + e);
            } finally { baroBusy = false; }
        }
        setInterval(() => { readBaro(); }, 5000);

        // demo feed at 20 Hz; switching source starts a clean run

        setInterval(() => {
            const d = usingDemo();
            if (d !== feedDemo) { feedDemo = d; newTimer(); log.info(d ? 'demo data on' : 'live speed'); }
            const now = Date.now();
            if (!feedDemo) { timer.idle(now); roll.idle(now); return; }
            // (by the clock: the interval runs late when the machine is busy)
            // (the acceleration at this moment, as a sensor reads it: the speed's slope around now, not over the last tick)
            const v = demo.speed(now), a = (demo.speed(now + 25) - demo.speed(now - 25)) / 3.6 / 0.05;
            live.g = a / G0;
            live.speed = v; live.rpm = demo.rpm(now);
            shifts.gear(now, demo.gear(now)); shifts.rpm(now, live.rpm);
            feedSpeed(now, v);
            slope.accel(now, a + G0 * demo.slope(now) / 100);      // the sensor also reads the demo road's slope
            peaks(live.g);
            timer.idle(now); roll.idle(now);
        }, 50);

        /* ---------- units / format ---------- */
        const mph = () => unit() === 'mph';
        const V = (k) => (k == null ? null : mph() ? k / MPH : k);
        const vU = () => (mph() ? 'mph' : 'km/h');
        const secs = (s) => (G.isNum(s) ? s.toFixed(2) : '--.--');
        const pctS = (p) => (G.isNum(p) ? (p > 0 ? '+' : '') + p.toFixed(1) + ' %' : '--');
        /* ---------- drawing (look.js) ---------- */
        const PAGES = ['Launch', 'Rolling', 'Best times', 'History'];
        let page = 0, liveShifts = null;
        const GOOD = G.GO, historyList = G.list();
        /** The verdict in plain words: only a downhill run is kept out of the best times. pct: the run's slope */
        const saying = (vd, pct, t) => (vd.ok ? ['Valid run', GOOD] : vd.why === 'ROLLOUT' ? ['With rollout', t.dim] : vd.why === 'NO SLOPE' ? ['Slope unknown', t.dim]
            : downhill(pct) ? ['Doesn\'t count, downhill', t.warn] : ['Uphill run', t.dim]);
        const FT = 0.3048;
        const degrees = (c) => Math.round(mph() ? c * 1.8 + 32 : c) + (mph() ? ' °F' : ' °C');

        function header(cv, t) {
            G.frame(cv, t, PAGES, page, [feedDemo && { text: 'DEMO' }, page !== 1 && settings.get('rollout') && { text: 'ROLLOUT', color: 'dim' }]);
        }

        /** The slope to show now: where the car stands, or over the run so far. */
        function slopeNow(rolling, now) {
            const st = slope.standing();
            if (st !== null) return st;
            if (rolling) return roll.state === 'run' ? slope.over(roll.t0, now) : null;
            return timer.state === 'run' && timer.tLaunch !== undefined ? slope.over(timer.tLaunch, now) : null;
        }

        /** Each split or window of the page as its tile: label, time, and how it compares with the best. */
        function results(t, rolling) {
            const res = rolling ? roll.result : timer.result, nb = (rolling ? rollNewBest : lastNewBest)[modeKey()], sae = saeOn();
            // corrected to standard air: each result with the air of its time (a rolling window: when it was timed)
            const cfOf = (k) => {
                const a = rolling ? (roll.state === 'run' && roll.pull[k] ? airNow() : rollAir[k]) : standRec ? standRec.air : airNow();
                return a && G.isNum(a.cf) ? a.cf : null;
            };
            return (rolling ? rollWindows() : standSplits()).map((s) => {
                // the slope kept with the finished result, or worked out for one just timed (a window timed again in the
                // pull under way: its new slope, not the one kept from the last pull)
                const kept = rolling && roll.state === 'run' && roll.pull[s.key] ? undefined : (rolling ? rollSlope : standSlope)[s.key];
                const sl = kept !== undefined ? kept : rolling ? rollSlopeOf(s.key) : standSlopeOf(s);
                const raw = res[s.key], timed = G.isNum(raw), cf = sae ? cfOf(s.key) : null, noAir = sae && timed && cf === null;
                const fl = flatOn() && timed ? flatOf(s.key, raw, sl, rolling ? null : timer.trapSpeed[s.key]) : raw, noSlope = fl === null;
                const t0 = noSlope ? raw : fl, r = sae ? (noAir ? t0 : Weather.correctTime(t0, cf, !!s.dist)) : t0;
                const b = bests()[bestKey(s.key, rolling)];
                let sub = b ? 'Best ' + secs(b.s) : null, subColor = t.dim;
                if (timed && downhill(sl)) { sub = 'Downhill'; subColor = t.warn; } else if (noSlope) sub = 'No slope'; else if (noAir) sub = 'No air data';
                else if (timed && nb[s.key]) { sub = 'New best'; subColor = GOOD; } else if (timed && b) {
                    const d = r - b.s;
                    if (Math.abs(d) < 0.005) { sub = 'Best'; subColor = GOOD; } else { sub = (d > 0 ? '+' : '') + d.toFixed(2); subColor = d < 0 ? GOOD : t.dim; }
                }
                const trap = rolling || !s.dist ? null : sae && !noAir ? Weather.correctTrap(timer.trapSpeed[s.key], cf) : timer.trapSpeed[s.key];
                return { label: s.label, value: G.isNum(r) ? secs(r) : null, unit: 's', sub, subColor, tag: G.isNum(trap) ? Math.round(V(trap)) + ' ' + vU() : null,
                    color: timed && (noAir || noSlope) ? t.dim : t.text };
            });
        }

        /** Launch (page 0) or Rolling (page 1): speed, clock and what to do; every result; the run's trace. */
        function drawRun(cv, t, rolling) {
            const now = Date.now(), B = G.bottom(cv), c = G.tone(t, rolling ? 'rolling' : 'launch'), src = rolling ? roll : timer;
            const running = src.state === 'run', el = src.elapsed(now), done = src.endAt !== undefined && src.endAt !== null;
            const rec = rolling ? rollRec : standRec, recShown = rec && !running ? rec : null;
            const next = rolling ? roll.next(live.speed) : null;

            /* left: the speed, the clock, what to do */
            const lw = 452, mid = Math.round((B - 506) / 2);
            G.card(cv, 24, 48, lw, B - 48, undefined, c);
            cv.text('Speed', 48, 88, 25, t.dim);
            const v = V(G.hold('speed', live.speed, 1000 / settings.get('speedRate')));
            G.big(cv, t, 44, 204 + mid / 2, G.fmt(v, 0), vU(), 150, G.isNum(v) ? t.text : t.dim);
            cv.fillRect(48, 232 + mid / 2, lw - 48, 1, withAlpha('#ffffff', 0.12));
            cv.text('Time', 48, 272 + mid, 25, t.dim);
            G.big(cv, t, 46, 368 + mid, G.isNum(el) ? el.toFixed(2) : '0.00', 's', 96, running || done ? c : withAlpha(t.dim, 0.6));
            G.button(cv, t, 24 + lw - 20 - 112, 246 + mid, 112, 48, 'Clear', act, { key: 'reset', busy: !running && !done });
            const [text, col, turn] = rolling
                ? (running ? ['Timing', c] : next !== null ? ['Accelerate past ' + Math.round(V(next)), GOOD, true] : ['Slow down to start', t.dim])
                : ({ wait: ['Stop the car to start', t.dim], ready: ['Go when ready', GOOD, true], run: ['Timing', c], done: ['Done', t.text] })[timer.state];
            G.status(cv, t, 44, B - 20 - 76, lw - 40, 76, text, col, turn);

            /* right: the results */
            const x = 24 + lw + G.GAP, w = G.X1 - x, tiles = results(t, rolling), n = tiles.length;
            const cols = n <= 3 ? n : n === 4 ? 2 : n <= 6 ? 3 : 4, rows = Math.ceil(n / cols);
            const th = Math.min(150, Math.floor((B - 48 - 196) / rows) - G.GAP), tw = (w - (cols - 1) * G.GAP) / cols;
            tiles.forEach((o, i) => G.tile(cv, t, x + (i % cols) * (tw + G.GAP), 48 + Math.floor(i / cols) * (th + G.GAP), tw, th, o));

            /* under them: the trace, and the run in a few words */
            const cy = 48 + rows * (th + G.GAP), tr = src.trace, tStart = rolling ? roll.t0 : timer.tLaunch !== undefined ? timer.tLaunch : timer.t0;
            G.card(cv, x, cy, w, B - cy);
            let det = null;
            if (recShown) det = { top: recShown.top, shifts: recShown.shifts || [] };
            else if (running && tStart !== null && tStart !== undefined) {
                // (worked out at most every 250 ms)
                const key = (rolling ? 'r' : 's') + tStart + ':' + Math.floor(now / 250);
                if (!liveShifts || liveShifts.key !== key) liveShifts = { key, list: shiftsOut(shifts.between(tStart, now, null), rolling ? roll.t0 : timer.t0) };
                det = { top: src.vmax, shifts: liveShifts.list };
            }
            const sn = recShown && G.isNum(recShown.slopeAll) ? recShown.slopeAll : slopeNow(rolling, now), a = recShown ? recShown.air : airMode() === 'off' ? null : airNow();
            const ws = !rolling && (running || done) && !feedDemo ? spin.result() : null, pk = rolling ? rollPeak : peakG;
            const words = [];
            const vd = recShown && recShown.valid;
            if (vd) words.push(saying(vd, recShown.slopeAll, t));
            if (settings.get('custom') && !custom()) words.push(['Custom window: "to" must be above "from"', t.warn]);
            if (modeTag()) words.push(['Corrected' + modeTag(), t.dim]);
            if (G.isNum(sn)) words.push(['Slope ' + pctS(sn), downhill(sn) ? t.warn : t.dim]);
            if (pk > 0 && (running || done)) words.push(['Peak ' + pk.toFixed(2) + ' g', t.dim]);
            if (det && det.shifts.length) words.push([det.shifts.length + (det.shifts.length === 1 ? ' shift' : ' shifts'), t.dim]);
            if (ws && ws.peak >= 10) words.push(['Wheelspin ' + ws.peak + ' %', t.warn]);
            if (a && G.isNum(a.c)) words.push(['Air ' + degrees(a.c), t.dim]);
            let wx = x + 24;
            words.forEach(([s, wc]) => {
                const o = { font: wc === t.dim ? 'label' : 'bold' }, sw = cv.textWidth(s, 22, o);
                if (wx + sw > G.X1 - 20) return;
                cv.text(s, wx, cy + 36, 22, wc, o); wx += sw + 34;
            });
            const tMax = Math.max(6, Math.ceil(tr.length ? tr[tr.length - 1][0] / 2 + 0.5 : 0) * 2);
            const vMax = Math.max(mph() ? 80 : 120, Math.ceil(((V(src.vmax) || 0) + 5) / 40) * 40);
            const p = G.chart(cv, t, x + 6, cy + 42, w - 20, B - cy - 46, { xMax: tMax, yMax: vMax, xStep: tMax > 30 ? 10 : tMax > 12 ? 4 : 2, yStep: vMax / 2, xFmt: (s) => s + ' s',
                series: [{ pts: tr.map(([s, k]) => [s, V(k)]), color: c, fill: 0.18, width: 4 }],
                empty: rolling ? 'Your speed is drawn here as you pull' : timer.state === 'ready' ? 'Your launch is drawn here' : 'Stop, then launch: it starts by itself' });
            const dot = (s, k) => { if (s >= 0 && s <= tMax) { cv.circle(p.X(s), p.Y(V(k)), 8, t.text); cv.circle(p.X(s), p.Y(V(k)), 5, c); } };
            if (tr.length > 1) {
                if (rolling) Object.keys(roll.pull).forEach((k) => { const q = rollWindows().find((y) => y.key === k); if (q) dot((roll.end[k] - roll.t0) / 1000, q.to); });
                else standSplits().forEach((s) => { if (!s.dist && timer.cross[s.to] !== undefined) dot(timer.cross[s.to], s.to); });
            }
        }

        function drawBest(cv, t) {
            const B = G.bottom(cv), seen = {}, all = [];
            [[standSplits(), false], [rollWindows(), true]].forEach(([l, rolling]) => l.forEach((s) => {
                const k = bestKey(s.key, rolling);
                if (!seen[k]) { seen[k] = 1; all.push([s, bests()[k]]); }
            }));
            const cols = 4, rows = Math.ceil(all.length / cols), foot = B - 72, tw = (G.X1 - 24 - (cols - 1) * G.GAP) / cols;
            const th = Math.min(190, (foot - 48) / rows - G.GAP);
            all.forEach(([s, b], i) => G.tile(cv, t, 24 + (i % cols) * (tw + G.GAP), 48 + Math.floor(i / cols) * (th + G.GAP), tw, th, {
                label: s.label, value: b ? secs(b.s) : null, unit: 's',
                sub: b ? G.day(b.at, mph()) : 'Not yet', tag: b && s.dist && G.isNum(b.trap) ? Math.round(V(b.trap)) + ' ' + vU() : null }));
            G.card(cv, 24, foot, 1552, 72);
            const note = limit() === null ? 'Every run counts, whatever the slope.' : 'Runs that drop more than ' + limit() + ' % downhill don\'t count.';
            cv.text(note + (modeTag() ? '  Corrected' + modeTag() + '.' : '') + (settings.get('rollout') ? '  With one-foot rollout.' : ''), 48, foot + 45, 24, t.dim);
            G.button(cv, t, G.X1 - 12 - 240, foot + 12, 240, 48, clearArmed ? 'Sure? Erase all' : 'Erase all times', act, { key: 'clear', color: clearArmed ? t.crit : null, primary: !!clearArmed });
        }

        function drawHistory(cv, t) {
            const B = G.bottom(cv), runs = store.runs, sae = saeOn();       // (those measured in the other unit too)
            if (!runs.length) { G.empty(cv, t, 24, 48, 1552, B - 48, 'No runs yet', ['Launch from a stop, or accelerate through a rolling window.', 'Every run is saved here by itself.']); return; }
            const names = {}, order = [];
            standSplits().concat(Object.keys(D).map((k) => D[k]), rollWindows()).forEach((s) => { if (!names[s.key]) { names[s.key] = s.label; order.push(s.key); } });
            historyList.draw(cv, t, 24, 48, 1552, B - 48, runs.length, 92, (i, y) => {
                const r = runs[i], sl = r.slope || {}, cf = r.air && G.isNum(r.air.cf) ? r.air.cf : null;
                G.card(cv, 24, y, 1552, 82);
                // (a window no longer set, e.g. an earlier custom one: named from its key, '80-180' / '50-120mph')
                const keys = order.filter((k) => r.result && r.result[k] !== undefined).concat(Object.keys(r.result || {}).filter((k) => !names[k] && /^\d+-\d+(mph)?$/.test(k)));
                cv.text(G.when(r.at, mph()), 48, y + 36, 25, t.text, { font: 'bold' });
                cv.text(r.kind === 'roll' ? 'Rolling' : r.rollout ? 'Launch, rollout' : 'Launch', 48, y + 65, 21, G.tone(t, r.kind === 'roll' ? 'rolling' : 'launch'));
                const step = Math.min(160, 920 / Math.max(1, keys.length));
                keys.forEach((k, j) => {
                    const fl = flatOn() ? flatOf(k, r.result[k], sl[k], r.trap && r.trap[k]) : r.result[k], base = fl === null ? r.result[k] : fl;
                    // * : shown as measured (its slope or air isn't known)
                    const star = fl === null || (sae && cf === null), x = 310 + j * step;
                    cv.text(secs(sae && cf !== null ? Weather.correctTime(base, cf, isDist(k)) : base) + (star ? ' *' : ' s'), x, y + 38, 27, star ? t.dim : t.text, { font: 'bold' });
                    G.put(cv, names[k] || (/mph$/.test(k) ? k.replace(/mph$/, ' mph') : k + ' km/h'), x, y + 65, 20, step - 12, t.dim);
                });
                const vd = r.valid, right = { align: 'right', font: 'bold' };
                if (vd) { const [word, wc] = saying(vd, r.slopeAll, t); cv.text(word, 1552, y + 36, 24, wc, right); }
                const pct = G.isNum(r.slopeAll) ? r.slopeAll : null;
                const note = [pct !== null ? 'slope ' + pctS(pct) : null, G.isNum(r.top) ? 'top ' + Math.round(V(r.top)) : null].filter(Boolean).join(', ');
                G.put(cv, note, 1552, y + 65, 20, 310, t.dim, { align: 'right' });
            });
        }
        ctx.onScroll((dy) => page === 3 && historyList.scroll(dy));

        async function render() {
            const t = ctx.theme();
            const cv = G.backdrop(ctx.canvas(W, H).clear(t.bg), t);
            if (page < 2) drawRun(cv, t, page === 1); else if (page === 2) drawBest(cv, t); else drawHistory(cv, t);
            header(cv, t);
            await ui.image('MAIN_GFX', cv);
        }

        /* ---------- buttons ---------- */
        let clearArmed = null;
        const actionLabel = () => ui.text('BTN_ACTION', page < 2 ? 'Reset run' : clearArmed ? 'Yes, clear' : 'Reset best');
        const go = (p) => { page = (p + PAGES.length) % PAGES.length; actionLabel(); return render(); };
        ui.onClick('BTN_PAGE', () => go(page + 1));
        ui.onClick('BTN_PREV', () => go(page - 1));
        ctx.onTab((i) => i !== page && go(i));
        // Reset run (Standing / Rolling) / Reset best, pressed twice (Best times, History): on the page, or the bar's button
        function act() {
            // Reset run: the timers, and with them the last runs' verdict, air and details (and new-best marks: { raw, std })
            if (page < 2) {
                timer.reset(); roll.reset(); peakG = 0; rollPeak = 0;
                lastNewBest = noBest(); rollNewBest = noBest(); standSlope = {}; rollSlope = {};
                standRec = null; rollRec = null; rollAir = {}; liveShifts = null;
                return render();
            }
            if (!clearArmed) {
                clearArmed = setTimeout(() => { clearArmed = null; actionLabel(); }, 5000);
                return actionLabel();
            }
            clearTimeout(clearArmed); clearArmed = null;
            store.best = {}; store.bestStd = {}; store.bestFlat = {}; store.bestFlatStd = {}; store.runs = []; save();
            log.info('best times cleared');
            actionLabel();
            return render();
        }
        ui.onClick('BTN_ACTION', act);
        ctx.hideButton('BTN_ACTION');

        // every screen refresh (60 fps) with the GPU renderer; 8 fps in software (PNG frames)
        /**
         * Settings > Results as QR: the best times and the latest runs as plain text a phone camera reads (kit/qrlog.js
         * plainPages), to share without SSH. Demo runs say so.
         */
        function resultsText() {
            const qrDate = (ms) => G.stamp(ms, mph());
            const lab = (k) => (D[k] && D[k].label) || k.replace(/mph$/, ' mph').replace(/^(\d+-\d+)$/, '$1 km/h');
            const out = ['Best times' + (store === saved ? '' : ' (demo data)')];
            const keys = Object.keys(store.best).sort();
            if (!keys.length) out.push('none yet');
            keys.forEach((k) => {
                const b = store.best[k];
                out.push(lab(k.replace(/@ro$/, '')) + (/@ro$/.test(k) ? ' (rollout)' : '') + ': ' + b.s.toFixed(2) + ' s' + (G.isNum(b.trap) && isDist(k.replace(/@ro$/, '')) ? ', ' + Math.round(V(b.trap)) + ' ' + vU() : '') + ', ' + qrDate(b.at));
            });
            (store.runs || []).slice(0, 8).forEach((r, i) => {
                if (!i) out.push('', 'Latest runs');
                const res = Object.keys(r.result || {}).map((k) => lab(k) + ' ' + r.result[k].toFixed(2) + ' s').join(', ');
                out.push(qrDate(r.at) + (r.valid === false ? ' (not valid)' : '') + ': ' + (res || '-'));
            });
            return out.join('\n');
        }
        if (ctx.settingsRow) {
            ctx.settingsRow({
                label: 'Results as QR', value: 'For a phone camera, as plain text',
                open: () => qrLogSheet({ title: 'Results as QR', plain: true, text: resultsText, app: 'Drag Timer', version: ctx.spec.version,
                    help: ['Point the phone camera at the code:', 'it reads as plain text, no app needed.', 'Several pages: one photo each.'] }),
            });
        }
        ctx.loop('MAIN', 8, render);
        settings.onChange((k) => {
            if (['speedUnit', 'distance', 'rollout', 'highSpeed', 'custom', 'customFrom', 'customTo'].indexOf(k) >= 0) { newTimer(); peakG = 0; rollPeak = 0; }
        });
        // the timer state machine needs launch detection even while the screen is hidden;
        // feeding happens in the signal handlers / demo interval, independent of rendering.
        render().then(() => log.info('first frame done')).catch((e) => log.warn('first render: ' + e));
    },
};
