'use strict';
/**
 * bbview.js - G-Force's recordings: what gforce.js draws its Recorder and Replay pages with
 *
 *   charts(cv, t, x, y, w, h, rows, o)   speed over g, against time; o = { x0, x1, zero, brakeG, marker, cursor, lat, mph, empty }
 *   rowAt(rows, t)         the row nearest to time t (rows sorted by time)
 *   parseCsv(text)         the recorder's CSV back to [{ t, rpm, speed, gLong, gLat, torque }]
 *   summary(rows, at)      { vmax, brake, gMax, kwMax, secs } of a recording
 */
const G = require('./look');
const { withAlpha } = require('./kit/canvas');

const KIND = { brake: 'Hard stop', power: 'Full power', sport: 'Sport stretch', mark: 'Saved by hand' };
const isNum = G.isNum;
const ceilTo = (v, s) => Math.max(s, Math.ceil(v / s) * s);

function rowAt(rows, tm) {
    if (!rows.length) return null;
    let lo = 0, hi = rows.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (rows[m].t <= tm) lo = m; else hi = m; }
    return Math.abs(rows[hi].t - tm) < Math.abs(rows[lo].t - tm) ? rows[hi] : rows[lo];
}

function parseCsv(text) {
    const lines = String(text || '').trim().split('\n'), head = (lines.shift() || '').split(',');
    const at = (k) => head.indexOf(k);
    const I = { t: at('time'), rpm: at('rpm'), speed: at('speed'), gLong: at('gLong'), gLat: at('gLat'), torque: at('torque') };
    const num = (c) => (c === undefined || c === '' ? null : Number(c));
    return lines.map((l) => {
        const c = l.split(',');
        return { t: Date.parse(c[I.t]), rpm: num(c[I.rpm]), speed: num(c[I.speed]), gLong: num(c[I.gLong]), gLat: num(c[I.gLat]), torque: num(c[I.torque]) };
    }).filter((r) => isNum(r.t));
}

function summary(rows, at) {
    let vmax = null, brake = null, gMax = null, kwMax = null;
    rows.forEach((r) => {
        if (isNum(r.speed)) vmax = Math.max(vmax || 0, r.speed);
        if (isNum(r.gLong)) brake = Math.min(brake === null ? 0 : brake, r.gLong);
        if (isNum(r.gLong) || isNum(r.gLat)) gMax = Math.max(gMax || 0, Math.hypot(r.gLong || 0, r.gLat || 0));
        if (isNum(r.torque) && isNum(r.rpm)) kwMax = Math.max(kwMax || 0, r.torque * r.rpm / 9549);
    });
    const secs = rows.length > 1 ? (rows[rows.length - 1].t - rows[0].t) / 1000 : 0;
    return { vmax, brake, gMax, kwMax, secs, at };
}

/* Two charts over time: the speed, and g forward / backward (and sideways). */
function charts(cv, t, x, y, w, h, rows, o) {
    const x0 = o.x0, x1 = o.x1, k = o.mph ? 1 / 1.609344 : 1, step = Math.max(1, Math.floor(rows.length / 400));
    const vmax = rows.reduce((m, r) => (isNum(r.speed) ? Math.max(m, r.speed * k) : m), 0), ytop = ceilTo(vmax * 1.1, 40);
    const pick = (f) => rows.filter((r, i) => i % step === 0).map((r) => [(r.t - o.zero) / 1000, f(r)]);
    const half = Math.floor((h - 20) / 2), gy = y + half + 20, c = G.tone(t, 'gforce'), xf = (v) => (v > 0 ? '+' : '') + Math.round(v);
    const a = G.chart(cv, t, x, y, w, half, { xMin: x0, xMax: x1, yMax: ytop, yStep: ytop / 2, xFmt: xf, xUnit: 's', padTop: 30,
        series: [{ pts: pick((r) => (isNum(r.speed) ? r.speed * k : null)), color: t.text, fill: 0.1, width: 3 }], empty: o.empty });
    const b = G.chart(cv, t, x, gy, w, half, { xMin: x0, xMax: x1, yMin: -1.2, yMax: 0.8, yStep: 99, yFmt: () => '', xFmt: xf, xUnit: 's', padTop: 30,
        marks: o.brakeG ? [{ y: -o.brakeG, color: t.crit, label: 'Hard stop' }] : [],
        series: [o.lat && { pts: pick((r) => r.gLat), color: t.dim, width: 2 }, { pts: pick((r) => r.gLong), color: c, width: 3 }].filter(Boolean) });
    [0.5, 0, -0.5, -1].forEach((g) => {
        cv.text(g.toFixed(1), b.px - 10, b.Y(g) + 7, 20, t.dim, { align: 'right' });
        if (g === 0) cv.fillRect(b.px, Math.round(b.Y(0)), b.pw, 1, withAlpha('#ffffff', 0.25));
    });
    [[o.marker, t.crit], [o.cursor, t.text]].forEach(([m, col]) => {
        if (!isNum(m) || m < x0 || m > x1) return;
        [a, b].forEach((q) => { cv.roundRect(Math.round(q.X(m)) - 2, q.py - 2, 4, q.ph + 4, 2, col); });
    });
    cv.text('Speed, ' + (o.mph ? 'mph' : 'km/h'), a.px, y + 18, 21, t.text, { font: 'bold' });
    const w1 = cv.text('Braking and speeding up, g', b.px, gy + 18, 21, c, { font: 'bold' });
    if (o.lat) cv.text('Sideways', b.px + w1 + 26, gy + 18, 21, t.dim, { font: 'bold' });
    return { a, b };
}

module.exports = { charts, parseCsv, summary, rowAt, KIND };
