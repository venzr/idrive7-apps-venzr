'use strict';
/** warmup.js - Warm-Up's pages: ready to be driven hard or not yet, the drives, and how it is judged. What it knows: warm.js. */
const G = require('./look');
const { withAlpha } = require('./kit/canvas');
const { level } = require('./home');
const { COLD_C, HIGH, HOT } = require('./warm');
const Clock = require('./clock');
const { X1, GAP, GO, isNum } = G;
const TABS = ['Ready?', 'Drives', 'How it works'], AHEAD = 5, DAY = 86400000;
const colour = (t, key) => ({ ready: GO, cold: t.cold || '#4aa8ff', hot: t.crit, cool: t.warn }[key] || t.dim);

module.exports = function warmupPage(o) {
    const { warm: W, U } = o, list = G.list();
    let page = 0, on = false;
    const T = (c) => (U.us() ? c * 1.8 + 32 : c), mins = (s) => (isNum(s) ? Math.max(1, Math.round(s / 60)) : null);
    const COL = (t) => ({ oil: G.tone(t, 'warm'), coolant: G.tone(t, 'battery'), trans: '#b98cff' });

    function temperature(cv, t, x, y, w, h, name, q) {
        const c = q.state === 'hot' ? t.crit : q.state === 'high' ? t.warn : q.state === 'ready' ? GO : q.state === 'none' || q.state === 'off' ? t.dim : colour(t, 'cold');
        const word = { hot: 'Too hot', high: 'Warm', ready: 'Ready', none: '', off: '', stalled: 'Not warming up' }[q.state], s = word === undefined ? 'about ' + (q.min > 60 ? 'an hour' : Math.max(1, Math.round(q.min)) + ' min') : word;
        G.card(cv, x, y, w, h, undefined, c === t.dim ? undefined : c); cv.text(name, x + 22, y + 38, 25, t.dim);
        G.put(cv, s, x + w - 22, y + 38, 24, w - 44 - cv.textWidth(name, 25) - 12, c, { align: 'right', font: 'bold' });
        G.big(cv, t, x + 22, y + 112, isNum(q.v) ? U.temp(q.v) : '--', isNum(q.v) ? U.tempUnit() : '', 72, isNum(q.v) ? t.text : t.dim);
        G.put(cv, 'ready at ' + U.temp(q.target) + U.tempUnit(), x + w - 22, y + 112, 22, 180, t.dim, { align: 'right' });
        level(cv, x + 22, y + h - 34, w - 44, 16, isNum(q.v) ? Math.max(0, Math.min(1, q.v / q.target)) : 0, c, Math.round((w - 44) / 17));
    }

    function ready(cv, t) {
        const B = G.bottom(cv), n = W.now(), c = colour(t, n.key), lw = 452;
        G.card(cv, 24, 48, lw, B - 48, undefined, c === t.dim ? undefined : c);
        cv.text(n.key === 'cool' ? 'After hard driving' : 'Ready to drive hard?', 48, 88, 25, t.dim);
        cv.text(n.word, 46, 156, G.fit(cv, n.word, 62, lw - 48, { font: 'bold' }), n.key === 'off' || n.key === 'none' ? t.text : c, { font: 'bold' });
        let y = 196; o.wrap(cv, n.why, 25, lw - 48, 2).forEach((l) => { cv.text(l, 48, y, 25, t.dim); y += 32; });
        if (n.cool && n.cool.left) {
            G.big(cv, t, 46, 332, String(n.cool.left), n.cool.gentle ? 'seconds left' : n.cool.stopped ? 'waits: engine stopped' : 'waits: ease off', 84);
            G.slant(cv, 48, 350, lw - 48, 12, withAlpha('#ffffff', 0.13), 4); const f = 1 - n.cool.left / n.cool.need; if (f > 0.02) G.slant(cv, 48, 350, (lw - 48) * f, 12, c, 4);
        } else if (n.eta) G.big(cv, t, 46, 336, String(n.eta > 60 ? 60 : n.eta), n.eta > 60 ? 'minutes or more' : n.eta === 1 ? 'minute, about' : 'minutes, about', 96);
        // the rev limit climbs with the oil
        const yl = B - 74; cv.fillRect(48, yl - 46, lw - 48, 1, withAlpha('#ffffff', 0.15));
        cv.text('Keep it under', 48, yl, 25, t.dim); cv.text(isNum(n.limit) ? U.comma(n.limit) + ' rpm' : '--', 24 + lw - 24, yl, 32, isNum(n.limit) ? t.text : t.dim, { font: 'num', align: 'right' });
        level(cv, 48, yl + 20, lw - 48, 18, isNum(n.limit) ? n.limit / n.redline : 0, n.key === 'ready' ? GO : c === t.dim ? t.dim : c, 24);

        const x = 24 + lw + GAP, w = X1 - x, th = 172, has = isNum(n.trans.v), k = has ? 3 : 2, tw = (w - (k - 1) * GAP) / k, C = COL(t);
        [['Engine oil', n.oil], ['Coolant', n.coolant], ['Transmission oil', n.trans]].slice(0, k).forEach(([l, q], i) => temperature(cv, t, x + i * (tw + GAP), 48, tw, th, l, q));
        const yc = 48 + th + GAP, H = W.hist; G.card(cv, x, yc, w, B - yc); G.heading(cv, t, 'This drive', x + 24, yc + 40, 27);
        let lx = x + 220; [['Oil', C.oil], ['Coolant', C.coolant]].concat(has ? [['Transmission', C.trans]] : []).forEach(([l, q]) => { cv.roundRect(lx, yc + 28, 26, 6, 3, q); lx += 36; lx += cv.text(l, lx, yc + 40, 23, t.text) + 26; });
        const end = H.length ? H[H.length - 1][0] : 0, span = Math.max(5, Math.ceil(H.length ? (end - H[0][0]) / 60000 : 0)), S = (i) => H.filter((h) => isNum(h[i])).map((h) => [(h[0] - end) / 60000, T(h[i])]);
        const ahead = (q) => (q.state === 'warming' && H.length > 1 ? [0, 0.25, 0.5, 0.75, 1].map((f) => { const m = f * Math.min(AHEAD, q.min); return [m, T(q.end - (q.end - q.v) * Math.exp(-q.rate * m / (q.end - q.v)))]; }) : []), step = span > 10 ? 5 : span > 5 ? 2.5 : 1;
        const y0 = U.us() ? 0 : -20, y1 = U.us() ? 300 : 140, x0 = -Math.ceil(span / step) * step;
        G.chart(cv, t, x + 6, yc + 48, w - 24, B - yc - 52, { xMin: x0, xMax: AHEAD, xStep: 5, yMin: y0, yMax: y1, yStep: U.us() ? 100 : 40, padLeft: 76, yFmt: (v) => v + '\u00b0', xFmt: (v) => (Math.abs(v) < 1e-6 ? 'now' : v > 0 ? 'in ' + v + ' min' : -v + ' min ago'),
            empty: W.active ? 'The curve starts in a few seconds' : 'It draws itself while the engine runs', marks: [{ y: T(n.oil.target), label: 'Oil is ready', color: GO }],
            series: [{ pts: S(2), color: C.coolant, width: 4 }, { pts: S(3), color: C.trans, width: 4 }, { pts: S(1), color: C.oil, width: 5 }, { pts: ahead(n.coolant), color: withAlpha(C.coolant, 0.4), width: 3 }, { pts: ahead(n.trans), color: withAlpha(C.trans, 0.4), width: 3 }, { pts: ahead(n.oil), color: withAlpha(C.oil, 0.45), width: 4 }] });
    }

    function drives(cv, t) {
        const B = G.bottom(cv), lw = 340, live = W.cur && W.cur.secs >= 20 ? W.record() : null, D = W.drives.filter((d) => !W.cur || d !== W.cur.index).concat(live ? [live] : []).reverse(), s = W.stats(Clock.wall(Date.now()) - 30 * DAY);
        G.card(cv, 24, 48, lw, B - 48, undefined, G.tone(t, 'warm')); cv.text('Cold starts, 30 days', 48, 88, 25, t.dim); G.big(cv, t, 44, 200, String(s.cold), 'of ' + s.starts, 124);
        [['Revved too early', String(s.early), s.early ? t.warn : t.text], ['Usual warm-up', s.warm !== null ? mins(s.warm) + ' min' : '--', t.text]].forEach(([l, v, c], i) => { cv.text(l, 48, 254 + i * 40, 24, t.dim); cv.text(v, 24 + lw - 24, 254 + i * 40, 27, c, { font: 'num', align: 'right' }); });
        ['A cold start is one with the', 'oil under ' + U.temp(COLD_C) + U.tempUnit() + '. Short drives with', 'cold oil wear an engine most.'].forEach((l, i) => cv.text(l, 48, B - 92 + i * 31, 23, t.dim));
        const x = 24 + lw + GAP, w = X1 - x - 14;
        if (!D.length) return G.empty(cv, t, x, 48, w + 14, B - 48, 'No drives yet', ['Each drive is added here by itself, starting with the next one.']);
        const C = [['Started', 22, 'left'], ['Time', 372, 'right'], [U.us() ? 'Miles' : 'km', 478, 'right'], ['Top speed', 640, 'right'], ['Oil at start', 798, 'right'], ['Hottest', 922, 'right'], ['Warm after', w - 20, 'right']];
        C.forEach(([l, cx, a]) => cv.text(l, x + cx, 76, 23, t.dim, { align: a }));
        list.draw(cv, t, x, 92, w, B - 92, D.length, 84, (i, y) => {
            const d = D[i], now = d === live && W.active, cold = isNum(d.oil0) && d.oil0 < COLD_C, deg = (c) => (isNum(c) ? U.temp(c) + '\u00b0' : '--');
            G.card(cv, x, y, w, 74);
            [now ? 'Now' : U.when(d.at), d.secs < 3600 ? mins(d.secs) + ' min' : Math.floor(d.secs / 3600) + ':' + String(Math.floor(d.secs % 3600 / 60)).padStart(2, '0') + ' h', isNum(d.km) ? (U.us() ? d.km / 1.609344 : d.km).toFixed(1) : '--', isNum(d.vMax) ? U.ofKm(d.vMax) + ' ' + (U.us() ? 'mph' : 'km/h') : '--', deg(d.oil0), deg(d.oilMax), isNum(d.warm) ? mins(d.warm) + ' min' : cold ? (now ? 'not yet' : 'never') : '--']
                .forEach((v, k) => cv.text(v, x + C[k][1], y + 33, 25, k === 0 && now ? GO : v === '--' ? t.dim : k === 5 && d.oilMax >= HIGH.oil ? (d.oilMax >= HOT.oil ? t.crit : t.warn) : k === 4 && cold ? colour(t, 'cold') : t.text, { align: C[k][2], font: k ? 'num' : 'bold' }));
            const say = [cold ? ['Cold start', colour(t, 'cold')] : isNum(d.oil0) ? ['Warm start', t.dim] : null, isNum(d.rev) ? ['Revved to ' + U.comma(Math.round(d.rev / 50) * 50) + ' rpm with cold oil', t.warn] : null, isNum(d.hot) && !now ? ['Switched off without a cool-down', t.warn] : null].filter(Boolean);
            let sx = x + 22; say.forEach(([l, c]) => { cv.circle(sx + 5, y + 55, 5, c); sx += 18; sx += cv.text(l, sx, y + 62, 21, c === t.dim ? t.dim : t.text) + 26; });
        });
        return null;
    }

    function how(cv, t) {
        const B = G.bottom(cv), w = (X1 - 24 - GAP) / 2, q = W.target, d = (c) => U.temp(c) + U.tempUnit();
        G.lines(cv, t, 24, 48, w, B - 48, 'When it is ready', [['Everything has to be warm', ['Oil ' + d(q.oil) + ', coolant ' + d(q.coolant) + ', transmission oil ' + d(q.trans) + ' where the car has it.', 'You can change the oil temperatures in Settings.']], ['The time is an estimate', ['It follows how fast your car warms up right now.', 'The first two minutes it uses typical values.']],
            ['Keep it under', ['The rev limit climbs with the oil, up to the redline in Settings.', 'It is advice from this app, not BMW\'s limit.']]]);
        G.lines(cv, t, 24 + w + GAP, 48, w, B - 48, 'What else it does', [['Cool-down', ['After hard driving the turbo is hot. It counts down 30 s to 3 min', 'of gentle driving, estimated from rpm and power.']], ['Drives', ['Each start of the engine is a drive. Off for under 3 minutes, it goes on.', 'It counts by itself, this app doesn\'t have to be open.']],
            ['It doesn\'t keep the car awake', ['The temperatures are sent by the car. Only the transmission is asked,', 'while this page shows and the engine runs.']]]);
    }
    return {
        tabs: TABS, get page() { return page; }, badges: () => [], draw: (cv, t) => [ready, drives, how][page](cv, t), tab(i) { if (i >= 0 && i < 3) page = i; }, enter() { page = 0; list.reset(); }, scroll: (dy) => page === 1 && list.scroll(dy), action() {}, shown(v) { on = v; },
        /** the transmission is asked only for this */
        get wants() { return on && page === 0 && W.engineOn; }, colour,
    };
};
