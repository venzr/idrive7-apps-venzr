'use strict';
/**
 * live.js - Live: what the engine and the car say right now, opened with the Live panel on the menu.
 *
 *   Gauges       screens of gauges (livescreens.js): Pull, Temps, Fuel, Daily and the driver's own, as bars, graphs or dials. A
 *                tap on a gauge shows it large; from there another value takes its place
 *   Cylinders    livecyl.js
 *   All values   everything that can be shown (livelist.js), in groups, with favorites and Find
 *
 * Only what is on the screen is read: from the engine unit over feed.js, or as the car sends it (livecar.js). Nothing is written to
 * the car, and nothing is asked while another page or app is on screen; the menu's Live panel asks for the intake air alone (glance).
 * Lowest, highest and the graphs are kept until Reset or the app ends.
 */
const G = require('./look');
const { withAlpha } = require('./kit/canvas');
const { onParked } = require('./plausible');
const Feed = require('./feed');
const { LiveCar } = require('./livecar');
const { Screens, LETTERS, clean } = require('./livescreens');
const { VALUES, GROUPS, units, write, inUnits, search } = require('./livelist');

const { X0, X1, GO } = G, GAP = 12, W = X1 - X0, STRIP = 52;
const isNum = G.isNum, has = (v) => v !== null && v !== undefined, white = (a) => withAlpha('#ffffff', a);
const TABS = ['Gauges', 'Cylinders', 'All values'], CYL = 1, ALL = 2;
const SPAN = 300000, EACH = 1000, BREAK = 10000, GOLD = '#ffc24a', PURPLE = '#b98cff', ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const DEMO_TEXT = { gear: 'D4', mode: 'Sport', oilDip: 'OK', tripTime: '1:12 h', avgUse1: '24.1 mpg', avgUse2: '25.6 mpg', avgSpeed1: '31.0 mph', avgSpeed2: '34.2 mph', knock: 'No' };
const isCar = (k) => k.slice(0, 4) === 'car.';

module.exports = {
    async start(ctx) {
        const { ui, settings, log } = ctx, feed = Feed.of(ctx), { link, reader, need, raw, carNow, demo, says } = feed;
        const car = new LiveCar({ signals: ctx.signals, log }), S = new Screens({ dir: ctx.dataDir, log });
        onParked(ctx.signals, log, () => car.forget());
        let page = 0, shown = false, glance = false;
        // over the page: a value large (open), the list to choose for a spot (spot), a value looking for a spot (place), Find, the screen's own settings
        let open = null, spot = null, place = null, find = null, edit = false, name = null, dialsAt = 0;
        let group = 0, seen = [], U = units(settings);
        const cyl = require('./livecyl')({ feed, clear: () => render() }), list = G.list(), side = G.list();

        /* ---------- the values ---------- */
        /** One of its parts: from the engine unit, or as the car sends it. */
        function part(k) {
            if (!isCar(k)) { const v = raw(k); return v === undefined ? null : v; }
            const id = k.slice(4), d = carNow();
            if (id === 'rpm' || id === 'speed') return isNum(d[id]) ? d[id] : null;
            if (id === 'gear') return d.stage === 'P' || d.stage === 'R' || d.stage === 'N' ? d.stage : d.gear > 0 ? (d.stage || 'D') + d.gear : d.gear === -1 ? 'R' : d.stage || null;
            // (the fuel: what is in the tank, not the car's own number, which stops short of a full one)
            if (id === 'tank') { const l = car.get(id), f = l !== null && ctx.peek ? ctx.peek('flex') : null; return f && f.tankOf ? f.tankOf(l) : l; }
            return car.get(id);
        }
        const beat = (x) => 0.5 + 0.5 * Math.sin(Date.now() / x);
        /** { v, target, note } of a value, v null without one */
        function valueOf(id) {
            const q = VALUES[id];
            if (demo()) {
                if (q.text) return { v: DEMO_TEXT[id] || '--' };
                if (q.demo !== undefined) return { v: q.demo2 !== undefined ? q.demo + (q.demo2 - q.demo) * beat(2600) : q.demo * (1 + 0.004 * Math.sin(Date.now() / 900)) };
            }
            const v = {};
            q.from.concat(q.also || []).forEach((k) => { v[k] = part(k); });
            if (!q.from.every((k) => has(v[k]))) return { v: null };
            const x = typeof q.text === 'function' ? q.text(v) : q.of ? q.of(v) : v[q.from[0]];
            if (!has(x) || (!q.text && !isNum(x))) return { v: null };
            const goal = q.target ? q.target(v) : null;
            return { v: x, target: isNum(goal) ? goal : null, note: q.note ? q.note(v) : null };
        }
        /** This car doesn't give it (while nothing answers at all, that says nothing about the car). */
        const gone = (id) => !demo() && VALUES[id].from.some((k) => (isCar(k) ? car.has(k.slice(4)) && car.state(k.slice(4)) === 'none' : !says() && !has(part(k)) && reader.state(k) === 'none'));
        /** Not of an engine with fewer cylinders. */
        const fits = (id) => { const n = reader.cylinders; return !VALUES[id].cyl || !n || VALUES[id].cyl <= n; };
        const ids = () => (GROUPS[group - 1] ? GROUPS[group - 1][1] : S.stars).filter(fits);

        let ends = {}, hist = {}, ticks = [];
        const reset = () => { ends = {}; hist = {}; return render(); };
        const filled = () => S.spots(gone).filter(Boolean);
        /** the values on the screen now */
        const onScreen = () => (open ? [open] : edit ? [] : page === CYL && spot === null ? [] : page === ALL || spot !== null ? seen : S.now.dials && !place ? filled().slice(dialsAt, dialsAt + 4) : filled());

        /* ---------- reading: only while a page of this is on screen, or the menu ---------- */
        function pages() {
            // (those the car doesn't give are asked now and then: it may have been a moment without the ignition)
            const d = carNow(), here = onScreen().concat(page === 0 && !open && !edit && spot === null && !S.now.changed ? S.now.spots.filter(gone) : []), all = here.reduce((a, id) => a.concat(VALUES[id].from, VALUES[id].also || []), []);
            car.want(all.filter(isCar).map((k) => k.slice(4)));
            // (oil and coolant come from the car by themselves, the engine unit is asked only without them)
            const keys = (page === CYL && !open ? cyl.keys : all).filter((k, i, a) => !isCar(k) && a.indexOf(k) === i && !(k === 'oil' && isNum(d.oil)) && !(k === 'coolant' && isNum(d.coolant)));
            return { keys, mis: (page === CYL && !open) || (!reader.cylinders && here.some((id) => VALUES[id].cyl)), pace: 60, then: take, idle: take };
        }
        const panel = () => ({ keys: ['iat'], pace: 250 });
        const sync = () => { need('live', shown ? pages : glance ? panel : null); if (!shown) car.rest(); };
        ui.onVisible((n, on) => { if (n !== 'MAIN') return; const was = shown; shown = !!on && ui.isVisible('MAIN'); if (shown === was) return; if (!shown) { leave(); list.reset(); } sync(); });
        ctx.onGlance((on) => { if (on === glance) return; glance = on; sync(); });
        ctx.share(() => ({ iat: demo() || !link.parked ? raw('iat') : null }));

        /** lowest and highest so far (also from what is drawn: the car's own values come between two readings) */
        function note(id, x) {
            if (!isNum(x)) return;
            const e = ends[id] || (ends[id] = { lo: x, hi: x });
            if (x < e.lo) e.lo = x;
            if (x > e.hi) e.hi = x;
        }
        function take() {
            const now = Date.now();
            if (page === CYL && !open) cyl.take();
            onScreen().forEach((id) => {
                const q = VALUES[id], x = q.text ? null : valueOf(id).v;
                if (!isNum(x)) return;
                note(id, x);
                const h = hist[id] || (hist[id] = []);
                if (h.length && now - h[h.length - 1][0] < EACH) h[h.length - 1][1] = x; else h.push([now, x]);
                while (h.length && now - h[0][0] > SPAN) h.shift();
            });
            Object.keys(hist).forEach((id) => { const h = hist[id]; if (!h.length || now - h[h.length - 1][0] > SPAN) delete hist[id]; });
            if (open) {
                const c = VALUES[open].from.filter((k) => !isCar(k)).map((k) => reader.readAt(k)), at = c.length ? Math.max.apply(null, c) : 0;
                if (at && at !== ticks[ticks.length - 1]) ticks.push(at);
                while (ticks.length && now - ticks[0] > 5000) ticks.shift();
            }
        }

        /* ---------- drawing ---------- */
        const number = (id, v) => write(VALUES[id], v, U);
        const steady = (id, v) => { if (typeof v !== 'number') return v; note(id, v); return G.hold('live-' + id, v, 150); };
        const alarm = (q, v, t) => (q.crit !== undefined && v >= q.crit ? t.crit : q.warn !== undefined && v >= q.warn ? t.warn : null);
        const missing = (id) => (gone(id) ? 'not in this car' : says() && !VALUES[id].from.every(isCar) ? '' : 'reading ...');
        function tint(t, id) {
            const g = VALUES[id].group;
            return id === 'gearbox' ? PURPLE : g === 'Battery' ? GO : g === 'Temperatures' || g === 'Tires' ? G.tone(t, 'launch') : g === 'Fuel' || g === 'Oil' ? t.text : G.tone(t, 'gforce');
        }
        function star(cv, x, y, r, on) {
            const p = Array.from({ length: 10 }, (_, i) => { const a = i * Math.PI / 5, q = i % 2 ? r * 0.44 : r; return [x + Math.sin(a) * q, y - Math.cos(a) * q]; });
            if (on) cv.fill(p, GOLD); else cv.polyline(p.concat([p[0]]), 2.5, white(0.35));
        }
        /** A line through the last minutes, broken where nothing was read. */
        function trace(cv, id, x, y, w, h, c, thick) {
            const now = Date.now(), all = (hist[id] || []).filter((p) => now - p[0] <= SPAN), few = Math.max(1, Math.ceil(all.length / (w / 3))), pts = all.filter((p, i) => i % few === 0 || i === all.length - 1);
            if (!pts.length) return;
            const range = VALUES[id].range, span = (range[1] - range[0]) * 0.02;
            let lo = Math.min.apply(null, pts.map((p) => p[1])), hi = Math.max.apply(null, pts.map((p) => p[1]));
            if (hi - lo < span) { const m = (hi + lo) / 2; lo = m - span / 2; hi = m + span / 2; }
            // (the first minutes fill the width; then the last five)
            const t0 = Math.min(all[0][0], now - 30000), X = (p) => x + (p[0] - t0) / (now - t0) * w, Y = (p) => y + h - (p[1] - lo) / (hi - lo) * h;
            let run = [];
            const flush = () => { if (run.length > 1) { const q = run.map((p) => [X(p), Y(p)]); cv.fillUnder(q, y + h + 6, withAlpha(c, 0.14)); cv.polyline(q, thick, c); } run = []; };
            pts.forEach((p) => { if (run.length && p[0] - run[run.length - 1][0] > BREAK + EACH * few) flush(); run.push(p); });
            flush();
        }
        const lowHigh = (cv, t, id, x, w, y, size) => { const e = ends[id]; if (!e) return; cv.text('Low ' + number(id, e.lo), x, y, size, t.dim); cv.text('High ' + number(id, e.hi), x + w, y, size, t.dim, { align: 'right' }); };

        /** A place without a value, or a place a value is looking for. */
        function blank(cv, t, x, y, w, h) {
            G.card(cv, x, y, w, h, 0.04);
            const cx = x + w / 2, cy = y + h / 2 - 14; cv.fillRect(cx - 16, cy - 2.5, 32, 5, t.dim); cv.fillRect(cx - 2.5, cy - 16, 5, 32, t.dim);
            cv.text('Choose a value', cx, cy + 50, 22, t.dim, { align: 'center' });
        }
        function tap(cv, x, y, w, h, i, id) {
            if (!cv.own) return;
            cv.target(x, y, w, h, () => {
                if (place) { S.put(i, place, gone); place = null; return render(); }
                if (id) { show(id); return render(); }
                spot = i; list.reset(); return render();
            }, 'gauge-' + i, 10);
        }

        function barTile(cv, t, x, y, w, h, id) {
            const q = VALUES[id], r = valueOf(id), on = has(r.v), hot = on && !q.text ? alarm(q, r.v, t) : null, c = hot || (on ? t.text : t.dim);
            G.card(cv, x, y, w, h, undefined, hot || undefined);
            const right = !on ? '' : r.note ? r.note : isNum(r.target) ? 'target ' + number(id, r.target) : '', rw = right ? cv.textWidth(right, 20) + 14 : 0;
            G.put(cv, q.name, x + 20, y + 36, 24, w - 40 - (q.note ? 0 : rw), t.dim);
            if (!on) {
                cv.text('--', x + 20, y + h - 58, 52, withAlpha(t.dim, 0.6), { font: 'num' });
                cv.text(missing(id), x + w - 20, y + h - 58, 20, t.dim, { align: 'right' });
                return;
            }
            const base = y + h - (h > 165 ? 58 : 52), size = h > 165 ? 78 : 58;
            if (q.text) { G.put(cv, r.v, x + 20, base, size * 0.8, w - 40, c, { font: 'bold' }); return; }
            const s = number(id, steady(id, r.v)), u = q.u(U), end = G.big(cv, t, x + 20, base, s, u, G.fit(cv, s, size, w - 60 - cv.textWidth(u, 24), { font: 'num' }), c);
            if (right) G.put(cv, right, x + w - 20, q.note ? base : y + 35, q.note ? 24 : 20, q.note ? x + w - 34 - end : rw, q.note ? t.text : t.dim, { align: 'right', font: q.note ? 'bold' : 'label' });
            const bx = x + 20, bw = w - 40, by = y + h - 40, [lo, hi] = q.range, at = (v) => bx + G.clamp((v - lo) / (hi - lo), 0, 1) * bw, z = q.sign ? at(0) : bx, p = at(r.v), from = Math.min(z, p);
            G.slant(cv, bx, by, bw, 10, white(0.13), 3);
            G.slant(cv, from, by, Math.min(Math.max(6, Math.abs(p - z)), bx + bw - from), 10, hot || G.tone(t, 'gforce'), 3);
            if (isNum(r.target)) cv.fillRect(at(r.target) - 1, by - 4, 3, 18, t.sel || t.accent);
            lowHigh(cv, t, id, bx, bw, y + h - 11, 18);
        }

        function graphTile(cv, t, x, y, w, h, id, large) {
            const q = VALUES[id], r = valueOf(id), on = has(r.v), hot = on && !q.text ? alarm(q, r.v, t) : null, c = hot || tint(t, id), p = large ? 24 : 20;
            G.card(cv, x, y, w, h, large ? 0.09 : undefined, on ? c : undefined);
            G.put(cv, q.name, x + p, y + (large ? 42 : 36), large ? 30 : 25, w - 2 * p - (large ? 110 : 0), large ? t.text : t.dim, large ? { font: 'bold' } : undefined);
            const base = y + (large ? 158 : 100), size = large ? 124 : 62;
            if (!on) { cv.text('--', x + p, base, size * 0.8, withAlpha(t.dim, 0.6), { font: 'num' }); cv.text(missing(id), x + w - p, base, 20, t.dim, { align: 'right' }); return; }
            if (q.text) { G.put(cv, r.v, x + p, base, size * 0.8, w - 2 * p, t.text, { font: 'bold' }); return; }
            const s = number(id, steady(id, r.v)), u = q.u(U);
            G.big(cv, t, x + p, base, s, u, G.fit(cv, s, size, w - 2 * p - 16 - cv.textWidth(u, large ? 35 : 22), { font: 'num' }), hot || t.text);
            if (large) cv.text('last 5 min', x + w - p, y + 40, 21, t.dim, { align: 'right' });
            const ty = base + (large ? 30 : 16), th = y + h - ty - (large ? 62 : 46);
            if (th > 16) trace(cv, id, x + p, ty, w - 2 * p, th, c, large ? 4 : 3);
            lowHigh(cv, t, id, x + p, w - 2 * p, y + h - (large ? 18 : 14), large ? 23 : 20);
        }

        /** the ends and steps of a dial, round in the units set */
        function scale(q) {
            const [a, b] = (q.dial || q.range).map((v) => inUnits(q, v, U)), step = G.niceStep(b - a, 5), lo = Math.floor(a / step + 1e-6) * step, hi = Math.ceil(b / step - 1e-6) * step;
            return { lo, hi, step, n: Math.round((hi - lo) / step) };
        }
        function dial(cv, t, x, y, w, h, id) {
            const q = VALUES[id], r = valueOf(id), on = has(r.v), hot = on && !q.text ? alarm(q, r.v, t) : null, c = hot || tint(t, id), cx = x + w / 2, R = Math.min(w * 0.42, h * 0.41), cy = y + h * 0.485;
            G.card(cv, x, y, w, h, undefined, on ? c : undefined);
            G.put(cv, q.name, cx, y + h - 46, 29, w - 40, t.text, { font: 'bold', align: 'center' });
            if (q.text) { G.put(cv, on ? r.v : '--', cx, cy + 24, 70, w - 50, on ? t.text : t.dim, { font: 'bold', align: 'center' }); if (!on) cv.text(missing(id), cx, cy + 62, 22, t.dim, { align: 'center' }); return; }
            const s = scale(q), A = 130, ang = (v) => -A + 2 * A * G.clamp((v - s.lo) / (s.hi - s.lo), 0, 1), at = (v) => ang(inUnits(q, v, U)), ray = (d, r0, r1, wd, col) => { const a = d * Math.PI / 180; cv.line(cx + Math.sin(a) * r0, cy - Math.cos(a) * r0, cx + Math.sin(a) * r1, cy - Math.cos(a) * r1, wd, col); };
            cv.arc(cx, cy, R - 24, R, -A, A, white(0.1));
            if (q.warn !== undefined && at(q.warn) < A) cv.arc(cx, cy, R - 24, R, at(q.warn), A, withAlpha(t.crit, 0.4));
            for (let i = 0; i <= s.n; i++) { const v = s.lo + i * s.step, d = ang(v), a = d * Math.PI / 180, z = s.step % 1 ? v.toFixed(s.step * 10 % 1 ? 2 : 1) : String(Math.round(v)); ray(d, R - 42, R - 32, 3, white(0.5)); cv.text(z, cx + Math.sin(a) * (R - 64), cy - Math.cos(a) * (R - 64) + 7, 19, t.dim, { align: 'center' }); }
            if (!on) { cv.text('--', cx, cy + 22, 64, withAlpha(t.dim, 0.6), { font: 'num', align: 'center' }); cv.text(missing(id), cx, cy + 58, 22, t.dim, { align: 'center' }); return; }
            const z = q.sign ? at(0) : -A, v = steady(id, r.v), d = at(v), e = ends[id];
            if (Math.abs(d - z) > 0.5) cv.arc(cx, cy, R - 24, R, Math.min(z, d), Math.max(z, d), c);
            if (e) [e.lo, e.hi].forEach((k) => ray(at(k), R + 2, R + 11, 4, white(0.8)));
            if (isNum(r.target)) ray(at(r.target), R - 28, R + 4, 5, t.sel || t.accent);
            ray(d, R - 26, R + 4, 6, '#ffffff');
            const txt = number(id, v); cv.text(txt, cx, cy + 26, G.fit(cv, txt, 70, R * 1.05, { font: 'num' }), hot || t.text, { font: 'num', align: 'center' }); cv.text(q.u(U), cx, cy + 58, 25, t.dim, { align: 'center' });
            if (e) G.put(cv, 'Low ' + number(id, e.lo) + '    High ' + number(id, e.hi), cx, y + h - 18, 20, w - 30, t.dim, { align: 'center' });
        }

        /** Engine speed along the top, with the speed. */
        function revs(cv, t, x, y, w, h) {
            const d = carNow(), top = 8000, red = 6500, on = isNum(d.rpm), n = 40, a = t.sel || t.accent;
            G.card(cv, x, y, w, h);
            const bx = x + 250, bw = w - 250 - 220, seg = bw / n, lit = on ? G.clamp(d.rpm / top, 0, 1) * n : 0;
            G.big(cv, t, x + 20, y + h - 17, on ? String(Math.round(G.hold('live-revs', d.rpm, 120) / 10) * 10) : '--', 'rpm', 46, on ? t.text : t.dim);
            for (let i = 0; i < n; i++) {
                const hot = (i + 0.5) / n * top >= red;
                G.slant(cv, bx + i * seg, y + 16, seg - 4, h - 32, i < lit ? (hot ? a : i / n > 0.6 ? t.text : G.tone(t, 'gforce')) : hot ? withAlpha(a, 0.22) : white(0.1), 6);
            }
            const u = VALUES.speed.u(U), uw = cv.textWidth(u, 22) + 10;
            cv.text(isNum(d.speed) ? number('speed', G.hold('live-road', d.speed, 150)) : '--', x + w - 20 - uw, y + h - 17, 46, isNum(d.speed) ? t.text : t.dim, { font: 'num', align: 'right' });
            cv.text(u, x + w - 20, y + h - 17, 22, t.dim, { align: 'right' });
        }

        /** Along the bottom: the screens, and what to do with the one shown. */
        function strip(cv, t, y, more) {
            const bold = { font: 'bold' }, says0 = demo() ? null : says();
            if (place) {
                G.card(cv, X0, y, W, STRIP, 0.1, GOLD);
                G.put(cv, 'Tap the spot for ' + VALUES[place].name + ' on ' + S.now.name, X0 + 24, y + 35, 27, W - 500, t.text, bold);
                G.button(cv, t, X1 - 190, y + 3, 180, 46, 'Cancel', () => { place = null; return render(); }, { key: 'live-cancel' });
                if (S.list.length > 1) G.button(cv, t, X1 - 430, y + 3, 230, 46, 'Next screen', () => { S.go((S.at + 1) % S.list.length); return render(); }, { key: 'live-next' });
                return;
            }
            let x = X1;
            const b = (w, label, fn, key) => { x -= w; G.button(cv, t, x, y, w, STRIP, label, fn, { key }); x -= 10; };
            if (says0) { const w = Math.min(560, cv.textWidth(says0, 22) + 34); x -= w; cv.circle(x + 8, y + STRIP / 2, 7, t.warn); G.put(cv, says0, x + 28, y + 34, 22, w - 32, t.dim); x -= 16; } else b(more ? 110 : 220, more ? 'Reset' : 'Reset low, high', reset, 'live-reset');
            const as = S.now.dials ? (S.now.style === 'bars' ? 'bars' : 'graphs') : 'dials';
            b(says0 ? 110 : S.now.style === 'bars' ? 200 : 220, says0 ? as.charAt(0).toUpperCase() + as.slice(1) : 'Show as ' + as, () => { S.flip('dials'); dialsAt = 0; return render(); }, 'live-dials');
            if (more) b(110, 'Next', more, 'live-more');
            b(90, 'Edit', () => { edit = true; return render(); }, 'live-edit');
            const chips = S.list.map((s, i) => ({ s: s.name, on: i === S.at, run: () => { S.go(i); dialsAt = 0; return render(); }, key: 'screen-' + s.id })).concat(S.room ? [{ s: '+  New screen', short: '+', run: () => { S.make(); dialsAt = 0; return render(); }, key: 'screen-new' }] : []);
            const free = x - X0 - 6, wide = (c) => cv.textWidth(c.s, 25, bold) + 52;
            let ws = chips.map(wide), sum = () => ws.reduce((a, w) => a + w + 10, 0);
            if (sum() > free && S.room) { chips[chips.length - 1].s = '+'; ws = chips.map(wide); }
            const k = Math.min(1, (free - 10 * ws.length) / ws.reduce((a, w) => a + w, 0));
            let cx = X0;
            chips.forEach((c, i) => {
                const w = ws[i] * k; if (!cv.own && !c.on) return;
                G.slant(cv, cx, y, w, STRIP, c.on ? t.sel || t.accent : white(0.1), 13);
                cv.text(c.s, cx + w / 2, y + 35, G.fit(cv, c.s, 25, w - 28, Object.assign({ align: 'center' }, bold)), c.on ? '#ffffff' : t.dim, Object.assign({ align: 'center' }, bold));
                if (cv.own) cv.target(cx, y, w, STRIP, c.run, c.key, 8);
                cx += w + 10;
            });
        }

        function gauges(cv, t) {
            const B = G.bottom(cv), ys = B - STRIP, end = ys - GAP, s = S.now, l = S.spots(gone);
            if (s.dials && !place) {
                const f = l.filter(Boolean); if (dialsAt >= f.length) dialsAt = 0;
                const w = (W - 3 * GAP) / 4, h = end - 48;
                for (let i = 0; i < 4; i++) { const id = f[dialsAt + i] || null, x = X0 + i * (w + GAP); if (id) { dial(cv, t, x, 48, w, h, id); tap(cv, x, 48, w, h, l.indexOf(id), id); } else if (l.indexOf(null) >= 0 && i === f.length - dialsAt) { blank(cv, t, x, 48, w, h); tap(cv, x, 48, w, h, l.indexOf(null), null); } }
                strip(cv, t, ys, f.length > 4 ? () => { dialsAt = dialsAt + 4 >= f.length ? 0 : dialsAt + 4; return render(); } : null);
                return;
            }
            const one = (x, y, w, h, i, draw) => { if (l[i]) draw(cv, t, x, y, w, h, l[i], i === 0 && s.style === 'graphs'); else blank(cv, t, x, y, w, h); if (place) cv.fillRect(x + 10, y, w - 20, 3, GOLD); tap(cv, x, y, w, h, i, l[i]); };
            if (s.style === 'bars') {
                const top = s.rev ? 48 + 64 + GAP : 48, w = (W - 3 * GAP) / 4, h = Math.min(200, (end - top - GAP) / 2);
                if (s.rev) revs(cv, t, X0, 48, W, 64);
                l.forEach((_, i) => one(X0 + (i % 4) * (w + GAP), top + Math.floor(i / 4) * (h + GAP), w, h, i, barTile));
            } else {
                const lw = 470, h = (end - 48 - GAP) / 2, x = X0 + lw + GAP, w = (X1 - x - 2 * GAP) / 3;
                one(X0, 48, lw, end - 48, 0, graphTile);
                for (let i = 1; i < l.length; i++) one(x + ((i - 1) % 3) * (w + GAP), 48 + Math.floor((i - 1) / 3) * (h + GAP), w, h, i, graphTile);
            }
            strip(cv, t, ys, null);
        }

        /** a value of the list was tapped */
        function chosen(id) {
            if (spot !== null) { S.put(spot, id, gone); spot = null; find = null; return render(); }
            show(id); return render();
        }
        /** The values l in two columns; what can be seen of them is read. */
        function rows(cv, t, x, y, w, h, l, rh, where) {
            const cw = (w - 14 - GAP) / 2, now = [], here = spot !== null ? S.spots(gone)[spot] : null;
            const cell = (id, rx, ry, whole) => {
                const q = VALUES[id], r = valueOf(id), none = !has(r.v) && gone(id), on = here === id, m = ry + (rh - 9) / 2, hot = has(r.v) && !q.text ? alarm(q, r.v, t) : null; now.push(id);
                G.card(cv, rx, ry, cw, rh - 9, on ? 0.13 : undefined);
                if (on) cv.fillRect(rx, ry + 6, 5, rh - 21, t.sel || t.accent);
                star(cv, rx + 34, m, 14, S.stars.indexOf(id) >= 0);
                let e = rx + cw - 20;
                if (!has(r.v)) { const s = none ? 'not in this car' : missing(id) || '--'; cv.text(s, e, m + 8, 21, withAlpha(t.dim, 0.75), { align: 'right' }); e -= cv.textWidth(s, 21); } else if (q.text) { cv.text(r.v, e, m + 10, 28, t.text, { font: 'bold', align: 'right' }); e -= cv.textWidth(r.v, 28, { font: 'bold' }); } else {
                    const u = q.u(U), s = number(id, steady(id, r.v)); if (u) { cv.text(u, e, m + 11, 21, t.dim, { align: 'right' }); e -= cv.textWidth(u, 21) + 8; }
                    cv.text(s, e, m + 11, 34, hot || t.text, { font: 'num', align: 'right' }); e -= cv.textWidth(s, 34, { font: 'num' });
                }
                const room = e - rx - 62 - 16, tw = G.put(cv, q.name, rx + 62, m + 9, 26, room, none ? t.dim : t.text, { font: 'bold' });
                if (where && room - tw > 14 + cv.textWidth(q.group, 20)) cv.text(q.group, rx + 62 + tw + 14, m + 9, 20, t.dim);
                if (!cv.own || !whole) return;
                cv.target(rx, ry, 58, rh - 9, () => { S.star(id); return render(); }, 'star-' + id, 10);
                cv.target(rx + 58, ry, cw - 58, rh - 9, () => chosen(id), 'value-' + id, 10);
            };
            list.draw(cv, t, x, y, w - 14, h, Math.ceil(l.length / 2), rh, (i, ry, whole) => { for (let c = 0; c < 2; c++) if (l[i * 2 + c]) cell(l[i * 2 + c], x + c * (cw + GAP), ry, whole); });
            seen = now;
        }

        function all(cv, t) {
            const B = G.bottom(cv), lw = 330, x = X0 + lw + GAP, w = X1 - x, rh = 57, names = [['Favorites', S.stars.filter(fits).length]].concat(GROUPS.map(([n, l]) => [n, l.filter(fits).length]));
            G.card(cv, X0, 48, lw, B - 48);
            const keep = cv.scroll;
            side.draw(cv, t, X0 + 8, 54, lw - 28, B - 60, names.length, rh, (i, y, whole) => {
                const on = i === group;
                if (on) G.slant(cv, X0 + 8, y + 2, lw - 28, rh - 4, t.sel || t.accent, 13);
                cv.text(names[i][0], X0 + 32, y + rh / 2 + 9, 27, on ? '#ffffff' : t.text, on ? { font: 'bold' } : undefined);
                cv.text(String(names[i][1]), X0 + lw - 40, y + rh / 2 + 9, 24, on ? '#ffffff' : t.dim, { font: 'num', align: 'right' });
                if (cv.own && whole) cv.target(X0 + 8, y, lw - 28, rh, () => { group = i; list.reset(); return render(); }, 'group-' + i, 8);
            });
            const sideBar = cv.scroll; cv.scroll = keep;
            if (spot !== null) G.put(cv, 'Choose a value for this gauge', x + 4, 86, 32, w - 560, t.text, { font: 'bold' }); else { const e = G.heading(cv, t, names[group][0], x + 4, 86, 32); cv.text('Tap one to see it large', x + e + 26, 85, 23, t.dim); }
            let bx = X1;
            const b = (bw, label, fn, key) => { bx -= bw; G.button(cv, t, bx, 48, bw, 52, label, fn, { key }); bx -= 10; };
            if (spot !== null) { b(150, 'Cancel', () => { spot = null; return render(); }, 'live-cancel'); if (S.spots(gone)[spot]) b(180, 'Leave empty', () => { S.put(spot, null, gone); spot = null; return render(); }, 'live-empty'); }
            b(150, 'Find', () => { find = ''; list.reset(); return render(); }, 'live-find');
            const l = ids(), y = 112, h = B - y;
            if (!l.length) { seen = []; G.empty(cv, t, x, y, w, h, 'No favorites yet', ['Tap the star beside a value to keep it here.']); } else rows(cv, t, x, y, w, h, l, Math.floor((h + 9) / 6), false);
            if (!cv.scroll && sideBar) cv.scroll = sideBar;
        }

        /** The letters along the bottom: dead ones lead nowhere. */
        function letters(cv, t, y, h, dead, type, last) {
            const lw = 110, kw = (W - 2 * (lw + 8)) / 26;
            ABC.forEach((c, i) => {
                const x = X0 + i * kw, off = dead(c);
                G.slant(cv, x, y, kw - 5, h, white(off ? 0.05 : 0.16), 7); cv.text(c, x + kw / 2 - 2, y + h / 2 + 11, 31, off ? withAlpha(t.dim, 0.45) : t.text, { font: 'bold', align: 'center' });
                if (cv.own && !off) cv.target(x, y, kw - 5, h, () => type(c), 'key-' + c, 6);
            });
            G.button(cv, t, X1 - 2 * lw - 8, y, lw, h, 'Space', () => type(' '), { key: 'key-space', busy: dead(' ') });
            G.button(cv, t, X1 - lw, y, lw, h, 'Delete', last, { key: 'key-delete' });
        }
        /** Text being typed, with its cursor. */
        function field(cv, t, label, s, right) {
            const w = W - 184, f = { font: 'bold' };
            G.card(cv, X0, 48, w, 58, 0.1); const e = X0 + 24 + cv.text(label, X0 + 24, 86, 25, t.dim) + 18, q = cv.text(s, e, 89, 36, t.text, f) + (/ $/.test(s) ? 10 : 0);
            cv.fillRect(e + q + 5, 59, 3, 36, t.sel || t.accent); if (right) cv.text(right, X0 + w - 24, 86, 23, t.dim, { align: 'right' });
        }
        const near = { s: null, ok: null };
        function searching(cv, t) {
            const B = G.bottom(cv), kh = 72, yk = B - kh, ok = reader.cylinders;
            if (near.s !== find || near.ok !== ok) { near.s = find; near.ok = ok; near.l = search(find, fits); near.dead = {}; ABC.concat(' ').forEach((c) => { near.dead[c] = find.length > 20 || (c === ' ' ? !find || / $/.test(find) || !near.l.some((id) => (VALUES[id].name + ' ' + VALUES[id].group).indexOf(' ') > 0) : !search(find + c, fits).length); }); }
            field(cv, t, 'Find', find, find ? near.l.length + (near.l.length === 1 ? ' value' : ' values') : '');
            G.button(cv, t, X1 - 170, 48, 170, 58, 'Close', () => { find = null; list.reset(); return render(); }, { key: 'live-close' });
            const y = 120, h = yk - 12 - y;
            if (!near.l.length) { seen = []; G.empty(cv, t, X0, y, W, h, 'What are you looking for?', ['Tap the first letters of its name, for example OIL or BOOST.']); } else rows(cv, t, X0, y, W, h, near.l, Math.floor((h + 9) / 4), true);
            letters(cv, t, yk, kh, (c) => near.dead[c], (c) => { find += c; list.reset(); return render(); }, () => { find = find.slice(0, -1); list.reset(); return render(); });
        }

        function large(cv, t) {
            const B = G.bottom(cv), id = open, q = VALUES[id], r = valueOf(id), on = has(r.v), hot = on && !q.text ? alarm(q, r.v, t) : null, c = hot || tint(t, id), lw = 452, bold = { font: 'bold' };
            G.card(cv, X0, 48, lw, B - 48, undefined, on ? c : undefined);
            G.put(cv, q.name, X0 + 24, 92, 32, lw - 110, t.text, bold);
            star(cv, X0 + lw - 42, 80, 18, S.stars.indexOf(id) >= 0);
            if (cv.own) cv.target(X0 + lw - 78, 50, 72, 60, () => { S.star(id); return render(); }, 'star-' + id, 10);
            if (!on) { cv.text('--', X0 + 24, 218, 110, withAlpha(t.dim, 0.6), { font: 'num' }); cv.text(missing(id), X0 + 24, 262, 25, t.dim); } else if (q.text) G.put(cv, r.v, X0 + 24, 210, 90, lw - 48, t.text, bold); else {
                const s = number(id, steady(id, r.v)), u = q.u(U);
                G.big(cv, t, X0 + 20, 224, s, u, G.fit(cv, s, 136, lw - 60 - cv.textWidth(u, 38), { font: 'num' }), hot || t.text);
            }
            const e = ends[id], n = ticks.length > 1 ? (ticks.length - 1) / ((ticks[ticks.length - 1] - ticks[0]) / 1000) : 0, sent = q.from.every((k) => isCar(k) || ((k === 'oil' || k === 'coolant') && isNum(carNow()[k])));
            const info = [];
            if (e && !q.text) info.push(['Lowest', number(id, e.lo) + ' ' + q.u(U), 1], ['Highest', number(id, e.hi) + ' ' + q.u(U), 1]);
            if (isNum(r.target)) info.push(['Target', number(id, r.target) + ' ' + q.u(U), 1]);
            if (r.note) info.push(['', r.note, 0]);
            if (on && !demo()) info.push(['Read', sent ? 'the car sends it' : n >= 1.5 ? 'about ' + Math.round(n) + ' times a second' : n > 0.75 ? 'about once a second' : 'every few seconds', 0]);
            info.forEach(([l, s, num], i) => { const y = 278 + i * 36; cv.text(l, X0 + 24, y, 25, t.dim); G.put(cv, s, X0 + lw - 24, y, num ? 28 : 23, 260, t.text, { font: num ? 'num' : undefined, align: 'right' }); });
            const l = S.spots(gone), i = page === ALL ? -1 : l.indexOf(id);
            G.button(cv, t, X0 + 24, B - 78, 206, 56, i >= 0 ? 'Change gauge' : 'Add to gauges', () => { open = null; find = null; if (i >= 0) { spot = i; const g = GROUPS.findIndex((x) => x[0] === q.group); group = g + 1; list.reset(); } else { place = id; page = 0; } return render(); }, { key: 'live-change', primary: true, color: t.sel || t.accent });
            G.button(cv, t, X0 + 242, B - 78, lw - 266, 56, 'Back', () => { open = null; return render(); }, { key: 'live-back' });
            const x = X0 + lw + GAP, w = X1 - x;
            G.card(cv, x, 48, w, B - 48); G.heading(cv, t, 'Last 5 minutes', x + 24, 90, 29);
            if (q.text) { cv.text('This one is a word, not a number', x + w / 2, 48 + (B - 48) / 2 + 20, 28, t.dim, { align: 'center' }); return; }
            const now = Date.now(), h = (hist[id] || []).filter((p) => now - p[0] <= SPAN), v = h.map((p) => inUnits(q, p[1], U)), [a, b] = q.range.map((z) => inUnits(q, z, U));
            let lo = v.length ? Math.min.apply(null, v) : a, hi = v.length ? Math.max.apply(null, v) : b; const least = Math.abs(b - a) * 0.08;
            if (hi - lo < least) { const m = (hi + lo) / 2; lo = m - least / 2; hi = m + least / 2; }
            const st = G.niceStep(hi - lo, 4), y0 = Math.floor(lo / st + 1e-6) * st, y1 = Math.ceil(hi / st - 1e-6) * st, series = []; let run = [];
            h.forEach((p, k) => { if (run.length && p[0] - h[k - 1][0] > BREAK) { series.push(run); run = []; } run.push([(p[0] - now) / 60000, v[k]]); }); if (run.length) series.push(run);
            G.chart(cv, t, x + 6, 100, w - 26, B - 104, { xMin: -5, xMax: 0, xStep: 1, yMin: y0, yMax: y1, yStep: st, padLeft: 86, yFmt: (z) => { const s = z.toFixed(st % 1 ? (st * 10 % 1 > 1e-6 && st * 10 % 1 < 1 - 1e-6 ? 2 : 1) : 0); return /^-0(\.0+)?$/.test(s) ? s.slice(1) : s; }, xFmt: (z) => (Math.abs(z) < 1e-6 ? 'now' : Math.round(-z) + ' min ago'),
                empty: 'It draws itself while this is on screen', series: series.map((p) => ({ pts: p, color: c, width: 5, fill: 0.12 })) });
        }

        /** What can be set of the screen shown. */
        function editing(cv, t) {
            const B = G.bottom(cv), s = S.now, w = (W - GAP) / 2, back = () => { edit = false; name = null; return render(); };
            if (name !== null) {
                const kh = 72, type = (c) => { name = clean(name + (name && !/ $/.test(name) ? c.toLowerCase() : c)).replace(/^ /, ''); return render(); };
                field(cv, t, 'Name', name, LETTERS - name.length + ' left');
                G.button(cv, t, X1 - 170, 48, 170, 58, 'Save', () => { S.rename(name); name = null; return render(); }, { key: 'live-save', primary: true, color: t.sel || t.accent, busy: !name.trim() });
                G.empty(cv, t, X0, 120, W, B - kh - 12 - 120, 'Name this screen', ['Up to ' + LETTERS + ' letters. It is on the button at the bottom of the gauges.']);
                letters(cv, t, B - kh, kh, (c) => name.length >= LETTERS || (c === ' ' && (!name || / $/.test(name))), type, () => { name = name.slice(0, -1); return render(); });
                return;
            }
            const h = B - 48; G.card(cv, X0, 48, w, h); G.heading(cv, t, s.name, X0 + 24, 92, 34);
            const y0 = 116, rh = 74, x = X0 + 24, iw = w - 48; let y = y0;
            G.toggle(cv, t, x, y, iw, rh, 'Show as dials', 'Four at a time, round', s.dials, () => { S.flip('dials'); dialsAt = 0; return render(); }, 'edit-dials'); y += rh + 10;
            if (s.style === 'bars') { G.toggle(cv, t, x, y, iw, rh, 'Engine speed along the top', 'A rev bar with rpm and road speed', s.rev, () => { S.flip('rev'); return render(); }, 'edit-rev'); y += rh + 10; }
            G.button(cv, t, x, y + 6, 230, 56, 'Rename', () => { name = ''; return render(); }, { key: 'edit-name' });
            if (s.own) G.button(cv, t, x + 246, y + 6, 290, 56, 'Remove this screen', () => { S.drop(); return back(); }, { key: 'edit-drop', confirm: true });
            else G.button(cv, t, x + 246, y + 6, 290, 56, 'Put it back as it was', () => { S.reset(); return render(); }, { key: 'edit-reset', confirm: true });
            G.button(cv, t, x, B - 80, 230, 60, 'Done', back, { key: 'edit-done', primary: true, color: t.sel || t.accent });
            G.card(cv, X0 + w + GAP, 48, w, h); const tx = X0 + w + GAP + 24; G.heading(cv, t, 'How to change the gauges', tx, 92, 30);
            [['Another value in a spot', ['Tap the gauge, then Change gauge, and pick from the list.']], ['A value you found in All values', ['Tap it, then Add to gauges, and tap the spot for it.']], ['More screens', ['+ New screen makes an empty one. Fill the spots you want.']], ['Faster readings', ['Only what is on the screen is read: fewer values, quicker ones.']]]
                .forEach(([a, l], i) => { const ty = 140 + i * 84; cv.text(a, tx, ty, 26, t.text, { font: 'bold' }); l.forEach((q, k) => G.put(cv, q, tx, ty + 32 + k * 30, 23, w - 48, t.dim)); });
        }

        async function render() {
            U = units(settings);
            const t = ctx.theme(), cv = G.backdrop(ctx.canvas(1600, 520).clear(t.bg), t);
            if (open) large(cv, t); else if (find !== null) searching(cv, t); else if (spot !== null) all(cv, t); else if (edit) editing(cv, t); else [gauges, cyl.draw, all][page](cv, t);
            G.frame(cv, t, TABS, page, [demo() && { text: 'DEMO' }]);
            await ui.image('MAIN_GFX', cv);
        }

        /* ---------- input ---------- */
        /** back to the page itself */
        function leave() { open = null; spot = null; place = null; find = null; edit = false; name = null; }
        function show(id) { open = id; ticks = []; }
        const go = (n) => { leave(); page = (n + TABS.length) % TABS.length; cyl.clear(); list.reset(); return render(); };
        ctx.onTab((i) => { if (i < 0 || i >= TABS.length) return null; return go(i); });
        // (where the HMI's own bar has the buttons: the screens one after another, then the other pages)
        ui.onClick('BTN_PAGE', () => { if (page === 0 && S.at < S.list.length - 1) { leave(); S.go(S.at + 1); return render(); } if (page === ALL) S.go(0); return go(page + 1); });
        ui.onClick('BTN_PREV', () => { if (page === 0 && S.at > 0) { leave(); S.go(S.at - 1); return render(); } if (page === CYL) S.go(S.list.length - 1); return go(page - 1); });
        ui.onClick('BTN_ACTION', reset);
        ctx.hideButton('BTN_ACTION');       // (on the page itself where the app runs the screen)
        let downX = X1, downAt = 0;
        ctx.onTouch((phase, x) => { if (phase === 1) { downX = x; downAt = Date.now(); } return false; });
        ctx.onScroll((dy) => { if (open || edit || (find === null && spot === null && page !== ALL)) return false; return (find === null && downX < X0 + 330 && Date.now() - downAt < 8000 ? side : list).scroll(dy); });
        G.onAsk(() => { if (shown) render(); });
        ctx.loop('MAIN', 10, render);
        render().catch((e) => log.warn('live, first render: ' + e));
    },
};
