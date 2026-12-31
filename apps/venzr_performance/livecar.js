'use strict';
/**
 * livecar.js - the values the car sends by itself, for Live (livelist.js, 'car.x'): fuel level, tires, trip, gear ... Nothing is asked
 * of a control unit for them. An interface is listened to only once a value of it is on screen, and none any more a while after
 * Live was left.
 *
 *   const car = new LiveCar({ signals, log, now })
 *   car.want(ids)      the values on screen ('tank', 'tpFL' ...);  car.rest()  Live isn't on screen: listening ends soon
 *   car.get(id)        the value (°C, bar, km, l ..., or words), or null;  car.state(id)  'ok', 'asking' or 'none'
 *   car.forget()       the car was locked and left: none of it is true any more
 */
const G0 = 9.80665;
const V = 'de.bmw.infotainment.vehicle.', KOMBI = 'de.bmw.infotainment.KombiIF', TPMS = V + 'TPMS', FES = 'de.bmw.infotainment.drivingexcitement.FES', VEHICLE = V + 'Vehicle';
const isNum = (x) => typeof x === 'number' && isFinite(x);
// (fields a car may not send again by themselves are asked for now and then: BMW's own call app only ever reads the tires)
const POLL = { [TPMS]: 10000, [KOMBI]: 10000 }, REST_MS = 20000, NONE_MS = 15000;
const PRESS = { 1: 'BAR', 2: 'KPA', 3: 'PSI' };

const num = (i, f, m, k, o, top, low, high) => ({ i, f, of: (v) => { const x = v[m]; if (!isNum(x) || x < 0 || x >= top) return null; const n = x * k + (o || 0); return (low === undefined || n >= low) && (high === undefined || n <= high) ? n : null; } });
const words = (x) => { const s = String(x).replace(/_+/g, ' ').trim().toLowerCase(); return s.charAt(0).toUpperCase() + s.slice(1); };
const NO_WORD = /UNGUELTIG|UNBEFUELLT|INITIALISIERUNG|NICHT_VERFUEGBAR|RESERVIERT|FEHLER|INVALID/;
const pick = (i, f, m, map) => ({ i, f, of: (v) => { const x = v[m]; if (x === undefined || x === null) return null; if (Object.prototype.hasOwnProperty.call(map, x)) return map[x]; return typeof x === 'string' && x && !NO_WORD.test(x) ? words(x) : null; } });

const MODES = { SPORT_DYNAMIC: 'Sport', SPORT_EXPERT: 'Sport plus', ECO_PRO_EFFICIENT: 'Eco pro', 1: 'Sport', 2: 'Sport plus', 3: 'Sport individual', 4: 'Comfort', 5: 'Comfort plus', 6: 'Comfort individual', 7: 'Eco pro', 8: 'Eco pro plus', 9: 'Eco pro individual', 10: 'Adaptive' };
const DIP = ['UNTER_MINIMUM', 'AM_MINIMUM', '1_4', '2_4', '3_4', '4_4', '5_4', 'UEBERFUELLT'], DIPS = ['Below minimum', 'At minimum', '1/4', '2/4', '3/4', 'Full', 'Above full', 'Overfilled'];
const LEVELS = DIP.reduce((a, d, n) => { a['MOTOROELSTAND_' + d] = a[n] = DIPS[n]; return a; }, { MOTOROELSTAND_OK: 'OK', 13: 'OK', SERVICEFUNKTION_AKTIV: 'Measuring', 14: 'Measuring' });
const USE = { VERBRAUCH_IN_L_S_100KM: 'l/100km', VERBRAUCH_IN_MPG_UK: 'mpg UK', VERBRAUCH_IN_MPG_US: 'mpg', VERBRAUCH_IN_KM_S_L: 'km/l', 1: 'l/100km', 2: 'mpg UK', 3: 'mpg', 4: 'km/l' }, SPEEDS = { KM_S_H__KM: 'km/h', MPH__MLS: 'mph', 1: 'km/h', 2: 'mph' };
// (in the unit the cluster is set to, which comes with it)
const average = (m, unit, map) => ({ i: KOMBI, f: 'statusBordcomputerAverage', of: (v) => (isNum(v[m]) && v[m] >= 0 && v[m] < 65530 ? (v[m] / 10).toFixed(1) + (map[v[unit]] ? ' ' + map[v[unit]] : '') : null) });

const ITEMS = {
    torque: num(FES, 'statusActualValueTorque2', 'actualValueTorqueCrankshaft', 0.5, -1023.5, 4094),
    mode: pick(FES, 'statusFESVehicleDynamicSwitchHMI', 'actualValueModeDrivingExperience', MODES),
    tank: num(KOMBI, 'statusRangeTankStatus', 'fluidLevelFuelTank', 1, 0, 254),
    range: num(KOMBI, 'statusRangeTankStatus', 'range', 1, 0, 4094),
    odo: num(KOMBI, 'statusRangeTankStatus', 'mileageKilometre', 1, 0, 16777214),
    avgUse1: average('consumptionAverage1BC1', 'statusUnitOfMeasurementConsumptionBC', USE), avgUse2: average('consumptionAverage2BC2', 'statusUnitOfMeasurementConsumptionBC', USE),
    avgSpeed1: average('speedAverage1BC1', 'statusUnitOfMeasurementSpeedBC', SPEEDS), avgSpeed2: average('speedAverage2BC2', 'statusUnitOfMeasurementSpeedBC', SPEEDS),
    tripDist: num(KOMBI, 'statusBordcomputerTravelData', 'wayPassed', 1, 0, 65534),
    tripTime: { i: KOMBI, f: 'statusBordcomputerTravelData', of: (v) => { const h = v.rideDurationHours, m = v.rideDurationMinutes; return isNum(h) && isNum(m) && h >= 0 && h < 65534 && m >= 0 && m < 60 ? h + ':' + String(m).padStart(2, '0') + ' h' : null; } },
    gLong: num(V + 'CDS2', 'statusLongitudinalAccelerationMassCenter', 'longitudinalAccelerationCentreOfGravity', 0.002 / G0, -65 / G0, 65534, -5, 5),
    gLat: num(V + 'CDS2', 'statusLateralAccelerationMassCenter', 'lateralAccelerationCentreOfGravity', 0.002 / G0, -65 / G0, 65534, -5, 5),
    yaw: num(V + 'CDS2', 'statusYawVelocityVehicle', 'yawVelocityVehicle', 0.005, -163.84, 65534, -160, 160),
    battery: num(V + 'CDS', 'statusBattery2', 'conditionBatteryChargingCondition', 1, 0, 101),
    oilDip: pick(V + 'Vehicle2', 'statusOilDipstick2', 'fluidLevelEngineOilRelative', LEVELS),
    steer: { i: 'de.bmw.chassis.SteeringAngle', f: 'ActualSteeringAngleDriver', of: (v) => { let x = v.actualValueSteeringAngleDriver; if (!isNum(x)) return null; if (x >= 32768) x -= 65536; x *= 0.04395; return Math.abs(x) <= 900 ? x : null; } },
};
['FL', 'FR', 'RL', 'RR'].forEach((c) => {
    // 0.1 a step, in the car's pressure unit; the four of a field together
    const tire = (f, m) => ({ i: TPMS, f, press: true, of: (v, unit) => { const x = v[m]; if (!isNum(x) || x <= 0 || x >= 65532) return null; const n = x * (unit === 'PSI' ? 0.1 / 14.5038 : unit === 'KPA' ? 0.001 : 0.1); return n <= 8 ? n : null; } });
    ITEMS['tp' + c] = tire('statusTyrePressure', 'actualValuePressureTyre' + c + 'H'); ITEMS['tg' + c] = tire('statusTargetTyrePressure', 'targetPressureTyre' + c + 'H');
    ITEMS['tt' + c] = num(TPMS, 'statusTyreTemperature', 'actualValueTemperatureTyre' + c + 'H', 1, -40, 65534, -40, 150);
});
/** every field of an interface */
const fieldsOf = (i) => Object.keys(ITEMS).filter((id) => ITEMS[id].i === i).map((id) => ITEMS[id].f).filter((f, n, a) => a.indexOf(f) === n);

class LiveCar {
    constructor(o) { this.signals = o.signals; this.log = o.log; this.now = o.now || Date.now; this.on = {}; this.got = {}; this.asked = {}; this.unit = null; this.timer = null; }
    has(id) { return !!ITEMS[id]; }
    want(ids) {
        if (this.timer) { clearTimeout(this.timer); this.timer = null; }
        ids.forEach((id) => { const q = ITEMS[id]; if (!q) return; if (!this.asked[id]) this.asked[id] = this.now(); this._listen(q.i); if (q.press) this._listen(VEHICLE); });
    }
    _listen(i) {
        if (this.on[i]) return;
        const me = this.on[i] = { sub: null, over: false }, handlers = {};
        const take = (f) => (v) => { if (!me.over && v && typeof v === 'object') this.got[i + ' ' + f] = v; };
        if (i === VEHICLE) handlers.statusNewCurrentUnitsStatusExt = (v) => { const u = v && v.unitOfMeasurementAirPressure; if (!me.over) this.unit = PRESS[u] || (['BAR', 'KPA', 'PSI'].indexOf(u) >= 0 ? u : this.unit); };
        else fieldsOf(i).forEach((f) => { handlers[f] = take(f); });
        Promise.resolve().then(() => this.signals.watch(i, '1', handlers, this.log, POLL[i] ? { pollMs: POLL[i] } : undefined)).then((s) => { me.sub = s; if (me.over) this._end(me); })
            .catch((e) => { if (this.on[i] === me) delete this.on[i]; if (this.log) this.log.warn('live: ' + i + ': ' + e); });
    }
    _end(me) { me.over = true; if (me.sub && me.sub.shutdown) { try { Promise.resolve(me.sub.shutdown()).catch(() => {}); } catch (e) { /* it is gone already */ } } }
    rest() {
        if (this.timer || !Object.keys(this.on).length) return;
        this.timer = setTimeout(() => { this.timer = null; Object.keys(this.on).forEach((i) => this._end(this.on[i])); this.on = {}; this.asked = {}; this.got = {}; }, REST_MS);
        if (this.timer.unref) this.timer.unref();
    }
    forget() { this.got = {}; this.asked = {}; }
    get(id) { const q = ITEMS[id], v = q && this.got[q.i + ' ' + q.f]; if (!v) return null; const x = q.of(v, this.unit); return x === undefined ? null : x; }
    state(id) { return this.get(id) !== null ? 'ok' : this.asked[id] && this.now() - this.asked[id] > NONE_MS ? 'none' : 'asking'; }
}
module.exports = { LiveCar, ITEMS, fieldsOf };
