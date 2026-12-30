'use strict';
/**
 * compare.js - two saved runs or pulls side by side, for the Compare pages of draggy.js and dyno.js: which two, the cards that
 * choose them, and the card with what they were made in.
 *
 *   const cmp = createCompare({ runs, match, us, render })
 *       runs()          the saved ones, newest first;   match(a, b)   they have something to compare;   first()   the one
 *                       to compare with at first, if there is one
 *   cmp.pair()          { a, b }: before and after, either null
 *   cmp.set('a' | 'b', run)
 *   cmp.heads(cv, t, colour)                       the two cards at the top; returns the y under them
 *   cmp.made(cv, t, x, y, w, h, { more, notes, share })   the conditions of both, more rows, notes in words, the Share button
 */
const G = require('./look');
const Conditions = require('./conditions');

const id = (r) => r.at + (r.kind || '');
module.exports = function createCompare(o) {
    const want = { a: null, b: null };
    function pair() {
        const all = o.runs(), at = (k) => all.find((r) => id(r) === want[k]) || null;
        const fits = (b) => all.filter((r) => r !== b && o.match(r, b));
        // (nothing chosen: the latest one that has another to go with it, against the one before)
        const b = at('b') || all.find((r) => fits(r).length) || all[0] || null;
        if (!b) return { a: null, b: null };
        const others = fits(b), a = at('a');
        // (before: the last one on another tune, where that is known; else the last one)
        const older = others.filter((r) => r.at < b.at), tune = (r) => (r.cond && r.cond.tune) || null;
        const first = o.first && o.first();
        return { b, a: a && others.indexOf(a) >= 0 ? a : (first && others.find((r) => r.at === first.at)) || (tune(b) && older.find((r) => tune(r) && tune(r) !== tune(b))) || older[0] || others[0] || null };
    }
    /** the next one on a side: dir 1 older, -1 newer */
    function beside(side, dir) {
        const p = pair(), all = o.runs(), cur = p[side];
        if (!cur) return null;
        for (let i = all.indexOf(cur) + dir; i >= 0 && i < all.length; i += dir) {
            const r = all[i];
            if (side === 'a' ? r !== p.b && o.match(r, p.b) : r !== p.a && all.some((q) => q !== r && o.match(q, r))) return r;
        }
        return null;
    }
    function set(side, r) { const p = pair(); want.a = p.a && id(p.a); want.b = p.b && id(p.b); want[side] = id(r); }

    function heads(cv, t, colour) {
        const p = pair(), w = (G.X1 - G.X0 - G.GAP) / 2, h = 92, y = G.TOP;
        [['a', 'Before', t.dim], ['b', 'After', colour]].forEach(([side, name, c], i) => {
            const x = G.X0 + i * (w + G.GAP), r = p[side], older = beside(side, 1), newer = beside(side, -1);
            const go = (q) => () => { set(side, q); return o.render(); };
            G.card(cv, x, y, w, h, undefined, i ? colour : undefined);
            G.button(cv, t, x + 14, y + 17, 70, 58, '<', older && go(older), { key: 'cmp-older-' + side, busy: !older });
            G.button(cv, t, x + w - 84, y + 17, 70, 58, '>', newer && go(newer), { key: 'cmp-newer-' + side, busy: !newer });
            const tx = x + 106, tw = w - 212;
            const nw = cv.text(name, tx, y + 40, 27, c, { font: 'bold' });
            G.put(cv, r ? G.when(r.at, o.us()) : 'Nothing to compare yet', tx + nw + 16, y + 40, 25, tw - nw - 16, t.text);
            if (r) G.put(cv, Conditions.line(Conditions.get(r), o.us()) || 'Conditions not saved with this one', tx, y + 72, 21, tw, t.dim);
        });
        return y + h + G.GAP;
    }

    function made(cv, t, x, y, w, h, q) {
        const { a, b } = pair(), us = o.us(), ca = Conditions.get(a), cb = Conditions.get(b), tw = w - 44;
        G.card(cv, x, y, w, h);
        const c1 = x + w * 0.62, c2 = x + w - 22;
        cv.text('Conditions', x + 22, y + 36, 23, t.dim);
        cv.text('Before', c1, y + 36, 21, t.dim, { align: 'right' }); cv.text('After', c2, y + 36, 21, t.dim, { align: 'right' });
        const rows = Conditions.NAMES.map(([k, l]) => [l, Conditions.TEXT[k](ca, us), Conditions.TEXT[k](cb, us)]).concat(q.more || []).filter((r) => r[1] || r[2]);
        const foot = q.share ? 74 : 16, notes = q.notes || [], step = Math.min(35, (h - 48 - foot - notes.length * 27 - 8) / Math.max(1, rows.length));
        rows.forEach((r, i) => {
            const ry = y + 38 + (i + 1) * step;
            cv.text(r[0], x + 22, ry, 22, t.dim);
            G.put(cv, r[1] || '--', c1, ry, 22, w * 0.3, r[1] ? t.text : t.dim, { align: 'right' });
            G.put(cv, r[2] || '--', c2, ry, 22, w * 0.33, r[2] ? t.text : t.dim, { align: 'right', font: 'bold' });
        });
        notes.forEach((n, i) => G.put(cv, n[0], x + 22, y + h - foot - (notes.length - 1 - i) * 27 - 6, 21, tw, n[1] || t.warn));
        if (q.share) G.button(cv, t, x + 22, y + h - 66, tw, 52, 'Share this comparison', q.share, { key: 'cmp-share' });
    }
    /** A gain in its card: the difference large, from what to what under it. good: true better, false worse, null the same */
    function gain(cv, t, x, y, w, h, q) {
        const c = q.good === null ? t.dim : q.good ? G.GO : t.warn, size = Math.min(150, h * 0.46, w * 0.26);
        G.card(cv, x, y, w, h, undefined, q.good ? G.GO : undefined);
        G.put(cv, q.label, x + 22, y + 38, 25, w - 44, t.dim);
        G.big(cv, t, x + 20, y + 38 + (h - 38 - 40) / 2 + size * 0.36, q.value, q.unit, size, c);
        G.put(cv, q.from, x + 22, y + h - 20, 24, w - 44, t.text);
        if (q.word) cv.text(q.word, x + w - 22, y + 38, 23, c, { align: 'right', font: 'bold' });
    }
    return { pair, set, heads, made, gain };
};
