'use strict';
/**
 * feed.js - one read-only line to the engine unit for the pages that show or record its values (live.js, log.js), so that
 * two of them at once share the readings instead of asking twice.
 *
 *   const feed = Feed.of(ctx)            the same one for every part of the app
 *   feed.need(id, fn)                    fn() before each round: { keys, mis, pace, then, idle }; null: no longer needed
 *       keys   values to read (livevalues.js);  mis: the misfires too;  pace: ms between two rounds
 *       groups, line   for the logger: what is asked together, and called when the first group has just been read (livereader.js)
 *       then   called after each round;  idle: called instead while nothing can be read (car off, sample data)
 *   feed.raw(key)    the value now (°C, kPa, bar ...), or null;   feed.carNow()   the car's own signals
 *   feed.speed()     { ms: how long a request takes, direct: the direct link's state, or null when it is off }
 *   feed.demo()      sample values are shown;   feed.says()   why nothing is read, or null
 *   feed.resting()   the ignition has been off for REST_MS and the engine doesn't turn: nothing is asked, the engine unit may sleep
 * Without a need nothing is asked.
 */
const Car = require('./kit/car');
const { onParked } = require('./plausible');
const { watchCondition } = require('./kit/condition');
const G = require('./look');
const { ReadOnlyDiag } = require('./kit/readonly-diag');
const TwinDme = require('./kit/twin_dme');
const { LiveReader } = require('./livereader');
const { Direct } = require('./direct');

const GAP_MS = 25, DIRECT_GAP_MS = 10;       // between two requests
const REST_MS = 20000, TURNS_MS = 5000;
const isNum = G.isNum, feeds = new WeakMap();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function create(ctx) {
    const { settings, signals, log } = ctx, t0 = Date.now();
    const car = new Car(ctx, ['rpm', 'speed', 'temps', 'gear']);
    const link = new ReadOnlyDiag(signals, log);
    link.init().catch((e) => log.warn('live: diagnostic link: ' + e));
    onParked(signals, log, () => { delete car.live.oil; delete car.live.coolant; });
    // (5: someone in the car, the ignition off. Started from outside the engine may run all the same)
    let offAt = 0;
    watchCondition(signals, log, (n) => { offAt = n <= 5 ? offAt || Date.now() : 0; }, { strict: true });
    const resting = () => !!offAt && Date.now() - offAt > REST_MS && !(car.live.rpm > 0 && Date.now() - car.lastCar < TURNS_MS);
    const reader = new LiveReader(link, { twin: new TwinDme(link, { dataDir: ctx.dataDir, log }), log });
    const needs = new Map();
    let running = false, wasOff = false, logging = false, stopped = false;
    // (Stop all, in any app's settings: nothing is asked until it ends)
    if (ctx.onPanic) ctx.onPanic((on) => { stopped = !!on; if (on) link.cancel(); });

    // the engine unit's reads over the car's network instead, where that is quicker (direct.js); off unless switched on.
    // What may be asked is checked before it gets there (kit/readonly-diag.js), and it is only used while something is read
    const direct = new Direct({ log, allowed: () => needs.size > 0 && !stopped && link.available && !link.parked, hold: () => logging, took: () => ({ ms: link.stats.ms, n: link.stats.timed }),
        ask: (unit, bytes) => link.physical(unit, bytes[0], bytes.slice(1), 1500, (u) => (u[0] === 0x62 && u[1] === bytes[1] && u[2] === bytes[2]) || (u[0] === 0x7F && u[1] === bytes[0])) });
    link.via = (unit, bytes, ms) => (unit === 0x12 ? direct.request(unit, bytes, ms) : undefined);
    const directSync = () => (settings.get('directLink') === true ? direct.start() : direct.stop());
    settings.onChange((k) => { if (k === 'directLink') directSync(); });
    directSync();
    const speed = () => ({ ms: reader.ms, direct: settings.get('directLink') === true ? direct.state : null });

    const demo = () => { const m = settings.get('demo'); return m === 'on' || (m !== 'off' && Date.now() - t0 > 6000 && !link.available); };
    /** The car's own signals; none (never the sample drive) until they come, unless the whole page is a sample. */
    const carNow = () => { const d = car.data(); return (d.demo && !demo()) || (link.parked && !demo()) ? {} : d; };

    const wave = (s, a, b, p) => a + (b - a) * (0.5 + 0.5 * Math.sin((Date.now() - t0) / 1000 / s + (p || 0)));
    /** Sample values: a car driven briskly. */
    function sample(k) {
        const g = 0.5 + 0.5 * Math.sin((Date.now() - t0) / 2600), n = /^ign(\d)$/.exec(k);
        if (n) return Math.round((9 + 15 * (1 - g) + (n[1] === '3' ? -1.5 : 0) + 0.4 * Math.sin(Date.now() / 700 + +n[1])) * 10) / 10;
        return SAMPLE(k, g, wave);
    }
    function raw(k) {
        const d = carNow();
        if ((k === 'oil' || k === 'coolant') && isNum(d[k])) return d[k];
        return demo() ? sample(k) : reader.get(k);
    }
    const says = () => (demo() ? 'Sample data' : stopped ? 'Stopped by Stop all' : !link.available ? 'Waiting for the car\'s diagnostic link' : link.parked ? 'The car is off' : resting() ? 'The ignition is off' : link.silent(0x12) || reader.quiet() ? 'The engine computer is not answering. Is the ignition on?' : null);

    async function run() {
        if (running) return;
        running = true;
        try {
            while (needs.size) {
                const now = Array.from(needs).map(([id, fn]) => ({ id, fn, q: fn() }));
                const tell = (what) => now.forEach((n) => { if (n.q[what] && needs.get(n.id) === n.fn) n.q[what](); });
                if (demo() || stopped || !link.available || link.parked || resting()) {
                    wasOff = wasOff || link.parked || resting();
                    reader.want([], false);
                    tell('idle');
                    await wait(demo() ? 120 : 500);
                    continue;
                }
                if (wasOff) { wasOff = false; reader.wake(); }
                const keys = now.reduce((a, n) => a.concat(n.q.keys), []);
                const lead = now.find((n) => n.q.groups);
                logging = now.some((n) => n.q.logging);
                link.gapMs = direct.ready ? DIRECT_GAP_MS : GAP_MS;
                reader.onLine = () => tell('line');
                reader.want(keys.filter((k, i) => keys.indexOf(k) === i), now.some((n) => n.q.mis), lead && lead.q.groups);
                const sent = link.stats.sent;
                await reader.round();
                tell('then');
                // (nothing was due: no need to look again at once)
                await wait(Math.max(link.stats.sent === sent ? 100 : 0, Math.min.apply(null, now.map((n) => n.q.pace))));
            }
        } catch (e) { log.warn('live: ' + (e && e.stack || e)); } finally { running = false; reader.want([], false); }
        // (needed again while the last round ended, or a round that failed: on in a moment)
        if (needs.size) setTimeout(run, 1000);
    }
    function need(id, fn) {
        if (!fn) { needs.delete(id); if (!needs.size) reader.want([], false); return; }
        needs.set(id, fn);
        direct.kick();
        run();
    }
    return { link, reader, need, speed, raw, carNow, demo, says, resting };
}

function SAMPLE(k, g, wave) {
    return { iat: wave(19, 31, 44), chargeAir: wave(17, 36, 52), coolant: 92, oil: 98, outside: 17.5, gearbox: 84, radiator: 61, exhaust: wave(9, 480, 760), ecu: 52, ambient: 100.6, charge: 70 + 155 * g, chargeTarget: 74 + 156 * g,
        rail: 90 + 210 * g, railTarget: 95 + 210 * g, low: 5.2 + 0.2 * g, timing: 10 + 15 * (1 - g), retard: g > 0.93 ? -1.5 : 0, knock: 0, lambda: 1 - 0.19 * g, lambdaTarget: 1 - 0.2 * g, trimShort: wave(3, -3, 4), trimLong: 1.6,
        load: 25 + 135 * g, throttle: 12 + 86 * g, volt: 14.2,
        rpm: 1500 + 5200 * g, pedal: 10 + 90 * g, torque: 80 + 520 * g, airflow: 60 + 1100 * g, wgPos: 95 - 60 * g, wgDuty: 20 + 55 * g }[k];
}

/** The app's one feed: made by the first part that asks. */
function of(ctx) {
    if (!feeds.has(ctx.signals)) feeds.set(ctx.signals, create(ctx));
    return feeds.get(ctx.signals);
}

module.exports = { of };
