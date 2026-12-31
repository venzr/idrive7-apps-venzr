'use strict';
/** home.js - Garage's first page: the car now along the top, faults and battery large, the other tools under them. */
const G = require('./look');
const { withAlpha } = require('./kit/canvas');
const { badge } = require('./icons');
const { X0, X1, GAP, GO } = G;
const white = (a) => withAlpha('#ffffff', a);
const isNum = G.isNum;

/** a level on its scale: slanted segments, filled up to v (0-1) */
function level(cv, x, y, w, h, v, c, n) { const seg = w / n; for (let i = 0; i < n; i++) G.slant(cv, x + i * seg, y, seg - 3, h, i < v * n ? c : white(0.12), h * 0.25); }
const verdictColour = (t, key) => ({ good: GO, watch: t.warn, charge: t.warn, bad: t.crit, learn: t.dim })[key];

/** What asks for attention: [{ text, bad }] */
function todo(o) {
    const out = [], F = o.scanner.faults().filter((f) => f.status & 3 && !o.scanner.unsure(f.addr)), v = o.watch.verdict(), due = o.service.list().filter((x) => x.s.state === 'due').length, soon = o.service.list().filter((x) => x.s.state === 'soon').length;
    if (F.length) out.push({ text: F.length + (F.length === 1 ? ' active fault' : ' active faults') + (o.scanner.fresh ? '' : ' at last scan'), bad: true });
    if (v.key === 'bad' || v.key === 'watch' || v.key === 'charge') out.push({ text: 'battery: ' + v.word.toLowerCase(), bad: v.key === 'bad' });
    if (due) out.push({ text: due + (due === 1 ? ' service due' : ' services due'), bad: true });
    if (!due && soon) out.push({ text: soon + (soon === 1 ? ' service soon' : ' services soon') });
    if (o.warm.now().key === 'hot') out.push({ text: 'too hot: drive gently', bad: true });
    if (o.car.cc.length) out.push({ text: o.car.cc.length + (o.car.cc.length === 1 ? ' car message' : ' car messages') });
    return out;
}

function draw(cv, t, o, go) {
    const { car, scanner, watch, service, U } = o, tone = (id) => G.tone(t, id);
    const p = cv.place, top = p && p.full ? Math.round((80 - p.oy) / p.scale + 14) : 48, end = G.bottom(cv) + (p && p.full ? 10 : 2), room = end - top - 40 - 2 * GAP;
    const h1 = Math.round(room * 0.175), h3 = Math.round(room * 0.3), h2 = room - h1 - h3, y2 = top + h1 + GAP, y3 = y2 + h2 + GAP, base = top + h1 / 2 + 14;

    // along the top: what asks for attention, and the car now
    const T = todo(o), head = !T.length ? (!scanner.last ? 'Run a first scan' : scanner.last.cleared && !scanner.busy ? 'Cleared. Scan again to check' : scanner.last.few ? 'Scan again with ignition on' : 'Nothing needs attention') : T.length === 1 ? T[0].text.charAt(0).toUpperCase() + T[0].text.slice(1) : T.length + ' things to look at';
    G.card(cv, X0, top, X1 - X0, h1, undefined, t.sel);
    let x = X0 + 22; x += G.slashes(cv, t, x, top + h1 / 2 - 12, 24) + 18;
    cv.circle(x + 8, base - 13, 9, !T.length ? (scanner.last && !scanner.last.few && !scanner.last.cleared ? GO : t.dim) : T.some((q) => q.bad) ? t.crit : t.warn);
    G.put(cv, head, x + 28, base - 3, 34, 400, t.text, { font: 'bold' });
    const v12 = watch.live.at && Date.now() - watch.live.at < 10 * 60000 ? watch.live.v.toFixed(1) : null;
    [[v12 !== null ? v12 : isNum(car.soc) ? String(Math.round(car.soc)) : '--', v12 !== null ? 'V' : '% battery', 690], [U.temp(car.oil), U.tempUnit() + ' oil', 930], [U.temp(car.coolant), U.tempUnit() + ' coolant', 1120], [U.temp(car.outside), U.tempUnit() + ' outside', 1350]].forEach(([v, u, r]) => {
        cv.text(v, r, base, 42, v === '--' ? t.dim : t.text, { font: 'num', align: 'right' }); cv.text(u, r + 9, base, 22, t.dim);
    });

    // faults
    const w1 = 760, b = y2 + h2 - 30; let c = tone('fault');
    G.card(cv, X0, y2, w1, h2, 0.09, c); badge(cv, 'fault', X0 + 54, y2 + 48, 34, c); cv.text('Fault Scanner', X0 + 104, y2 + 62, 42, t.text, { font: 'bold' });
    const F = scanner.faults(), on = F.filter((f) => f.status & 3 && !scanner.unsure(f.addr)).length, L = scanner.last;
    G.put(cv, scanner.busy ? 'Working now' : L ? 'Scanned ' + U.when(L.at).replace(/^T/, 't') : '', X0 + w1 - 24, y2 + 58, 23, 300, t.dim, { align: 'right' });
    if (L) {
        G.big(cv, t, X0 + 28, b, String(F.length), F.length === 1 ? 'fault stored' : 'faults stored', 88, F.length || L.few ? t.text : GO);
        cv.fillRect(X0 + 330, b - 82, 1, 90, white(0.18));
        [[on ? on + (scanner.fresh ? ' active on this drive' : ' active at last scan') : 'None active', on ? t.warn : L.few ? t.dim : GO, 1], [scanner.last.cleared ? 'You cleared them, not checked yet' : (F.length - on) + ' from the past', t.dim], [L.units.length + (L.few ? ' of ' + L.most : '') + ' control units answered', L.few ? t.warn : t.dim]].forEach(([s, k, strong], i) => {
            cv.circle(X0 + 366, b - 68 + i * 33, 6, k); cv.text(s, X0 + 384, b - 60 + i * 33, 25, strong ? t.text : t.dim, strong ? { font: 'bold' } : undefined);
        });
    } else { cv.text('Not scanned yet', X0 + 28, b - 34, 38, t.text, { font: 'bold' }); cv.text('Open it to check every control unit in the car', X0 + 28, b + 2, 25, t.dim); }
    if (cv.own) cv.target(X0, y2, w1, h2, () => go('faults'), 'tile-faults', 10);

    // battery
    const x2 = X0 + w1 + GAP, w2 = X1 - x2, V = watch.verdict(), vc = verdictColour(t, V.key); c = tone('battery');
    G.card(cv, x2, y2, w2, h2, 0.09, c); badge(cv, 'battery', x2 + 54, y2 + 48, 34, c); cv.text('Battery', x2 + 104, y2 + 62, 42, t.text, { font: 'bold' });
    G.put(cv, V.word.replace('Battery is healthy', 'Healthy'), x2 + w2 - 24, y2 + 60, 30, w2 - 290, vc, { align: 'right', font: 'bold' });
    const soc = watch.soc, big = V.soh !== null ? [String(Math.round(V.soh)), '% health'] : isNum(soc) ? [String(Math.round(soc)), '% charged'] : [String(watch.entries.length), 'starts seen'];
    G.big(cv, t, x2 + 28, b, big[0], big[1], 88); cv.fillRect(x2 + 330, b - 82, 1, 90, white(0.18));
    cv.text('Charge', x2 + 366, b - 60, 24, t.dim); cv.text(isNum(soc) ? Math.round(soc) + ' %' : '--', x2 + w2 - 28, b - 60, 28, t.text, { font: 'num', align: 'right' }); level(cv, x2 + 366, b - 44, w2 - 394, 18, isNum(soc) ? soc / 100 : 0, c, 26);
    cv.text('Parked overnight', x2 + 366, b + 4, 24, t.dim); cv.text(V.rest !== null ? V.rest.toFixed(1) + ' V' : '--', x2 + w2 - 28, b + 4, 28, t.text, { font: 'num', align: 'right' });
    if (cv.own) cv.target(x2, y2, w2, h2, () => go('battery'), 'tile-battery', 10);

    // the other tools
    const N = o.warm.now(), wg = N.key === 'cold' && N.eta ? [String(N.eta > 60 ? '60+' : N.eta), N.eta === 1 ? 'minute to ready' : 'minutes to ready', t.text] : N.key === 'cool' && N.cool.left ? [String(N.cool.left), 's to cool down', t.warn] : N.key === 'off' || N.key === 'none' ? ['', N.key === 'off' ? 'engine off' : 'waiting for the car', t.dim] : [N.word, { ready: 'to drive hard', cold: 'still cold', hot: 'drive gently', cool: 'switch off any time' }[N.key], { ready: GO, hot: t.crit, cool: GO, cold: t.text }[N.key]];
    const next = service.next(), S = next ? service.left(next) : null, waits = !next && service.list().length > 0;
    [['service', 'Service', S ? S.big : waits ? 'No due date' : 'Set up', S ? (S.over ? next.kind.short + ', ' + S.unit : S.unit + ' to ' + next.kind.short) : waits ? (isNum(car.odo) ? '' : 'waiting for the mileage') : 'your own service list', S && next.s.state === 'due' ? t.crit : S && next.s.state === 'soon' ? t.warn : t.text, 'service'],
        ['warm', 'Warm-Up', wg[0], wg[1], wg[2], 'warm']].forEach(([id, name, v, u, vcol, to], i) => {
        const q = i ? x2 : X0, tw = i ? w2 : w1, r = Math.min(42, h3 * 0.34), tx = q + 2 * r + 34, mid = y3 + h3 / 2, k = tone(id);
        G.card(cv, q, y3, tw, h3, 0.09, k); badge(cv, id, q + r + 18, mid, r, k); cv.text(name, tx, mid - 6, 34, t.text, { font: 'bold' });
        const e = v ? cv.text(v, tx, mid + 34, 32, vcol, { font: /\d/.test(v) ? 'num' : 'bold' }) + 9 : 0; G.put(cv, u, tx + e, mid + 34, 23, q + tw - 18 - tx - e, t.dim);
        if (cv.own) cv.target(q, y3, tw, h3, () => go(to), 'tile-' + id, 10);
    });

    // along the bottom
    let sx = 36; const y = end - 6, cc = car.cc.length, own = car.cbs && car.cbs.length ? car.cbs.filter((s) => s.colour === 1 || s.colour === 2 || s.colour === 4).length : null;
    [['Check Control', cc ? cc + (cc === 1 ? ' message' : ' messages') : 'no messages', cc ? t.warn : GO], ['BMW service list', own === null ? 'not sent yet' : own ? own + ' due or soon' : 'all OK', own ? t.warn : own === 0 ? GO : t.dim],
        ['Mileage', isNum(car.odo) ? U.km(car.odo) + ' ' + U.dist() : 'not sent yet', isNum(car.odo) ? GO : t.dim], ['Starts recorded', String(watch.entries.length), watch.entries.length ? GO : t.dim]].forEach(([l, v, k]) => {
        cv.circle(sx, y - 9, 7, k); sx += 20; sx += cv.text(l, sx, y, 25, t.dim) + 10; sx += cv.text(v, sx, y, 25, t.text, { font: 'bold' }) + 48;
    });
}
module.exports = { draw, level, verdictColour, todo };
