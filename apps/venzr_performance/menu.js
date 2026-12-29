'use strict';
/**
 * The home page: live readings on the left, best results along the top, a tile per job, a status line.
 * Tap a tile (or turn the controller to it and press) to open its page; the Menu tab comes back.
 */
const fs = require('fs');
const path = require('path');
const G = require('./look');
const Car = require('./kit/car');
const { withAlpha } = require('./kit/canvas');

const MPH = 1.609344;
const POWER = { hp: [745.7, 'whp'], ps: [735.5, 'wPS'], kw: [1000, 'wkW'] };
const TORQUE = { nm: [1, 0], lbft: [0.73756, 0], kgm: [1 / 9.80665, 1] };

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

const TIMES = { sprint: [['0-60mph', 'Best 0-60 mph'], ['0-100', 'Best 0-100 km/h']], roll: [['60-130mph', 'Best 60-130 mph'], ['100-200', 'Best 100-200 km/h']],
    quarter: [['qm', 'Best 1/4 mile'], ['qm', 'Best 1/4 mile']] };

/** The best results along the top, from what the apps saved (demo runs are never saved): { label, text or null }. */
function bestOf(id, settings, read) {
    if (id !== 'dyno') {
        const [key, label] = TIMES[id][settings.get('speedUnit') === 'mph' ? 0 : 1];
        const flat = settings.get('draggy_flat') === true, sae = settings.get('draggy_air') === 'sae';
        const store = read('draggy_runs.json')[flat ? (sae ? 'bestFlatStd' : 'bestFlat') : (sae ? 'bestStd' : 'best')] || {};
        // from a standstill, runs with one-foot rollout are kept apart (draggy.js bestKey)
        const b = store[key + (id !== 'roll' && settings.get('rollout') ? '@ro' : '')];
        return { label, text: b ? b.s.toFixed(2) + ' s' : null };
    }
    // at the wheels: the saved pull with the most wheel power, both numbers from that pull
    const wheel = (r) => (r.peakP || 0) * (1 - (r.loss || 0) / 100);
    const best = (read('dyno_runs.json').runs || []).reduce((a, r) => (wheel(r) > (a ? wheel(a) : 0) ? r : a), null);
    const [watts, pu] = POWER[settings.get('powerUnit')] || POWER.hp, [k, dec] = TORQUE[settings.get('torqueUnit')] || TORQUE.nm;
    return { label: 'Best ' + pu + ' / wtq', text: best ? Math.round(wheel(best) / watts) + ' / ' + (best.peakT * (1 - (best.loss || 0) / 100) * k).toFixed(dec) : null };
}

/* icons, about 80 px, centred on x, y */
const ICONS = {
    launch(cv, x, y, c) {                        // stopwatch
        cv.arc(x, y + 6, 27, 33, 0, 360, c);
        cv.line(x, y - 34, x, y - 27, 7, c);
        cv.line(x - 11, y - 37, x + 11, y - 37, 7, c);
        cv.line(x, y + 6, x + 13, y - 9, 6, c);
    },
    rolling(cv, x, y, c) {                       // road
        cv.line(x - 14, y - 34, x - 36, y + 34, 6, c);
        cv.line(x + 14, y - 34, x + 36, y + 34, 6, c);
        [[-32, -20], [-8, 6], [20, 34]].forEach(([p, q]) => cv.line(x, y + p, x, y + q, 5, c));
    },
    dyno(cv, x, y, c) {                          // power curve on its axes
        cv.line(x - 34, y - 34, x - 34, y + 34, 6, c);
        cv.line(x - 34, y + 34, x + 36, y + 34, 6, c);
        cv.polyline([[x - 24, y + 20], [x - 8, y - 2], [x + 8, y - 18], [x + 22, y - 24], [x + 34, y - 18]], 7, c);
    },
    brake(cv, x, y, c) {                         // disc and caliper
        cv.arc(x - 3, y, 25, 31, 0, 360, c);
        cv.arc(x - 3, y, 7, 12, 0, 360, c);
        cv.arc(x - 3, y, 35, 43, 40, 140, c, { round: true });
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

/* tiles: the app (part) and the page of it each one opens */
const TILES = [
    { id: 'launch', part: 'draggy', page: 0, name: 'Launch', sub: (mph) => (mph ? '0-60, 1/4 mile' : '0-100, 1/4 mile') },
    { id: 'rolling', part: 'draggy', page: 1, name: 'Rolling', sub: (mph) => (mph ? '60-130 mph' : '100-200 km/h') },
    { id: 'dyno', part: 'dyno', page: 0, name: 'Dyno', sub: () => 'Power, torque' },
    { id: 'ethanol', part: 'flex', page: 0, name: 'Ethanol', sub: () => 'Live E%, tank' },
    { id: 'brake', part: 'brake', page: 0, name: 'Braking', sub: () => 'Distance, fade' },
    { id: 'gforce', part: 'gforce', page: 0, name: 'G-Force', sub: () => 'Grip, peaks' },
    { id: 'replay', part: 'gforce', page: 3, name: 'Replay', sub: () => 'Your recordings' },
    { id: 'fill', part: 'flex', page: 1, name: 'Fill-up', sub: () => 'E85 mix planner' },
];
/* the best results along the top: which, its app (part) and the page it opens */
const CHIPS = [['sprint', 'draggy', 2], ['roll', 'draggy', 2], ['quarter', 'draggy', 2], ['dyno', 'dyno', 1]];

const X0 = 388, X1 = 1576, TOP = 48, CHIP_H = 82, TILE_Y = 144, TILE_H = 150, GAP = 14, END = TILE_Y + 2 * TILE_H + GAP;
const GO = '#2fd27a';

/** The theme's M colours, light blue / blue / red (the stripe's dark blue is too dark for a thin icon on black), then white. */
function mColours(t) {
    const s = t.stripes || [];
    return s.length === 3 ? { icon: [s[0], '#3f8ee0', s[2], t.text] } : { icon: [t.accent, t.accent, t.accent, t.accent] };
}

module.exports = function createMenu(ctx) {
    const { settings } = ctx;
    const car = new Car(ctx, ['rpm', 'speed', 'temps', 'accel']);
    const read = reader(ctx.dataDir);

    function live(cv, t, m, d, mph, fuel, open) {
        const x = 24, w = 348, h = END - TOP;
        G.card(cv, x, TOP, w, h, undefined, t.sel || t.accent);
        G.heading(cv, t, 'Live', x + 24, TOP + 44, 34);
        // pressed: the Live pages (live.js)
        if (open && cv.own) {
            cv.text('More', x + w - 52, TOP + 42, 24, t.text, { font: 'bold', align: 'right' });
            G.glyph(cv, 'right', x + w - 32, TOP + 34, 11, t.sel || t.accent);
            cv.target(x, TOP, w, h, () => open('live', 0), 'tile-live', 10);
        }
        const temp = (c) => (G.isNum(c) ? String(Math.round(mph ? c * 1.8 + 32 : c)) : '--'), deg = mph ? '°F' : '°C';
        const g = G.isNum(d.gLong) || G.isNum(d.gLat) ? G.hold('menu-g', Math.hypot(d.gLong || 0, d.gLat || 0), 200).toFixed(2) : '--';
        [
            ['RPM', G.isNum(d.rpm) ? String(Math.round(G.hold('menu-rpm', d.rpm, 200) / 10) * 10) : '--', 'rpm'],
            ['Speed', G.isNum(d.speed) ? String(Math.round(G.hold('menu-speed', mph ? d.speed / MPH : d.speed, 200))) : '--', mph ? 'mph' : 'km/h'],
            ['Oil', temp(d.oil), deg],
            ['Coolant', temp(d.coolant), deg],
            ['G-force', g, 'g'],
            // dim: not read for a while, or 0 % from a tune that may not report it (the Ethanol page says which)
            ['Ethanol', fuel ? String(Math.round(fuel.value)) : '--', '%', !fuel || fuel.doubt],
        ].forEach((r, i) => {
            const y = TOP + 62 + i * 58;
            cv.fillRect(x + 20, y, w - 40, 1, withAlpha('#ffffff', 0.12));
            cv.text(r[0], x + 24, y + 39, 25, t.dim, { font: 'label' });
            cv.text(r[1], x + w - 92, y + 44, 42, r[3] ? t.dim : t.text, { font: 'num', align: 'right' });
            cv.text(r[2], x + w - 80, y + 43, 23, t.dim, { font: 'label' });
        });
    }

    function status(cv, t, d, parts, news) {
        if (news) {
            cv.circle(36, 489, 7, GO);
            cv.text('Old history added', 56, 498, 25, t.text, { font: 'bold' });
            const x = 56 + cv.textWidth('Old history added', 25, { font: 'bold' }) + 16;
            G.put(cv, news, x, 498, 25, X1 - x, t.dim, { font: 'label' });
            return;
        }
        const oil = G.isNum(d.oil) ? d.oil : null, failed = parts.filter((p) => p.error).length;
        const any = G.isNum(d.rpm) || G.isNum(d.speed);
        let x = 36;
        [
            ['Car data', d.demo ? 'demo' : any ? 'live' : 'waiting', d.demo ? t.warn : any ? GO : t.dim],
            ['Engine', oil === null ? 'no data' : oil >= 80 ? 'warm' : 'warming up', oil === null ? t.dim : oil >= 80 ? GO : t.warn],
            ['Timers', failed ? failed + ' not started' : 'ready', failed ? t.crit : GO],
            ['Recorder', settings.get('bbRecord') ? 'on' : 'off', settings.get('bbRecord') ? GO : t.dim],
        ].forEach(([label, value, c]) => {
            cv.circle(x, 489, 7, c);
            x += 20; cv.text(label, x, 498, 25, t.dim, { font: 'label' });
            x += cv.textWidth(label, 25, { font: 'label' }) + 10; cv.text(value, x, 498, 25, t.text, { font: 'bold' });
            x += cv.textWidth(value, 25, { font: 'bold' }) + 52;
        });
        if (!cv.own) cv.text('"Next app" opens each one', X1, 498, 22, t.dim, { font: 'label', align: 'right' });
    }

    /** Draw the page on cv. parts: [{ id, error }]; open(id, page): a tile or a best result was chosen; fuel: { value, doubt } or null;
     *  news: what was just added from the old apps, or null. */
    return function draw(cv, t, parts, open, fuel, news) {
        const d = car.data(), mph = settings.get('speedUnit') === 'mph', m = mColours(t);
        const failed = (id) => !!parts.find((p) => p.id === id).error;
        live(cv, t, m, d, mph, fuel, failed('live') ? null : open);

        const tw = Math.floor((X1 - X0 - 3 * GAP) / 4);
        TILES.forEach((q, i) => {
            const x = X0 + (i % 4) * (tw + GAP), y = TILE_Y + Math.floor(i / 4) * (TILE_H + GAP), bad = failed(q.part);
            const c = bad ? t.dim : m.icon[i % 4];
            G.card(cv, x, y, tw, TILE_H, 0.09, c);
            for (let k = 3; k >= 1; k--) cv.circle(x + 60, y + TILE_H / 2, 34 + k * 9, withAlpha(c, 0.045));
            ICONS[q.id](cv, x + 60, y + TILE_H / 2, c);
            cv.text(q.name, x + 116, y + 72, 38, t.text, { font: 'bold' });
            cv.text(bad ? 'Did not start' : q.sub(mph), x + 116, y + 106, 22, bad ? t.crit : t.dim, { font: 'label' });
            // (tiles before the results above them: the controller's knob reaches them first)
            if (cv.own && !bad) cv.target(x, y, tw, TILE_H, () => open(q.part, q.page), 'tile-' + q.id, 10);
        });

        const cw = Math.floor((X1 - X0 - 3 * GAP) / 4);
        CHIPS.forEach(([id, part, page], i) => {
            const x = X0 + i * (cw + GAP), best = bestOf(id, settings, read);
            G.card(cv, x, TOP, cw, CHIP_H);
            G.slant(cv, x + 8, TOP + 14, 14, CHIP_H - 28, best.text ? m.icon[i % 4] : withAlpha(t.dim, 0.5), 9);
            cv.text(best.label, x + 34, TOP + 32, 23, t.dim, { font: 'label' });
            cv.text(best.text || 'No runs yet', x + 34, TOP + 67, 34, best.text ? t.text : t.dim, { font: 'bold' });
            if (cv.own && !failed(part)) cv.target(x, TOP, cw, CHIP_H, () => open(part, page), 'best-' + id, 10);
        });
        status(cv, t, d, parts, news);
    };
};
