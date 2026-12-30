// From apps/gforce/main.js: exports the app for main.js here instead of running it.
'use strict';
/**
 * G-Force - friction circle for the driver who wants to know how much grip
 * they actually used.
 *
 *   - live dot with fading trail
 *   - grip envelope: the furthest g reached in every direction this session
 *     (the classic g-g diagram shape - fill it out and you're using the car)
 *   - peak accel / brake / left / right, combined peak, top speed, max rpm
 *   - all-time records saved in data/gforce_records.json
 *   - the last minute saved when it matters (the former Blackbox, #248), off until switched on (Settings > Save the
 *     last minute): then, with the car (app.json autostart), the last 60 s are kept in memory ten times a second and
 *     saved, with 15 s after, as a CSV file on a hard stop, through a Sport stretch, at full power (off by default) or
 *     with Save last 60 s (recorder.js); Last minute, Recordings and Replay show them (bbview.js). While it is off the
 *     background part watches nothing and writes nothing. Reads only what the car sends anyway; nothing is asked of
 *     or written to any control unit.
 *
 * Small spikes (kerbs, potholes) are filtered with a 150 ms moving average.
 */
const fs = require('fs');
const path = require('path');
const mgu = require('./kit/mgu');
const { withAlpha } = require('./kit/canvas');
const G = require('./look');
const { qrLogSheet } = require('./kit/qrlog');
const { t: translate } = require('./kit/i18n');
const Car = require('./kit/car');
const { Recorder, Triggers, RATE_MS } = require('./recorder');
const BB = require('./bbview');
const Store = require('./store');
const Clock = require('./clock');
const { SpeedGate, FASTEST_KMH } = require('./plausible');

const W = 1600, H = 520;
const MPH = 1.609344;
const SECT = 48;
const GO = '#2fd27a';
const G0 = 9.80665;
const TABS = ['G-Force', 'Records', 'Recorder', 'Replay'];
const RATES = [0.25, 1, 4];

/** The driving mode (FES actualValueModeDrivingExperience, a name or a wire number, as Redline reads it). */
function modeOf(raw) {
    if (raw === undefined || raw === null) return null;
    const n = Number(raw);
    if (!isNaN(n) && String(raw).trim() !== '') {
        return (n >= 1 && n <= 3) || n === 15 || n === 16 || n === 23 || n === 28 ? 'sport'
            : n >= 17 && n <= 22 ? 'hybrid' : (n >= 4 && n <= 6) || n === 10 ? 'comfort' : n >= 7 && n <= 9 ? 'eco' : null;
    }
    const s = String(raw).toUpperCase();
    return /SPORT|BOOST/.test(s) ? 'sport' : /HYBRID|ELECTRIC|BATTERY/.test(s) ? 'hybrid' : /ADAPTIV|COMFORT|TRAFFIC/.test(s) ? 'comfort' : /ECO/.test(s) ? 'eco' : null;
}

/* With or without the screen (autostart): the recordings. Setting "Save the last minute" off (the default): nothing
 * is watched, nothing runs and nothing is written; it starts when the setting is switched on and stops when it is off. */
async function background(bg) {
    const { settings, signals, log } = bg;
    const v = { rpm: null, speed: null, gLong: null, gLat: null, torque: null, oil: null, coolant: null, mode: null };
    const sc = (raw, f, o, bad) => (typeof raw === 'number' && raw !== bad ? raw * f + o : null);
    const watch = (iface, h) => (signals && signals.watch ? Promise.resolve(signals.watch(iface, '1', h, log)).catch((e) => { log.warn('recordings: ' + iface + ': ' + (e && e.message || e)); return null; }) : Promise.resolve(null));
    const rec = new Recorder({ dir: path.join(bg.dataDir, 'recordings'), keep: () => settings.get('bbKeep'),
        onSaved: (e) => log.info('recordings: saved ' + e.file + ' (' + Math.round(e.ms / 1000) + ' s' + (e.error ? ', ' + e.error : '') + ')') });
    const state = { seen: false, kw: null, peakKw: settings.get('bbPeakKw') || 0, powerStable: false };
    let timer = null, subs = [], trig = null;
    const start = () => {
        if (timer) return;
        Object.keys(v).forEach((k) => { v[k] = null; });
        subs = [
            watch('de.bmw.infotainment.vehicle.CDS', {
                statusEngineSpeed2: (x) => { v.rpm = sc(x && x.actualValueRPMEngineCrankshaft, 0.25, 0, 65535); },
                statusEngineTemperature: (x) => { v.oil = sc(x && x.temperatureEngineOilDrive, 1, -48, 255); v.coolant = sc(x && x.temperatureEngineDrive, 1, -48, 255); },
            }),
            watch('de.bmw.infotainment.vehicle.Vehicle2', { statusCarSpeed2: (x) => { v.speed = sc(x && x.speedVehicleCentreOfGravity, 0.015625, 0, 65535); } }),
            watch('de.bmw.infotainment.vehicle.CDS2', {
                statusLongitudinalAccelerationMassCenter: (x) => { const a = sc(x && x.longitudinalAccelerationCentreOfGravity, 0.002, -65, 65535); v.gLong = a === null ? null : a / G0; },
                statusLateralAccelerationMassCenter: (x) => { const a = sc(x && x.lateralAccelerationCentreOfGravity, 0.002, -65, 65535); v.gLat = a === null ? null : a / G0; },
            }),
            watch('de.bmw.infotainment.drivingexcitement.FES', {
                statusActualValueTorque2: (x) => { const raw = x && x.actualValueTorqueCrankshaft; v.torque = typeof raw === 'number' && raw < 4095 ? raw * 0.5 - 1023.5 : null; },
                statusFESVehicleDynamicSwitchHMI: (x) => { const m = modeOf(x && x.actualValueModeDrivingExperience); if (m) v.mode = m; },
            }),
        ];
        // a hard stop held for 0.2 s, full power once the car's peak is learned, a Sport stretch (recorder.js Triggers)
        trig = new Triggers({ rec, settings, now: Date.now() });
        timer = setInterval(() => {
            if (!state.seen && (G.isNum(v.speed) || G.isNum(v.rpm))) state.seen = true;
            const now = Date.now(), out = trig.step(v, now);
            if (G.isNum(out.brake)) log.info('recordings: hard stop ' + out.brake.toFixed(2) + ' g');
            if (G.isNum(out.power)) log.info('recordings: full power ' + Math.round(out.power) + ' kW');
            state.kw = trig.kw; state.peakKw = trig.power.peak; state.powerStable = trig.power.stable(now);
        }, RATE_MS);
        if (timer.unref) timer.unref();
        log.info('recordings: on');
    };
    const stop = () => {
        if (!timer) return;
        clearInterval(timer); timer = null; trig = null;
        rec.flush();
        subs.forEach((p) => p.then((w) => w && w.shutdown && w.shutdown()).catch(() => {}));
        subs = [];
        Object.keys(v).forEach((k) => { v[k] = null; });
        state.kw = null;
        log.info('recordings: off');
    };
    if (settings.get('bbRecord')) start();
    if (settings.onChange) settings.onChange((k, val) => { if (k === 'bbRecord') { if (val) start(); else stop(); } });
    process.on('exit', () => rec.flush());
    return { rec, v, state, on: () => !!timer };
}

module.exports = {
    background,
    async start(ctx) {
        const { ui, settings, log } = ctx;
        const car = new Car(ctx, ['accel', 'speed', 'rpm']);

        const FILE = path.join(ctx.dataDir, 'gforce_records.json');
        const rec = {};
        const readSaved = () => { try { Object.assign(rec, JSON.parse(fs.readFileSync(FILE, 'utf8'))); if (rec.vmax && !(rec.vmax.v <= FASTEST_KMH)) delete rec.vmax; } catch (e) { /* first start */ } };
        readSaved();
        const demoRec = {};
        let saveTimer = null;
        const saveNow = () => { clearTimeout(saveTimer); saveTimer = null; try { Store.write(FILE, JSON.stringify(rec)); } catch (e) { log.warn('save: ' + e); } };
        const saveSoon = () => { if (!saveTimer) saveTimer = setTimeout(saveNow, 5000); };
        // shutdown exits 200 ms after MainApp asks (kit mgu.js): a record still waiting for its 5 s goes now
        process.on('exit', () => { if (saveTimer) saveNow(); });
        // the old G-Force's records and recordings were added to the files (oldhistory.js)
        if (ctx.onHistory) ctx.onHistory({ save: () => { if (saveTimer) saveNow(); }, load: () => { readSaved(); if (bb.rec) bb.rec.load(); } });

        /* ---------- session ---------- */
        let S;
        const newSession = () => {
            S = { start: Date.now(), env: new Array(SECT).fill(0), peak: { acc: 0, brk: 0, left: 0, right: 0, comb: 0 }, vmax: 0, rpmMax: 0, over05: 0, trail: [], lastT: 0 };
        };
        newSession();
        const smooth = [];
        let rawSpeed = null;
        const gate = new SpeedGate((t, v) => { if (v <= FASTEST_KMH) S.vmax = Math.max(S.vmax, v); });
        let cur = { lat: null, long: null };

        car.onSample((d, t) => {
            if (!G.isNum(d.gLong)) return;
            // a road car can't exceed ~3 g: anything above is a bad sample, not a record
            if (Math.abs(d.gLong) > 3 || (G.isNum(d.gLat) && Math.abs(d.gLat) > 3)) return;
            const lat0 = G.isNum(d.gLat) ? (settings.get('flipLat') ? -d.gLat : d.gLat) : 0;
            smooth.push([t, lat0, d.gLong]);
            while (smooth.length && t - smooth[0][0] > 150) smooth.shift();
            const lat = smooth.reduce((a, s) => a + s[1], 0) / smooth.length, long = smooth.reduce((a, s) => a + s[2], 0) / smooth.length;
            cur = { lat, long };
            const dt = S.lastT ? Math.min(250, t - S.lastT) : 0; S.lastT = t;
            const comb = Math.sqrt(lat * lat + long * long);
            const p = S.peak;
            p.acc = Math.max(p.acc, long); p.brk = Math.max(p.brk, -long);
            p.left = Math.max(p.left, lat); p.right = Math.max(p.right, -lat); p.comb = Math.max(p.comb, comb);
            if (comb > 0.5) S.over05 += dt / 1000;
            // envelope sector: angle of (lat, long), 0 = accel (up), clockwise
            const a = (Math.atan2(lat, long) * 180 / Math.PI + 360) % 360;
            const si = Math.floor(a / (360 / SECT)) % SECT;
            S.env[si] = Math.max(S.env[si], comb);
            // (one wrong reading isn't a top speed: it would stay the record for good)
            if (G.isNum(d.speed) && d.speed !== rawSpeed) { rawSpeed = d.speed; gate.take(t, d.speed); }
            if (G.isNum(d.rpm)) S.rpmMax = Math.max(S.rpmMax, d.rpm);
            S.trail.push([t, lat, long]);
            const keep = settings.get('trail') * 1000;
            while (S.trail.length && t - S.trail[0][0] > keep) S.trail.shift();
            // all-time records
            const R = d.demo ? demoRec : rec;
            let changed = false;
            [['acc', p.acc], ['brk', p.brk], ['left', p.left], ['right', p.right], ['comb', comb], ['vmax', S.vmax]].forEach(([k, v]) => {
                if (v > ((R[k] && R[k].v) || 0) + 1e-3) { R[k] = { v, at: Clock.wall(Date.now()) }; changed = true; }
            });
            if (changed && R === rec) saveSoon();
        }, () => { newSession(); smooth.length = 0; });

        /* ---------- drawing ---------- */
        let page = 0;
        const mph = () => settings.get('speedUnit') === 'mph';
        const V = (k) => (mph() ? k / MPH : k);
        const recList = G.list();

        function circle(cv, t, cx, cy, r) {
            const max = settings.get('scale'), c = G.tone(t, 'gforce'), white = (a) => withAlpha('#ffffff', a);
            cv.circle(cx, cy, r, white(0.04));
            for (let ring = 0.5; ring <= max + 1e-6; ring += 0.5) {
                const rr = (ring / max) * r;
                cv.arc(cx, cy, rr - 1, rr + 1, 0, 360, white(ring > max - 0.01 ? 0.35 : 0.16));
                cv.text(ring.toFixed(1), cx + rr * 0.7071 + 6, cy - rr * 0.7071 - 4, 21, t.dim);
            }
            cv.line(cx - r, cy, cx + r, cy, 2, white(0.12));
            cv.line(cx, cy - r, cx, cy + r, 2, white(0.12));
            const flipLong = settings.get('flipLong');      // brake on top, accel at the bottom (issue #62)
            const ySign = flipLong ? 1 : -1;
            const P = (lat, lon) => [cx - G.clamp(lat / max, -1.04, 1.04) * r, cy + ySign * G.clamp(lon / max, -1.04, 1.04) * r];
            // the most grip used in each direction (left = positive lat drawn to the left)
            const pts = S.env.map((g, i) => { const a = (i + 0.5) * (360 / SECT) * Math.PI / 180; return P(Math.sin(a) * g, Math.cos(a) * g); });
            if (S.env.some((g) => g > 0.05)) pts.forEach((p, i) => { const q = pts[(i + 1) % pts.length]; cv.line(p[0], p[1], q[0], q[1], 4, withAlpha(c, 0.8)); });
            const tr = S.trail, n = tr.length;
            tr.forEach((s, i) => { if (i % 2) return; const [x, y] = P(s[1], s[2]); cv.circle(x, y, 5, white(0.05 + 0.4 * (i / n))); });
            if (G.isNum(cur.long)) { const [x, y] = P(cur.lat, cur.long); cv.circle(x, y, 26, withAlpha(c, 0.35)); cv.circle(x, y, 15, t.text); }
            const o = { align: 'center' }, [top, low] = flipLong ? ['Braking', 'Accelerating'] : ['Accelerating', 'Braking'];
            cv.text(top, cx, cy - r - 14, 23, t.dim, o);
            cv.text(low, cx, cy + r + 32, 23, t.dim, o);
        }

        function drawLive(cv, t) {
            const R = car.data().demo ? demoRec : rec, B = G.bottom(cv), c = G.tone(t, 'gforce'), H = B - 48, d = car.data();
            /* left: the circle */
            const r = Math.floor((H - 96) / 2), lw = 2 * r + 90;
            G.card(cv, 24, 48, lw, H, undefined, c);
            circle(cv, t, 24 + lw / 2, 48 + H / 2 - 6, r);

            /* middle: now (numbers at the G-force display rate, the dot at full rate) */
            const x = 24 + lw + G.GAP, w = 452, gms = 1000 / (settings.get('gRate') || 10);
            const hl = G.hold('glat', cur.lat, gms), hg = G.hold('glong', cur.long, gms), ok = G.isNum(hg), comb = ok ? Math.sqrt(hl * hl + hg * hg) : null;
            G.card(cv, x, 48, w, H);
            cv.text('Right now', x + 24, 88, 25, t.dim);
            G.big(cv, t, x + 20, 214, G.fmt(comb, 2), 'g', 150, ok ? t.text : t.dim);
            const bar = (y, label, v, peak) => {
                cv.text(label, x + 24, y, 25, t.text, { font: 'bold' });
                cv.text(G.isNum(v) ? Math.abs(v).toFixed(2) + ' g' : '--', x + w - 24, y, 25, t.text, { font: 'bold', align: 'right' });
                const max = settings.get('scale'), W0 = w - 48, f = (q) => W0 * G.clamp(q / max, 0, 1);
                G.slant(cv, x + 24, y + 14, W0, 22, withAlpha('#ffffff', 0.14), 8);
                const g = G.isNum(v) ? G.smooth('gbar' + y, Math.abs(v)) : 0;
                if (g > 0.01) { const fw = Math.max(18, f(g)); G.slant(cv, x + 24, y + 14, fw, 22, c, 8); G.slant(cv, x + 24 + fw - 16, y + 14, 16, 22, t.text, 8); }
                if (peak > 0.02) G.slant(cv, x + 24 + f(peak) - 10, y + 10, 14, 30, G.tone(t, 'replay'), 9);
            };
            const e = (H - 458) / 3;
            bar(278 + e, !ok || Math.abs(hl) < 0.03 ? 'Cornering' : hl > 0 ? 'Turning left' : 'Turning right', hl, hl >= 0 ? S.peak.left : S.peak.right);
            bar(358 + 2 * e, !ok || Math.abs(hg) < 0.03 ? 'Speeding up' : hg > 0 ? 'Speeding up' : 'Braking', hg, hg >= 0 ? S.peak.acc : S.peak.brk);
            cv.fillRect(x + 24, B - 72, w - 48, 1, withAlpha('#ffffff', 0.12));
            cv.text(G.fmt(V(G.hold('speed', d.speed, gms)), 0) + (mph() ? ' mph' : ' km/h'), x + 24, B - 28, 26, t.dim);
            cv.text('Top ' + Math.round(V(S.vmax)) + (mph() ? ' mph' : ' km/h'), x + w - 24, B - 28, 26, t.dim, { align: 'right' });

            /* right: this drive's peaks */
            const px = x + w + G.GAP, pw = G.X1 - px, tw = (pw - G.GAP) / 2, th = (H - 72 - 2 * G.GAP) / 2;
            [['Launch', 'acc'], ['Braking', 'brk'], ['Left', 'left'], ['Right', 'right']].forEach(([label, k], i) => {
                const v = S.peak[k], rc = R[k], isRec = rc && v > 0.05 && Math.abs(rc.v - v) < 1e-3, tx = px + (i % 2) * (tw + G.GAP), ty = 48 + Math.floor(i / 2) * (th + G.GAP);
                G.card(cv, tx, ty, tw, th);
                cv.text(label, tx + 22, ty + 40, 25, t.dim);
                G.big(cv, t, tx + 20, ty + th / 2 + 34, v > 0.005 ? v.toFixed(2) : '--', 'g', 72, v > 0.005 ? t.text : withAlpha(t.dim, 0.6));
                if (isRec) cv.text('Record', tx + 22, ty + th - 22, 23, G.GO, { font: 'bold' }); else if (rc) cv.text('Record ' + rc.v.toFixed(2), tx + 22, ty + th - 22, 23, t.dim);
            });
            G.card(cv, px, B - 72, pw, 72);
            cv.text('Peak ' + (S.peak.comb ? S.peak.comb.toFixed(2) + ' g' : '--'), px + 22, B - 27, 25, t.text, { font: 'bold' });
            G.button(cv, t, G.X1 - 12 - 200, B - 60, 200, 48, 'Reset peaks', act, { key: 'reset', confirm: true });
        }

        function drawRecords(cv, t) {
            const R = car.data().demo ? demoRec : rec, B = G.bottom(cv), foot = B - 72, tw = (1552 - 2 * G.GAP) / 3, th = (foot - 48) / 2 - G.GAP;
            [['acc', 'Hardest launch'], ['brk', 'Hardest braking'], ['comb', 'Most g'], ['left', 'Hardest left'], ['right', 'Hardest right'], ['vmax', 'Top speed']].forEach(([k, label], i) => {
                const r = R[k], sp = k === 'vmax';
                G.tile(cv, t, 24 + (i % 3) * (tw + G.GAP), 48 + Math.floor(i / 3) * (th + G.GAP), tw, th, { label, value: r ? (sp ? String(Math.round(V(r.v))) : r.v.toFixed(2)) : null, unit: sp ? (mph() ? 'mph' : 'km/h') : 'g', sub: r ? G.day(r.at, mph()) : 'Not yet' });
            });
            G.card(cv, 24, foot, 1552, 72);
            cv.text('Your best ever, kept until you erase them.', 48, foot + 45, 24, t.dim);
            G.button(cv, t, G.X1 - 12 - 260, foot + 12, 260, 48, clearArmed ? 'Sure? Erase all' : 'Erase all records', act, { key: 'clear', color: clearArmed ? t.crit : null, primary: !!clearArmed });
        }

        function header(cv, t) {
            const busy = bb.rec && !bbDemo() && bb.rec.busy();
            G.frame(cv, t, TABS, page, [car.data().demo && { text: 'DEMO' }, busy && { text: 'SAVING', color: t.crit }]);
        }

        /* ---------- the last minute: recordings and replay (the former Blackbox, #248) ---------- */
        const bb = ctx.background || await background(ctx);
        const bbSt = bb.state || { seen: true };
        // the chosen recording is held by what it is, not by its place in the list: a new one saved meanwhile (it goes on
        // top) or the oldest removed leaves it chosen, also during a replay. pinWait: Save last 60 s was pressed, the
        // newest is shown until that recording is saved, then it is the chosen one.
        let sel = 0, pin = null, pinWait = false;
        const keyOf = (e) => (e ? e.at + ':' + e.kind : null);
        function choose(l) {
            const i = pin === null ? -1 : l.findIndex((e) => keyOf(e) === pin);
            if (i >= 0) { sel = i; pinWait = false; return; }
            if (pinWait && !bbDemo() && bb.rec.busy()) { sel = 0; return; }
            pinWait = false;
            sel = Math.min(sel, Math.max(0, l.length - 1));
            pin = keyOf(l[sel]);
        }
        const cache = new Map();
        // demo recordings when the car's own data is demo (no car), as the G-force page
        const bbDemo = () => settings.get('demo') === 'on' || (settings.get('demo') !== 'off' && !bbSt.seen && !!car.data().demo);
        const demoList = makeDemo();
        const bbList = () => (bbDemo() ? demoList : bb.rec.list());
        function detail(e) {
            if (!e) return null;
            if (e.data) return { rows: e.data, sum: BB.summary(e.data, e.at) };
            if (cache.has(e.file)) return cache.get(e.file);
            let d;
            try { const rows = BB.parseCsv(fs.readFileSync(path.join(bb.rec.dir, e.file), 'utf8')); d = { rows, sum: BB.summary(rows, e.at) }; }
            catch (err) { d = { rows: [], sum: BB.summary([], e.at), error: String(err && err.message || err) }; }
            cache.set(e.file, d);
            if (cache.size > 6) cache.delete(cache.keys().next().value);
            return d;
        }
        function liveRows(now) {
            if (bbDemo()) { const out = []; for (let ms = now - 60000; ms <= now; ms += 200) out.push(demoAt(ms)); return out; }
            return bb.rec.ring.map((r) => ({ t: r[0], rpm: r[1], speed: r[2], gLong: r[3], gLat: r[4], torque: r[5] }));
        }
        /* Replay: the chosen recording played back, slower or faster. pos = seconds from the moment it was saved for. */
        const rp = { key: null, pos: 0, x0: 0, x1: 0, playing: false, rate: 0.25, last: 0 };
        // the time played so far is counted at the speed it played at, before a press changes anything
        const advance = (now) => {
            if (rp.playing) { rp.pos += (now - rp.last) / 1000 * rp.rate; if (rp.pos >= rp.x1) { rp.pos = rp.x1; rp.playing = false; } }
            rp.last = now;
        };
        const replayPlay = () => {
            page = 3; advance(Date.now());
            if (!rp.playing && rp.pos >= rp.x1 - 0.05) rp.pos = rp.x0;
            rp.playing = !rp.playing; rp.last = Date.now(); actionLabel();
            return render();
        };
        const replayRate = (r) => { advance(Date.now()); rp.rate = r || RATES[(RATES.indexOf(rp.rate) + 1) % RATES.length]; page = 3; actionLabel(); return render(); };
        const replayStart = () => { rp.pos = rp.x0; rp.last = Date.now(); page = 3; actionLabel(); return render(); };
        ui.onClick('BTN_PLAY', replayPlay);
        ui.onClick('BTN_RATE', () => replayRate());
        ui.onClick('BTN_START', replayStart);
        function replayState(l, now) {
            const e = l[sel], d = detail(e), rows = d ? d.rows : [];
            const key = e ? e.at + ':' + e.kind : null;
            if (key !== rp.key) {
                rp.key = key; rp.playing = false;
                rp.x0 = rows.length ? (rows[0].t - e.at) / 1000 : 0;
                rp.x1 = rows.length ? (rows[rows.length - 1].t - e.at) / 1000 : 0;
                rp.pos = rp.x0;
            }
            advance(now);
            return { e, d, rows, pos: rp.pos, x0: rp.x0, x1: rp.x1, playing: rp.playing, rate: rp.rate, rates: RATES,
                play: replayPlay, setRate: replayRate, start: replayStart };
        }
        /** Recorder: the last minute, and what saves it, switched here. */
        function drawRecorder(cv, t) {
            const now = Date.now(), demo = bbDemo(), B = G.bottom(cv), v = demo ? demoAt(now) : bb.v, on = !!settings.get('bbRecord'), busy = !demo && bb.rec.busy();
            const lw = 980, limit = settings.get('bbBrakeG') || 0.7;
            G.card(cv, 24, 48, lw, B - 48);
            G.heading(cv, t, 'The last 60 seconds', 48, 90);
            if (on || demo) BB.charts(cv, t, 30, 104, lw - 24, B - 104 - 12, liveRows(now), { x0: -60, x1: 0, zero: now, brakeG: limit, mph: mph(), empty: 'Waiting for the car' });
            if (!on) {
                if (demo) cv.roundRect(24, 48, lw, B - 48, 14, withAlpha(t.bg, 0.8));
                const cx = 24 + lw / 2, y = 48 + (B - 48) / 2 - 70;
                cv.text('The recorder is off', cx, y, 40, t.text, { align: 'center', font: 'bold' });
                cv.text('Turn it on and the last minute of driving is always ready to save and replay.', cx, y + 46, 25, t.dim, { align: 'center' });
                if (cv.own) G.button(cv, t, cx - 150, y + 82, 300, 72, 'Turn it on', () => { settings.set('bbRecord', true, 'user'); return render(); }, { key: 'rec-on', primary: true, color: G.GO });
                else cv.text('Settings, Save the last minute', cx, y + 100, 25, t.text, { align: 'center' });
            }
            const x = 24 + lw + G.GAP, w = G.X1 - x, rows = 4, foot = 76, h = (B - 48 - foot - rows * 10) / rows;
            const flip = (k) => () => { settings.set(k, !settings.get(k), 'user'); return render(); };
            [['Recorder', on ? 'Always keeps the last minute' : 'Nothing is read or kept', 'bbRecord'], ['Save hard stops', 'Harder than ' + limit.toFixed(1) + ' g' + (G.isNum(v.gLong) && on ? ', now ' + Math.max(0, -v.gLong).toFixed(2) : ''), 'bbBrake'],
                ['Save full power', 'Close to the most power seen', 'bbPower'], ['Save Sport driving', 'The whole time Sport is on', 'bbSport']]
                .forEach(([title, note, k], i) => G.toggle(cv, t, x, 48 + i * (h + 10), w, h, title, note, !!settings.get(k), flip(k), 'sw-' + k, i > 0 && !on));
            if (busy) G.status(cv, t, x, B - foot, w, foot, 'Saving...', t.crit, true);
            else if (cv.own) G.button(cv, t, x, B - foot, w, foot, 'Save the last minute', act, { key: 'bb-mark', primary: true, color: G.tone(t, 'replay'), busy: !on && !demo });
        }

        /** Replay: the saved recordings on the left, the chosen one played on the right. */
        function drawReplay(cv, t) {
            const now = Date.now(), l = bbList(), B = G.bottom(cv), c = G.tone(t, 'replay');
            choose(l);
            if (!l.length) {
                G.empty(cv, t, 24, 48, 1552, B - 48, 'No recordings yet', [settings.get('bbRecord') ? 'Drive: hard stops are saved by themselves, or save the last minute yourself.' : 'Turn on the recorder to save and replay your driving.']);
                G.button(cv, t, 650, B - 110, 300, 72, 'Open recorder', () => go(2), { key: 'to-rec', primary: true, color: c });
                return;
            }
            const lw = 400, KIND_COLOUR = { brake: t.crit, power: t.warn, sport: G.tone(t, 'gforce'), mark: G.GO };
            recList.draw(cv, t, 24, 48, lw, B - 48, l.length, 88, (i, y, whole) => {
                const e = l[i];
                G.card(cv, 24, y, lw, 78, i === sel ? 0.18 : 0.07);
                if (i === sel) cv.roundRect(24, y + 14, 6, 50, 3, c);
                cv.circle(60, y + 39, 9, KIND_COLOUR[e.kind] || t.dim);
                cv.text(BB.KIND[e.kind] || e.kind, 86, y + 34, 25, t.text, { font: 'bold' });
                cv.text(G.when(e.at, mph()), 86, y + 62, 21, t.dim);
                cv.text(Math.round(e.ms / 1000) + ' s', 24 + lw - 18, y + 47, 21, t.dim, { align: 'right' });
                if (cv.own && whole) cv.target(24, y, lw, 78, () => { sel = i; pin = keyOf(e); pinWait = false; return render(); }, 'rec' + i, 14);
            });
            const s = replayState(l, now), e = s.e, x = 24 + lw + 24, w = G.X1 - x, foot = B - 84, side = 300;
            G.card(cv, x, 48, w, B - 48);
            G.heading(cv, t, BB.KIND[e.kind] || e.kind, x + 24, 92, 30);
            const sum = s.d.sum;
            const facts = [G.isNum(sum.vmax) ? 'Top ' + Math.round(V(sum.vmax)) + (mph() ? ' mph' : ' km/h') : null, G.isNum(sum.brake) && sum.brake < 0 ? 'hardest stop ' + (-sum.brake).toFixed(2) + ' g' : null, G.isNum(sum.gMax) ? 'most ' + sum.gMax.toFixed(2) + ' g' : null].filter(Boolean).join(',  ');
            G.put(cv, facts, G.X1 - 24, 92, 23, 700, t.dim, { align: 'right' });
            if (!s.rows.length) { cv.text('This recording can\'t be read', x + w / 2, 280, 28, t.dim, { align: 'center' }); return; }
            const tc = e.at + s.pos * 1000, q = BB.rowAt(s.rows, tc);
            BB.charts(cv, t, x + 4, 106, w - side - 20, foot - 106 - 8, s.rows, { x0: s.x0, x1: s.x1, zero: e.at, marker: 0, cursor: s.pos, lat: true, mph: mph() });
            // what the car did at the cursor
            const vx = G.X1 - side, kw = G.isNum(q.torque) && G.isNum(q.rpm) ? Math.max(0, q.torque * q.rpm / 9549) : null, hp = mph() ? 1.34102 : 1, step = (foot - 116) / 5;
            [['Speed', G.fmt(V(q.speed), 0), mph() ? 'mph' : 'km/h'], ['Engine', G.fmt(q.rpm, 0), 'rpm'], ['Power', G.isNum(kw) ? String(Math.round(kw * hp)) : '--', mph() ? 'hp' : 'kW'],
                [G.isNum(q.gLong) && q.gLong < 0 ? 'Braking' : 'Speeding up', G.isNum(q.gLong) ? Math.abs(q.gLong).toFixed(2) : '--', 'g'], ['Sideways', G.isNum(q.gLat) ? Math.abs(q.gLat).toFixed(2) : '--', 'g']]
                .forEach(([label, val, u], i) => {
                    const y = 116 + i * step + step / 2 + 12;
                    cv.text(label, vx, y, 23, t.dim);
                    cv.text(u, G.X1 - 24, y, 21, t.dim, { align: 'right' });
                    cv.text(val, G.X1 - 84, y + 2, 40, t.text, { align: 'right', font: 'num' });
                });
            if (cv.own) {
                G.button(cv, t, x + 24, foot, 180, 64, 'From start', s.start, { key: 'rp-start' });
                G.button(cv, t, x + 24 + 180 + G.GAP, foot, 240, 64, s.playing ? 'Pause' : 'Play', s.play, { key: 'rp-play', primary: true, color: c });
                G.segment(cv, t, x + 24 + 420 + 2 * G.GAP, foot, 420, 64, [[0.25, 'Slow'], [1, 'Normal'], [4, 'Fast']].map(([k, label]) => ({ label, on: s.rate === k, key: 'rp-' + k, run: () => s.setRate(k) })));
            } else cv.text('Play, speed and start are in the menu', x + 24, foot + 40, 24, t.dim);
        }
        function recordingsText() {
            const l = bbList(), out = ['Recordings: ' + l.length + (bbDemo() ? ' (demo data)' : '')];
            l.forEach((e) => out.push(G.when(e.at, mph()) + '  ' + (BB.KIND[e.kind] || e.kind) + ', ' + Math.round(e.ms / 1000) + ' s'
                + (G.isNum(e.vmax) ? ', top ' + Math.round(V(e.vmax)) + (mph() ? ' mph' : ' km/h') : '') + (G.isNum(e.gMax) ? ', peak ' + e.gMax.toFixed(2) + ' g' : '') + '  ' + (e.file || 'demo')));
            out.push('', 'The files: the app\'s data folder, recordings/');
            return out.join('\n');
        }

        async function render() {
            const t = ctx.theme(), cv = G.backdrop(ctx.canvas(W, H).clear(t.bg), t);
            [drawLive, drawRecords, drawRecorder, drawReplay][page](cv, t);
            header(cv, t);
            await ui.image('MAIN_GFX', cv);
        }

        let clearArmed = null;
        // the bar's action button does each page's one job
        const ACTIONS = ['Reset peaks', null, 'Save the last minute', 'Next recording'];
        const actionLabel = () => ui.text('BTN_ACTION', page === 1 ? (clearArmed ? 'Yes, erase' : 'Erase records') : ACTIONS[page]);
        const go = (i) => { page = (i + TABS.length) % TABS.length; if (page !== 3) rp.playing = false; actionLabel(); return render(); };
        ui.onClick('BTN_PAGE', () => go(page + 1));
        ui.onClick('BTN_PREV', () => go(page - 1));
        ctx.onTab((i) => i !== page && go(i));
        // Reset max (G-force) / Delete all, pressed twice (Records) / Save last 60 s / Next recording: on the page, or the bar's button
        function act() {
            if (page === 0) { newSession(); return render(); }
            if (page === 2) {
                if (bbDemo()) { demoList.unshift(demoEntry('mark', Date.now() - 15000)); pin = keyOf(demoList[0]); }
                else if (settings.get('bbRecord')) {
                    // a recording already being taken goes on and is the one that gets saved
                    bb.rec.event('mark');
                    const o = bb.rec.open;
                    pin = o ? o.at + ':' + o.kind : null; pinWait = !!o;
                }
                sel = 0; return go(3);
            }
            if (page === 3) {
                const l = bbList();
                choose(l);
                sel = l.length ? (sel + 1) % l.length : 0; pin = keyOf(l[sel]); pinWait = false;
                return render();
            }
            if (!clearArmed) { clearArmed = setTimeout(() => { clearArmed = null; actionLabel(); }, 5000); return actionLabel(); }
            clearTimeout(clearArmed); clearArmed = null;
            const R = car.data().demo ? demoRec : rec;
            Object.keys(R).forEach((k) => delete R[k]);
            if (R === rec) saveSoon();
            actionLabel(); return render();
        }
        ui.onClick('BTN_ACTION', act);
        // (on the pages where the app runs the screen)
        ['BTN_ACTION', 'BTN_PLAY', 'BTN_RATE', 'BTN_START'].forEach((b) => ctx.hideButton(b));
        ctx.onScroll((dy) => page === 3 && recList.scroll(dy));
        // every screen refresh (60 fps) with the GPU renderer; 10 fps in software (PNG frames)
        /** Settings > Results as QR: the all-time records and this session as plain text a phone camera reads (kit/qrlog.js). */
        function resultsText() {
            const qrDate = (ms) => G.stamp(ms, mph());
            const R = car.data().demo ? demoRec : rec, out = ['Records' + (R === rec ? '' : ' (demo data)')];
            const g = (x) => (x && G.isNum(x.v) ? x.v.toFixed(2) + ' g, ' + qrDate(x.at) : '-');
            out.push('Accelerating: ' + g(R.acc), 'Braking: ' + g(R.brk), 'Left: ' + g(R.left), 'Right: ' + g(R.right), 'Combined: ' + g(R.comb));
            if (R.vmax && G.isNum(R.vmax.v)) out.push('Top speed: ' + Math.round(V(R.vmax.v)) + (mph() ? ' mph' : ' km/h') + ', ' + qrDate(R.vmax.at));
            const p = S.peak;
            out.push('', 'This session (' + Math.round((Date.now() - S.start) / 60000) + ' min)',
                'Accelerating ' + p.acc.toFixed(2) + ' g, braking ' + p.brk.toFixed(2) + ' g, left ' + p.left.toFixed(2) + ' g, right ' + p.right.toFixed(2) + ' g',
                'Combined ' + p.comb.toFixed(2) + ' g, over 0.5 g for ' + Math.round(S.over05) + ' s');
            return out.join('\n');
        }
        if (ctx.settingsRow) {
            ctx.settingsRow({ label: 'Recordings as QR', value: 'The saved list, for a phone camera',
                open: () => qrLogSheet({ title: 'Recordings', plain: true, text: recordingsText, app: 'G-Force', version: ctx.spec.version,
                    help: ['Point the phone camera at the code:', 'it reads as plain text, no app needed.', 'The CSV files stay in the car.'] }) });
            ctx.settingsRow({
                label: 'Results as QR', value: 'For a phone camera, as plain text',
                open: () => qrLogSheet({ title: 'Results as QR', plain: true, text: resultsText, app: 'G-Force', version: ctx.spec.version,
                    help: ['Point the phone camera at the code:', 'it reads as plain text, no app needed.', 'Several pages: one photo each.'] }),
            });
        }
        ctx.loop('MAIN', 10, render);
        render().then(() => log.info('first frame done')).catch((e) => log.warn('first render: ' + e));
    },
};

/* Demo (no car, or Settings > Demo data): a made-up drive and three made-up recordings, never saved. */
function demoAt(ms) {
    const s = ms / 1000, p = s % 45;
    let speed = 72 + 30 * Math.sin(s / 11) + 8 * Math.sin(s / 3.7), gLong = 0.12 * Math.cos(s / 11) + 0.06 * Math.cos(s / 3.7);
    // a hard stop from about 20 s into every 45: speed falls by up to 40 km/h and comes back by 40 s
    if (p > 20 && p < 40) speed -= 40 * (p < 25 ? (1 - Math.cos(Math.PI * (p - 20) / 5)) / 2 : (1 + Math.cos(Math.PI * (p - 25) / 15)) / 2);
    if (p > 20 && p < 25) gLong = -0.85 * Math.sin(Math.PI * (p - 20) / 5);
    if (p > 32 && p < 36) gLong = 0.45 * Math.sin(Math.PI * (p - 32) / 4);
    speed = Math.max(0, speed);
    return { t: ms, speed, gLong, gLat: 0.3 * Math.sin(s / 5), rpm: 900 + speed * 27 + Math.max(0, gLong) * 2500, torque: 90 + Math.max(0, gLong) * 420, oil: 98, coolant: 92 };
}
function demoEntry(kind, at) {
    const data = [];
    for (let ms = at - 60000; ms <= at + 15000; ms += 100) data.push(demoAt(ms));
    const sum = BB.summary(data, at);
    return { kind, at, ms: 75000, rows: data.length, vmax: sum.vmax, gMax: sum.gMax, data };
}
function makeDemo() {
    const now = Date.now(), base = now - (now / 1000 % 45) * 1000;
    return [demoEntry('brake', base - 3600000 * 2 + 22000), demoEntry('power', base - 86400000 + 34000), demoEntry('mark', base - 86400000 * 3)];
}
