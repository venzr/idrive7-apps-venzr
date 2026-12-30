'use strict';
/**
 * service.js - Service's pages: your own list (when each thing was done, at what mileage, when it is due: all typed in),
 * the car's own list (only shown), and what was done before. The list itself: items.js.
 *   .next()   the item due soonest, { kind, item, s };   .list()   every item that is set;   .left(x)   { big, unit }
 */
const path = require('path');
const G = require('./look');
const { withAlpha } = require('./kit/canvas');
const { KINDS, Book, status, nextFrom, addMonths, MI } = require('./items');
const Clock = require('./clock');
const { X1, GAP, GO, isNum } = G;
const TABS = ['My service', 'BMW\'s list', 'History'];
const white = (a) => withAlpha('#ffffff', a);
const FIELDS = ['at', 'km', 'dueKm', 'dueAt'];

module.exports = function servicePage(o) {
    const { car, U, kick } = o, book = new Book({ file: path.join(o.dir, 'service_items.json'), log: o.log }), mine = G.list(), past = G.list(), bmw = G.list();
    let page = 0, edit = null;
    const now = () => Clock.wall(Date.now());
    const rank = { due: 0, soon: 1, ok: 2, none: 3 };
    const all = () => KINDS.map((kind) => { const item = book.get(kind.key); return { kind, item, s: status(item, car.odo, now()) }; })
        .sort((a, b) => rank[a.s.state] - rank[b.s.state] || (b.s.frac || 0) - (a.s.frac || 0) || KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind));
    const set = () => all().filter((x) => x.item), next = () => set().find((x) => x.s.leftKm !== null || x.s.leftDays !== null) || null;
    const colour = (t, s) => ({ due: t.crit, soon: t.warn, ok: GO, none: t.dim })[s.state];
    /** what is left: the nearer of mileage and date */
    function left(x) {
        const { leftKm, leftDays } = x.s, i = x.item, byKm = leftKm !== null && isNum(i.km) && i.dueKm > i.km ? leftKm / (i.dueKm - i.km) : null, byDay = leftDays !== null && isNum(i.at) && i.dueAt > i.at ? leftDays * 86400000 / (i.dueAt - i.at) : null;
        const useDays = leftKm === null || (leftDays !== null && (leftDays <= 0 || (byDay !== null && byKm !== null ? byDay < byKm : leftDays < 30)) && leftKm > 0);
        if (useDays) { const d = Math.abs(leftDays), v = d >= 60 ? Math.round(d / 30.44) : d; return { big: leftDays <= 0 ? 'Due' : String(v), unit: leftDays < 0 ? v + (d >= 60 ? ' months ago' : v === 1 ? ' day ago' : ' days ago') : leftDays === 0 ? 'today' : d >= 60 ? 'months' : v === 1 ? 'day' : 'days', over: leftDays <= 0 }; }
        // (as the two mileages are shown, so that they add up)
        const n = U.ofKm(i.dueKm) - U.ofKm(car.odo), over = leftKm <= 0 || n <= 0;
        return { big: over ? 'Due' : U.comma(n), unit: over ? (n < 0 ? U.comma(-n) + ' ' + U.dist() + ' ago' : 'now') : U.dist(), over };
    }

    /* ---------- putting one in ---------- */
    const text = (km) => (isNum(km) ? String(U.ofKm(km)) : '');
    function openItem(kind) {
        const i = book.get(kind.key) || {};
        edit = { kind, f: { at: isNum(i.at) ? U.digits(i.at) : '', km: text(i.km), dueKm: text(i.dueKm), dueAt: isNum(i.dueAt) ? U.digits(i.dueAt) : '' }, was: Object.assign({}, i), sel: 'at', fresh: true, say: null, us: U.us() };
        return kick();
    }
    /** the units were changed while it is open: what was typed, in the new ones */
    function convert() {
        const e = edit, was = e.us; e.us = U.us(); e.fresh = true;
        FIELDS.forEach((k) => {
            const s = e.f[k]; if (!s) return;
            if (isDate(k)) e.f[k] = s.length === 8 ? s.slice(2, 4) + s.slice(0, 2) + s.slice(4) : '';
            else e.f[k] = isNum(e.was[k]) && +s === Math.round(was ? e.was[k] / MI : e.was[k]) ? text(e.was[k]) : String(Math.round(was ? +s * MI : +s / MI));
        });
    }
    const isDate = (k) => k === 'at' || k === 'dueAt';
    /** a field's value in km or ms: null when empty, undefined when it can't be */
    function read(k) {
        const s = edit.f[k]; if (!s) return null;
        // (a field left as it was keeps its exact value: miles are kept as km)
        const was = edit.was[k]; if (isNum(was) && s === (isDate(k) ? U.digits(was) : text(was))) return was;
        if (isDate(k)) { const d = U.ofDigits(s); return d === null ? undefined : d; }
        return U.toKm(+s);
    }
    // (each of these also when pressed once more as the page closes)
    const put = (k, s) => { if (!edit) return null; edit.f[k] = s; edit.sel = k; edit.fresh = true; edit.say = null; return kick(); };
    function key(c) {
        if (!edit) return null;
        const e = edit, k = e.sel, max = isDate(k) ? 8 : 6;
        e.say = null;
        if (c === 'next') { e.sel = FIELDS[(FIELDS.indexOf(k) + 1) % 4]; e.fresh = true; return kick(); }
        if (c === 'del') { e.f[k] = e.f[k].slice(0, -1); e.fresh = false; return kick(); }
        const was = e.fresh ? '' : e.f[k];
        if (was.length < max) e.f[k] = isDate(k) ? was + c : String(+(was + c) || 0);
        e.fresh = false;
        return kick();
    }
    function save() {
        if (!edit) return null;
        const v = {}, e = edit;
        for (const k of FIELDS) {
            v[k] = read(k);
            if (v[k] === undefined) { e.sel = k; e.fresh = true; e.say = 'That date doesn\'t exist. Type it as ' + U.order() + '.'; return kick(); }
        }
        const no = (k, s) => { e.sel = k; e.fresh = true; e.say = s; return kick(); };
        if (FIELDS.every((k) => v[k] === null)) return no('at', 'Put in at least one of these first.');
        if (v.at !== null && v.at > now() + 86400000) return no('at', 'That day hasn\'t come yet.');
        if (v.km !== null && isNum(car.odo) && v.km > car.odo + 2) return no('km', 'The car only has ' + U.km(car.odo) + ' ' + U.dist() + ' now.');
        if (v.km !== null && v.dueKm !== null && v.dueKm <= v.km) return no('dueKm', 'This has to be more than the mileage it was done at.');
        if (v.at !== null && v.dueAt !== null && v.dueAt <= v.at) return no('dueAt', 'This has to be after the day it was done.');
        book.set(e.kind.key, v); edit = null;
        return kick();
    }
    /** did it today: date and mileage of now, due again after the interval it had (or a common one) */
    function today() {
        if (!edit) return null;
        const n = nextFrom(edit.kind, book.get(edit.kind.key), car.odo, now());
        // (a new interval comes out in round numbers)
        FIELDS.forEach((k) => { edit.f[k] = !isNum(n[k]) ? '' : isDate(k) ? U.digits(n[k]) : text(n[k]); });
        edit.sel = 'dueKm'; edit.fresh = true; edit.say = null;
        return kick();
    }
    const steps = (kind) => { const m = kind.km ? kind.km / MI : 0; return !m ? [5000, 10000, 30000, 60000] : m <= 5000 ? [3000, 5000, 7500, 10000] : m <= 30000 ? [10000, 20000, 30000, 40000] : [30000, 40000, 50000, 60000]; };

    function editor(cv, t) {
        if (edit.us !== U.us()) convert();
        const e = edit, B = G.bottom(cv), kw = 400, lx = 24, lw = X1 - 24 - kw - GAP, kx = lx + lw + GAP;
        G.heading(cv, t, e.kind.name, lx + 4, 84, 32);
        G.put(cv, isNum(car.odo) ? 'The car has ' + U.km(car.odo) + ' ' + U.dist() + ' now' : 'The car hasn\'t sent its mileage yet', lx + lw - 6, 82, 24, 480, t.dim, { align: 'right' });
        const bh = 60, y0 = 100, rh = Math.floor((B - bh - 12 - y0) / 4), atMs = read('at'), km = read('km');
        const base = isNum(km) ? km : car.odo, from = isNum(atMs) ? atMs : now();
        const ROWS = [['at', 'Done on', [['Today', () => put('at', U.digits(now()))]]], ['km', 'Done at', isNum(car.odo) ? [['Now', () => put('km', text(car.odo))]] : []],
            ['dueKm', 'Replace at', isNum(base) ? steps(e.kind).map((n) => ['+' + U.comma(n), () => put('dueKm', String(U.ofKm(base) + n))]) : []],
            ['dueAt', 'Replace by', [['6 mo', 6], ['1 yr', 12], ['2 yr', 24]].map(([l, n]) => [l, () => put('dueAt', U.digits(addMonths(from, n)))]).concat([['No date', () => put('dueAt', '')]])]];
        ROWS.forEach(([k, label, quick], i) => {
            const y = y0 + i * rh, h = rh - 8, on = e.sel === k, s = e.f[k], c = t.sel || t.accent;
            G.card(cv, lx, y, lw, h, on ? 0.13 : 0.06, on ? c : undefined);
            cv.text(label, lx + 22, y + h / 2 + 9, 27, on ? t.text : t.dim, { font: 'bold' });
            const shown = isDate(k) ? (s ? U.showDigits(s) : on ? U.showDigits('') : 'No date') : s ? U.comma(+s) + ' ' + U.dist() : on ? '0 ' + U.dist() : '--';
            const vw = cv.text(shown, lx + 200, y + h / 2 + 12, 36, s ? t.text : withAlpha(t.dim, 0.7), { font: 'num' });
            if (on && Date.now() % 1000 < 500) cv.fillRect(lx + 200, y + h / 2 + 20, vw, 3, c);
            const qw = 118, q0 = lx + lw - 14 - quick.length * (qw + 8) + 8;
            if (cv.own) cv.target(lx, y, q0 - lx - 14, h, () => { e.sel = k; e.fresh = true; return kick(); }, 'field-' + k, 10);
            quick.forEach(([l, run], j) => G.button(cv, t, q0 + j * (qw + 8), y + 8, qw, h - 16, l, run, { key: 'q-' + k + j }));
        });
        const by = B - bh, bw = (lw - 3 * 12) / 4;
        G.button(cv, t, lx, by, bw, bh, 'Save', save, { key: 'save', primary: true, color: GO });
        G.button(cv, t, lx + bw + 12, by, bw, bh, 'I did it today', today, { key: 'today', busy: !isNum(car.odo) });
        G.button(cv, t, lx + 2 * (bw + 12), by, bw, bh, 'Remove', () => { book.remove(e.kind.key); edit = null; return kick(); }, { key: 'remove-' + e.kind.key, confirm: true, busy: !book.get(e.kind.key) });
        G.button(cv, t, lx + 3 * (bw + 12), by, bw, bh, 'Cancel', () => { edit = null; return kick(); }, { key: 'cancel' });
        // the number pad, for the field that is lit
        const ky = 48, kh = (B - ky - 3 * 10) / 4, w3 = (kw - 2 * 10) / 3;
        ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'del', '0', 'next'].forEach((c, i) => G.button(cv, t, kx + (i % 3) * (w3 + 10), ky + Math.floor(i / 3) * (kh + 10), w3, kh, c === 'del' ? 'Delete' : c === 'next' ? 'Next' : c, () => key(c), { key: 'k-' + c }));
        if (e.say) G.status(cv, t, lx, 48, lw, 46, e.say, t.warn);
    }

    /* ---------- the lists ---------- */
    function myList(cv, t) {
        const B = G.bottom(cv), lw = 340, n = next(), X = all();
        G.card(cv, 24, 48, lw, B - 48, undefined, n ? colour(t, n.s) : undefined);
        cv.text('Next up', 48, 88, 25, t.dim);
        if (n) {
            const L = left(n); G.put(cv, L.big, 44, 176, 88, lw - 44, L.over ? t.crit : t.text, { font: /\d/.test(L.big) ? 'num' : 'bold' }); G.put(cv, L.over ? L.unit : L.unit + ' left', 48, 214, 27, lw - 48, t.dim);
            G.put(cv, n.kind.name, 48, 262, 31, lw - 48, t.text, { font: 'bold' });
        } else if (set().length) { cv.text('No due date', 48, 156, 38, t.text, { font: 'bold' }); (isNum(car.odo) ? ['Tap an item to put in', 'when it is due.'] : ['The car hasn\'t sent its', 'mileage yet.']).forEach((s, i) => cv.text(s, 48, 200 + i * 32, 24, t.dim)); } else { cv.text('Nothing set', 48, 156, 38, t.text, { font: 'bold' }); ['Pick one on the right and', 'put in when you did it and', 'when it is due again.'].forEach((s, i) => cv.text(s, 48, 200 + i * 32, 24, t.dim)); }
        cv.fillRect(48, B - 150, lw - 48, 1, white(0.15));
        cv.text('Mileage now', 48, B - 112, 24, t.dim); cv.text(isNum(car.odo) ? U.km(car.odo) + ' ' + U.dist() : '--', 48, B - 74, 34, t.text, { font: 'num' }); cv.text('Read from the car by itself', 48, B - 40, 22, t.dim);
        const x = 24 + lw + GAP, w = X1 - x - 14, rh = 88;
        mine.draw(cv, t, x, 48, w, B - 48, X.length, rh, (i, y, whole) => {
            const it = X[i], c = colour(t, it.s), h = rh - 12, d = it.item;
            G.card(cv, x, y, w, h, d ? 0.09 : 0.04); if (d) cv.roundRect(x, y + 12, 6, h - 24, 3, c);
            cv.text(it.kind.name, x + 28, y + (d ? 34 : 47), 28, d ? t.text : t.dim, { font: 'bold' });
            if (d) {
                const did = [d.at !== null ? 'Done ' + U.day(d.at).replace(/^T/, 't') : '', d.km !== null ? (d.at !== null ? 'at ' : 'Done at ') + U.km(d.km) + ' ' + U.dist() : ''].filter(Boolean).join(' ');
                const due = [d.dueKm !== null ? 'at ' + U.km(d.dueKm) + ' ' + U.dist() : '', d.dueAt !== null ? 'by ' + U.day(d.dueAt).replace(/^T/, 't') : ''].filter(Boolean).join(' or ');
                G.put(cv, [did, due ? 'replace ' + due : ''].filter(Boolean).join(',  ').replace(/^r/, 'R'), x + 28, y + 64, 23, w - 330, t.dim);
                if (it.s.leftKm !== null || it.s.leftDays !== null) {
                    const L = left(it), uw = cv.textWidth(L.over ? L.unit : L.unit + ' left', 24); cv.text(L.over ? L.unit : L.unit + ' left', x + w - 24, y + 36, 24, t.dim, { align: 'right' }); cv.text(L.big, x + w - 34 - uw, y + 36, 32, L.over ? c : t.text, { font: /\d/.test(L.big) ? 'num' : 'bold', align: 'right' });
                    if (it.s.frac !== null) { const bw = 230, bx = x + w - 24 - bw; G.slant(cv, bx, y + 52, bw, 10, white(0.13), 3); if (it.s.frac > 0.02) G.slant(cv, bx, y + 52, Math.max(8, bw * it.s.frac), 10, c, 3); }
                } else cv.text(d.dueKm !== null ? 'Waiting for the mileage' : 'No due date set', x + w - 24, y + 47, 24, t.dim, { align: 'right' });
            } else cv.text('Add', x + w - 24, y + 47, 25, t.text, { font: 'bold', align: 'right' });
            if (cv.own && whole) cv.target(x, y, w, h, () => openItem(it.kind), 'item-' + it.kind.key, 10);
        });
    }
    function bmwList(cv, t) {
        const B = G.bottom(cv), w = X1 - 24, L = car.cbs;
        if (!L || !L.length) return G.empty(cv, t, 24, 48, w, B - 48, L ? 'Nothing on the car\'s list' : 'The car hasn\'t sent its list yet', ['This is the list from the car\'s own service menu.', 'It shows here once the instrument cluster sends it.']);
        G.put(cv, 'The car\'s own service menu, only shown here. Garage\'s list doesn\'t change or reset it.', 28, 78, 24, w - 40, t.dim);
        bmw.draw(cv, t, 24, 94, w - 14, B - 94, L.length, 84, (i, y) => {
            const s = L[i], c = s.colour === 1 ? t.crit : s.colour === 2 || s.colour === 4 ? t.warn : s.colour === 3 ? GO : t.dim, word = s.colour === 1 ? 'Due' : s.colour === 2 || s.colour === 4 ? 'Due soon' : s.colour === 3 ? 'OK' : '';
            G.card(cv, 24, y, w - 14, 72); cv.roundRect(24, y + 12, 6, 48, 3, c); G.put(cv, s.name, 52, y + 46, 29, 700, t.text, { font: 'bold' });
            G.put(cv, [s.way, s.date].filter(Boolean).join('   '), 1330, y + 46, 26, 520, t.dim, { align: 'right' }); cv.text(word, w - 14, y + 46, 27, c, { font: 'bold', align: 'right' });
        });
        return null;
    }
    function history(cv, t) {
        const B = G.bottom(cv), w = X1 - 24 - 14, H = book.history;
        if (!H.length) return G.empty(cv, t, 24, 48, w + 14, B - 48, 'No services yet', ['Every service you put in is kept here with its date and mileage.']);
        past.draw(cv, t, 24, 48, w, B - 48, H.length, 78, (i, y, whole) => {
            const h = H[i], k = KINDS.find((q) => q.key === h.key); G.card(cv, 24, y, w, 66);
            cv.text(h.at !== null ? U.day(h.at) : 'No date', 48, y + 43, 27, t.text, { font: 'num' }); cv.text(k.name, 290, y + 43, 28, t.text, { font: 'bold' }); cv.text(h.km !== null ? U.km(h.km) + ' ' + U.dist() : '', 1180, y + 43, 28, t.text, { font: 'num', align: 'right' });
            if (whole) G.button(cv, t, 24 + w - 190, y + 9, 170, 48, 'Delete', () => { book.undo(h); return kick(); }, { key: 'del-' + h.key + h.at + h.km, confirm: true });
        });
        return null;
    }
    return {
        tabs: TABS, get page() { return page; }, badges: () => [], draw: (cv, t) => (page === 0 && edit ? editor(cv, t) : [myList, bmwList, history][page](cv, t)),
        tab(i) { edit = null; if (i >= 0 && i < 3) page = i; }, enter() { page = 0; edit = null; }, scroll: (dy) => !edit && [mine, bmw, past][page].scroll(dy), action() {}, shown() {}, next, list: set, left, book,
    };
};
