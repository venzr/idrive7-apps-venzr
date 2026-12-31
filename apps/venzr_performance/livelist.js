'use strict';
/**
 * livelist.js - everything Live can show: its name, where it comes from, how it is written, its scale. In groups for All values.
 *
 *   VALUES[id] = { name, group, from: [keys], of(v), ... }
 *       from     what it is made of, all of it needed: keys of livevalues.js (the engine unit is asked) or 'car.x' (livecar.js: the
 *                car sends it by itself);  also: keys that only add to it (a target)
 *       of(v)    the value out of those, where it isn't the first of them as it is
 *       u(U), show(v, U), d(U)    unit, the number in it, its decimals (or a number);  text(v): words instead of a number
 *       range    [lowest, highest] of its bar and dial;  warn, crit: coloured from there on;  sign: the bar starts at 0
 *       target(v), note(v)        a target (a mark on the bar), a second value beside it
 *       cyl      the cylinder it is of: left out on an engine with fewer
 *       demo     about what it is in the sample drive (demo2: up to this at full throttle)
 *   GROUPS = [[name, [ids]]];  U = units(settings) = { us, gal, tq, pw };  search(text, has)  ids whose name fits
 * Values are kept in °C, bar, km/h, km, l, Nm, kW, %, °; only written in the units set.
 */
const MPH = 1.609344, PSI = 14.5038, GAL = 3.785411784, G0 = 9.80665;
const isNum = (x) => typeof x === 'number' && isFinite(x);
const K = {
    temp: { u: (U) => (U.us ? '°F' : '°C'), show: (v, U) => (U.us ? v * 1.8 + 32 : v), d: 0 },
    press: { u: (U) => (U.us ? 'psi' : 'bar'), show: (v, U) => (U.us ? v * PSI : v), d: (U) => (U.us ? 0 : 1) },
    press1: { u: (U) => (U.us ? 'psi' : 'bar'), show: (v, U) => (U.us ? v * PSI : v), d: (U) => (U.us ? 1 : 2) },
    pct: { u: () => '%', d: 0 }, pct1: { u: () => '%', d: 1 }, deg: { u: () => '°', d: 1 }, num: { u: () => '', d: 0 }, num3: { u: () => '', d: 3 },
    speed: { u: (U) => (U.us ? 'mph' : 'km/h'), show: (v, U) => (U.us ? v / MPH : v), d: 0 },
    dist: { u: (U) => (U.us ? 'mi' : 'km'), show: (v, U) => (U.us ? v / MPH : v), d: 0, comma: true },
    vol: { u: (U) => (U.gal ? 'gal' : 'l'), show: (v, U) => (U.gal ? v / GAL : v), d: 1 },
    quart: { u: (U) => (U.gal ? 'qt' : 'l'), show: (v, U) => (U.gal ? v / GAL * 4 : v), d: 1 },
    flow: { u: (U) => (U.gal ? 'gal/h' : 'l/h'), show: (v, U) => (U.gal ? v / GAL : v), d: 1 },
    torque: { u: (U) => ({ lbft: 'lb-ft', kgm: 'kgm' }[U.tq] || 'Nm'), show: (v, U) => (U.tq === 'lbft' ? v * 0.737562 : U.tq === 'kgm' ? v / G0 : v), d: 0 },
    power: { u: (U) => ({ hp: 'hp', ps: 'PS' }[U.pw] || 'kW'), show: (v, U) => (U.pw === 'hp' ? v * 1.34102 : U.pw === 'ps' ? v * 1.35962 : v), d: 0 },
    volt: { u: () => 'V', d: 1 }, amp: { u: () => 'A', d: 0 }, hours: { u: () => 'h', d: 0, comma: true }, gram: { u: () => 'g', d: 1 }, g: { u: () => 'g', d: 2 },
    rpm: { u: () => 'rpm', d: 0 }, kgh: { u: () => 'kg/h', d: 0 }, mm: { u: () => 'mm', d: 2 }, text: { u: () => '', d: 0 },
};
const VALUES = {}, GROUPS = [];
let group = null;
const G = (name) => { group = [name, []]; GROUPS.push(group); };
/** add(id, name, kind, from, more) */
function add(id, name, kind, from, more) {
    VALUES[id] = Object.assign({ name, group: group[0], from: Array.isArray(from) ? from : [from] }, K[kind], more);
    group[1].push(id);
}
const each = (id, name, kind, key, more) => { for (let n = 1; n <= 6; n++) add(id + n, name + ', cylinder ' + n, kind, key + n, Object.assign({ cyl: n }, more)); };
const corners = (id, name, kind, key, more) => [['FL', 'front left'], ['FR', 'front right'], ['RL', 'rear left'], ['RR', 'rear right']].forEach(([c, w]) => add(id + c, name + ', ' + w, kind, 'car.' + key + c, more));

G('Engine');
add('rpm', 'Engine speed', 'rpm', 'car.rpm', { range: [0, 7000], comma: true });
add('power', 'Engine power', 'power', ['car.torque', 'car.rpm'], { of: (v) => Math.max(0, v['car.torque']) * v['car.rpm'] / 9549, range: [0, 400], demo: 40, demo2: 330 });
add('torque', 'Engine torque', 'torque', 'car.torque', { range: [0, 800], demo: 120, demo2: 590 });
add('load', 'Air charge', 'pct', 'load', { range: [0, 200] });
add('pedal', 'Gas pedal', 'pct', 'pedal', { range: [0, 100] });
add('throttle', 'Throttle', 'pct', 'throttle', { range: [0, 100] });
add('runTime', 'Time since engine start', 'num', 'runTime', { u: () => 'min', range: [0, 120], demo: 24 });
add('camIn', 'Intake cam (VANOS)', 'deg', 'camIn', { also: ['camInT'], target: (v) => v.camInT, range: [50, 130], demo: 105 });
add('camEx', 'Exhaust cam (VANOS)', 'deg', 'camEx', { also: ['camExT'], target: (v) => v.camExT, range: [50, 130], demo: 98 });
add('lift', 'Intake valve lift', 'mm', 'lift', { also: ['liftT'], target: (v) => v.liftT, range: [0, 10], demo: 2.1, demo2: 9.4 });
G('Temperatures');
add('oil', 'Engine oil', 'temp', 'oil', { range: [40, 140], warn: 125, crit: 140, dial: [38, 148] });
add('oilFilter', 'Oil after the filter', 'temp', 'oilFilter', { range: [40, 140], warn: 125, crit: 140, dial: [38, 148], demo: 97 });
add('oilSump', 'Oil in the sump', 'temp', 'oilSump', { range: [40, 140], warn: 125, crit: 140, dial: [38, 148], demo: 95 });
add('coolant', 'Coolant', 'temp', 'coolant', { range: [40, 125], warn: 112, crit: 120, dial: [40, 130] });
add('gearbox', 'Transmission oil', 'temp', 'gearbox', { range: [20, 130], warn: 115, crit: 125, dial: [20, 140] });
add('iat', 'Intake air (IAT)', 'temp', 'iat', { range: [0, 80], warn: 55, crit: 70 });
add('chargeAir', 'Charge air', 'temp', 'chargeAir', { range: [0, 80], warn: 60, crit: 75 });
add('outside', 'Outside', 'temp', 'outside', { range: [-20, 45] });
add('radiator', 'Radiator outlet', 'temp', 'radiator', { range: [20, 110] });
add('exhaust', 'Exhaust', 'temp', 'exhaust', { range: [0, 950], comma: true });
add('fuelTemp', 'Fuel', 'temp', 'fuelTemp', { range: [-20, 80], demo: 31 });
add('ecu', 'Engine computer', 'temp', 'ecu', { range: [0, 110] });
add('opfTemp', 'Particulate filter', 'temp', 'opfTemp', { range: [0, 950], comma: true, demo: 480 });
G('Oil');
add('oilPress', 'Oil pressure', 'press', ['oilAbs', 'ambientBar'], { of: (v) => Math.max(0, v.oilAbs - v.ambientBar), range: [0, 7], demo: 2, demo2: 5.1 });
add('oilLevel', 'Oil level above minimum', 'quart', 'oilLevel', { range: [0, 1.5], demo: 0.8 });
add('oilDip', 'Oil level', 'text', 'car.oilDip', { text: true });
add('oilLife', 'Oil life left, by hours', 'pct', 'oilLife', { range: [0, 100], demo: 71 });
add('oilLifeFuel', 'Oil life left, by fuel used', 'pct', 'oilLifeFuel', { range: [0, 100], demo: 68 });
add('oilHours', 'Hours on this oil', 'hours', 'oilHours', { range: [0, 400], demo: 96 });
add('oilKm', 'Distance on this oil', 'dist', 'oilKm', { range: [0, 16000], demo: 5150 });
add('oilFuel', 'Fuel in the oil', 'gram', 'oilFuel', { d: 0, range: [0, 600], demo: 60 });
add('oilPump', 'Oil pump', 'pct', 'oilPump', { range: [0, 100], demo: 38, demo2: 74 });
G('Fuel');
add('rail', 'Fuel pressure, high', 'press', 'rail', { d: 0, range: [0, 350], also: ['railTarget'], target: (v) => v.railTarget });
add('low', 'Fuel pressure, low', 'press', 'low', { range: [0, 8] });
add('fuelUse', 'Fuel used right now', 'flow', 'fuelUse', { range: [0, 120], demo: 4, demo2: 92 });
add('ethanol', 'Ethanol in the fuel', 'pct', 'ethanolNow', { range: [0, 100], demo: 42 });
add('tank', 'Fuel in the tank', 'vol', 'car.tank', { range: [0, 70], demo: 38 });
add('tankL', 'Tank sensor, left', 'vol', 'tankL', { range: [0, 35], demo: 19 });
add('tankR', 'Tank sensor, right', 'vol', 'tankR', { range: [0, 35], demo: 19 });
add('octane', 'Fuel quality', 'num', 'octane', { u: () => 'RON', d: 1, range: [88, 100], demo: 96.4 });
add('sinceFill', 'Time since the last fill-up', 'hours', 'sinceFill', { range: [0, 200], demo: 31 });
add('fillsHigh', 'Fill-ups, high quality', 'num', 'fillsHigh', { range: [0, 200], demo: 88 });
add('fillsMid', 'Fill-ups, medium quality', 'num', 'fillsMid', { range: [0, 200], demo: 6 });
add('fillsLow', 'Fill-ups, low quality', 'num', 'fillsLow', { range: [0, 200], demo: 0 });
G('Boost and air');
add('boost', 'Boost', 'press1', ['charge', 'ambient'], { d: 1, of: (v) => (v.charge - v.ambient) / 100, range: [-1, 2], sign: true, target: (v) => (isNum(v.chargeTarget) ? (v.chargeTarget - v.ambient) / 100 : null), also: ['chargeTarget'] });
add('boostOff', 'Boost, off its target by', 'press1', 'boostOff', { range: [-0.5, 0.5], sign: true, demo: 0.02 });
add('manifold', 'Intake manifold pressure', 'press1', 'manifold', { of: (v) => v.manifold / 100, range: [0, 3], demo: 0.6, demo2: 2.3 });
add('ambient', 'Outside air pressure', 'press1', 'ambient', { of: (v) => v.ambient / 100, range: [0.7, 1.1] });
add('airflow', 'Air mass flow', 'kgh', 'airflow', { range: [0, 1500], comma: true });
add('wgPos', 'Wastegate position', 'pct', 'wgPos', { range: [0, 100] });
add('wgDuty', 'Wastegate duty', 'pct', 'wgDuty', { range: [0, 100] });
G('Ignition and knock');
add('timing', 'Ignition timing', 'deg', 'timing', { range: [-10, 45], sign: true });
add('retard', 'Knock retard', 'deg', 'retard', { range: [-10, 10], sign: true });
add('knock', 'Knock right now', 'text', 'knock', { text: (v) => (v.knock === 1 ? 'Yes' : 'No') });
add('knockAdapt', 'Knock adaptation', 'deg', 'knockAdapt', { range: [-10, 10], sign: true, demo: -0.4 });
each('ign', 'Timing', 'deg', 'ign', { range: [-10, 45], sign: true });
each('kSig', 'Knock sensor', 'num', 'kSig', { d: 2, range: [0, 5], demo: 0.4, demo2: 1.6 });
each('kRef', 'Knock reference', 'num', 'kRef', { d: 2, range: [0, 5], demo: 0.5, demo2: 1.8 });
each('rough', 'Rough running', 'num', 'rough', { d: 1, range: [-20, 20], sign: true, demo: 0.6 });
G('Fuel mixture');
add('lambda', 'Lambda', 'num', 'lambda', { show: (v) => Math.min(v, 2), d: 2, range: [0.7, 1.3], also: ['lambdaTarget'], target: (v) => (isNum(v.lambdaTarget) ? Math.min(v.lambdaTarget, 2) : null), note: (v) => (v.lambda > 1.9 ? 'fuel cut' : 'AFR ' + (v.lambda * 14.7).toFixed(1)) });
add('trimShort', 'Fuel trim, short', 'pct1', 'trimShort', { range: [-25, 25], sign: true });
add('trimLong', 'Fuel trim, long', 'pct1', 'trimLong', { range: [-25, 25], sign: true });
add('mixAdapt', 'Mixture adaptation', 'num3', 'mixAdapt', { range: [0.8, 1.2], demo: 1.012 });
add('injAdapt', 'Injector adaptation', 'num3', 'injAdapt', { range: [0.8, 1.2], demo: 0.994 });
each('inj', 'Injector correction', 'num3', 'inj', { range: [0.8, 1.2], demo: 1.003 });
G('Battery');
add('volt', 'Battery', 'volt', 'volt', { range: [10, 16] });
add('battAmp', 'Battery current', 'amp', 'battAmp', { range: [-100, 100], sign: true, demo: 6 });
add('battCharge', 'Battery charge', 'pct', 'car.battery', { range: [0, 100], demo: 84 });
add('battHealth', 'Battery health', 'pct', 'battHealth', { range: [0, 100], demo: 91 });
add('battTemp', 'Battery temperature', 'temp', 'battTemp', { range: [-20, 60], demo: 24 });
add('altAmp', 'Alternator current', 'amp', 'altAmp', { range: [0, 250], demo: 62 });
G('Tires');
corners('tp', 'Tire pressure', 'press', 'tp', { d: (U) => (U.us ? 0 : 1), range: [1.5, 3.5], demo: 2.5 });
corners('tt', 'Tire temperature', 'temp', 'tt', { range: [-20, 100], demo: 33 });
corners('tg', 'Tire pressure target', 'press', 'tg', { range: [1.5, 3.5], demo: 2.5 });
G('Driving');
add('speed', 'Speed', 'speed', 'car.speed', { range: [0, 250] });
add('gear', 'Gear', 'text', 'car.gear', { text: true });
add('mode', 'Driving mode', 'text', 'car.mode', { text: true });
add('gLong', 'Acceleration, forward', 'g', 'car.gLong', { range: [-1.2, 1.2], sign: true, demo: 0.05, demo2: 0.62 });
add('gLat', 'Acceleration, sideways', 'g', 'car.gLat', { range: [-1.2, 1.2], sign: true, demo: 0.08 });
add('yaw', 'Yaw rate', 'num', 'car.yaw', { u: () => '°/s', d: 1, range: [-50, 50], sign: true, demo: 1.2 });
add('steer', 'Steering wheel', 'num', 'car.steer', { u: () => '°', range: [-360, 360], sign: true, demo: 4 });
add('odo', 'Odometer', 'dist', 'car.odo', { range: [0, 300000], demo: 93690 });
G('Trip');
add('range', 'Range', 'dist', 'car.range', { range: [0, 900], demo: 452 });
add('tripDist', 'Distance driven', 'dist', 'car.tripDist', { range: [0, 500], demo: 63 });
add('tripTime', 'Driving time', 'text', 'car.tripTime', { text: true });
[1, 2].forEach((n) => {
    add('avgUse' + n, 'Average use, trip ' + n, 'text', 'car.avgUse' + n, { text: true });
    add('avgSpeed' + n, 'Average speed, trip ' + n, 'text', 'car.avgSpeed' + n, { text: true });
});
G('Wear');
add('plugLeft', 'Spark plugs, distance left', 'dist', 'plugLeft', { range: [0, 60000], demo: 31800 });
add('plugKm', 'Spark plugs, distance driven', 'dist', 'plugKm', { range: [0, 60000], demo: 28100 });
add('soot', 'Particulate filter, soot', 'gram', 'soot', { range: [0, 20], demo: 1.4 });
add('ash', 'Particulate filter, ash', 'gram', 'ash', { range: [0, 60], demo: 5.2 });
add('engineHours', 'Engine hours', 'hours', 'engineHours', { range: [0, 6000], demo: 1912 });

/** The units set. */
function units(settings) {
    const us = settings.get('speedUnit') !== 'kmh';
    return { us, gal: us, tq: settings.get('torqueUnit') || 'lbft', pw: settings.get('powerUnit') || 'hp' };
}
const decimals = (q, U) => (typeof q.d === 'function' ? q.d(U) : q.d);
const inUnits = (q, v, U) => (q.show ? q.show(v, U) : v);
/** A number as it is written: '4,753', '-0.2', never '-0.0' */
function write(q, v, U) {
    if (q.text) return String(v);
    let s = inUnits(q, v, U).toFixed(decimals(q, U));
    if (/^-0(\.0+)?$/.test(s)) s = s.slice(1);
    return q.comma ? s.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : s;
}
/** ids whose name or group has each of the words: first those with a word that begins like that */
function search(text, ok) {
    const words = String(text).toLowerCase().split(' ').filter(Boolean), hit = [];
    if (!words.length) return [];
    GROUPS.forEach(([g, ids]) => ids.forEach((id) => {
        const n = VALUES[id].name.toLowerCase(), all = n + ' ' + g.toLowerCase();
        if (ok(id) && words.every((w) => all.indexOf(w) >= 0)) hit.push([new RegExp('(^|[ (])' + words[0]).test(n) ? 0 : n.indexOf(words[0]) >= 0 ? 1 : 2, hit.length, id]);
    }));
    return hit.sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);
}
module.exports = { VALUES, GROUPS, units, write, inUnits, search, isNum };
