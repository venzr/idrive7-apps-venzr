'use strict';
/**
 * conditions.js - what a run or a pull was made in, kept with it: intake air, ethanol, outside air and the tune.
 *
 *   const c = Conditions.of(ctx)
 *   c.look(id, on)              a page that times runs is on screen: the intake air is read every 2 s (feed.js)
 *   c.snapshot(t0, demo)        { iat, e, hand, out, tune } for a run that began at t0 (°C, %; hand: ethanol set by hand),
 *                               only what is known, null when nothing is
 *   of a saved run:
 *   get(run)                    its conditions; the outside air of one saved before there were any
 *   words(c, us)                [[label, value], ...] to show
 *   line(c, us)                 the same as one line of text
 *   apart(a, b, us)             what makes two runs hard to compare, in words
 */
const Feed = require('./feed');

const AIR_MS = 5 * 60000, E_MS = 30 * 60000;       // how old a reading may be: intake air, ethanol
const STAGES = { stock: 'Stock', s1: 'Stage 1', s1p: 'Stage 1+', s2: 'Stage 2', s2p: 'Stage 2+', s3: 'Stage 3', custom: 'Custom' };
const isNum = (x) => typeof x === 'number' && isFinite(x), one = (x) => Math.round(x * 10) / 10;
const made = new WeakMap();

function create(ctx) {
    const { settings, signals, log } = ctx, feed = Feed.of(ctx), air = [];
    let outside = null;
    signals.watch('de.bmw.infrastructure.EnvironmentalInformation', '1', {
        // 0.5 deg C per bit from -40, 255 = no value (as Drag Timer)
        ExteriorTemperature: (v) => { const raw = v && v.temperatureExterior; if (typeof raw === 'number' && raw !== 255) outside = raw * 0.5 - 40; },
    }, log);
    setInterval(() => {
        const v = feed.demo() ? null : feed.raw('iat'), now = Date.now();
        if (isNum(v)) air.push([now, v]);
        while (air.length && now - air[0][0] > 2 * AIR_MS) air.shift();
    }, 1000);

    /** the intake air a run began with: the last reading before it, else the first one after */
    function intake(t0) {
        const before = air.filter((x) => x[0] <= t0 + 1000 && t0 - x[0] < AIR_MS).pop(), after = air.find((x) => x[0] > t0 && x[0] - t0 < AIR_MS);
        return before || after ? (before || after)[1] : null;
    }
    function tune() {
        const s = STAGES[settings.get('runTune')], rev = Number(settings.get('runTuneRev'));
        return s ? s + (rev > 0 ? ' v' + rev : '') : null;
    }
    return {
        look: (id, on) => feed.need('cond-' + id, on ? () => ({ keys: ctx.engineOff && ctx.engineOff() ? [] : ['iat'], pace: 1000 }) : null),
        snapshot(t0, demo) {
            const c = {}, name = tune();
            if (demo) Object.assign(c, { iat: 29, e: 42, out: 18 });
            else {
                const i = intake(t0), f = ctx.peek ? ctx.peek('flex') : null;
                if (isNum(i)) c.iat = one(i);
                // (not a 0 % that only means the car doesn't say)
                if (f && isNum(f.value) && !f.demo && !f.zero && (f.hand || Date.now() - f.at < E_MS)) { c.e = Math.round(f.value); if (f.hand) c.hand = true; }
                if (outside !== null) c.out = outside;
            }
            if (name) c.tune = name;
            return Object.keys(c).length ? c : null;
        },
    };
}
function of(ctx) {
    if (!made.has(ctx.signals)) made.set(ctx.signals, create(ctx));
    return made.get(ctx.signals);
}

function get(run) {
    const c = Object.assign({}, run && run.cond), old = run && (run.air && isNum(run.air.c) ? run.air.c : run.airC);
    if (!isNum(c.out) && isNum(old)) c.out = old;
    return c;
}
const deg = (c, us) => Math.round(us ? c * 1.8 + 32 : c) + (us ? ' °F' : ' °C');
/** one condition as text, null when it isn't known */
const TEXT = {
    iat: (c, us) => (isNum(c.iat) ? deg(c.iat, us) : null),
    e: (c) => (isNum(c.e) ? c.e + ' %' : null),
    out: (c, us) => (isNum(c.out) ? deg(c.out, us) : null),
    tune: (c) => c.tune || null,
};
const NAMES = [['iat', 'Intake air'], ['e', 'Ethanol'], ['out', 'Outside'], ['tune', 'Tune']];
const words = (c, us) => NAMES.map(([k, l]) => [l, TEXT[k](c, us)]).filter((x) => x[1] !== null);
const line = (c, us) => words(c, us).map(([l, v]) => (l === 'Tune' ? v : l + ' ' + v)).join(',   ');

function apart(a, b, us) {
    const out = [], x = get(a), y = get(b), far = (k, d) => isNum(x[k]) && isNum(y[k]) && Math.abs(x[k] - y[k]) >= d, gap = (k) => Math.round(Math.abs(x[k] - y[k]) * (us ? 1.8 : 1)) + (us ? ' °F' : ' °C');
    if (far('iat', 10)) out.push('intake air ' + gap('iat') + ' apart');
    if (far('e', 5)) out.push('ethanol ' + Math.abs(x.e - y.e) + ' % apart');
    if (far('out', 8)) out.push('outside air ' + gap('out') + ' apart');
    return out;
}
module.exports = { of, get, words, line, apart, TEXT, NAMES };
