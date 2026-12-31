'use strict';
/**
 * car.js - what the car says by itself, kept with or without the screen: nothing is asked of any control unit here.
 *
 *   const S = Now.watch({ signals, log })      the same one for the background and the pages
 *   S.odo (km), S.tank (l), S.rpm, S.speed (km/h), S.oil, S.coolant, S.outside (\u00b0C), S.soc (12 V charge, %), S.torque (Nm), S.state (kit/condition.js)
 *              (the temperatures: null again once the engine has been off and the car silent for OLD_MS, instead of the last drive's)
 *   S.cbs      the car's own service items: [{ id, name, colour, way, date }], texts as the car writes them; null: not sent yet
 *   S.cc       active Check Control messages: [{ id, name, colour, unit }]
 *   S.seen     something has come;   S.on(fn)   fn(what) on 'rpm', 'state', 'soc'
 */
const { watchCondition } = require('./kit/condition');
const Clock = require('./clock');
const isNum = (x) => typeof x === 'number' && isFinite(x);
const sc = (raw, f, o, bad) => (isNum(raw) && raw !== bad ? raw * f + o : null);
const CBS_COLOURS = { DEFAULT: 0, RED: 1, YELLOW: 2, GREEN: 3, ORANGE: 4 };
const made = new WeakMap(), OLD_MS = 10 * 60000, MOST_C = 170, QUIET_MS = 1500;

function walk(o, fn) {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) { o.forEach((x) => walk(x, fn)); return; }
    fn(o);
    Object.keys(o).forEach((k) => { if (o[k] && typeof o[k] === 'object') walk(o[k], fn); });
}
const plain = (x) => String(typeof x === 'string' || isNum(x) ? x : '').replace(/[\x00-\x1f\x7f]/g, '').trim();

function create({ signals, log, engine }) {
    const fns = [], S = { rpmAt: 0, oilAt: 0, coolantAt: 0, torque: null, odo: null, tank: null, rpm: null, speed: null, soc: null, state: undefined, cbs: null, cc: [], seen: false, on: (fn) => { fns.push(fn); } };
    const T = {};
    ['oil', 'coolant', 'outside'].forEach((k) => { T[k] = null; Object.defineProperty(S, k, { get: () => { const q = T[k]; if (q && !(S.rpm > 0) && Clock.since(q.when) > OLD_MS) T[k] = null; return T[k] ? T[k].v : null; } }); });
    const degrees = (k, v) => { if (v !== null && v < MOST_C) { T[k] = { v, when: Clock.moment() }; S[k + 'At'] = Date.now(); } };
    const tell = (what) => { S.seen = true; fns.forEach((fn) => { try { fn(what); } catch (e) { log.warn('car: ' + (e && e.stack || e)); } }); };
    const w = (iface, h) => Promise.resolve(signals.watch(iface, '1', h, log)).catch((e) => log.warn('car: ' + iface + ': ' + (e && e.message || e)));
    w('de.bmw.infotainment.KombiIF', { statusRangeTankStatus: (x) => {
        if (!x) return;
        const odo = sc(x.mileageKilometre, 1, 0, 16777215), tank = sc(x.fluidLevelFuelTank, 1, 0, 255);
        if (odo !== null && odo > 0 && odo < 3e6) S.odo = odo;
        if (tank !== null) S.tank = tank;
        S.seen = true;
    } });
    w('de.bmw.infotainment.vehicle.CDS', {
        statusEngineSpeed2: (x) => { const r = sc(x && x.actualValueRPMEngineCrankshaft, 0.25, 0, 65535); if (r !== null && r < 12000) { S.rpm = r; S.rpmAt = Date.now(); tell('rpm'); } },
        statusEngineTemperature: (x) => { const o = sc(x && x.temperatureEngineOilDrive, 1, -48, 255), c = sc(x && x.temperatureEngineDrive, 1, -48, 255); degrees('oil', o); degrees('coolant', c); },
        statusBattery2: (x) => { const p = x && x.conditionBatteryChargingCondition; if (isNum(p) && p >= 0 && p <= 100) { S.soc = p; tell('soc'); } },
    });
    w('de.bmw.infotainment.vehicle.Vehicle2', { statusCarSpeed2: (x) => { const v = sc(x && x.speedVehicleCentreOfGravity, 0.015625, 0, 65535); if (v !== null && v < 500) { S.speed = v; S.seen = true; } }, ...(engine ? engine.handlers() : {}) });
    w('de.bmw.infotainment.drivingexcitement.FES', { statusActualValueTorque2: (x) => { const r = x && x.actualValueTorqueCrankshaft; S.torque = isNum(r) && r < 4094 ? r * 0.5 - 1023.5 : null; } });
    w('de.bmw.infrastructure.EnvironmentalInformation', { ExteriorTemperature: (x) => { degrees('outside', sc(x && x.temperatureExterior, 0.5, -40, 255)); } });
    // the engine off: some cars stop sending its speed rather than saying 0, and the last one would stay. (Started from
    // outside, the engine runs with the car still locked, and its speed keeps coming.)
    let wait = null;
    const stale = () => {
        if (wait || !(S.state <= 7 && S.rpm > 0)) return;
        wait = setTimeout(() => { wait = null; if (S.state <= 7 && S.rpm > 0 && Date.now() - S.rpmAt > QUIET_MS - 500) { S.rpm = 0; tell('rpm'); } else stale(); }, QUIET_MS);
        if (wait.unref) wait.unref();
    };
    watchCondition(signals, log, (n) => {
        S.state = n; void S.oil; void S.coolant; void S.outside;        // (old ones go before the engine starts)
        stale();
        tell('state');
    }, { strict: true });

    // the cluster's own lists: service items and Check Control
    const names = new Map(), active = new Map();
    const list = () => { S.cc = Array.from(active).map(([id, unit]) => Object.assign({ id, unit, name: null, colour: null }, names.get(id))); };
    const named = (v) => { walk(v, (o) => { const id = o.cCIdentifer !== undefined ? o.cCIdentifer : o.cCIdentifier, n = o.cCShortName || o.cCName; if (id !== undefined && n) names.set(id, { name: plain(n), colour: String(o.cCColor || '') }); }); list(); };
    const cbs = (v) => {
        const arr = Array.isArray(v) ? v : (v && (v.cbsDataServiceList || v.value)) || [];
        if (!Array.isArray(arr)) return;
        const out = [];
        arr.forEach((e) => walk(e, (o) => {
            if (o.cBSIdentifier === undefined) return;
            const c = o.cBSColor, name = plain(o.cBSServcieName || o.cBSServiceName);
            if (name) out.push({ id: o.cBSIdentifier, name, colour: isNum(c) ? c : CBS_COLOURS[String(c)] || 0, way: plain(o.cBSServiceWay), date: plain(o.cBSServiceDate) });
        }));
        S.cbs = out; S.seen = true;
    };
    w('de.bmw.infotainment.KombiInterface_2', { ccList: named, newCCMessage: named, cbsDataServiceList: cbs });
    w('de.bmw.infotainment.checkcontrol.CheckControlMaster', { basicList: (v) => {
        if (Array.isArray(v) || (v && Array.isArray(v.basicList))) active.clear();        // (the whole list: what isn't in it has ended)
        walk(v, (o) => { if (o.ccmId === undefined) return; if (o.activeState === 'AKTIV' || o.activeState === 0) active.set(o.ccmId, isNum(o.requestorDiagAddr) ? o.requestorDiagAddr : null); else active.delete(o.ccmId); });
        list();
    } });
    return S;
}
function watch(o) {
    if (!made.has(o.signals)) made.set(o.signals, create(o));
    return made.get(o.signals);
}
module.exports = { watch };
