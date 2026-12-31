'use strict';
/** livecyl.js - Live's Cylinders page: misfires of each cylinder this drive, timing of each cylinder, knock. */
const G = require('./look');
const { withAlpha } = require('./kit/canvas');
const isNum = G.isNum, GO = G.GO, SPARK = 60;
const IGN = [1, 2, 3, 4, 5, 6].map((n) => 'ign' + n);
// as M Vitals judges them: a healthy engine counts a few each drive
const MIS_WARN = 100, MIS_CRIT = 500, CYL_WARN = 50;

/** o: { feed, clear } */
module.exports = function cylindersPage(o) {
    const { reader, raw, demo, says } = o.feed;
    let trace = [], traceAt = 0;

    function foot(cv, t, y, note, plain) {
        G.card(cv, 24, y, 1552, 52);
        const s = says();
        cv.circle(48, y + 26, 7, demo() ? t.warn : s ? t.dim : GO);
        G.put(cv, (s || 'Live from the engine computer') + (note ? '.  ' + note : ''), 68, y + 34, 22, 1230, t.dim);
        if (!plain) G.button(cv, t, G.X1 - 8 - 220, y + 5, 220, 42, 'Clear chart', () => { trace = []; return o.clear(); }, { key: 'live-clear' });
    }

    function misfires(cv, t, x, y, w, h) {
        const m = demo() ? { counts: [0, 2, 1, 0, 3, 0] } : reader.misfires, has = !!m, none = !demo() && !has && !says() && reader.misState === 'none';
        const total = has ? m.counts.reduce((a, c) => a + (c || 0), 0) : 0, c = total >= MIS_CRIT ? t.crit : total >= MIS_WARN || (has && m.counts.some((v) => v >= CYL_WARN)) ? t.warn : GO;
        G.card(cv, x, y, w, h, undefined, has ? c : undefined);
        G.heading(cv, t, 'Misfires', x + 24, y + 42);
        cv.text('this drive', x + w - 24, y + 41, 22, t.dim, { align: 'right' });
        if (!has) {
            cv.text(none ? 'This engine computer doesn\'t give them' : says() ? 'No answer' : 'Asking the engine computer ...', x + w / 2, y + h / 2 + 10, 28, t.dim, { align: 'center' });
            return;
        }
        const end = G.big(cv, t, x + 24, y + 122, String(total), 'total', 76, c);
        G.put(cv, total === 0 ? 'No misfires' : c === GO ? 'A few are normal' : c === t.warn ? 'More than usual' : 'Far too many: have it checked', end + 30, y + 118, 30, x + w - 24 - end - 30, c, { font: 'bold' });
        const n = m.counts.length, gap = 10, cw = (w - 48 - gap * (n - 1)) / n, y0 = y + 146, ch = h - 146 - 18, top = Math.max.apply(null, [10].concat(m.counts.map((v) => v || 0)));
        m.counts.forEach((v, i) => {
            const cx = x + 24 + i * (cw + gap), hit = isNum(v) && v >= CYL_WARN, bh = isNum(v) ? (ch - 74) * v / top : 0;
            cv.roundRect(cx, y0, cw, ch, 8, withAlpha('#ffffff', 0.07));
            if (v) cv.roundRect(cx, y0 + ch - Math.max(6, bh + 34), cw, Math.max(6, bh + 34), 8, withAlpha(hit ? t.warn : G.tone(t, 'gforce'), 0.35));
            cv.text(isNum(v) ? String(v) : '-', cx + cw / 2, y0 + 44, G.fit(cv, String(v), 40, cw - 12, { font: 'num' }), hit ? t.warn : v ? t.text : t.dim, { font: 'num', align: 'center' });
            cv.text((cw > 90 ? 'Cyl ' : '') + (i + 1), cx + cw / 2, y0 + ch - 12, 22, t.dim, { align: 'center' });
        });
    }

    function cylinders(cv, t) {
        const B = G.bottom(cv), fy = B - 52, h = fy - 12 - 48, lw = 760, x = 24 + lw + 12, w = G.X1 - x;
        misfires(cv, t, 24, 48, lw, h);
        const count = reader.misfires && !demo() ? Math.min(6, reader.misfires.counts.length) : 6, vals = IGN.slice(0, count).map(raw), each = vals.some(isNum);
        // timing: each cylinder's where the engine unit gives it, else the engine's over the last minute
        const kn = isNum(raw('retard')) || isNum(raw('knock')), hh = kn ? h - 116 - 12 : h, now = raw('timing');
        G.card(cv, x, 48, w, hh);
        G.heading(cv, t, 'Ignition timing', x + 24, 48 + 42);
        if (isNum(now)) { const s = G.hold('live-t', now, 150).toFixed(1) + '°'; cv.text(s, x + w - 24, 48 + 46, 40, t.text, { font: 'num', align: 'right' }); }
        if (each) {
            const n = vals.length, gap = 10, cw = (w - 48 - gap * (n - 1)) / n, y0 = 48 + 66, ch = hh - 66 - 18, got = vals.filter(isNum), lo = Math.min(-5, Math.min.apply(null, got)), hi = Math.max(35, Math.max.apply(null, got));
            vals.forEach((v, i) => {
                const cx = x + 24 + i * (cw + gap), full = ch - 34;
                cv.roundRect(cx, y0, cw, full, 8, withAlpha('#ffffff', 0.07));
                if (isNum(v)) { const bh = Math.max(6, full * (v - lo) / (hi - lo)); cv.roundRect(cx, y0 + full - bh, cw, bh, 8, withAlpha(G.tone(t, 'gforce'), 0.45)); }
                cv.text(isNum(v) ? G.hold('live-ign' + i, v, 150).toFixed(1) : '--', cx + cw / 2, y0 + 36, 28, isNum(v) ? t.text : t.dim, { font: 'num', align: 'center' });
                cv.text((cw > 90 ? 'Cyl ' : '') + (i + 1), cx + cw / 2, y0 + ch - 4, 22, t.dim, { align: 'center' });
            });
        } else {
            const T = Date.now();
            G.chart(cv, t, x + 10, 48 + 60, w - 20, hh - 70, { xMin: -SPARK, xMax: 0, xStep: 20, xUnit: 's', yMin: -10, yMax: 45, yStep: 10, series: [{ pts: trace.map((p) => [(p[0] - T) / 1000, p[1]]), color: G.tone(t, 'gforce'), fill: 0.18 }],
                empty: says() ? 'No values right now' : reader.state('timing') === 'none' ? 'Not from this car' : 'Reading ...' });
        }
        if (!kn) { foot(cv, t, fy, demo() ? '' : 'Knock retard and each cylinder\'s timing: only from the newer engine computers', each); return; }
        const y = 48 + hh + 12, k = raw('retard'), knock = raw('knock') === 1, half = (w - 12) / 2;
        [['Knock retard', isNum(k) ? G.hold('live-k', k, 150).toFixed(1).replace(/^-0\.0$/, '0.0') : '--', '°', t.text], ['Knock right now', raw('knock') === null ? '--' : knock ? 'Yes' : 'No', '', raw('knock') === null ? t.dim : knock ? t.crit : GO]].forEach((q, i) => {
            const bx = x + i * (half + 12);
            G.card(cv, bx, y, half, 116, undefined, knock && i ? t.crit : undefined);
            cv.text(q[0], bx + 20, y + 36, 24, t.dim);
            G.big(cv, t, bx + 20, y + 94, q[1], q[2], 50, q[3]);
        });
        foot(cv, t, fy, '', each);
    }

    return {
        keys: ['timing', 'retard', 'knock'].concat(IGN), draw: cylinders, clear() { trace = []; },
        /** after each reading */
        take() {
            const now = Date.now(), v = raw('timing');
            if (now - traceAt < 200) return;
            traceAt = now;
            if (isNum(v)) trace.push([now, v]);
            while (trace.length && now - trace[0][0] > SPARK * 1000) trace.shift();
        },
    };
};
