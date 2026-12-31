'use strict';
/**
 * The home page: the engine live along the top, the best runs and the best pull large, a card for each other tool with its
 * own number, a status line. Tap a card (or turn the controller to it and press) to open its page; the Home tab comes back.
 */
const fs = require('fs');
const path = require('path');
const G = require('./look');
const { onParked } = require('./plausible');
const Car = require('./kit/car');
const { withAlpha } = require('./kit/canvas');
const Store = require('./store');

const MPH = 1.609344;
const POWER = { hp: [745.7, 'whp'], ps: [735.5, 'wPS'], kw: [1000, 'wkW'] };
const TORQUE = { nm: [1, 0, 'wNm'], lbft: [0.73756, 0, 'wtq'], kgm: [1 / 9.80665, 1, 'wkgm'] };

/** The apps' own result files, read again at most every 2 s. */
function reader(dir) {
    const cache = {};
    return (file) => {
        const c = cache[file];
        if (c && Date.now() - c.at < 2000) return c.data;
        let data = {};
        try { data = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) || {}; } catch (e) { /* nothing saved yet */ }
        cache[file] = { at: Date.now(), data };
        return data;
    };
}

const TIMES = { sprint: [['0-60mph', 'Best 0-60 mph'], ['0-100', 'Best 0-100 km/h']], quarter: [['qm', 'Best 1/4 mile'], ['qm', 'Best 1/4 mile']],
    roll: [['60-130mph', 'Best 60-130 mph'], ['100-200', 'Best 100-200 km/h']] };

/** A best time from what the timers saved (demo runs are never saved): { label, text or null }. */
function bestTime(id, settings, read) {
    const [key, label] = TIMES[id][settings.get('speedUnit') === 'mph' ? 0 : 1];
    const flat = settings.get('draggy_flat') === true, sae = settings.get('draggy_air') === 'sae';
    const store = read('draggy_runs.json')[flat ? (sae ? 'bestFlatStd' : 'bestFlat') : (sae ? 'bestStd' : 'best')] || {};
    // from a standstill, runs with one-foot rollout are kept apart (draggy.js bestKey)
    const b = store[key + (id !== 'roll' && settings.get('rollout') ? '@ro' : '')];
    return { label, text: b ? b.s.toFixed(2) : null };
}

/** The saved pull with the most wheel power: { power, pu, torque, tu, curve: [[rpm, power, torque]] } at the wheels, or null. */
function bestPull(settings, read) {
    const share = (r) => 1 - (r.loss || 0) / 100;
    const pulls = read('dyno_runs.json').runs, best = (Array.isArray(pulls) ? pulls : []).filter((r) => r && G.isNum(r.peakP) && Array.isArray(r.curve)).reduce((a, r) => ((r.peakP || 0) * share(r) > (a ? a.peakP * share(a) : 0) ? r : a), null);
    const [watts, pu] = POWER[settings.get('powerUnit')] || POWER.hp, [k, dec, tu] = TORQUE[settings.get('torqueUnit')] || TORQUE.nm;
    if (!best) return { pu, tu, power: null, torque: null, curve: [] };
    const w = share(best);
    return { pu, tu, power: String(Math.round(best.peakP * w / watts)), torque: (best.peakT * w * k).toFixed(dec),
        curve: (best.curve || []).filter((q) => G.isNum(q.rpm) && G.isNum(q.p) && G.isNum(q.t)).map((q) => [q.rpm, q.p * w / watts, q.t * w * k]) };
}

/* icons, about 80 px, centred on x, y */
const ICONS = {
    launch(cv, x, y, c) {                        // stopwatch
        cv.arc(x, y + 6, 27, 33, 0, 360, c);
        cv.line(x, y - 34, x, y - 27, 7, c);
        cv.line(x - 11, y - 37, x + 11, y - 37, 7, c);
        cv.line(x, y + 6, x + 13, y - 9, 6, c);
    },
    dyno(cv, x, y, c) {                          // power curve on its axes
        cv.line(x - 34, y - 34, x - 34, y + 34, 6, c);
        cv.line(x - 34, y + 34, x + 36, y + 34, 6, c);
        cv.polyline([[x - 24, y + 20], [x - 8, y - 2], [x + 8, y - 18], [x + 22, y - 24], [x + 34, y - 18]], 7, c);
    },
    log(cv, x, y, c) {                           // a sheet with a trace on it
        cv.strokeRoundRect(x - 30, y - 36, 60, 72, 8, 6, c);
        cv.polyline([[x - 19, y + 6], [x - 9, y + 6], [x - 2, y - 14], [x + 7, y + 12], [x + 12, y - 2], [x + 20, y - 2]], 5, c);
        cv.line(x - 17, y + 23, x + 17, y + 23, 4, withAlpha(c, 0.6));
    },
    gforce(cv, x, y, c) {                        // friction circle
        cv.arc(x, y, 32, 37, 0, 360, c);
        cv.arc(x, y, 15, 18, 0, 360, withAlpha(c, 0.6));
        cv.line(x - 34, y, x + 34, y, 3, withAlpha(c, 0.6));
        cv.line(x, y - 34, x, y + 34, 3, withAlpha(c, 0.6));
        cv.circle(x + 12, y - 12, 9, c);
    },
    ethanol(cv, x, y, c) {                       // drop
        cv.arc(x, y + 10, 21, 27, 82, 278, c);
        cv.polyline([[x - 24, y + 6], [x - 14, y - 14], [x, y - 36], [x + 14, y - 14], [x + 24, y + 6]], 6, c);
        cv.arc(x, y + 10, 10, 14, 100, 170, c, { round: true });
    },
    fill(cv, x, y, c) {                          // fuel pump
        cv.strokeRoundRect(x - 30, y - 34, 38, 66, 6, 6, c);
        cv.line(x - 20, y - 12, x - 2, y - 12, 6, c);
        cv.line(x - 36, y + 34, x + 14, y + 34, 6, c);
        cv.polyline([[x + 8, y - 2], [x + 18, y - 2], [x + 18, y + 18], [x + 30, y + 18], [x + 30, y - 16], [x + 18, y - 30]], 5, c);
    },
    replay(cv, x, y, c) {                        // play, in a ring
        cv.arc(x, y, 31, 37, 0, 360, c);
        cv.quad([[x - 10, y - 17], [x + 19, y], [x + 19, y], [x - 10, y + 17]], c);
    },
};

/** Draws an icon smaller: the same calls, about x, y. */
function small(cv, x, y, k) {
    const X = (v) => x + (v - x) * k, Y = (v) => y + (v - y) * k, P = (p) => p.map((q) => [X(q[0]), Y(q[1])]);
    return {
        arc: (a, b, r0, r1, p, q, c, o) => cv.arc(X(a), Y(b), r0 * k, r1 * k, p, q, c, o), circle: (a, b, r, c) => cv.circle(X(a), Y(b), r * k, c),
        line: (a, b, c, d, w, e) => cv.line(X(a), Y(b), X(c), Y(d), w * k, e), polyline: (p, w, c) => cv.polyline(P(p), w * k, c),
        quad: (p, c) => cv.quad(P(p), c), strokeRoundRect: (a, b, w, h, r, l, c) => cv.strokeRoundRect(X(a), Y(b), w * k, h * k, r * k, l * k, c),
    };
}

const clock = (ms) => { const n = Math.floor(ms / 1000), r = n % 60; return Math.floor(n / 60) + ':' + (r < 10 ? '0' : '') + r; };
const ROLLING_FROM = 16;        // km/h (10 mph): already moving, so not about to launch
/* the cards along the bottom: the app (part), the page of it each one opens, its colour, its own number: [value, unit] */
const TOOLS = [
    { id: 'ethanol', part: 'flex', page: 0, name: 'Ethanol', colour: 3, of: (o) => (o.fuel && G.isNum(o.fuel.value) ? [String(Math.round(o.fuel.value)), o.fuel.hand ? '% set' : '% now', o.fuel.doubt] : o.fuel && o.fuel.todo ? ['--', o.fuel.todo, true] : null), none: 'Live E%' },
    { id: 'fill', part: 'flex', page: 1, name: 'Fill-up', colour: 3, of: (o) => (o.fuel && o.fuel.tank ? [o.fuel.tank.text, o.fuel.tank.full ? 'tank' : o.fuel.tank.exact ? o.fuel.tank.unit : o.fuel.tank.unit + ' left'] : null), none: 'E85 mix' },
    { id: 'log', part: 'log', page: 0, name: 'Logger', colour: 0, of: (o) => { const l = o.engine.log; return !l ? null : l.on ? [clock(l.ms), 'recording', false, true] : l.saved ? [String(l.saved), l.saved === 1 ? 'log' : 'logs'] : null; }, none: 'For Datazap' },
    { id: 'gforce', part: 'gforce', page: 0, name: 'G-Force', colour: 1, of: (o) => { const r = o.read('gforce_records.json').comb; return r && r.v > 0 ? [r.v.toFixed(2), 'g best'] : null; }, none: 'Grip, peaks' },
    { id: 'replay', part: 'gforce', page: 3, name: 'Replay', colour: 2, of: (o) => { const l = o.read('recordings/index.json'); return l.length ? [String(l.length), 'saved'] : null; }, none: 'Recordings' },
];

const X0 = 24, X1 = 1576, GAP = 14, W1 = 930, REDLINE = 6500, TOP_RPM = 8000;
const GO = '#2fd27a';

/** The theme's M colours, light blue / blue / red (the stripe's dark blue is too dark for a thin icon on black), then white. */
function mColours(t) {
    const s = t.stripes || [];
    return s.length === 3 ? { icon: [s[0], '#3f8ee0', s[2], t.text] } : { icon: [t.accent, t.accent, t.accent, t.accent] };
}

module.exports = function createMenu(ctx) {
    const { settings } = ctx;
    const car = new Car(ctx, ['rpm', 'speed', 'temps']);
    onParked(ctx.signals, ctx.log, () => { delete car.live.oil; delete car.live.coolant; });
    const read = reader(ctx.dataDir);

    function badge(cv, id, x, y, r, c) {
        for (let k = 2; k >= 0; k--) cv.circle(x, y, r - k * r * 0.13, withAlpha(c, 0.055));
        ICONS[id](small(cv, x, y, r / 62), x, y, c);
    }

    /** Along the top: engine speed with its bar, speed, temperatures; pressed: the Live pages (live.js). */
    function live(cv, t, d, mph, engine, y, h, open) {
        const w = X1 - X0, a = t.sel || t.accent, base = y + h / 2 + 14;
        G.card(cv, X0, y, w, h, undefined, a);
        let x = X0 + 22;
        x += G.slashes(cv, t, x, y + h / 2 - 12, 24) + 16;
        const has = G.isNum(d.rpm), rpm = has ? G.hold('menu-rpm', d.rpm, 150) : 0;
        G.big(cv, t, x, base, has ? String(Math.round(rpm / 10) * 10) : '--', 'rpm', 42, has ? t.text : t.dim);
        const bx = X0 + 250, bw = 400, n = 28, seg = bw / n, bh = Math.min(38, h * 0.48);
        for (let i = 0; i < n; i++) {
            const red = (i + 0.5) / n * TOP_RPM >= REDLINE, on = has && i < G.clamp(d.rpm / TOP_RPM, 0, 1) * n;
            G.slant(cv, bx + i * seg, y + (h - bh) / 2, seg - 1.5, bh, on ? (red ? a : G.tone(t, 'gforce')) : withAlpha(red ? a : '#ffffff', red ? 0.26 : 0.11), 5);
        }
        const temp = (c) => (G.isNum(c) ? String(Math.round(mph ? c * 1.8 + 32 : c)) : '--'), deg = mph ? '\u00b0F' : '\u00b0C';
        // the numbers end at fixed places, so that nothing moves as they change
        [
            [G.isNum(d.speed) ? String(Math.round(G.hold('menu-speed', mph ? d.speed / MPH : d.speed, 200))) : '--', mph ? 'mph' : 'km/h', 762],
            [temp(d.oil), deg + ' oil', 928], [temp(d.coolant), deg + ' coolant', 1108], [temp(engine.iat), deg + ' IAT', 1318],
        ].forEach(([v, u, right]) => {
            cv.text(v, right, base, 42, v === '--' ? t.dim : t.text, { font: 'num', align: 'right' });
            cv.text(u, right + 9, base, 22, t.dim, { font: 'label' });
        });
        if (open && cv.own) {
            cv.text('More', X1 - 56, base - 5, 24, t.text, { font: 'bold', align: 'right' });
            G.glyph(cv, 'right', X1 - 36, base - 13, 11, a);
            cv.target(X0, y, w, h, () => open('live', 0), 'tile-live', 10);
        }
    }

    /** Launch and rolling: the best times, 0-60 the largest. */
    function runs(cv, t, c, mph, y, h, bad, open) {
        G.card(cv, X0, y, W1, h, 0.09, c);
        badge(cv, 'launch', X0 + 54, y + 48, 34, c);
        cv.text('Launch & Rolling', X0 + 104, y + 62, 42, t.text, { font: 'bold' });
        if (bad) cv.text('Did not start', X0 + W1 - 24, y + 60, 24, t.crit, { align: 'right' });
        const base = y + h - 30;
        [['sprint', X0 + 28, 88], ['quarter', X0 + 372, 64], ['roll', X0 + 672, 64]].forEach(([id, x, size], i) => {
            const b = bestTime(id, settings, read);
            if (i) cv.fillRect(x - 42, base - 82, 1, 90, withAlpha('#ffffff', 0.18));
            cv.text(b.label, x, base - size * 0.74 - 16, 24, t.dim, { font: 'label' });
            if (b.text) G.big(cv, t, x, base, b.text, 's', size); else cv.text('No runs yet', x, base - 4, 32, t.dim, { font: 'bold' });
        });
        if (cv.own && !bad) cv.target(X0, y, W1, h, () => { const v = car.data().speed; return open('draggy', G.isNum(v) && v > ROLLING_FROM ? 1 : 0); }, 'tile-launch', 10);
    }

    /** The dyno: the best pull's numbers and its curves. */
    function dyno(cv, t, c, y, h, bad, open) {
        const x = X0 + W1 + GAP, w = X1 - x, b = bestPull(settings, read), base = y + h - 30;
        G.card(cv, x, y, w, h, 0.09, c);
        badge(cv, 'dyno', x + 54, y + 48, 34, c);
        cv.text('Dyno', x + 104, y + 62, 42, t.text, { font: 'bold' });
        const px = x + 300, pw = w - 300 - 28, py = y + 26, ph = h - 30 - 64 - 14 - 26;
        if (b.curve.length > 3 && ph > 40) {
            const r0 = b.curve[0][0], r1 = b.curve[b.curve.length - 1][0], top = Math.max.apply(null, b.curve.map((q) => Math.max(q[1], q[2]))) * 1.06;
            const at = (k) => b.curve.map((q) => [px + 4 + (q[0] - r0) / (r1 - r0 || 1) * (pw - 8), py + ph - q[k] / top * ph]);
            cv.fillRect(px, py, 2, ph, withAlpha('#ffffff', 0.28)); cv.fillRect(px, py + ph, pw, 2, withAlpha('#ffffff', 0.28));
            cv.fillUnder(at(1), py + ph, withAlpha(c, 0.18));
            cv.polyline(at(2), 4, G.tone(t, 'launch')); cv.polyline(at(1), 4, c);
        }
        if (bad) cv.text('Did not start', x + w - 24, y + 60, 24, t.crit, { align: 'right' });
        else if (b.power === null) cv.text('No pulls yet', x + 28, base - 4, 32, t.dim, { font: 'bold' });
        else { G.big(cv, t, x + 28, base, b.power, b.pu, 64); G.big(cv, t, x + 300, base, b.torque, b.tu, 64); }
        if (cv.own && !bad) cv.target(x, y, w, h, () => open('dyno', 0), 'tile-dyno', 10);
    }

    function status(cv, t, d, parts, news, y) {
        if (news) {
            cv.circle(36, y - 9, 7, GO);
            cv.text('Old history added', 56, y, 25, t.text, { font: 'bold' });
            const x = 56 + cv.textWidth('Old history added', 25, { font: 'bold' }) + 16;
            G.put(cv, news, x, y, 25, X1 - x, t.dim, { font: 'label' });
            return;
        }
        const oil = G.isNum(d.oil) ? d.oil : null, failed = parts.filter((p) => p.error).length;
        const any = G.isNum(d.rpm) || G.isNum(d.speed);
        let x = 36;
        [
            ['Car data', d.demo ? 'demo' : any ? 'live' : 'waiting', d.demo ? t.warn : any ? GO : t.dim],
            ['Engine', oil === null ? 'no data' : oil >= 80 ? 'warm' : 'warming up', oil === null ? t.dim : oil >= 80 ? GO : t.warn],
            Store.failing() ? ['Saving', 'not possible, storage full?', t.crit] : ['Timers', failed ? failed + ' not started' : 'ready', failed ? t.crit : GO],
            ['Recorder', settings.get('bbRecord') ? 'on' : 'off', settings.get('bbRecord') ? GO : t.dim],
        ].forEach(([label, value, c]) => {
            cv.circle(x, y - 9, 7, c);
            x += 20; cv.text(label, x, y, 25, t.dim, { font: 'label' });
            x += cv.textWidth(label, 25, { font: 'label' }) + 10; cv.text(value, x, y, 25, t.text, { font: 'bold' });
            x += cv.textWidth(value, 25, { font: 'bold' }) + 52;
        });
        if (!cv.own) cv.text('"Next app" opens each one', X1, y, 22, t.dim, { font: 'label', align: 'right' });
    }

    /** Draw the page on cv. parts: [{ id, error }]; open(id, page): a card was chosen; fuel: { value or null, doubt, tank: { text, unit } or null } or null;
     *  engine: { iat } in \u00b0C, or null, and log: { on, ms, saved };
     *  news: what was just added from the old apps, or null. */
    return function draw(cv, t, parts, open, fuel, engine, news) {
        const d = car.data(), mph = settings.get('speedUnit') === 'mph', m = mColours(t).icon;
        const failed = (id) => !!parts.find((p) => p.id === id).error;
        // from under the title bar (higher where the app draws it) to the page's end: the bar, the results, the tools, the status line
        const p = cv.place, top = p && p.full ? Math.round((80 - p.oy) / p.scale + 14) : 48, end = G.bottom(cv) + (p && p.full ? 10 : 2), room = end - top - 40 - 2 * GAP;
        const h1 = Math.round(room * 0.175), h3 = Math.round(room * 0.3), h2 = room - h1 - h3, y2 = top + h1 + GAP, y3 = y2 + h2 + GAP;
        live(cv, t, d, mph, engine, top, h1, failed('live') ? null : open);
        runs(cv, t, m[0], mph, y2, h2, failed('draggy'), open);
        dyno(cv, t, m[2], y2, h2, failed('dyno'), open);
        const n = TOOLS.length, tw = (X1 - X0 - (n - 1) * GAP) / n;
        TOOLS.forEach((q, i) => {
            const x = X0 + i * (tw + GAP), bad = failed(q.part), c = bad ? t.dim : m[q.colour], v = bad ? null : q.of({ fuel, engine, read }), r = Math.min(42, h3 * 0.34), tx = x + 2 * r + 34, mid = y3 + h3 / 2;
            G.card(cv, x, y3, tw, h3, 0.09, c);
            badge(cv, q.id, x + r + 18, mid, r, c);
            cv.text(q.name, tx, mid - 6, 34, t.text, { font: 'bold' });
            if (v) {
                const w = cv.text(v[0], tx, mid + 34, 32, v[3] ? t.crit : v[2] ? t.dim : t.text, { font: 'num' });
                G.put(cv, v[1], tx + w + 8, mid + 34, 22, x + tw - 12 - tx - w - 8, v[3] ? t.crit : t.dim, { font: 'label' });
            } else G.put(cv, bad ? 'Did not start' : q.none, tx, mid + 32, 23, x + tw - 12 - tx, bad ? t.crit : t.dim, { font: 'label' });
            if (cv.own && !bad) cv.target(x, y3, tw, h3, () => open(q.part, q.page), 'tile-' + q.id, 10);
        });
        status(cv, t, d, parts, news, end - 6);
    };
};
