'use strict';
/** battery.js - the battery's pages: is it healthy, each start, and how it is judged. What it measures: batt.js. */
const G = require('./look');
const { withAlpha } = require('./kit/canvas');
const Batt = require('./batt');
const { level, verdictColour } = require('./home');
const { X1, GAP, GO, isNum } = G;
const TABS = ['Overview', 'Starts', 'How it works'];
const v1 = (v) => (isNum(v) ? v.toFixed(1) : null), RUN_MS = 60000, OFF_MS = 10 * 60000;

module.exports = function batteryPage(o) {
    const { watch: W, car, U } = o, list = G.list();
    let page = 0;
    const some = (e) => isNum(e.rest) || isNum(e.crank) || isNum(e.run);
    /** why there is no voltage */
    const why = () => (!W.link.available ? 'The car\'s diagnostic link isn\'t ready.' : W.link.silent(0x12) ? 'The engine computer doesn\'t answer.' : 'The engine computer gave no voltage.');
    const words = { good: 'Good', watch: 'A bit low', bad: 'Low' };

    function overview(cv, t) {
        const B = G.bottom(cv), V = W.verdict(), c = verdictColour(t, V.key), lw = 452, L = W.live, now = Date.now(), on = car.rpm > 0, fresh = L.at && now - L.at < (on ? RUN_MS : OFF_MS), soc = W.soc;
        G.card(cv, 24, 48, lw, B - 48, undefined, c === t.dim ? undefined : c);
        cv.text(V.soh !== null ? 'Battery health' : 'Charge', 48, 88, 25, t.dim);
        const big = V.soh !== null ? V.soh : soc;
        G.big(cv, t, 44, 206, isNum(big) ? String(Math.round(big)) : '--', isNum(big) ? '%' : '', 132, isNum(big) ? t.text : t.dim);
        level(cv, 48, 226, lw - 48, 20, isNum(big) ? big / 100 : 0, c, 24);
        const cranks = W.entries.filter((e) => isNum(e.crank) && now - e.at < 30 * 86400000).map((e) => e.crank), low = cranks.length ? Math.min.apply(null, cranks) : null;
        [V.soh !== null ? ['Charge', isNum(soc) ? Math.round(soc) + ' %' : '--'] : ['Starts recorded', String(W.entries.length)], ['Temperature', isNum(L.temp) ? U.temp(L.temp) + ' ' + U.tempUnit() : '--'], ['Weakest start, 30 days', low !== null ? v1(low) + ' V' : '--']].forEach(([l, v], i) => {
            cv.text(l, 48, 290 + i * 38, 25, t.dim); cv.text(v, 24 + lw - 24, 290 + i * 38, 28, t.text, { font: 'num', align: 'right' });
        });
        G.status(cv, t, 44, B - 20 - 76, lw - 40, 76, V.word, c);

        const x = 24 + lw + GAP, w = X1 - x, tw = (w - 2 * GAP) / 3, th = 150;
        const nw = !fresh ? ['', t.dim] : on ? (L.v >= 13.2 && L.v <= 15.1 ? ['Charging', GO] : L.v > 15.1 ? ['High', t.warn] : ['On battery', t.dim]) : ['Engine off', t.dim];
        const col = (k) => (k === 'good' ? GO : k === 'watch' ? t.warn : k === 'bad' ? t.crit : t.dim), rw = Batt.restWord(V.rest), cw = Batt.crankWord(V.crank);
        [['Now', fresh ? v1(L.v) : null, nw[0], nw[1]], ['Parked overnight', v1(V.rest), words[rw], col(rw)], ['Dip while starting', v1(V.crank), words[cw], col(cw)]].forEach(([l, v, s, k], i) => G.tile(cv, t, x + i * (tw + GAP), 48, tw, th, { label: l, value: v, unit: 'V', sub: v === null ? '' : s, subColor: k }));
        const y = 48 + th + GAP, E = W.entries.filter((e) => isNum(e.rest) || isNum(e.crank)).slice(-30), n = E.length, none = W.entries.length && !W.now && !W.entries.some(some);
        G.card(cv, x, y, w, B - y); G.heading(cv, t, n < 2 ? 'What this means' : 'Last ' + n + ' starts', x + 24, y + 42, 27);
        if (n < 2) { V.lines.concat(none ? ['Your starts are recorded, but without a voltage so far:', why()] : ['Each time you start the car it takes a few readings by itself, then stops.']).forEach((l, i) => G.put(cv, l, x + 24, y + 92 + i * 38, 26, w - 48, t.dim)); return; }
        let lx = x + 300; [['Parked', G.tone(t, 'battery')], ['Starting', G.tone(t, 'fault')]].forEach(([l, k]) => { cv.roundRect(lx, y + 30, 26, 6, 3, k); lx += 36; lx += cv.text(l, lx, y + 42, 23, t.text) + 28; });
        G.put(cv, V.lines[0], X1 - 24, y + 42, 23, X1 - 24 - lx, t.dim, { align: 'right' });
        const pts = (k) => E.map((e, i) => [i, e[k]]).filter((p) => isNum(p[1])), all = pts('rest').concat(pts('crank')).map((p) => p[1]);
        const lo = Math.min(9, Math.floor(Math.min.apply(null, all.concat([9])))), first = U.day(E[0].at), last = U.day(E[n - 1].at);
        G.chart(cv, t, x + 6, y + 54, w - 24, B - y - 60, { xMin: 0, xMax: n - 1, yMin: lo, yMax: 13.5, yStep: 1, xStep: n - 1, xFmt: (q) => (q ? last : first), yFmt: (q) => q + ' V', padLeft: 76, marks: [{ y: Batt.CRANK.low, label: 'Weak below this while starting', below: true, color: t.crit }],
            series: [{ pts: pts('rest'), color: G.tone(t, 'battery'), width: 5 }, { pts: pts('crank'), color: G.tone(t, 'fault'), width: 5 }] });
    }

    const stood = (h) => (h < 0.95 ? Math.max(1, Math.round(h * 60)) + ' min' : h < 48 ? h.toFixed(h < 10 ? 1 : 0) + ' h' : Math.round(h / 24) + ' days');
    function starts(cv, t) {
        const B = G.bottom(cv), x = 24, w = X1 - 24 - 14, E = W.entries.slice().reverse();
        if (!E.length) return G.empty(cv, t, x, 48, w + 14, B - 48, 'No starts yet', ['Each start of the car is added here by itself.']);
        const C = [['Started', 24, 'left'], ['Stood for', 520, 'right'], ['Parked', 730, 'right'], ['Dip', 910, 'right'], ['Running', 1110, 'right'], ['Charge', 1290, 'right'], ['Health', 1470, 'right']];
        C.forEach(([l, cx, a]) => cv.text(l, x + cx, 76, 23, t.dim, { align: a }));
        const V = (v) => (isNum(v) ? v.toFixed(2) + ' V' : '--'), P = (v) => (isNum(v) ? v + ' %' : '--'), col = (k) => (k === 'bad' ? t.crit : k === 'watch' ? t.warn : t.text);
        list.draw(cv, t, x, 92, w, B - 92, E.length, 62, (i, y) => {
            const e = E[i]; G.card(cv, x, y, w, 52);
            if (!some(e)) { cv.text(U.when(e.at), x + 24, y + 35, 25, t.text, { font: 'bold' }); cv.text(isNum(e.stood) ? stood(e.stood) : '--', x + C[1][1], y + 35, 25, isNum(e.stood) ? t.text : t.dim, { align: 'right', font: 'num' }); cv.text(e === W.now ? 'Engine running. The readings follow in about 2 minutes.' : i ? 'No voltage for this start' : 'No voltage. ' + why(), x + C[1][1] + 60, y + 35, 25, t.dim); return; }
            [U.when(e.at), isNum(e.stood) ? stood(e.stood) : '--', V(e.rest), V(e.crank), V(e.run), P(e.soc), P(e.soh)].forEach((s, k) => {
                cv.text(s, x + C[k][1], y + 35, 25, s === '--' ? t.dim : k === 2 && e.stood >= Batt.STOOD_H ? col(Batt.restWord(e.rest)) : k === 3 ? col(Batt.crankWord(e.crank)) : t.text, { align: C[k][2], font: k ? 'num' : 'bold' });
            });
        });
        return null;
    }

    function how(cv, t) {
        const B = G.bottom(cv), w = (X1 - 24 - GAP) / 2;
        const col = (x, title, rows) => G.lines(cv, t, x, 48, w, B - 48, title, rows);
        col(24, 'What it reads', [['Health and charge', ['The car\'s own numbers, from the sensor on the battery.', 'Not every engine computer gives them.']], ['Parked and dip', ['The voltage before you start, and the lowest while starting.', 'The real dip is short, so it can be lower than shown.']],
            ['Only around a start', ['A few readings, then it stops. Nothing while it is locked.', 'Automatic stops at a light don\'t count as starts.']]]);
        col(24 + w + GAP, 'How it decides', [['Parked at least ' + Batt.STOOD_H + ' hours', ['Good from ' + Batt.REST.good + ' V.  Low under ' + Batt.REST.low + ' V.']], ['Dip while starting', ['Good from ' + Batt.CRANK.good.toFixed(1) + ' V.  Low under ' + Batt.CRANK.low + ' V.']], ['Health from the car', ['Good from ' + Batt.SOH.good + ' %.  Low under ' + Batt.SOH.low + ' %.']],
            ['A guide, not a shop test', ['These are general limits for a 12 V battery, not BMW\'s.', 'It wants more than one bad sign before it sends you to a shop.']]]);
    }
    return {
        tabs: TABS, get page() { return page; }, badges: () => [], draw: (cv, t) => [overview, starts, how][page](cv, t), tab(i) { if (i >= 0 && i < 3) page = i; }, enter() { page = 0; }, scroll: (dy) => page === 1 && list.scroll(dy), action() {}, shown(on) { W.view(on); },
    };
};
