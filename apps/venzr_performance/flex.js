// From apps/flex_fuel/main.js (MIT, StepwiseCord804: see NOTICE): exports the app for main.js here instead of
// running it, and also reads E% while the Performance menu shows it (glance).
'use strict';
// SPDX-License-Identifier: MIT
/**
 * Flex Fuel - the ethanol content of the fuel (E%), as the engine unit (DME) reports it from a flex fuel kit's
 * sensor (setting "Your tune"; MHD's, bootmod3's, or any kit that feeds the DME: read the same way for every tune).
 *
 *   Ethanol   E% big, on a 0-100 bar with E10 / E30 / E50 / E85 marked; the target; the fuel in the tank; the
 *             last 24 hours
 *   Fill-up   how much E85 and pump fuel (93, ...) take a full tank to the target, from the E% measured now and
 *             the fuel in the tank, in litres or US gallons (setting). Nothing is guessed: no mix until the tank's
 *             size was entered (tank.js: the car reports none), the fuel level and the E% are known
 *   History   E% over the last days (setting), lowest, highest
 *   Source    what each way of reading E% answered (DME identifier 550D, OBD-II PID 52), raw bytes included,
 *             and whether the DME lists PID 52 as supported: which one a tune fills differs, so this page says
 *             which works on this car
 *
 * READ ONLY. It talks to the DME through kit/readonly-diag.js, which refuses everything but reading requests
 * (22 ReadDataByIdentifier, 01 OBD current data, 23 only inside bootmod3's own memory listed below) before they
 * leave the head unit: no writes, no sessions. It reads only while its screen is shown, every few seconds (setting), and stops at once when
 * Stop all (kit/panic.js) is pressed. Close the app while flashing the DME (any diagnostic traffic during a
 * flash is best avoided).
 *
 * Demo: without a diagnostic link (the emulator) it shows sample data, marked DEMO (setting "demo").
 */
const path = require('path');
const mgu = require('./kit/mgu');
const { onParked } = require('./plausible');
const G = require('./look');
const { withAlpha } = require('./kit/canvas');
const { ReadOnlyDiag } = require('./kit/readonly-diag');
const { SOURCES: STANDARD, DME, EthanolReader, ramSource } = require('./ethanol');
const BLK = require('./bm3_blocks');
const { Bm3Finder, hex } = require('./bm3find');
// bootmod3's RAM channel: its address set in bm3_ram.js, or found by bm3find.js (useRam()); asked first
const SET_RAM = (() => { try { return ramSource(require('./bm3_ram')); } catch (e) { return null; } })();
let RAM = SET_RAM;
let SOURCES = RAM ? [RAM].concat(STANDARD) : STANDARD;
const byKey = (key) => SOURCES.filter((s) => s.key === key)[0] || null;
const { plan, unitOf, toUnit, toLitres } = require('./blend');
const { History } = require('./history');
const { TankLearner } = require('./tank');
const Feed = require('./feed');
const { Fills } = require('./fills');

const W = 1600, H = 520;
const PG_E = 0, PG_FILL = 1, PG_SRC = 3, PG_FIND = 4, PG_READY = 5, PG_PULL = 6, PG_ST = 7;
// the tabs and the page each opens (Find: from a button on Sensor)
const TABS = ['Ethanol', 'Fill-up', 'Ready', 'Pull check', 'Stations', 'Sensor'], TAB_PAGES = [PG_E, PG_FILL, PG_READY, PG_PULL, PG_ST, PG_SRC];
const SC = require('./sendcheck');
const ST = require('./stations');
const { Position } = require('./position');
const PG = require('./pullguard');
const parkedWatch = require('./kit/parked').watch;
const HOUR = 3600 * 1000, DAY = 24 * HOUR;
const LOOK_MS = 50 * 1000, LOOK_EVERY_MS = 5 * 60 * 1000;          // the fuel level without the screen: how long, how often while driving
const MARKS = [10, 30, 50, 85];
const NRC = { 0x11: 'service not supported', 0x12: 'not supported', 0x13: 'wrong length', 0x22: 'conditions not correct',
    0x31: 'not supported (out of range)', 0x33: 'access denied', 0x7F: 'not in this session' };

const isNum = (x) => typeof x === 'number' && isFinite(x);
// what the pump fuel is called on the page (setting pumpName)
const PUMP_NAMES = { pump: 'Pump fuel', 93: '93 octane', 91: '91 octane', 95: '95 (Super)', 98: '98 (Super Plus)' };
function ago(ms) {
    if (!isNum(ms)) return '';
    const s = Math.max(0, Math.round(ms / 1000));
    return s < 60 ? s + ' s ago' : s < 3600 ? Math.round(s / 60) + ' min ago' : Math.round(s / 3600) + ' h ago';
}

module.exports = {
    async start(ctx) {
        const { ui, settings, log } = ctx;
        const num = (k, d) => (isNum(Number(settings.get(k))) ? Number(settings.get(k)) : d);
        /* ---------- volumes: kept in litres (as the car sends them), shown in the unit set ---------- */
        const unit = () => unitOf(settings.get('volumeUnit'));
        /**
         * the tank's size in litres, or null: not entered yet. Always entered by hand (Fill-up or Settings); 0 in a setting
         * is "Not set". Up to 1.8.1 tankMode 'auto' worked it out: only a size with 'manual' beside it was somebody's choice.
         */
        const tankSize = () => {
            const g = num('tankSizeGal', 0), l = num('tankSize', 0);
            if (settings.get('tankMode') !== 'manual' || !(g > 0 || l > 0)) return null;
            return unit().key === 'gal' ? (g > 0 ? toLitres(g, unitOf('gal')) : l) : l > 0 ? l : toLitres(g, unitOf('gal'));
        };
        /** keeps one size: the one entered last, in its unit (key), and drops what nobody entered (key null) */
        const put0 = (k) => { if (num(k, 0) !== 0) settings.set(k, 0); };
        const keepSize = (key) => {
            if (key ? num(key, 0) > 0 : settings.get('tankMode') === 'manual') {
                if (settings.get('tankMode') !== 'manual') settings.set('tankMode', 'manual');
                const mine = key || (unit().key === 'gal' ? 'tankSizeGal' : 'tankSize');
                if (num(mine, 0) > 0) put0(mine === 'tankSize' ? 'tankSizeGal' : 'tankSize');
            } else if (!key) { put0('tankSize'); put0('tankSizeGal'); }
        };
        keepSize(null);
        /** litres as the unit's number, with its decimals ("15.9", "60") */
        const vol = (l) => toUnit(l, unit()).toFixed(unit().dec);
        const pct = (tk) => Math.round(tk.part * 100) + '%';
        const pumpName = () => PUMP_NAMES[settings.get('pumpName')] || PUMP_NAMES.pump;

        /* ---------- the diagnostic link (reading only) and the reader ---------- */
        // the memory the link may read, all of it bootmod3's: its marker, the control blocks of the builds known
        // (bm3_blocks.js: the finder looks for E% in them, and a place found there is read from them), and the
        // channel's address when set by hand in bm3_ram.js. Nothing else, and never more than 64 bytes a read.
        const memory = [{ target: DME, from: BLK.MARKER, length: 0xFF, piece: 0x40 }]
            .concat(BLK.BLOCKS.map((b) => ({ target: DME, from: b.base, length: BLK.BLOCK_SIZE, piece: 0x40 })));
        if (SET_RAM) [SET_RAM, SET_RAM.copy].forEach((m) => { if (m) memory.push({ target: DME, address: m.address, size: m.size }); });
        /** bootmod3 is the tune (setting): only then is anything of its memory looked for or read */
        const bm3 = () => settings.get('tune') === 'bm3';
        const link = new ReadOnlyDiag(ctx.signals, log, { memory });
        link.init().then(() => log.info('diagnostic link ready'), (e) => log.warn('diagnostic link: ' + e));
        const READ_MS = 1500;
        // (a link that never answers, e.g. one still starting, counts as no answer after 3 x its timeout)
        const read = (s) => (s.ram && !bm3() ? Promise.resolve(undefined) : Promise.race([
            link.physical(DME, s.sid, s.data, READ_MS,
                (r) => (r[0] === s.sid + 0x40 && (s.ram || r[1] === s.data[0])) || (r[0] === 0x7F && r[1] === s.sid)),
            new Promise((res) => setTimeout(() => res(null), 3 * READ_MS)),
        ]));
        // (by hand: the DME is still asked, as Auto, so the Source page shows what it says)
        // the setting: 'auto', 'manual' or a source's key; anything else (a choice an older version had) is Auto
        const sensor = () => settings.get('flexSensor');            // 'yes', 'no' or 'ask': not answered yet
        // (no sensor: the E% the engine computer gives then isn't measured by anything, so it is never used)
        const sourceSet = () => { const s = settings.get('source'); return sensor() === 'no' || s === 'manual' ? 'manual' : byKey(s) ? s : 'auto'; };
        // (by hand: the DME is still asked, as Auto, so the Source page shows what it says)
        const reader = new EthanolReader(read, { prefer: () => (sourceSet() === 'manual' ? 'auto' : sourceSet()), sources: SOURCES, looking: () => instead() && !RAM });

        /* ---------- finding E% in bootmod3's memory (bm3find.js): from the value set by hand, right after it's set ---------- */
        const finder = new Bm3Finder((s) => read({ sid: 0x23, data: s.data, ram: true }), { file: path.join(ctx.dataDir, 'bm3find.json'), log }).load();
        const setAt = SET_RAM ? SET_RAM.address : null;
        /** The channel read from now on: the one set in bm3_ram.js, the one found, or none (bm3find.js place()). */
        function useRam() {
            const at = bm3() ? finder.place(setAt) : null;
            RAM = at === 'set' ? SET_RAM : at ? ramSource({ address: hex(at.address), type: at.type, exact: true }) : null;
            SOURCES = RAM ? [RAM].concat(STANDARD) : STANDARD;
            reader.setSources(SOURCES);
        }
        useRam();
        /** looking for the place instead of the one set in bm3_ram.js */
        const instead = () => bm3() && setAt !== null && finder.place(setAt) !== 'set';
        const findAgain = () => { if (setAt !== null) finder.lookAgain(setAt); else finder.forget(); useRam(); return render(); };
        const backToSet = () => { finder.forget(); useRam(); settings.set('source', 'auto'); return render(); };
        let findTimer = null, findPending = false;
        /** a scan soon after the value set by hand changed (the driver has just read the gauge) */
        function findSoon() {
            if (!bm3() || RAM || sensor() === 'no' || settings.get('source') !== 'manual') return;
            if (findTimer) clearTimeout(findTimer);
            findTimer = setTimeout(async () => {
                findTimer = null;
                if (!bm3() || panic || demo() || !link.available) return;
                // only while the screen shows (the app's rule): left before the scan, it runs when the screen is back
                if (!shown) { findPending = true; return; }
                const st = await finder.scan(num('manualE', 10));
                if (st.found) {
                    useRam();
                    settings.set('source', 'auto');          // found: read automatically from now on
                    log.info('E% found in bootmod3\'s memory at ' + hex(st.found.address) + ': reading it');
                }
                redraw();
            }, 15000);
        }

        const history = new History(path.join(ctx.dataDir, 'ethanol-history.json'), { log }).load();
        // Station Truth (stations.js): every fill-up the tank learner sees, measured once the new fuel reaches the sensor
        const stations = new ST.StationLog(path.join(ctx.dataDir, 'stations.json'), { log }).load();
        // the car's GPS fix (the navigation's positioning service, read only): the station of a fill-up is the place
        const position = new Position();
        let gpsLogged = false;
        const gps = (field) => (v) => { if (position.feed(field, v) && !gpsLogged) { gpsLogged = true; log.info('GPS: fix received (' + field + ')'); } };
        ctx.signals.watch('de.bmw.infotainment.navigation.positioning.Positioning', 'Main_Instance', {
            currentLocation: gps('currentLocation'), rawPositionData: gps('rawPositionData'),
        }, log, { pollMs: 5000 }).then((r) => log.info('GPS ' + (r.error ? 'not available: ' + r.error : 'subscribed')));
        const learner = new TankLearner(path.join(ctx.dataDir, 'tank.json'), {
            log, onFill: (f) => {
                if (demo()) return;
                // (in litres really in the tank)
                const size = tankSize(), real = (l) => (size === null ? l : learner.amount(l, size).l), g = { at: f.at, from: real(f.from), to: real(f.to), small: f.small };
                if (!f.small) stations.fill(Object.assign({}, g, { pos: parked.moving() ? null : position.fix(10 * 60000) }));
                if (manual()) { fills.fill(g); put = null; }
                redraw();
            },
            onRise: (f) => { const size = tankSize(); if (!demo() && manual() && fills.pending()) { fills.rise(size === null ? f.to : learner.amount(f.to, size).l); put = null; } },
        }).load();
        // what was pumped, asked after a fill-up when the E% is a number set by hand (fills.js)
        const fills = new Fills(path.join(ctx.dataDir, 'fills.json'), { log }).load();
        if (settings.get('source') === 'manual') fills.know();
        let put = null;             // the answer being entered: { key (unit), e85, pump }
        // the old Flex Fuel's history was added to the files (oldhistory.js)
        if (ctx.onHistory) ctx.onHistory({ save: () => history.flush(), load: () => { history.load(); stations.load(); learner.load(); fills.load(); guard.load(); finder.load(); useRam(); } });

        /* ---------- demo: no diagnostic link (the emulator), or asked for ---------- */
        const t0 = Date.now();
        const demo = () => {
            const m = settings.get('demo');
            if (m === 'on') return true;
            if (m === 'off' || reader.current()) return false;
            return Date.now() - t0 > 6000 && !link.available;
        };
        const demoValue = (at) => Math.round((48 + 4 * Math.sin(at / 90000) + 2 * Math.sin(at / 23000)) * 10) / 10;
        const demoHistory = (from) => {
            const pts = [], now = Date.now();
            let e = 31;
            for (let at = from; at <= now; at += HOUR) {
                if ((at / DAY | 0) % 4 === 0 && at % DAY < HOUR) e = 25 + ((at / DAY | 0) * 37 % 45);   // a fill-up now and then
                // the last day and a half: the live sample value, so the pages agree
                pts.push([at, now - at < 36 * HOUR ? demoValue(at) : e + Math.sin(at / 7e6)]);
            }
            return pts;
        };

        /* ---------- the fuel in the tank (the cluster's, when the car sends it) ---------- */
        let tankLive = null, tankT = 0, handL = null;
        // (the instrument cluster is only talked to while this screen shows: in the background it disturbs other apps)
        let kombiSub = null, onScreen = false, looking = 0, lookedAt = 0, rpmAt = 0, fellAt = 0, off = false;
        const watchKombi = (screen) => {
            onScreen = screen; const on = onScreen || !!looking;
            if (!on) { if (kombiSub) { const w = kombiSub; kombiSub = null; w.then((r) => r && r.shutdown && r.shutdown()).catch(() => {}); } return; }
            if (kombiSub) return;
            kombiSub = Promise.resolve(ctx.signals.watch('de.bmw.infotainment.KombiIF', '1', {
                statusRangeTankStatus: (v) => {
                    const l = v && Number(v.fluidLevelFuelTank);
                    if (isNum(l) && l > 0 && l < 255) {
                        tankLive = l; tankT = Date.now();
                        if (learner.feed(l, tankT)) redraw();
                    }
                },
                // (also read every 10 s: a level that doesn't change may not be sent again, and learning needs it held)
            }, log, { pollMs: 10000 })).then((s) => { log.info('tank level ' + (s.error ? 'not available: ' + s.error : 'subscribed')); return s; },
                (e) => { log.warn('tank level: ' + (e && e.message || e)); return null; });
        };
        // but a fill-up is only seen against the level before it: without the screen it is looked at for a moment after each
        // start and now and then on the way, or a tank that was driven down and filled unseen would pass for the old fuel
        setInterval(() => {
            const now = Date.now(), runs = now - rpmAt < 15000 && !demo() && !panic;
            if (onScreen) { if (runs && now - fellAt > 60000) { fellAt = now; learner.fallen(now); } lookedAt = now; }
            if (looking) { if (!runs || now - looking > LOOK_MS) { if (runs) learner.fallen(now); looking = 0; watchKombi(onScreen); } return; }
            if (!runs) { if (now - rpmAt > 60000) { lookedAt = 0; learner.stopped(off); off = true; } return; }
            off = false;
            if (now - lookedAt > (lookedAt ? LOOK_EVERY_MS : 0)) { looking = now; lookedAt = now; watchKombi(onScreen); }
        }, 5000);
        const tankNow = () => {
            const tank = tankSize();
            if (demo()) return { l: 24, live: true, demo: true, part: tank ? Math.min(1, 24 / tank) : null, exact: true };
            if (isNum(tankLive) && Date.now() - tankT < 120000) {
                const l = learner.level(Date.now());
                return Object.assign({ live: true }, learner.amount(l === null ? tankLive : l, tank));
            }
            return { l: handL, live: false };          // (null: nobody knows)
        };

        /* ---------- Pull Guard: the engine unit read through every full-throttle pull, then a verdict (pullguard.js) ---------- */
        const parked = parkedWatch(ctx, log);
        // driving after a fill-up counts towards the new fuel reaching the sensor (Station Truth), screen or not
        setInterval(() => { if (parked.moving()) stations.drive(10000); }, 10000);
        const guard = new PG.PullGuard({
            // (one request at a time on the link, as every read; never longer than 1.2 s)
            // (a request still queued when the 1.2 s are up is dropped, so it can't hold up the pull's next read)
            read: (dids) => {
                let timer = null;
                const late = new Promise((res) => { timer = setTimeout(() => { link.cancel(); res(null); }, 1200); });
                return Promise.race([link.readMany(DME, dids, 600).then((r) => { clearTimeout(timer); return r; }), late]);
            },
            file: path.join(ctx.dataDir, 'pulls.json'), log,
            context: () => sendFeed().snapshot(),           // Send Check's gates as the pull began: its lessons
            onBegin: () => link.cancel(),                   // the E% reads still queued go: the pull's reads come first
        });
        // the car's own broadcasts start and end a pull (nothing asked); the engine unit is read only while this screen
        // shows, not in Stop all, not in the demo, and with the setting on
        const guardOn = () => settings.get('pullGuard') !== false && shown && !panic && !demo() && link.available;
        const feedGuard = (x) => {
            guard.enabled = guardOn();
            // (the E% kept with a pull that may start now: none can while Pull Guard is off, e.g. the screen hidden;
            // signal() below still runs, so the full load is learned as before)
            if (!guard.active && guard.enabled) { const r = reading(); guard.e = r ? { value: r.value, source: r.source } : null; }
            const was = guard.active;
            guard.signal(x);
            if (was !== guard.active) redraw();
        };
        // the engine's torque starts and ends a pull (pullguard.js; the pedal broadcast's scaling is unknown): Nm as
        // Redline and Warm-Up read it, raw x 0.5 - 1023.5, 4095 and above no value
        ctx.signals.watch('de.bmw.infotainment.drivingexcitement.FES', '1', {
            statusActualValueTorque2: (v) => { const r = v && Number(v.actualValueTorqueCrankshaft); if (isNum(r) && r < 4095) feedGuard({ torque: r * 0.5 - 1023.5 }); },
        }, log).then((s) => log.info('pull guard: engine torque ' + (s.error ? 'not available: ' + s.error : 'subscribed')));
        setInterval(() => guard.saveFull(), 5 * 60000);       // the full load it learns, kept now and then
        ctx.signals.watch('de.bmw.infotainment.vehicle.CDS', '1', {
            statusEngineSpeed2: (v) => { const r = v && Number(v.actualValueRPMEngineCrankshaft); if (isNum(r) && r !== 65535) { if (r * 0.25 > 400) rpmAt = Date.now(); feedGuard({ rpm: r * 0.25 }); } },
            // oil and coolant, as Warm-Up reads them (+ -48, 255 none): Send Check
            statusEngineTemperature: (v) => {
                const o = v && v.temperatureEngineOilDrive, c = v && v.temperatureEngineDrive;
                send.update({ oil: isNum(o) && o !== 255 ? o - 48 : null, coolant: isNum(c) && c !== 255 ? c - 48 : null });
            },
        }, log, { pollMs: 10000 }).then((s) => log.info('pull guard: engine speed ' + (s.error ? 'not available: ' + s.error : 'subscribed')));

        /* ---------- Send Check (sendcheck.js): READY or WAIT for a hard pull, and why ---------- */
        const send = new SC.SendCheck();
        onParked(ctx.signals, log, () => send.update({ oil: null, coolant: null }));
        ctx.signals.watch('de.bmw.infrastructure.EnvironmentalInformation', '1', {
            ExteriorTemperature: (v) => { const r = v && v.temperatureExterior; if (isNum(r) && r !== 255) send.update({ outside: r * 0.5 - 40 }); },
        }, log).then((s) => log.info('send check: outside temperature ' + (s.error ? 'not available: ' + s.error : 'subscribed')));
        // tyres against the car's own targets (as Warm-Up reads them): only while the screen shows
        const tyreP = {}, tyreT = {};
        const tyreKey = (o, pre, k) => { const r = o && o[pre + k + 'H']; return isNum(r) && r > 0 && r < 65532 ? r : null; };
        let tyreSub = null;
        function watchTyres(on) {
            if (on && !tyreSub) {
                tyreSub = Promise.resolve(ctx.signals.watch('de.bmw.infotainment.vehicle.TPMS', '1', {
                    statusTyrePressure: (v) => ['FL', 'FR', 'RL', 'RR'].forEach((k) => { tyreP[k] = tyreKey(v, 'actualValuePressureTyre', k); }),
                    statusTargetTyrePressure: (v) => ['FL', 'FR', 'RL', 'RR'].forEach((k) => { tyreT[k] = tyreKey(v, 'targetPressureTyre', k); }),
                }, log, { pollMs: 10000 })).catch((e) => { log.warn('tyres: ' + (e && e.message || e)); return null; });
            }
            if (!on && tyreSub) { const w = tyreSub; tyreSub = null; w.then((r) => r && r.shutdown && r.shutdown()).catch(() => {}); }
        }
        let iat = null, iatAt = 0;          // the DME's intake air (580F), read with E% while the screen shows
        /** everything Send Check weighs, now; in the demo a warm car whose blend is still settling */
        function sendFeed() {
            if (demo()) {
                const d = new SC.SendCheck({ now: () => 1e12 });
                d.update({ oil: 96, coolant: 92, outside: 14, iat: 31, e: 52, target: num('target', 30) + 20, blendSettling: true, blendLeftMin: 3,
                    lastPull: guardDemoLast(), tyres: { FL: 1, FR: 0.99, RL: 0.98, RR: 0.99 } });
                d.hotSince = 1e12 - SC.HOT_MS;
                return d;
            }
            const f = stations.pending(), r = reading();
            const tyres = {};
            ['FL', 'FR', 'RL', 'RR'].forEach((k) => { if (isNum(tyreP[k]) && isNum(tyreT[k])) tyres[k] = tyreP[k] / tyreT[k]; });
            return send.update({
                iat: Date.now() - iatAt < 60000 ? iat : null,
                e: r && !r.manual ? r.value : null, target: num('target', 30),
                blendSettling: !!(f && f.state === 'waiting' && Date.now() - f.at < 24 * 3600000),
                blendLeftMin: f ? Math.ceil(Math.max(0, ST.DRIVE_MS - f.driven) / 60000) : null,
                lastPull: guard.history[0] || null, tyres,
            });
        }
        const guardDemoLast = () => ({ at: 1e12 - 3600000, level: 'ok', reasons: [] });

        /* ---------- reading: only while the screen shows, and never during Stop all ---------- */
        let shown = false, timer = null, panic = false, busy = false;
        // the Performance menu shows E%: only that is read then (no tyres, tank level, intake air, search or Pull Guard)
        // (the ignition off: the engine unit may sleep)
        const resting = Feed.of(ctx).resting;
        let glance = false, wokeAt = 0;
        if (ctx.onPanic) ctx.onPanic((on) => { panic = !!on; if (panic) { if (guard.active) guard.end(Date.now()); link.cancel(); log.info('Stop all: not reading'); } else if ((shown || glance) && !timer && !busy) timer = setTimeout(tick, 0); });
        async function tick() {
            timer = null;
            // (the car locked and left: the cluster is let go as well, so that it can sleep; back with the next look)
            watchKombi((shown || glance) && !link.parked);
            if (!(shown || glance) || panic || busy) return;
            busy = true;
            // no answer 5 times in a row (ignition off) and the link skips the DME: asked again every 30 s
            if (link.silent(DME) && Date.now() - wokeAt > 30000) { wokeAt = Date.now(); link.wake(DME); }
            try {
                // (during a pull the link is Pull Guard's)
                if (!demo() && !guard.active && !resting() && (shown || !ctx.menuQuiet())) {
                    if (sensor() !== 'no') await reader.poll();
                    // between looks: the finder's candidates read again (live ones show themselves)
                    // the Find page shows every candidate's value now, also once one is found
                    if (bm3() && shown && page === PG_FIND && finder.status().count && (RAM || finder.status().count === 1)) await finder.watch({ peek: true });
                    if (bm3() && shown && !RAM && !finder.status().found && finder.status().count > 1) {
                        const fs1 = await finder.watch();
                        if (fs1.found) {                // the one live value: read it from now on
                            useRam();
                            settings.set('source', 'auto');
                            log.info('E% found in bootmod3\'s memory at ' + hex(fs1.found.address) + ' (the one live value): reading it');
                        }
                    }
                    // (the channel just found: its reading comes with the next look)
                    const cur = reader.current();
                    if (cur && cur.at > Date.now() - 1000 && sourceSet() !== 'manual') stations.reading(cur.value, cur.at);
                    // the intake air for Send Check (one short request with the E% one)
                    if (shown && settings.get('pullGuard') !== false && !guard.active) {
                        const f = PG.decode(await Promise.race([link.readMany(DME, [0x580F], 600), new Promise((res) => setTimeout(() => res(null), 1200))]));
                        if (isNum(f.iat)) { iat = f.iat; iatAt = Date.now(); }
                    }
                    const c = sourceSet() === 'manual' ? { value: num('manualE', 10), at: Date.now() } : cur;
                    if (c && c.at > Date.now() - 1000) history.add(c.value, c.at);
                }
            } catch (e) { log.warn('read: ' + (e && e.message || e)); }
            busy = false;
            redraw();
            if ((shown || glance) && !timer) timer = setTimeout(tick, num('interval', 5) * 1000);
        }
        function show(on) {
            if (on === shown) return;
            shown = on;
            watchTyres(on);
            watchKombi(on || glance);
            if (!on && guard.active) guard.end(Date.now());     // (the screen went: the pull's reading stops, what it has counts)
            if (on && findPending) { findPending = false; findSoon(); }
            if (on) { if (!timer) timer = setTimeout(tick, 0); } else {
                if (timer) { clearTimeout(timer); timer = null; }
                link.cancel();
                history.flush();
            }
        }
        if (ui.onVisible) ui.onVisible((name, visible) => { if (name === 'MAIN') show(visible); });
        // the Performance home page: E% and the tank for its cards
        ctx.onGlance((on) => {
            if (on === glance) return;
            glance = on;
            watchKombi(on || shown);
            if (on) { if (!timer) timer = setTimeout(tick, 0); } else if (!shown) {
                if (timer) { clearTimeout(timer); timer = null; }
                link.cancel();
                history.flush();
            }
        });
        ctx.share(() => {
            const r = reading(), tk = tankNow(), tank = tk && tk.live ? { text: tk.full ? 'Full' : vol(tk.l), unit: unit().name + (tk.exact ? ' \u00b7 ' + pct(tk) : ''), full: !!tk.full, exact: !!tk.exact } : null;
            // (for Live: the car's own level as litres in the tank)
            const tankOf = (l) => { const s = tankSize(); return s === null ? l : learner.amount(l, s).l; };
            if (asking()) return { value: null, todo: 'set it up', tank, tankOf };
            if (r && r.manual && (fills.pending() || !fills.known)) return { value: null, todo: fills.pending() ? (fills.pending().small ? 'added fuel?' : 'you filled up') : 'set it', tank, tankOf };
            // doubt: not read for a minute, or every source says 0 % (a tune that keeps the sensor's reading to itself)
            return r ? { value: r.value, demo: !!r.demo, doubt: Date.now() - r.at > 60000 || (!r.demo && !r.manual && zeroOnly()),
                at: r.at, hand: !!r.manual, zero: !r.demo && !r.manual && zeroOnly(), tank, tankOf } : { value: null, tank, tankOf };
        });
        settings.onChange((k) => {
            if (k === 'source' || k === 'flexSensor') reader.reprobe();
            if (k === 'tune') { useRam(); if (!bm3() && page === PG_FIND) page = PG_SRC; reader.reprobe(); findSoon(); }
            if (k === 'tankSize' || k === 'tankSizeGal') { keepSize(k); entry = null; }
            if (k === 'manualE') fills.know();
            if (k === 'manualE' || k === 'source') findSoon();
            if (k === 'interval' && timer) { clearTimeout(timer); timer = setTimeout(tick, 0); }
            redraw();
        });
        process.on('exit', () => history.flush());

        /** The E% shown: { value, source, at, demo, manual } or null. */
        const manual = () => sourceSet() === 'manual';
        function reading() {
            if (demo()) return { value: demoValue(Date.now()), source: 'DEMO', at: Date.now(), demo: true };
            if (manual()) return { value: num('manualE', 10), source: 'MANUAL', at: Date.now(), manual: true };
            return reader.current();
        }
        /** not answered yet whether there is a sensor: until then no E% of the car's is shown */
        const asking = () => sensor() !== 'yes' && sensor() !== 'no' && !demo();
        const setSensor = (v) => () => { if (v === 'yes' && settings.get('source') === 'manual') settings.set('source', 'auto'); handE = false; settings.set('flexSensor', v, 'user'); return render(); };
        const setHandE = (e) => { fills.know(); settings.set('manualE', Math.max(0, Math.min(100, e))); };
        const fromText = (r) => (r.demo ? 'sample data (no diagnostic link)' : r.manual ? 'set by hand' : 'from ' + byKey(r.source).short);
        /** Every source that answered says 0 %: with a sensor fitted, the tune keeps its reading to itself (bootmod3
         * does; the DME's own identifiers then stay at 0). */
        const zeroOnly = () => {
            const ok = SOURCES.map((s) => reader.results[s.key]).filter((x) => x && x.state === 'ok');
            return ok.length > 0 && ok.every((x) => x.value === 0);
        };
        /** Why bootmod3's channel isn't believed (its two copies apart, or no percentage there), or null. */
        const ramOff = () => {
            const x = RAM && !demo() && reader.results.RAM;
            return !x ? null : x.state === 'mismatch' ? 'bootmod3\'s two E% copies disagree (' + x.first + ' and ' + (x.copy === null ? 'no %' : x.copy) + ').'
                : x.state === 'bad' ? 'bootmod3\'s E% address holds no percentage.' : null;
        };
        const setManual = () => { settings.set('source', 'manual'); return render(); };
        const answered = () => { if (fills.pending()) learner.settle(); fills.done(); put = null; };
        const stepE = (by) => () => { answered(); setHandE(Math.round(num('manualE', 10)) + by); return render(); };

        /* ---------- Ethanol ---------- */
        let span = 1;               // the chart: the last day, or the days of the setting
        const us = () => settings.get('speedUnit') === 'mph';
        // the checks' own words name °C, bar, kPa and litres: said in the units set
        const PSI = 14.5038, psi = (bar) => (bar * PSI).toFixed(1);
        const said = (s0) => {
            let s = String(s0).replace(/~(?=\d)/g, 'about ').replace(/Flex Fuel/g, 'this app');
            if (unit().key === 'gal') s = s.replace(/(\d+) l\b/g, (m, l) => vol(+l) + ' ' + unit().name);
            if (!us()) return s;
            return s.replace(/yre/g, 'ire').replace(/(-?\d+) °C( \(\+(\d+)\))?/g, (m, c, p, d) => Math.round(c * 1.8 + 32) + ' °F' + (d ? ' (+' + Math.round(d * 1.8) + ')' : ''))
                .replace(/(\d+(?:\.\d+)?) bar\b/g, (m, b) => psi(+b) + ' psi').replace(/(\d+) to (\d+) kPa\b/g, (m, x, y) => Math.round(x / 100 * PSI) + ' to ' + Math.round(y / 100 * PSI) + ' psi');
        };
        /** What the E% now says about itself, under it: [text, warn, what to do about it] */
        function noteOn(r) {
            if (r && r.demo) return ['Sample data', false];
            if (r && r.manual && fills.pending()) return [fills.pending().small ? 'Did you add fuel? Open Fill-up and say so.' : 'You filled up: open Fill-up and enter what went in.', true, 'step'];
            if (sensor() === 'no') return [fills.known ? 'Set by hand: no ethanol sensor' : 'Is this what is in the tank? Set it by hand.', !fills.known, 'step'];
            if (r && r.manual) { const c = reader.current(); return c && c.value > 0 && Date.now() - c.at < 60000 ? ['The car now reports E' + Math.round(c.value) + '. Use that?', false, 'step'] : ['Set by hand to match ' + gauge(), false, 'step']; }
            if (ramOff()) return [ramOff() + ' Open Sensor, then Find.', true];
            if (!r) {
                const tried = SOURCES.some((s) => reader.results[s.key]);
                if (instead() && !RAM) return ['Looking for it. Set it by hand to help.', false, 'hand'];
                return tried ? ['The engine computer gives no E%. Is the ignition on?', true, 'hand'] : ['Reading the engine computer...', false];
            }
            if (zeroOnly()) return ['The car says 0 %. Use the number from ' + gauge() + '.', true, 'hand'];
            return ['Live from the engine computer, ' + ago(Date.now() - r.at), false];
        }
        function drawEthanol(cv, t) {
            const ask = asking(), r = ask ? null : reading(), B = G.bottom(cv), lw = 620, H = B - 48, target = num('target', 30), tank = tankNow(), u = unit().name;
            const c = G.tone(t, 'launch'), v = r ? r.value : null, [note, warn, act] = ask ? ['Do you have an ethanol (flex fuel) sensor?', false, 'ask'] : noteOn(r), mid = Math.round((B - 506) / 2);

            /* left: E% */
            G.card(cv, 24, 48, lw, H, undefined, c);
            cv.text('Ethanol in your fuel', 48, 90, 25, t.dim);
            const n = v === null ? '--' : String(Math.round(v)), wE = cv.textWidth('E', 90, { font: 'num' });
            cv.text('E', 46, 240 + mid / 2, 90, t.dim, { font: 'num' });
            cv.text(n, 46 + wE + 12, 240 + mid / 2, 150, v === null ? t.dim : t.text, { font: 'num' });
            const bx = 48, bw = lw - 48, by = 286 + mid, at = (x) => bx + bw * x / 100;
            G.slant(cv, bx, by, bw, 28, withAlpha('#ffffff', 0.14), 10);
            if (v !== null && v > 0) { const fw = Math.max(26, bw * Math.min(100, v) / 100); G.slant(cv, bx, by, fw, 28, G.tone(t, 'rolling'), 10); G.slant(cv, bx, by, fw, 12, c, 4); G.slant(cv, bx + fw - 18, by, 18, 28, t.text, 10); }
            G.slant(cv, at(target) - 11, by - 8, 20, 44, G.tone(t, 'dyno'), 14);
            [0, 30, 50, 85].concat([10]).forEach((m) => cv.text('E' + m, at(m), by + 62, 22, t.dim, { align: m ? 'center' : 'left' }));
            G.put(cv, note, 48, B - (act ? 108 : 34), 23, lw - 48, warn ? t.warn : t.dim, { font: warn ? 'bold' : 'label' });
            if (act === 'hand') G.button(cv, t, 48, B - 88, 260, 68, 'Set by hand', setManual, { key: 'to-manual' });
            if (act === 'ask') {
                G.button(cv, t, 48, B - 88, 280, 68, 'Yes', setSensor('yes'), { key: 'sensor-yes' });
                G.button(cv, t, 344, B - 88, 280, 68, 'No', setSensor('no'), { key: 'sensor-no' });
            }
            if (act === 'step') {
                G.button(cv, t, 48, B - 88, 130, 68, '-', stepE(-1), { key: 'e-minus' });
                G.button(cv, t, 192, B - 88, 130, 68, '+', stepE(1), { key: 'e-plus' });
                if (sensor() !== 'no') G.button(cv, t, 336, B - 88, 288, 68, 'Use live reading', useLive, { key: 'e-live' });
            }

            /* right: against the target, the tank, and over time */
            const x = 24 + lw + G.GAP, w = G.X1 - x, tw = (w - G.GAP) / 2, th = 150, d = v === null ? null : Math.round(v - target);
            G.tile(cv, t, x, 48, tw, th, { label: 'Your target', value: String(target), unit: '%', sub: d === null ? null : Math.abs(d) <= 1 ? 'On target' : Math.abs(d) + ' % ' + (d > 0 ? 'above' : 'below'), subColor: d !== null && Math.abs(d) <= 3 ? G.GO : t.warn });
            G.tile(cv, t, x + tw + G.GAP, 48, tw, th, { label: 'In the tank', value: tank.full ? 'Full' : tank.l === null ? null : vol(tank.l), unit: tank.full ? null : u, sub: tankSize() === null || tank.l === null ? null : tank.full ? vol(tankSize()) + ' ' + u : tank.exact ? pct(tank) : 'of ' + vol(tankSize()), color: tank.live ? t.text : t.dim, tag: tank.live ? null : 'not from the car' });
            const cy = 48 + th + G.GAP, days = span === 1 ? 1 : num('historyDays', 30), from = Date.now() - days * DAY;
            const pts = (r && r.demo ? demoHistory(from) : history.since(from)).map((p) => [(p[0] - Date.now()) / DAY, p[1]]);
            G.card(cv, x, cy, w, B - cy);
            if (pts.length) {
                const ys = pts.map((p) => p[1]);
                cv.text('E' + Math.round(Math.min.apply(null, ys)) + ' to E' + Math.round(Math.max.apply(null, ys)), x + 24, cy + 44, 26, t.text, { font: 'bold' });
            }
            const pick = (k) => () => { span = k; return render(); }, long = num('historyDays', 30);
            if (long > 1) G.segment(cv, t, G.X1 - 16 - 320, cy + 12, 320, 48, [{ label: 'Today', on: span === 1, run: pick(1), key: 'span-1' }, { label: long + ' days', on: span !== 1, run: pick(2), key: 'span-2' }]);
            const step = days <= 1 ? 1 / 4 : days <= 7 ? 1 : days <= 30 ? 10 : days <= 90 ? 30 : 73;
            G.chart(cv, t, x + 6, cy + 66, w - 20, B - cy - 70, { xMin: -days, xMax: 0, yMax: 100, xStep: step, yStep: 50,
                xFmt: (k) => (Math.abs(k) < 1e-6 ? 'now' : days <= 1 ? Math.round(-k * 24) + ' h' : Math.round(-k) + ' d'), yFmt: (k) => 'E' + k,
                marks: [{ y: target, label: 'target', color: G.tone(t, 'dyno') }], series: [{ pts, color: c, fill: 0.16, width: 3 }], empty: 'No readings yet: they are kept while this is open' });
        }

        /* ---------- Fill-up ---------- */
        let entry = null;           // the tank's size being entered: { v (in the unit shown, null: nothing yet), key }
        let handE = false;          // the E% on this page was set or agreed to by hand, since the start
        const ENTRY = { gal: { from: 15, by: [-1, -0.1, 0.1, 1], lo: 8, hi: 40 }, l: { from: 55, by: [-5, -1, 1, 5], lo: 30, hi: 150 } };
        /** The right side while something the mix needs isn't known: a question, what it is about, and its answers */
        function drawAsk(cv, t, x, w, B, title, lines, buttons) {
            G.card(cv, x, 48, w, B - 48);
            cv.text(title, x + 26, 100, 34, t.text, { font: 'bold' });
            lines.forEach((l, i) => G.put(cv, l, x + 26, 146 + i * 34, 24, w - 52, t.dim));
            const n = buttons.length, bw = (w - 40 - (n - 1) * 14) / n;
            buttons.forEach((b, i) => G.button(cv, t, x + 20 + i * (bw + 14), B - 20 - 72, bw, 72, b.label, b.run, { key: b.key, primary: !!b.primary, color: b.primary ? G.GO : undefined }));
        }
        function drawEntry(cv, t, x, w, B, size) {
            const u = unit(), E = ENTRY[u.key] || ENTRY.l;
            if (!entry || entry.key !== u.key) entry = { key: u.key, v: size === null ? null : Math.round(toUnit(size, u) * 10) / 10 };
            const v = entry.v, h = B - 48, my = 48 + h * 0.5, bw = (w - 40 - 230) / 4, bh = Math.min(72, h * 0.2);
            G.card(cv, x, 48, w, h);
            cv.text('What size is your fuel tank?', x + 26, 100, 34, t.text, { font: 'bold' });
            G.put(cv, 'See your owner\'s manual, or look up your exact model and year.', x + 26, 138, 23, w - 52, t.dim);
            E.by.forEach((d, i) => G.button(cv, t, x + 20 + i * (bw + 8) + (i > 1 ? 198 : 0), my - bh / 2, bw, bh, (d > 0 ? '+' : '-') + ' ' + Math.abs(d), () => {
                entry.v = v === null ? E.from : Math.max(E.lo, Math.min(E.hi, Math.round((v + d) * 10) / 10));
                return render();
            }, { key: 'tank' + d }));
            const mx = x + 20 + 2 * (bw + 8) + 95;
            cv.text(v === null ? '--' : v.toFixed(u.dec), mx, my + 18, 60, v === null ? t.dim : t.text, { font: 'num', align: 'center' });
            cv.text(u.name, mx, my + 50, 22, t.dim, { align: 'center' });
            const back = size !== null, sw = back ? (w - 54) / 3 : 0;
            if (back) G.button(cv, t, x + 20, B - 92, sw, 72, 'Cancel', () => { entry = null; return render(); }, { key: 'tank-cancel' });
            G.button(cv, t, x + 20 + (back ? sw + 14 : 0), B - 92, w - 40 - (back ? sw + 14 : 0), 72, v === null ? 'Set it with - and +' : 'Save ' + v.toFixed(u.dec) + ' ' + u.name, () => {
                const k = u.key === 'gal' ? 'tankSizeGal' : 'tankSize';
                if (num(k, 0) !== v) settings.set(k, v, 'user'); else keepSize(k);
                entry = null;
                return render();
            }, { key: 'tank-save', busy: v === null, primary: v !== null, color: v === null ? undefined : G.GO });
        }
        /** After a fill-up, the E% set by hand: what was pumped, from the pump or the receipt */
        function drawWent(cv, t, x, w, B, f, tank, nowE, e85E, pumpE) {
            const u = unit(), dec = u.dec, one = u.key === 'gal' ? 0.1 : 1, big = u.key === 'gal' ? 1 : 5, r1 = (v) => Math.round(v * 10) / 10;
            if (f.small) {
                return drawAsk(cv, t, x, w, B, 'Did you add fuel?', ['The fuel level is about ' + toUnit(f.to - f.from, u).toFixed(dec) + ' ' + u.name + ' higher than before you parked.', 'Parking on a hill can do that too.'],
                    [{ label: 'No', key: 'went-no', run: () => { answered(); return render(); } }, { label: 'Yes', key: 'went-yes', primary: true, run: () => { fills.sure(); return render(); } }]);
            }
            if ((!put || put.key !== u.key) && f.e85 > 0) {
                // the mix was looked at before: was it pumped, or only gas after all?
                const go = (e, p) => () => { put = { key: u.key, e85: r1(toUnit(e, u)), pump: r1(toUnit(p, u)) }; return render(); }, n = (l) => toUnit(l, u).toFixed(dec);
                return drawAsk(cv, t, x, w, B, 'You filled up. What went in?', ['The fuel level rose by about ' + n(f.to - f.from) + ' ' + u.name + '.', 'The mix was ' + n(f.e85) + ' ' + u.name + ' of E' + e85E + ' and ' + n(f.pump) + ' ' + u.name + ' of ' + (pumpName() === PUMP_NAMES.pump ? 'pump fuel' : pumpName()) + '.', 'You can correct the amounts on the next page.'],
                    [{ label: 'Only ' + (pumpName() === PUMP_NAMES.pump ? 'pump fuel' : pumpName()), key: 'went-gas', run: go(0, f.to - f.from) }, { label: 'The E85 mix', key: 'went-mix', run: go(f.e85, f.pump) }]);
            }
            if (!put || put.key !== u.key) put = { key: u.key, e85: r1(toUnit(f.e85, u)), pump: r1(toUnit(f.pump, u)) };
            const now = toUnit(tank.l, u), sum = put.e85 + put.pump, rose = toUnit(f.to - f.from, u), h = B - 48;
            G.card(cv, x, 48, w, h);
            cv.text('You filled up. What went in?', x + 26, 98, 34, t.text, { font: 'bold' });
            G.put(cv, 'Use the gallons from the pump or your receipt.'.replace('gallons', u.key === 'gal' ? 'gallons' : 'liters'), x + 26, 132, 23, w - 52, t.dim);
            const line = (k, label, y) => {
                const bw = 74, bh = 56, gap = 8, x1 = G.X1 - 20 - 4 * bw - 3 * gap;
                cv.text(label, x + 26, y + 24, 25, t.text, { font: 'bold' });
                cv.text(put[k].toFixed(dec) + ' ' + u.name, x + 26, y + 56, 25, t.dim);
                [-big, -one, one, big].forEach((d, i) => G.button(cv, t, x1 + i * (bw + gap), y, bw, bh, (d > 0 ? '+' : '-') + Math.abs(d), () => { put[k] = r1(Math.max(0, Math.min(200, put[k] + d))); return render(); }, { key: 'went-' + k + d }));
            };
            const y0 = 158, dy = Math.min(78, (h - 230) / 2);
            line('e85', 'E' + e85E, y0); line('pump', pumpName(), y0 + dy);
            const much = sum > now + (u.key === 'gal' ? 0.5 : 2), off = Math.abs(sum - rose) > (u.key === 'gal' ? 1.5 : 6), e = Math.round(Fills.after({ now: Math.max(now, sum), nowE, e85: put.e85, pump: put.pump, e85E, pumpE }) * 10) / 10;
            G.put(cv, much ? 'That is more than the ' + now.toFixed(dec) + ' ' + u.name + ' in the tank. Check the amounts.' : off ? 'The fuel level rose by about ' + rose.toFixed(dec) + ' ' + u.name + '. Is ' + sum.toFixed(dec) + ' right?'
                : sum.toFixed(dec) + ' ' + u.name + ' in all. The fuel level agrees.', x + 26, B - 108, 23, w - 52, much || off ? t.warn : t.dim);
            G.button(cv, t, x + 20, B - 92, w - 40, 72, 'Save: now E' + Math.round(e), () => {
                log.info('fill-up entered: ' + put.e85 + ' + ' + put.pump + ' ' + u.name + ', the level rose ' + rose.toFixed(1) + ', E' + nowE + ' -> E' + e);
                answered(); handE = true; setHandE(e);
                return render();
            }, { key: 'went-save', busy: much, primary: !much, color: much ? undefined : G.GO });
        }
        function drawFill(cv, t) {
            const ask = asking(), r = ask ? null : reading(), tank = tankNow(), size = tankSize(), u = unit(), pn = pumpName(), B = G.bottom(cv);
            const pnIn = pn === PUMP_NAMES.pump ? 'pump fuel' : pn;          // within a sentence
            // the E%: the car's, unless it has none or only a 0 that a tune may put there; then by hand
            const zero = !!r && !r.demo && !r.manual && zeroOnly(), noE = !r || zero, went = r && r.manual ? fills.pending() : null, knownE = (noE ? handE : !r.manual || r.demo || fills.known) && !went;
            const nowE = noE ? num('manualE', 10) : r.value, target = num('target', 30), e85 = num('e85Share', 85), pump = num('pumpShare', 10);
            // how much the tank holds once filled: full, to an amount, or what's in it plus an amount (in the unit shown;
            // not limited to the tank's size: what you choose is what's planned)
            const mode = ['to', 'add'].indexOf(settings.get('fillMode')) >= 0 ? settings.get('fillMode') : 'full';
            const amount = num('fillAmount', 10), nowU = toUnit(tank.l || 0, u), sizeU = toUnit(size || 0, u);
            const endU = mode === 'to' ? amount : mode === 'add' ? nowU + amount : sizeU;
            // (planned in the unit shown: its rounding is the unit's)
            const res = endU > nowU + 0.05 ? plan({ tank: endU, nowL: nowU, nowE, target, e85, pump, pumpName: pnIn })
                : { room: 0, why: tank.full ? 'The tank is full' : 'Already ' + nowU.toFixed(u.dec) + ' ' + u.name + ' in the tank' };
            const step = (k, by, lo, hi, d) => () => { settings.set(k, Math.max(lo, Math.min(hi, num(k, d) + by))); return render(); };

            /* left: what you have and want */
            const lw = 744, rows = 4, h = (B - 48 - (rows - 1) * 10) / rows, stepL = toLitres(u.step, u), byHand = noE || r.manual;
            const row = (i, label, note, value, minus, plus, key) => {
                const y = 48 + i * (h + 10), my = y + h / 2;
                G.card(cv, 24, y, lw, h);
                cv.text(label, 48, my - 5, 27, t.text, { font: 'bold' });
                G.put(cv, note, 48, my + 27, 21, 330, t.dim);
                const bw = 86, bh = Math.min(70, h - 24), right = 24 + lw - 18;
                cv.text(value, minus && cv.own ? right - 2 * bw - 32 : right, my + 14, 40, t.text, { font: 'bold', align: 'right' });
                if (minus) G.button(cv, t, right - 2 * bw - 10, my - bh / 2, bw, bh, '-', minus, { key: key + '-' });
                if (plus) G.button(cv, t, right - bw, my - bh / 2, bw, bh, '+', plus, { key: key + '+' });
            };
            const setL = (by) => () => { handL = tank.l === null ? Math.round((size || 60) / 4) : Math.max(0, Math.min(size || 150, tank.l + by)); return render(); };
            const setE = (by) => { const go = step('manualE', by, 0, 100, 10); return () => { const first = !knownE; handE = true; fills.know(); if (went) answered(); return first ? render() : go(); }; };
            row(0, 'In the tank now', (tank.demo ? 'sample data' : tank.live ? (tank.exact ? pct(tank) + ' full' : 'the car\'s own number') : tank.l === null ? 'not from the car, set it' : 'set by hand') + (size === null ? '' : ', holds ' + vol(size)), tank.full ? 'Full' : tank.l === null ? '--' : vol(tank.l) + ' ' + u.name,
                tank.live ? null : setL(-stepL), tank.live ? null : setL(stepL), 'fill-l');
            row(1, 'Ethanol now', !noE && !r.manual ? (r.demo ? 'sample data' : 'from the car') : knownE ? 'set by hand' : went ? (went.small ? 'did you add fuel?' : 'changed: you filled up') : 'not from the car, set it', knownE ? 'E' + Math.round(nowE) : '--',
                byHand ? setE(-1) : null, byHand ? setE(1) : null, 'fill-e');
            row(2, 'What you want', 'your target blend', 'E' + target, step('target', -5, 0, 100, 30), step('target', 5, 0, 100, 30), 'fill-target');
            row(3, 'The station\'s E85', 'see the pump: often 70 to 85', 'E' + e85, step('e85Share', -5, 50, 85, 85), step('e85Share', 5, 50, 85, 85), 'fill-e85');

            /* right: what to put in */
            const x = 24 + lw + G.GAP, w = G.X1 - x, amt = (k) => k.toFixed(u.dec) + ' ' + u.name, set = (m) => () => { settings.set('fillMode', m); return render(); };
            if (size === null || entry) return drawEntry(cv, t, x, w, B, size);
            const odd = tank.demo ? null : learner.doubt(size);
            if (odd) {
                return drawAsk(cv, t, x, w, B, 'Check your tank size', ['You entered ' + amt(sizeU) + '.', odd === 'small' ? 'Your car has shown ' + vol(learner.state().maxL) + ' ' + u.name + ' in the tank.' : 'Your fill-ups all stop at ' + vol(learner.state().maxL) + ' ' + u.name + '.', 'The wrong size gives you the wrong mix.'],
                    [{ label: sizeU.toFixed(u.dec) + ' is right', key: 'tank-agree', run: () => { learner.agree(size); return render(); } }, { label: 'Change it', key: 'tank-change', primary: true, run: () => { entry = { key: u.key, v: Math.round(sizeU * 10) / 10 }; return render(); } }]);
            }
            if (ask) {
                return drawAsk(cv, t, x, w, B, 'Do you have an ethanol sensor?', ['Also called a flex fuel sensor. It is an extra part in the fuel line.', 'Without one the car can\'t measure ethanol, so you set it by hand.', 'You can change this later in Settings.'],
                    [{ label: 'Yes', key: 'sensor-yes', run: setSensor('yes') }, { label: 'No', key: 'sensor-no', run: setSensor('no') }]);
            }
            if (tank.l === null) return drawAsk(cv, t, x, w, B, 'How much is in the tank?', ['No fuel level from the car yet.', 'Wait a moment, or set it on the left with - and +.'], []);
            if (went) return drawWent(cv, t, x, w, B, went, tank, num('manualE', 10), e85, pump);
            if (!knownE) {
                return drawAsk(cv, t, x, w, B, 'What ethanol is in the tank?', zero ? ['The car says 0 %. With a flex fuel tune that is often not real.', 'Set it on the left with - and +.', 'Only regular pump fuel in it is about E10.']
                    : [r ? 'There is no sensor, so the mix goes by what you say.' : 'No ethanol reading from the car yet.', (r ? 'Set' : 'Wait a moment, or set') + ' it on the left with - and +.', 'Only regular pump fuel in it is about E10.'],
                    [{ label: 'It\'s E' + Math.round(nowE), key: 'e-agree', run: () => { handE = true; fills.know(); return render(); } }]);
            }
            G.card(cv, x, 48, w, B - 48);
            G.segment(cv, t, x + 20, 64, w - 40, 54, [['full', 'Full tank'], ['to', 'Up to'], ['add', 'Add']].map(([m, label]) => ({ label, on: m === mode, run: set(m), key: 'mode-' + m })));
            let y = 160;
            if (mode !== 'full') {
                const by = (d) => () => { settings.set('fillAmount', Math.max(1, Math.min(200, Math.round((amount + d) * 10) / 10))); return render(); };
                cv.text((mode === 'to' ? 'Fill up to ' : 'Add ') + amt(amount), x + 26, 172, 27, t.text, { font: 'bold' });
                G.button(cv, t, G.X1 - 20 - 182, 130, 86, 60, '-', by(-u.step), { key: 'fill-amt-' });
                G.button(cv, t, G.X1 - 20 - 86, 130, 86, 60, '+', by(u.step), { key: 'fill-amt+' });
                y = 222;
            }
            const by = Math.max(y + 132, B - 20 - 76 - 96);
            G.put(cv, 'Tank size ' + amt(sizeU) + (tank.live && !tank.exact ? '. The level gets exact once you fill the tank up' : ''), x + 26, by + 60, 21, w - 200, t.dim);
            G.button(cv, t, G.X1 - 20 - 130, by + 34, 130, 40, 'Change', () => { entry = { key: u.key, v: Math.round(sizeU * 10) / 10 }; return render(); }, { key: 'tank-change' });
            if (res.room <= 0) { cv.text(res.why || 'The tank is full', x + w / 2, 300, 30, t.dim, { align: 'center', font: 'bold' }); return; }
            const col = (cx, title, value, c) => { cv.text(title, cx, y + 8, 27, c, { font: 'bold' }); G.big(cv, t, cx - 2, y + 104, value, u.name, 96, t.text); };
            col(x + 26, '1. Add E85', res.e85L.toFixed(1), G.tone(t, 'launch'));
            col(x + 26 + (w - 40) / 2, '2. Then ' + pnIn, res.pumpL.toFixed(1), G.tone(t, 'rolling'));
            if (r && r.manual && !tank.demo) fills.planned({ e85: toLitres(res.e85L, u), pump: toLitres(res.pumpL, u), l: tank.l });
            const over = endU > sizeU + 0.05;
            G.put(cv, over ? 'That is more than your ' + amt(sizeU) + ' tank: check the amount' : !res.reachable ? String(res.why).charAt(0).toUpperCase() + String(res.why).slice(1)
                : 'With E85 only: E' + Math.round(res.e85Only) + '.  With ' + pnIn + ' only: E' + Math.round(res.pumpOnly) + '.', x + 26, by + 26, 23, w - 52, over || !res.reachable ? t.warn : t.dim);
            G.status(cv, t, x + 20, B - 20 - 76, w - 40, 76, 'You end up at E' + Math.round(res.result), res.reachable ? G.GO : t.warn);
        }

        /* ---------- Sensor: is E% being read, and if not, what to do ---------- */
        const TUNES = { mhd: 'MHD', bm3: 'bootmod3', other: 'Other' };
        const tuneName = () => (settings.get('tune') === 'mhd' ? 'MHD' : bm3() ? 'bootmod3' : 'your tune');
        const gauge = () => (settings.get('tune') === 'mhd' ? 'the MHD app' : 'your flex gauge');
        /** { title, lines, color, hand: offer to set it by hand } */
        function sensorState(t) {
            const cur = reader.current(), tried = SOURCES.filter((s) => reader.results[s.key]), live = cur && cur.value > 0 && Date.now() - cur.at < 60000;
            if (demo()) return { title: 'Sample data', color: t.warn, lines: ['No car connected, so this is only a demo.'] };
            if (sensor() === 'no') return { title: 'No ethanol sensor', color: t.dim, have: true, lines: ['You told the app this car has none.', 'So the E% is the one you set, and the app keeps it', 'right by asking what you pumped after each fill-up.'] };
            if (live) return { title: 'Your sensor is being read', color: G.GO, value: 'E' + Math.round(cur.value), hand: false, auto: manual(),
                lines: manual() ? ['You are using your own number, E' + Math.round(num('manualE', 10)) + '.', 'Switch to the live reading if it looks right.'] : ['Compare it with ' + gauge() + ' once.', 'If they match, there is nothing else to do.'] };
            if (!link.available) return { title: 'Waiting for the car', color: t.dim, lines: ['Turn the ignition on.', 'The engine computer doesn\'t answer while the car is off.'] };
            if (ramOff()) return { title: 'Not reading it', color: t.warn, hand: true, lines: [ramOff(), 'Use Find to look for the new place.'] };
            if (tried.length < SOURCES.length) return { title: 'Checking...', color: t.dim, lines: ['This takes a few seconds.'] };
            if (zeroOnly()) return { title: 'The car answers 0 %', color: t.warn, hand: true,
                lines: ['With ethanol in the tank, that means ' + tuneName() + ' isn\'t', 'passing the sensor\'s number on.', 'Use the number from ' + gauge() + ' instead.'] };
            return { title: 'The car gives no E%', color: t.warn, hand: true, lines: ['Is the ignition on? Then tap Check again.', 'Still nothing: ' + tuneName() + ' doesn\'t pass it on.', 'Use the number from ' + gauge() + ' instead.'] };
        }
        const useLive = () => { settings.set('source', 'auto', 'user'); return render(); };
        const checkAgain = () => { reader.reprobe(); link.wake(DME); if (timer) clearTimeout(timer); timer = setTimeout(tick, 0); return render(); };
        function drawSource(cv, t) {
            const B = G.bottom(cv), lw = 700, st = sensorState(t), tune = settings.get('tune');
            /* left: the tune, the answer, what to do */
            G.card(cv, 24, 48, lw, B - 48, undefined, st.color === t.dim ? undefined : st.color);
            cv.text('Your tune', 48, 96, 25, t.dim);
            G.segment(cv, t, 190, 62, lw - 186, 54, Object.keys(TUNES).map((k) => ({ label: TUNES[k], on: tune === k, key: 'tune-' + k, run: () => { settings.set('tune', k, 'user'); return render(); } })));
            cv.fillRect(48, 134, lw - 48, 1, withAlpha('#ffffff', 0.12));
            cv.circle(62, 184, 12, st.color);
            G.put(cv, st.title, 92, 197, 38, lw - 92 - (st.value ? 130 : 20), t.text, { font: 'bold' });
            if (st.value) cv.text(st.value, 24 + lw - 24, 197, 44, G.GO, { font: 'bold', align: 'right' });
            st.lines.forEach((l, i) => G.put(cv, l, 48, 252 + i * 36, 25, lw - 48, t.dim));
            const by = B - 20 - 68;
            if (st.have) G.button(cv, t, 44, by, 320, 68, 'I have a sensor now', setSensor('yes'), { key: 'sensor-yes' });
            else G.button(cv, t, 44, by, 220, 68, 'Check again', checkAgain, { key: 'probe' });
            if (st.hand && !manual()) G.button(cv, t, 278, by, 220, 68, 'Set by hand', () => { page = PG_E; return setManual(); }, { key: 'to-hand', primary: true });
            if (st.auto) G.button(cv, t, 278, by, 260, 68, 'Use live reading', useLive, { key: 'to-live', primary: true, color: G.GO });
            G.put(cv, 'Only reads. Close this app before you flash.', 48, by - 22, 21, lw - 48, t.dim);

            /* right: what each way of asking answered, with the raw reply (for a photo) */
            const x = 24 + lw + G.GAP, w = G.X1 - x, n = SOURCES.length + (bm3() && !RAM ? 1 : 0), h = Math.min(170, (B - 48 - (n - 1) * G.GAP) / n);
            const NAMES = { '550D': ['BMW\'s ethanol value', '550D'], OBD52: ['Standard OBD ethanol value', 'PID 52'], RAM: ['bootmod3\'s own memory', ''] };
            SOURCES.forEach((s, i) => {
                const y = 48 + i * (h + G.GAP), res = reader.results[s.key], used = !demo() && !manual() && reader.using === s.key && res && res.state === 'ok' && res.value > 0;
                let say = demo() ? ['Not asked, demo', t.dim] : [sensor() === 'no' ? 'Not used' : 'Not asked yet', t.dim];
                if (res && sensor() !== 'no') {
                    say = res.state === 'ok' ? (res.value > 0 ? [res.value + ' %', G.GO] : ['0 %', t.warn]) : res.state === 'refused' ? ['Not supported', t.dim] : res.state === 'none' ? ['No answer', t.warn]
                        : res.state === 'mismatch' ? ['Two copies disagree', t.warn] : ['Unexpected answer', t.warn];
                }
                G.card(cv, x, y, w, h);
                cv.text(NAMES[s.key][0], x + 24, y + 42, 27, t.text, { font: 'bold' });
                cv.text(say[0], G.X1 - 24, y + 42, 28, say[1], { font: 'bold', align: 'right' });
                const sup = reader.support;
                const more = s.key !== 'OBD52' || !sup || sup.state !== 'ok' ? null : sup.pid52 ? 'The car lists it as available' : 'The car lists it as not available';
                cv.text(used ? 'This is the one in use' : res && res.state === 'refused' ? 'The car said no: ' + (NRC[res.nrc] || 'code ' + res.nrc) : more || (h > 110 ? '' : NAMES[s.key][1]), x + 24, y + 78, 22, used ? G.GO : t.dim, { literal: true });
                if (h > 110) cv.text([NAMES[s.key][1], res && res.raw ? 'reply ' + res.raw : null, res ? ago(Date.now() - res.at) : null].filter(Boolean).join('   '), x + 24, y + h - 22, 20, t.dim, { literal: true });
            });
            if (bm3() && !RAM) {
                // E% in bootmod3's own memory: looked for on the Find page
                const y = 48 + SOURCES.length * (h + G.GAP), f = finder.status();
                G.card(cv, x, y, w, h);
                cv.text('bootmod3\'s own memory', x + 24, y + 42, 27, t.text, { font: 'bold' });
                G.put(cv, f.state === 'error' ? f.why : f.state === 'not yet' ? 'Where bootmod3 usually keeps the number' : f.state === 'none' ? 'No place matched, start again' : f.state === 'one' ? 'One place left, your next fill-up confirms it' : f.count + ' possible places so far',
                    x + 24, y + 78, 22, w - 260, f.state === 'error' ? t.warn : t.dim);
                G.button(cv, t, G.X1 - 20 - 180, y + (h - 64) / 2, 180, 64, 'Find it', () => { page = PG_FIND; return render(); }, { key: 'to-find' });
            } else if (n < 3 && B - (48 + n * (h + G.GAP)) > 60) {
                const y = 48 + n * (h + G.GAP);
                G.card(cv, x, y, w, B - y);
                G.put(cv, 'Asking for help? A photo of this page shows what your car answered.', x + 24, y + (B - y) / 2 + 8, 22, w - 48, t.dim);
            }
        }

        /* ---------- Find: bootmod3's candidates, live, to pick the one that follows the flex gauge ---------- */
        function drawFind(cv, t) {
            const bottom = G.pageBottom(cv), st = finder.status();
            if (!RAM && st.count === null && st.state !== 'error') {
                G.empty(cv, t, 24, 48, 1552, G.bottom(cv) - 48, 'Find the live E% on bootmod3', ['1. Look at your flex gauge', '2. Set the same number by hand on the Ethanol page', '3. Leave this app open: it looks for the live value 15 seconds later', 'It is experimental and only reads.']);
                G.button(cv, t, 650, G.bottom(cv) - 92, 300, 68, 'Set by hand', () => { page = PG_E; return setManual(); }, { key: 'find-hand', primary: true });
                return;
            }
            const p = G.panel(cv, t, 24, G.TOP, 1552, bottom - G.TOP - 8, 'Find E% in bootmod3\'s memory');
            const pick = (key) => () => {
                const f = finder.pick(key);
                if (f) { useRam(); settings.set('source', 'auto'); log.info('E% picked in bootmod3\'s memory at ' + hex(f.address)); }
                return render();
            };
            const found = st.found, foundKey = found && st.base !== null && st.base !== undefined ? (found.address - st.base) + ':' + found.type : null;
            if (RAM) {
                const how = !found ? '' : found.picked ? ', picked by you' : found.auto ? ', found by itself' : ', confirmed across fill-ups';
                const r = reader.results.RAM, off = ramOff();
                cv.text(off ? off + ' Find again looks for the new place.' : 'Reading E% from ' + RAM.label + ' (' + (RAM.type || 'type not set') + ')' + how
                    + (r && r.state === 'ok' ? ': ' + r.value + ' % now' : ''), 48, G.TOP + 76, 20, off ? t.warn : t.ok || t.text, { font: 'bold', literal: true });
                G.button(cv, t, 1352, G.TOP + 6, 200, 44, instead() || setAt === null ? 'Start again' : 'Find again', findAgain, { key: 'find-reset', confirm: true });
            } else {
                const head = st.state === 'error' ? st.why : st.count === null ? 'Set Read E% from to By hand, then to what your flex gauge shows (- then + if it already does).'
                    : 'Picked by itself when exactly one moves like a sensor (about a minute with the app open). Or Use the one that follows your gauge.';
                cv.text(head, 48, G.TOP + 76, 18, st.state === 'error' ? t.warn : t.dim, { literal: true });
            }
            // looked for instead of the address in bm3_ram.js: the way back to it
            if (instead()) G.button(cv, t, 1072, G.TOP + 6, 264, 44, 'Use ' + hex(setAt), backToSet, { key: 'find-back', confirm: true });
            if (st.count) {
                cv.text('bootmod3 build ' + st.rom + '  ·  block ' + hex(st.base) + '  ·  ' + st.count + ' places'
                    + (typeof finder.s.e === 'number' ? ' read like E' + Math.round(finder.s.e) : ' match') + ', their values now', 48, G.TOP + 104, 17, t.dim, { literal: true });
            }
            // every candidate, two to a row, value now, live or steady; Use until one is found. More than fit:
            // the list scrolls (a finger dragged on it or the controller turned on it: ctx.onScroll below)
            // the one being read first, then the rest in the finder's order
            const all = finder.ranked(), list = all.filter((c) => c.key === foundKey).concat(all.filter((c) => c.key !== foundKey)), H = 50, y0 = G.TOP + 124, hBox = bottom - 16 - y0, rows = Math.ceil(list.length / 2);
            findBox = { h: hBox, total: rows * H };
            findScroll = Math.max(0, Math.min(Math.max(0, findBox.total - hBox), findScroll));
            cv.clip(24, y0, 1552, hBox);
            const first = Math.floor(findScroll / H);
            list.slice(first * 2, (first + Math.ceil(hBox / H) + 1) * 2).forEach((c, k) => {
                const i = first * 2 + k, x = 48 + (i % 2) * 764, y = y0 + 4 + Math.floor(i / 2) * H - findScroll, mine = c.key === foundKey;
                if (!cv.own && (y < y0 || y + H > y0 + hBox)) return;     // drawn in software: no clip, so no cut rows
                cv.fillRect(x, y, 740, 1, withAlpha(t.tick, 0.3));
                cv.text(hex(c.address) + ' ' + c.type, x, y + 32, 19, mine ? t.ok || t.text : t.text, { font: 'bold', literal: true });
                cv.text(typeof c.now === 'number' ? c.now.toFixed(2) + ' %' : '--', x + 380, y + 32, 21, t.text, { align: 'right', font: 'bold' });
                const how = mine ? 'reading this' : c.moves ? 'live: ' + c.min + ' to ' + c.max : c.fraction ? 'steady, a fraction' : 'steady';
                cv.text(how, x + 396, y + 32, 15, mine || c.moves ? t.text : t.dim);
                // a Use button only where it shows whole (no tap on a half-hidden one)
                if (!RAM && y + 5 >= y0 && y + 45 <= y0 + hBox) G.button(cv, t, x + 636, y + 5, 100, 40, 'Use', pick(c.key), { key: 'pick-' + c.key, confirm: true });
            });
            cv.noclip();
            if (findBox.total > hBox) {
                const bh = Math.max(40, hBox * hBox / findBox.total), by = y0 + (hBox - bh) * (findScroll / (findBox.total - hBox));
                const bar = { x: 1580, y: by, w: 6, h: bh };
                cv.roundRect(bar.x, bar.y, bar.w, bar.h, 3, withAlpha('#ffffff', 0.3));
                const shownTo = Math.min(list.length, Math.floor((findScroll + hBox) / H) * 2);
                cv.text((first * 2 + 1) + '-' + shownTo + ' of ' + list.length + ', drag or turn to scroll', 1552, G.TOP + 104, 15, t.dim, { align: 'right', literal: true });
                cv.scroll = { y: y0, bar };
            }
        }


        /* ---------- Pulls (Pull Guard) ---------- */
        // the demo's pulls: made-up readings through the same verdict (one clean, one with the rail pressure falling short)
        function demoPulls() {
            const now = Date.now(), mk = (ago, e, rail) => {
                const frames = [];
                for (let rpm = 2200; rpm <= 6600; rpm += 200) {
                    frames.push({ t: rpm, rpm, boost: 2350 + rpm / 40, boostT: 2400 + rpm / 40, lam: 0.86 - rpm / 100000 + (rpm > 4000 ? 0.01 : 0), lamT: 0.86 - rpm / 100000, rail: 30 * rail(rpm), railT: 30,
                        knock: rpm > 5000 ? 0.75 : 0, ign1: 11, ign2: 11, ign3: 11.4, ign4: 10.6, ign5: 11, ign6: 11, lp: 560 - rpm / 50, iat: 38 + rpm / 400 });
                }
                const v = PG.evaluate(frames);
                return { at: now - ago, ms: 4800, n: frames.length, rpm0: 2200, rpm1: 6600, e, eSource: 'DEMO', level: v.level, reasons: v.reasons, peaks: v.peaks, trace: PG.trace(frames) };
            };
            return [mk(4 * 60000, 38, (r) => (r > 5200 ? 0.86 : 1)), mk(3 * 3600000, 12, () => 1)];
        }
        const LEVEL = { ok: 'All good', watch: 'Keep an eye on it', stop: 'Stop, check it', unknown: 'No verdict' };
        function drawPulls(cv, t) {
            const B = G.bottom(cv), pulls = demo() ? demoPulls() : guard.history, last = pulls[0], lw = 744, c = G.tone(t, 'launch');
            const col = (lv) => (lv === 'stop' ? t.crit : lv === 'watch' ? t.warn : lv === 'ok' ? G.GO : t.dim);
            if (!guard.active && !last) {
                G.empty(cv, t, 24, 48, 1552, B - 48, 'Check your engine through a pull', ['Keep this page open, floor it above 2000 rpm in 3rd or 4th on a closed road, then lift.',
                    'It checks for knock, a lean mixture, low fuel pressure, too much boost and heat.',
                    settings.get('pullGuard') === false ? 'It is off: turn on Pull Guard in Settings.' : link.available ? 'It starts by itself.' : 'Waiting for the engine computer.']);
                return;
            }
            G.card(cv, 24, 48, lw, B - 48, undefined, guard.active ? t.crit : col(last.level));
            if (guard.active) {
                cv.text('This pull', 48, 90, 25, t.dim);
                cv.text('Checking', 48, 200, 84, c, { font: 'bold' });
                G.status(cv, t, 44, B - 96, lw - 40, 76, 'Keep it floored', t.crit, true);
            } else {
                cv.text('Last pull,  ' + G.when(last.at, us()), 48, 90, 25, t.dim);
                G.put(cv, LEVEL[last.level] || last.level, 48, 172, 64, lw - 48, col(last.level), { font: 'bold' });
                cv.text(last.rpm0 + '-' + last.rpm1 + ' rpm,  ' + (isNum(last.e) ? 'E' + Math.round(last.e) + ',  ' : '') + (last.ms / 1000).toFixed(1) + ' s', 48, 214, 24, t.dim);
                const rs = last.reasons.length ? last.reasons : [{ level: 'ok', text: 'Nothing past its limit' }];
                rs.slice(0, Math.floor((B - 240) / 58)).forEach((r, i) => {
                    const y = 240 + i * 58;
                    cv.roundRect(44, y, lw - 40, 50, 10, withAlpha(col(r.level), 0.14));
                    cv.circle(68, y + 25, 8, col(r.level));
                    G.put(cv, said(r.text.charAt(0).toUpperCase() + r.text.slice(1)), 90, y + 34, 24, lw - 110, t.text);
                });
            }
            // the charts and the history: only when stopped (reading while driving: the verdict alone)
            const x = 24 + lw + G.GAP, w = G.X1 - x;
            if (parked.moving()) { G.empty(cv, t, x, 48, w, B - 48, 'Eyes on the road', ['The details show when the car stops.']); return; }
            const tr = last ? last.trace : [], old = pulls.slice(1, 3), list = old.length ? old.length * 58 : 0, h = (B - 48 - list - G.GAP) / 2;
            const xMin = tr.length ? Math.floor(Math.min.apply(null, tr.map((q) => q.rpm)) / 1000) * 1000 : 2000, xMax = tr.length ? Math.ceil(Math.max.apply(null, tr.map((q) => q.rpm)) / 1000) * 1000 : 7000;
            const ser = (k, f) => tr.filter((q) => isNum(q[k])).map((q) => [q.rpm, f(q[k])]), k = us() ? 14.5038 : 1, bar = (v) => (v - 1013) / 1000 * k;
            const one = (y, title, o, a, b) => {
                G.card(cv, x, y, w, h);
                cv.text(title, x + 24, y + 36, 24, t.text, { font: 'bold' });
                cv.text('target', G.X1 - 24, y + 36, 21, t.dim, { align: 'right' }); cv.text('measured', G.X1 - 104, y + 36, 21, c, { align: 'right', font: 'bold' });
                G.chart(cv, t, x + 8, y + 42, w - 22, h - 44, Object.assign({ xMin, xMax, xStep: 1000, xFmt: (v) => v / 1000 + 'k', series: [{ pts: b, color: t.dim, width: 3 }, { pts: a, color: c, width: 4 }], empty: 'No pull yet' }, o));
            };
            one(48, 'Boost, ' + (us() ? 'psi' : 'bar'), us() ? { yMax: 30, yStep: 15 } : { yMax: 2, yStep: 1, yFmt: (v) => v.toFixed(0) }, ser('boost', bar), ser('boostT', bar));
            one(48 + h + G.GAP, 'Mixture (lambda)', { yMin: 0.7, yMax: 1.1, yStep: 0.2, yFmt: (v) => v.toFixed(1) }, ser('lam', (v) => v), ser('lamT', (v) => v));
            old.forEach((q, i) => {
                const y = B - list + 8 + i * 58;
                G.card(cv, x, y, w, 50);
                cv.circle(x + 26, y + 25, 8, col(q.level));
                cv.text(G.when(q.at, us()) + (isNum(q.e) ? ',  E' + Math.round(q.e) : ''), x + 48, y + 33, 22, t.dim);
                G.put(cv, q.reasons[0] ? said(q.reasons[0].text) : LEVEL[q.level] || '', G.X1 - 24, y + 33, 22, w - 400, t.text, { align: 'right' });
            });
        }

        /* ---------- Stations (Station Truth, stations.js) ---------- */
        // the demo's: three stations, fills worked through the same sums (one E85 that's really about E68)
        let demoLog = null;
        function demoStations() {
            if (demoLog) return demoLog;
            const mem = { readFileSync: () => { throw new Error('none'); }, writeFileSync: () => {} };
            const s = new ST.StationLog(null, { fs: mem }), D = 24 * 3600000, now = Date.now(), M = 60000;
            const PLACES = { Shell: { lat: 48.1371, lon: 11.5754 }, Costco: { lat: 48.1702, lon: 11.6189 }, 'Circle K': { lat: 48.1188, lon: 11.5402 } };
            const mk = (ago, from, to, b, a, brand, n, kind) => {
                const at = now - ago;
                s.reading(b, at - 30 * M);
                const f = s.fill({ at, from, to, pos: PLACES[brand] });
                if (!f.auto || f.kind !== kind) s.set(f.id, { brand, n, kind });     // (a known place picks itself)
                s.drive(ST.DRIVE_MS);
                [5, 6, 7].forEach((m, i) => s.reading(a + (i === 1 ? 0.4 : 0), at + m * M));
            };
            // (each after = the blend the sums give: Shell's E85 is about E72-75, Circle K's about E64-66, Costco's pump fuel E10)
            mk(40 * D, 14, 58, 12, 57.5, 'Shell', 1, 'e85');
            mk(31 * D, 18, 52, 57.5, 26.4, 'Costco', 1, 'pump');
            mk(23 * D, 16, 55, 26.4, 54.5, 'Circle K', 1, 'e85');
            mk(15 * D, 20, 57, 54.5, 67.8, 'Shell', 1, 'e85');
            mk(7 * D, 12, 54, 67.8, 45, 'Shell', 1, 'mixed');
            mk(5 * 3600000, 22, 58, 45, 56.8, 'Circle K', 1, 'e85');
            const pulls = [];
            s.fills.forEach((f, i) => { for (let k = 0; k < 3; k++) pulls.push({ at: f.at + (k + 1) * 3600000, e: f.after ? f.after.e : 50, ign: 11 - (f.brand === 'Circle K' ? 1.6 : 0) + k * 0.1, peaks: { knock: f.brand === 'Circle K' ? 2.2 : 0.4 } }); });
            demoLog = { log: s, pulls, pending: s.fills[0], here: { lat: 48.1190, lon: 11.5405 } };
            return demoLog;
        }
        const STATE = {
            waiting: 'measuring', nobefore: 'no reading from before', small: 'too little to measure', mixed: 'both fuels: not measured', odd: 'doesn\'t add up', noafter: 'no reading after', done: 'measured',
        };
        function drawStations(cv, t) {
            const bottom = G.pageBottom(cv), isDemo = demo(), D = isDemo ? demoStations() : null;
            const log_ = isDemo ? D.log : stations, f = log_.pending(), u = unit();
            const at = (ms) => G.when(ms, us());
            const P = G.panel(cv, t, 24, G.TOP, 744, bottom - G.TOP - 8, 'Last fill-up');
            if (!f) {
                ['After a fill-up of ' + vol(ST.MIN_ADD) + ' ' + u.name + ' or more of one fuel, the app works out how much', 'ethanol that fuel really had: from the E% before and after and the fuel',
                    'the car saw going in. Open this app before you fill up (for the reading before),', 'pick the station here after, then drive a few minutes with it open.', '',
                    'No fill-up seen yet' + (learner.state().lastL === null ? ' (the car hasn\'t sent its fuel level).' : '.')]
                    .forEach((l, i) => cv.text(l, 48, G.TOP + 80 + i * 32, 20, i === 5 ? t.text : t.dim, { literal: true }));
            } else {
                const set = (o) => () => { if (!isDemo) stations.set(f.id, o); return render(); };
                cv.text(at(f.at) + '   ' + vol(f.from) + ' to ' + vol(f.to) + ' ' + u.name + '  (+' + vol(f.to - f.from) + ' ' + u.name + ')', 48, G.TOP + 76, 22, t.text, { font: 'bold', literal: true });
                cv.text(f.before ? 'Before: E' + Math.round(f.before.e) + ' (' + at(f.before.at) + ')' : 'No E% reading from before this fill-up', 48, G.TOP + 108, 19, f.before ? t.dim : t.warn, { literal: true });
                cv.text(f.auto ? 'GPS: a station you used before, picked by itself' : f.pos ? 'GPS: a new place, pick the brand once' : 'No GPS fix at this fill-up: pick the station',
                    400, G.TOP + 108, 19, f.auto ? t.ok || t.text : t.dim, { literal: true });
                // the station: brand and number, and what went in
                const bi = Math.max(0, ST.BRANDS.indexOf(f.brand || ''));
                cv.text('Station', 48, G.TOP + 160, 20, t.dim, {});
                G.button(cv, t, 48, G.TOP + 172, 56, 48, '<', set({ brand: ST.BRANDS[(bi + ST.BRANDS.length - 1) % ST.BRANDS.length] }), { key: 'st-brand-prev' });
                cv.text(f.brand || 'pick one', 192, G.TOP + 205, 26, f.brand ? t.text : t.warn, { font: 'bold', align: 'center', literal: true });
                G.button(cv, t, 280, G.TOP + 172, 56, 48, '>', set({ brand: f.brand ? ST.BRANDS[(bi + 1) % ST.BRANDS.length] : ST.BRANDS[0] }), { key: 'st-brand-next' });
                G.button(cv, t, 372, G.TOP + 172, 48, 48, '-', set({ n: f.n - 1 }), { key: 'st-n-minus' });
                cv.text('no. ' + f.n, 470, G.TOP + 205, 24, t.text, { align: 'center' });
                G.button(cv, t, 520, G.TOP + 172, 48, 48, '+', set({ n: f.n + 1 }), { key: 'st-n-plus' });
                cv.text('Fuel', 48, G.TOP + 252, 20, t.dim, {});
                [['e85', 'E85'], ['pump', pumpName()], ['mixed', 'Both']].forEach((k, i) => {
                    G.button(cv, t, 48 + i * 196, G.TOP + 264, 184, 48, k[1], set({ kind: k[0] }), { key: 'st-kind-' + k[0], primary: f.kind === k[0] });
                });
                // the result
                const y = G.TOP + 360;
                if (f.state === 'done') {
                    cv.text('E' + Math.round(f.e), 48, y + 30, 84, t.accent, { font: 'bold' });
                    cv.text('± ' + Math.max(1, Math.round(f.err)) + ' %  ·  the ' + (f.kind === 'e85' ? 'E85' : pumpName()) + ' you added', 260, y + 4, 22, t.dim, { literal: true });
                    cv.text('(after: E' + Math.round(f.after.e) + ', ' + at(f.after.at) + ')', 260, y + 34, 20, t.dim, { literal: true });
                } else if (f.state === 'waiting') {
                    const left = Math.max(0, Math.ceil((ST.DRIVE_MS - f.driven) / 60000));
                    cv.text('Measuring', 48, y + 10, 40, t.text, { font: 'bold' });
                    cv.text(left > 0 ? 'drive about ' + left + ' min more for the new fuel to reach the sensor,' : 'waiting for the readings to settle,', 48, y + 46, 20, t.dim, { literal: true });
                    cv.text('with Flex Fuel open (that is when it reads E%)', 48, y + 74, 20, t.dim, { literal: true });
                } else cv.text(f.why ? said(f.why) : STATE[f.state] || '', 48, y + 20, 21, t.warn, { literal: true });
                if (!f.brand && f.state !== 'nobefore') cv.text('Pick the station: the fill-up is kept under it.', 48, P.y + P.h - 22, 20, t.warn);
            }
            // every station
            const Q = G.panel(cv, t, 784, G.TOP, 792, bottom - G.TOP - 8, 'Your stations');
            const here = isDemo ? D.here : position.fix(60000);
            const list = log_.stations(isDemo ? D.pulls : guard.history, here);
            if (!list.length) { cv.text('The stations you pick after fill-ups show here, with what they really sell.', 808, G.TOP + 90, 20, t.dim); return; }
            ['Station', 'Real E%', 'Fill-ups', 'Timing'].forEach((h, i) => cv.text(h, [808, 1060, 1230, 1330][i], G.TOP + 76, 19, t.dim));
            const rows = Math.max(1, Math.floor((Q.y + Q.h - G.TOP - 110) / 62));
            list.slice(0, rows).forEach((s, i) => {
                const y = G.TOP + 118 + i * 62;
                cv.text(s.name, 808, y, 24, t.text, { font: 'bold', literal: true });
                const away = isNum(s.m) ? (s.m <= ST.NEAR_M ? '  ·  here' : us() ? '  ·  ' + (s.m / 1609.344).toFixed(s.m < 16093 ? 1 : 0) + ' mi' : s.m < 1000 ? '  ·  ' + s.m + ' m' : '  ·  ' + (s.m / 1000).toFixed(s.m < 10000 ? 1 : 0) + ' km') : '';
                cv.text((s.kind === 'e85' ? 'E85' : s.kind === 'pump' ? pumpName() : 'both') + away, 808, y + 26, 20, isNum(s.m) && s.m <= ST.NEAR_M ? t.accent : t.dim, { literal: true });
                cv.text(isNum(s.e) ? 'E' + Math.round(s.e) : '--', 1060, y, 28, isNum(s.e) && s.kind === 'e85' && s.e < 70 ? t.warn : t.text, { font: 'bold' });
                if (isNum(s.e)) cv.text('±' + Math.max(1, Math.round(s.err)) + (s.measured > 1 ? '  (E' + Math.round(s.lo) + '-' + Math.round(s.hi) + ')' : ''), 1060, y + 26, 20, t.dim, { literal: true });
                cv.text(s.measured + ' / ' + s.fills, 1230, y, 22, t.text);
                cv.text('measured', 1230, y + 26, 20, t.dim);
                if (s.timing) {
                    const d = s.timing.d;
                    cv.text((d >= 0 ? '+' : '-') + Math.abs(d).toFixed(1) + '°', 1330, y, 24, d <= -1 ? t.warn : t.text, { font: 'bold', literal: true });
                    cv.text(s.timing.pulls + ' pulls', 1330, y + 26, 20, t.dim);
                } else cv.text('--', 1330, y, 24, t.dim);
                // E85 measured: the Fill-up page can plan with it
                if (s.kind === 'e85' && isNum(s.e)) {
                    const v = Math.max(50, Math.min(90, Math.round(s.e)));
                    G.button(cv, t, 1468, y - 26, 92, 44, num('e85Share', 85) === v ? 'In use' : 'Use', () => { settings.set('e85Share', v); return render(); },
                        { key: 'st-use-' + s.key, primary: num('e85Share', 85) === v });
                }
            });
            G.put(cv, 'Timing: more (+) or less (-) ignition timing on that fuel than on your other pulls', 808, Q.y + Q.h - 22, 20, 744, t.dim);
        }


        /* ---------- Ready (Send Check) ---------- */
        function drawReady(cv, t) {
            const B = G.bottom(cv), st = sendFeed().state(), lw = 560, col = (lv) => (lv === 'wait' || lv === 'watch' ? t.warn : lv === 'ok' ? G.GO : t.dim);
            const c = st.level === 'ready' ? G.GO : st.level === 'wait' ? t.warn : t.dim, cy = 48 + (B - 48) / 2 - 40, cx = 24 + lw / 2;
            G.card(cv, 24, 48, lw, B - 48, undefined, c);
            cv.text('Is the car ready for a hard pull?', 48, 90, 25, t.dim);
            cv.circle(cx, cy, 96, withAlpha(c, 0.18));
            if (st.level === 'ready') cv.polyline([[cx - 40, cy + 2], [cx - 12, cy + 32], [cx + 44, cy - 32]], 14, c);
            else if (st.level === 'wait') { cv.roundRect(cx - 32, cy - 40, 20, 80, 6, c); cv.roundRect(cx + 12, cy - 40, 20, 80, 6, c); } else cv.text('?', cx, cy + 36, 100, c, { align: 'center', font: 'bold' });
            cv.text(st.level === 'ready' ? 'Ready' : st.level === 'wait' ? 'Not yet' : 'No data', cx, cy + 158, 54, c, { align: 'center', font: 'bold' });
            G.put(cv, said(st.head || 'Everything checks out'), cx, cy + 198, 25, lw - 48, t.text, { align: 'center' });
            const x = 24 + lw + G.GAP, w = G.X1 - x;
            // the checks and the lessons: when stopped (the word alone while driving)
            if (parked.moving()) { G.empty(cv, t, x, 48, w, B - 48, 'Eyes on the road', ['The details show when the car stops.']); return; }
            const L = SC.lessons(demo() ? demoLessonPulls() : guard.history), foot = 104, n = st.gates.length, h = (B - 48 - foot - n * 8) / n;
            st.gates.forEach((g, i) => {
                const y = 48 + i * (h + 8), my = y + h / 2 + 8;
                G.card(cv, x, y, w, h);
                cv.circle(x + 28, my - 8, 9, col(g.level));
                cv.text(said(g.label), x + 54, my, 25, g.level === 'unknown' ? t.dim : t.text, { font: 'bold' });
                cv.text(said(g.value === '--' ? 'no data' : g.value), x + 330, my, 25, g.level === 'ok' ? t.text : col(g.level));
                if (g.why && g.level !== 'ok') G.put(cv, said(g.why), G.X1 - 24, my, 20, w - 560, t.dim, { align: 'right' });
            });
            const y = B - foot;
            G.card(cv, x, y, w, foot);
            cv.text('What your pulls show', x + 24, y + 38, 22, t.dim);
            const r = L.rows[0], pct = (q) => (q.n ? Math.round(q.bad / q.n * 100) + ' %' : 'none');
            G.put(cv, r ? r.fail + ': ' + pct(r.off) + ' of pulls had a problem, otherwise ' + pct(r.on) : L.n < SC.LESSON_MIN ? 'Learning, ' + L.n + ' of ' + SC.LESSON_MIN + ' pulls so far' : 'Every pull was made with all checks passed', x + 24, y + 76, 24, w - 48, t.text);
        }
        // the demo's lessons: pulls with hot oil mostly clean, the ones made with the blend settling often not
        function demoLessonPulls() {
            const ps = [];
            for (let i = 0; i < 14; i++) {
                const settling = i % 4 === 0, cold = i % 5 === 1;
                ps.push({ level: settling ? (i % 8 === 0 ? 'stop' : 'watch') : cold ? (i % 2 ? 'watch' : 'ok') : 'ok',
                    ctx: { oil: cold ? 'wait' : 'ok', coolant: 'ok', blend: settling ? 'wait' : 'ok', intake: i === 6 ? 'watch' : 'ok', pull: 'ok', tyres: 'ok', target: 'ok' } });
            }
            return ps;
        }

        /* ---------- frame ---------- */
        let page = 0;
        // the Find page's list, when it holds more than fit (drawFind sets the box)
        let findScroll = 0, findBox = { h: 0, total: 0 };
        if (ctx.onScroll) ctx.onScroll((dy) => {
            if (page !== PG_FIND) return false;
            const max = Math.max(0, findBox.total - findBox.h), was = findScroll;
            findScroll = Math.max(0, Math.min(max, findScroll + dy));
            if (findScroll !== was) redraw();
            return findScroll !== was;
        });
        async function render() {
            const t = ctx.theme();
            const cv = G.backdrop(ctx.canvas(W, H).clear(t.bg), t);
            if (page === PG_E) drawEthanol(cv, t);
            else if (page === PG_FILL) drawFill(cv, t);
            else if (page === PG_FIND) drawFind(cv, t);
            else if (page === PG_PULL) drawPulls(cv, t);
            else if (page === PG_ST) drawStations(cv, t);
            else if (page === PG_READY) drawReady(cv, t);
            else drawSource(cv, t);
            G.frame(cv, t, TABS, TAB_PAGES.indexOf(page === PG_FIND ? PG_SRC : page), [demo() && { text: 'DEMO' }]);
            await ui.image('MAIN_GFX', cv);
        }
        function redraw() { if (shown) render().catch((e) => log.error('render', e)); }

        let lastDraw = 0;
        ctx.loop('MAIN', 4, () => {
            show(true);
            if (Date.now() - lastDraw < (guard.active ? 100 : 1000)) return Promise.resolve();      // the values change every few seconds
            lastDraw = Date.now();
            return render();
        }, { maxFps: 10 });
        ui.onClick('BTN_PAGE', () => { page = TAB_PAGES[(TAB_PAGES.indexOf(page === PG_FIND ? PG_SRC : page) + 1) % TAB_PAGES.length]; return render(); });
        ui.onClick('BTN_ACTION', () => { reader.reprobe(); link.wake(DME); if (timer) clearTimeout(timer); timer = setTimeout(tick, 0); });
        ctx.hideButton('BTN_ACTION');        // (Check again, on the Sensor page)
        ctx.onTab((i) => { page = TAB_PAGES[i] === undefined ? PG_E : TAB_PAGES[i]; return render(); });
        G.onAsk(redraw);
        if (ctx.onLayout) ctx.onLayout(redraw);
        if (ui.isVisible && ui.isVisible('MAIN')) show(true);
        await render();
        log.info('Flex Fuel ready');
    },
};
