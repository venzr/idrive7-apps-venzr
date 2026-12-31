'use strict';
/** faults.js - Fault Scanner's pages: the faults found, one of them in full, the car's own messages, the control units. */
const G = require('./look');
const { withAlpha } = require('./kit/canvas');
const T = require('./texts');
const ignorable = require('./ignored');
const { X1, GAP, GO } = G;
const TABS = ['Faults', 'Messages', 'Control units'];

/** s in lines of w px, at most n of them */
function wrap(cv, s, size, w, n, opt) {
    const out = []; let line = '';
    String(s).split(' ').forEach((q) => { const x = line ? line + ' ' + q : q; if (line && cv.textWidth(x, size, opt) > w) { out.push(line); line = q; } else line = x; });
    if (line) out.push(line);
    if (out.length > n) { out.length = n; let l = out[n - 1]; while (l && cv.textWidth(l + ' ...', size, opt) > w) l = l.slice(0, -1); out[n - 1] = l.trim() + ' ...'; }
    return out;
}
const kind = (t, f, fresh, unsure) => (unsure ? ['Cleared', t.dim] : !(f.status & 3) ? ['From the past', t.dim] : [!fresh ? 'Active at last scan' : f.status & 1 ? 'Active now' : 'On this drive', t.warn]);

module.exports = function faultsPage(o) {
    const { scanner: S, car, U, kick } = o, lists = [G.list(), G.list(), G.list()];
    let page = 0, open = null;
    const sorted = () => S.faults().sort((a, b) => ((b.status & 1) - (a.status & 1)) || ((b.status & 2) - (a.status & 2)) || a.addr - b.addr);
    const run = (what) => { open = null; page = 0; lists[0].reset(); S[what]().catch((e) => { o.log.error(what + ': ' + (e && e.stack || e)); }); kick(); };
    const NOW = { scanning: ['Scanning', 'Asking every control unit'], clearing: ['Clearing', 'Erasing the stored faults'], settling: ['Cleared', 'Scanning again in a moment'] };

    /** what the last clear did: [text, colour] */
    function result(t) {
        const r = S.result; if (!r) return null;
        const names = (a) => a.slice(0, 2).map(T.unit).join(', ') + (a.length > 2 ? ' and ' + (a.length - 2) + ' more' : '');
        if (r.failed.length) return ['Not cleared: ' + names(r.failed.map((f) => f.addr)) + ' (' + r.failed[0].why + ')', t.warn];
        if (!r.scanned) return ['Cleared, but the new scan got no answer. Press Scan again.', t.warn];
        if (r.back.length) return ['Cleared and scanned again. Came right back: ' + names(r.back), t.warn];
        if (r.silent.length) return ['Cleared. No answer in the new scan: ' + names(r.silent), t.warn];
        return ['Cleared and scanned again. No faults.', GO];
    }
    const seen = (f) => {
        const h = S.first(f.addr, f.code), first = h ? 'First found ' + U.day(h.at).replace(/^T/, 't') : '';
        return (ignorable(f.code) ? 'BMW says this one can be ignored.   ' : '') + (h && h.back ? 'Came back after clearing.   ' : f.status & 1 || !S.fresh ? '' : f.status & 2 ? 'Failed on this drive.   ' : 'Not on this drive.   ') + first;
    };

    function side(cv, t, B) {
        const lw = 340, F = S.faults(), L = S.last, on = F.some((f) => f.status & 3 && !S.unsure(f.addr));
        G.card(cv, 24, 48, lw, B - 48, undefined, S.busy ? t.sel : !L ? undefined : F.length ? (on ? t.warn : undefined) : L.few ? undefined : GO);
        if (S.busy) {
            const n = NOW[S.phase];
            cv.text(n[0], 48, 96, 34, t.text, { font: 'bold' });
            if (S.phase === 'scanning') G.big(cv, t, 44, 208, String(S.count), 'answered', 104); else G.big(cv, t, 44, 208, String(F.length), F.length === 1 ? 'fault' : 'faults', 104, t.dim);
            G.put(cv, S.message || n[1], 48, 256, 24, lw - 48, t.dim);
            const k = (Date.now() % 1600) / 1600; G.slant(cv, 48, 284, lw - 48, 14, withAlpha('#ffffff', 0.12), 5); G.slant(cv, 48 + (lw - 48 - 90) * k, 284, 90, 14, t.sel || t.accent, 5);
        } else {
            cv.text('Faults stored', 48, 88, 25, t.dim); G.big(cv, t, 44, 200, L ? String(F.length) : '--', null, 124, L && !F.length && !L.few ? GO : t.text);
            if (L) [['Control units', String(L.units.length)], ['Scanned', U.when(L.at)]].forEach(([l, v], i) => { cv.text(l, 48, 246 + i * 38, 23, t.dim); G.put(cv, v, 24 + lw - 24, 246 + i * 38, 24, 205, t.text, { font: 'bold', align: 'right' }); });
        }
        const why = S.why();
        G.button(cv, t, 44, B - 20 - 60 - 72, lw - 40, 60, L ? 'Scan again' : 'Scan', () => run('scan'), { key: 'scan', primary: true, color: t.sel, busy: S.busy || !!why });
        G.button(cv, t, 44, B - 20 - 60, lw - 40, 60, 'Clear faults', () => run('clear'), { key: 'clear', confirm: true, busy: S.busy || !!why || !F.length });
        return 24 + lw + GAP;
    }

    function faultCard(cv, t, f, x, y, w, whole) {
        const [s, c] = kind(t, f, S.fresh, S.unsure(f.addr)), q = T.fault(f.addr, f.code), h = 136, unit = T.unit(f.addr), sw = cv.textWidth(s, 25, { font: 'bold' });
        G.card(cv, x, y, w, h, undefined, f.status & 3 ? t.warn : undefined); cv.roundRect(x, y + 14, 6, h - 28, 3, c);
        const us = G.fit(cv, unit, 27, w - sw - 240, { font: 'bold' });
        const uw = cv.text(unit, x + 28, y + 42, us, t.text, { font: 'bold' }); cv.text(f.code, x + 28 + uw + 18, y + 42, 25, t.dim, { font: 'num' }); cv.text(s, x + w - 24, y + 42, 25, c, { font: 'bold', align: 'right' });
        cv.text(wrap(cv, q.text || 'No text for this code. Search for "' + f.code + '" with your model.', 27, w - 56, 1)[0], x + 28, y + 80, 27, t.text);
        G.put(cv, seen(f), x + 28, y + 114, 23, w - 160, t.dim); cv.text('Details', x + w - 24, y + 114, 23, t.text, { font: 'bold', align: 'right' });
        if (cv.own && whole) cv.target(x, y, w, h, () => { open = { addr: f.addr, code: f.code }; return kick(); }, 'f-' + f.addr + '-' + f.code, 10);
    }

    function details(cv, t, f, x, w, B) {
        const [s, c] = kind(t, f, S.fresh, S.unsure(f.addr)), q = T.fault(f.addr, f.code), h = S.first(f.addr, f.code);
        G.card(cv, x, 48, w, B - 48, undefined, c === t.dim ? undefined : c);
        G.heading(cv, t, T.unit(f.addr), x + 24, 92, 32); cv.text(f.code, x + w - 24, 92, 32, t.dim, { font: 'num', align: 'right' });
        let y = 140; wrap(cv, q.text || 'There is no text for this code. Search the web for "' + f.code + '" with your model.', 30, w - 48, 4, { font: 'bold' }).forEach((l) => { cv.text(l, x + 24, y, 30, t.text, { font: 'bold' }); y += 38; });
        if (q.text && !q.sure) { cv.text('This text may be for another type of control unit.', x + 24, y, 22, t.dim); y += 34; }
        y += 6;
        [[S.fresh ? 'Now' : 'Last scan', S.unsure(f.addr) ? 'You cleared it. Press Scan again to see if it came back' : !S.fresh && f.status & 3 ? 'It was active. Press Scan again to see how it is now' : s === 'Active now' ? 'Active: the control unit sees the problem right now' : f.status & 2 ? 'It failed on this drive, but is fine at the moment' : 'Stored from an earlier drive, not seen on this one'],
            ['Warning light', f.status & 0x80 ? 'This fault asks for a warning light' : 'None asked for'],
            ['First found', h ? U.when(h.at) + (h.back ? '.  It was cleared and came back' : '') : 'On this scan']].forEach(([l, v]) => { cv.text(l, x + 24, y, 25, t.dim); G.put(cv, v, x + 210, y, 25, w - 234, t.text); y += 38; });
        if (ignorable(f.code)) cv.text('BMW says this one can be ignored.', x + 24, y + 6, 25, GO, { font: 'bold' });
        G.button(cv, t, x + 24, B - 84, 260, 60, 'Back to the list', () => { open = null; return kick(); }, { key: 'back', primary: true, color: t.sel });
        G.put(cv, 'Clearing erases it from the list, not its cause.', x + w - 24, B - 46, 24, w - 340, t.dim, { align: 'right' });
    }

    function draw(cv, t) {
        const B = G.bottom(cv);
        if (page === 0) {
            const x = side(cv, t, B), w = X1 - x, F = sorted(), r = !S.busy && result(t), f = open && F.find((q) => q.addr === open.addr && q.code === open.code);
            if (f && !S.busy) return details(cv, t, f, x, w, B);
            open = null;
            let y = 48;
            const few = !S.busy && S.last && S.last.few && ['Only ' + S.last.units.length + ' of ' + S.last.most + ' control units answered. Turn the ignition on and scan again.', t.warn];
            const left = !S.busy && !r && S.last && S.last.cleared && ['You cleared these. Press Scan again to see if anything came back.', t.warn];
            const say = (r && r[1] !== GO ? r : left || few) || r || (!S.busy && S.message ? [S.message, t.warn] : S.why() ? [S.why(), t.dim] : null);
            if (say) { G.status(cv, t, x, y, w, 62, say[0], say[1]); y += 62 + GAP; }
            if (S.again) return G.empty(cv, t, x, y, w, B - y, S.phase === 'scanning' ? 'Scanning again' : NOW[S.phase][0], S.phase === 'clearing' ? ['When it is done, it scans again by itself.', 'Leave the ignition on.'] : ['Checking if anything came back.', 'Leave the ignition on.']);
            if (!S.last) return G.empty(cv, t, x, y, w, B - y, S.busy ? 'Scanning' : 'No scan yet', S.busy ? ['Every control unit in the car is being asked.'] : ['Press Scan with the ignition on.', 'It asks every control unit in the car for stored faults.']);
            if (!F.length) return G.empty(cv, t, x, y, w, B - y, S.last.few ? 'No faults from these' : 'No faults stored', [S.last.few ? 'The others were asleep, so this scan doesn\'t say much.' : S.last.units.length + ' control units answered, and none has a fault.']);
            const two = F.length <= 2 && !say, end = two ? y + F.length * 150 : B;
            lists[0].draw(cv, t, x, y, w - (two || F.length * 150 <= end - y ? 0 : 14), end - y, F.length, 150, (i, ry, whole) => faultCard(cv, t, F[i], x, ry, w - (F.length * 150 > end - y ? 14 : 0), whole));
            if (two) {
                const yy = 48 + F.length * 150; G.card(cv, x, yy, w, B - yy); G.heading(cv, t, 'What this means', x + 24, yy + 42, 27);
                ['An active fault is happening now or on this drive. One from the past may never come back.', 'Clearing erases the list, not the cause. It scans again by itself when it is done.'].forEach((s, i) => G.put(cv, s, x + 24, yy + 84 + i * 36, 25, w - 48, t.dim));
            }
            return null;
        }
        const x = 24, w = X1 - 24;
        if (page === 1) {
            const M = car.cc;
            if (!M.length) return G.empty(cv, t, x, 48, w, B - 48, 'No messages', ['The car has no Check Control messages right now.', 'They are what the instrument cluster would show you.']);
            lists[1].draw(cv, t, x, 48, w - 14, B - 48, M.length, 92, (i, y) => {
                G.card(cv, x, y, w - 14, 78); cv.circle(x + 34, y + 39, 9, /RED/i.test(M[i].colour || '') ? t.crit : t.warn);
                G.put(cv, M[i].name || 'Message ' + M[i].id, x + 62, y + 49, 30, w - 400, t.text, { font: 'bold' }); if (M[i].unit !== null) G.put(cv, T.unit(M[i].unit), x + w - 40, y + 48, 25, 300, t.dim, { align: 'right' });
            });
            return null;
        }
        const Us = S.last ? S.last.units : [];
        if (!Us.length) return G.empty(cv, t, x, 48, w, B - 48, 'No scan yet', ['The control units that answer show here after a scan.']);
        const cols = 3, cw = (w - 14 - (cols - 1) * GAP) / cols;
        lists[2].draw(cv, t, x, 48, w - 14, B - 48, Math.ceil(Us.length / cols), 84, (row, y) => {
            for (let i = 0; i < cols; i++) {
                const u = Us[row * cols + i]; if (!u) break;
                const cx = x + i * (cw + GAP), n = u.faults.length, bad = u.faults.some((f) => f.status & 3);
                G.card(cv, cx, y, cw, 70); cv.circle(cx + 28, y + 35, 8, u.refused ? t.dim : !n ? GO : bad ? t.warn : t.dim);
                G.put(cv, T.unit(u.addr), cx + 50, y + 44, 26, cw - 190, t.text, { font: 'bold' }); cv.text(u.refused ? 'refused' : !n ? 'OK' : n + (n === 1 ? ' fault' : ' faults'), cx + cw - 20, y + 44, 24, n ? t.text : t.dim, { align: 'right' });
            }
        });
        return null;
    }
    return {
        tabs: TABS, get page() { return page; }, badges: () => [], draw,
        tab(i) { open = null; if (i >= 0 && i < TABS.length) page = i; }, enter() { page = 0; open = null; }, scroll: (dy) => !open && lists[page].scroll(dy), action: () => { if (!S.busy && !S.why()) run('scan'); }, shown(on) { if (!on && !S.busy) S.message = ''; if (on) S.open().catch((e) => o.log.warn('scan: ' + e)); },
    };
};
module.exports.wrap = wrap;
