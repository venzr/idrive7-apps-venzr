'use strict';
/**
 * look.js - this app's own look, after the title bar's lit tab: cards that glow from below in the tool's colour, slanted M
 * shapes, one big number, a status in plain words, large buttons. The app's files use it in place of kit/gauges.js: what isn't drawn here (hold, smooth, isNum,
 * frame ...) is the kit's.
 *
 *   tone(t, tool)                       the tool's colour (menu.js draws its tile in it)
 *   bottom(cv)                          where a page's cards end
 *   backdrop(cv, t, c)                  under every page: the title bar's glow going on down, faint M stripes
 *   card / panel                        a card, lit from below when given a colour; panel also takes a title
 *   slant, slashes                      a slanted bar; the M stripes
 *   big, tile, status, button, segment, toggle, chart, list
 *   when(ms, us)                        "Today 2:05 AM" / "12/28/2026 2:05 AM", or 24 h with us false (usdate.js)
 */
const G = require('./kit/gauges');
const { withAlpha } = require('./kit/canvas');

const GO = '#2fd27a';
const X0 = 24, X1 = 1576, TOP = 48, GAP = 14, R = 10;
const white = (a) => withAlpha('#ffffff', a);
const TONES = { battery: 0, live: 1, fault: 2, warm: 2, service: 3 };

/** The theme's M colours: light blue, blue (lighter than the stripe's, which is too dark for a line on black), red, white. */
function tone(t, tool) {
    const s = t.stripes || [];
    return s.length === 3 ? [s[0], '#3f8ee0', s[2], t.text][TONES[tool] || 0] : t.accent;
}
const bottom = (cv) => G.pageBottom(cv) - 6;

/** size, or smaller so s fits w px */
function fit(cv, s, size, w, opt) {
    const tw = cv.textWidth(s, size, opt);
    return tw > w ? Math.max(12, Math.floor(size * w / tw)) : size;
}
/** text sized down to w px */
function put(cv, s, x, y, size, w, c, opt) { return cv.text(s, x, y, fit(cv, s, size, w, opt), c, opt); }

/** A bar with slanted ends (k: how far). */
function slant(cv, x, y, w, h, c, k) {
    const q = Math.min(k === undefined ? h * 0.3 : k, w / 2);
    cv.quad([[x + q, y], [x + w, y], [x + w - q, y + h], [x, y + h]], c);
}
const stripes = (t) => (t.stripes && t.stripes.length === 3 ? t.stripes : [t.accent, withAlpha(t.accent, 0.6), t.sel || t.accent]);
/** The M stripes, slanted, h high from x; returns their width. */
function slashes(cv, t, x, y, h, a) {
    const w = h * 0.62, step = w * 0.72;
    stripes(t).forEach((c, i) => slant(cv, x + i * step, y, w, h, a === undefined ? c : withAlpha(c, a), h * 0.32));
    return 2 * step + w;
}
/** Under a page: the title bar's red going on down and out, and large faint M stripes at the right. */
function backdrop(cv, t) {
    const p = cv.place, y0 = p && p.full ? (80 - p.oy) / p.scale : 38, red = t.sel || t.accent;
    cv.gradientRect(0, y0, 1600, 190, [[0, withAlpha(red, 0.2)], [1, withAlpha(red, 0)]]);
    stripes(t).forEach((c, i) => slant(cv, 1010 + i * 170, y0, 330, 700, withAlpha(c, i === 1 ? 0.16 : 0.09), 170));
    return cv;
}
/** A soft glow around a box. */
function glow(cv, x, y, w, h, r, c, a, spread) {
    for (let i = 4; i >= 1; i--) { const d = spread * i / 4; cv.roundRect(x - d, y - d, w + 2 * d, h + 2 * d, r + d, withAlpha(c, a * (1.15 - i / 4))); }
}
/** A card. a: how light (0.07); c: lit from below in that colour, with its line glowing at the bottom, as the title bar's tab. */
function card(cv, x, y, w, h, a, c) {
    const k = (a || 0.07) / 0.07;
    cv.roundRect(x, y, w, h, R, '#0b0e14d9');
    cv.card(x, y, w, h, R, [[0, white(Math.min(0.3, 0.13 * k))], [0.5, white(Math.min(0.25, 0.06 * k))], [1, white(Math.min(0.2, 0.045 * k))]]);
    if (c) {
        cv.card(x, y, w, h, R, [[0, withAlpha(c, 0)], [0.45, withAlpha(c, 0.02)], [1, withAlpha(c, 0.24)]]);
        const lw = Math.min(150, w * 0.3), lx = x + w / 2 - lw / 2;
        for (let i = 3; i >= 1; i--) cv.roundRect(lx - i * 4, y + h - 5 - i * 3, lw + i * 8, 4 + i * 3, 2 + i, withAlpha(c, 0.13));
        cv.roundRect(lx, y + h - 5, lw, 4, 2, c);
    }
    cv.fillRect(x + R, y, w - 2 * R, 1, white(0.22));
}
/** A card with a title; one that ends at the page's bottom goes on down where the screen has room. */
function panel(cv, t, x, y, w, h, title) {
    const hh = y + h >= 500 && y + h <= 512 && cv.extra ? h + cv.extra : h;
    card(cv, x, y, w, hh);
    if (title) heading(cv, t, String(title), x + 24, y + 40);
    return { x, y, w, h: hh };
}

/** A card's title with the M stripes before it. */
function heading(cv, t, title, x, y, size) {
    const z = size || 27, w = slashes(cv, t, x, y - z * 0.72, z * 0.74);
    return w + 12 + cv.text(title, x + w + 12, y, z, t.text, { font: 'bold' });
}

/** A big number with its unit after it; returns the x where it ends. */
function big(cv, t, x, y, value, unit, size, c) {
    const w = cv.text(value, x, y, size, c || t.text, { font: 'num' });
    const u = Math.max(22, Math.round(size * 0.28));
    return x + w + 10 + (unit ? cv.text(unit, x + w + 10, y, u, t.dim) : 0);
}

/** A result: label, value (null: dashes) and unit, a word at its right (sub), a small note top right (tag). */
function tile(cv, t, x, y, w, h, o) {
    card(cv, x, y, w, h, undefined, o.sub && o.subColor === GO ? GO : o.tone);
    const none = o.value === null || o.value === undefined, size = Math.min(h >= 128 ? 66 : 56, (w - 44) * 0.3), base = y + h - 24;
    const tw = o.tag ? cv.textWidth(o.tag, 20) + 12 : 0;
    put(cv, o.label, x + 22, y + 38, 25, w - 44 - tw, t.dim);
    if (o.tag) cv.text(o.tag, x + w - 22, y + 37, 20, t.dim, { align: 'right' });
    const end = big(cv, t, x + 22, base, none ? '--' : o.value, none ? '' : o.unit, size, none ? withAlpha(t.dim, 0.6) : o.color);
    if (o.sub) put(cv, o.sub, x + w - 22, base, 23, x + w - 22 - end - 14, o.subColor || t.dim, { align: 'right', font: 'bold' });
}

/** What to do or what is happening, across a card's bottom. pulse: it is your turn. */
function status(cv, t, x, y, w, h, text, c, pulse) {
    const q = h * 0.26, p = pulse ? 0.5 + 0.5 * Math.sin(Date.now() / 180) : 0;
    if (pulse) for (let i = 3; i >= 1; i--) slant(cv, x - i * 4, y - i * 4, w + i * 8, h + i * 8, withAlpha(c, 0.05 + 0.07 * p), q);
    slant(cv, x, y, w, h, withAlpha(c, pulse ? 0.34 + 0.2 * p : 0.2), q);
    slant(cv, x, y, q + 9, h, c, q);
    slant(cv, x + w - q - 9, y, q + 9, h, c, q);
    const s = Math.round(h * 0.44), o = { align: 'center', font: 'bold' };
    cv.text(text, x + w / 2, y + h / 2 + s * 0.35, fit(cv, text, s, w - 80, o), !pulse && c !== t.dim && light(c) ? c : t.text, o);
}

/* ---------- things to press ---------- */
const armed = new Map(), redraws = [];
/** fn() when a button asks to be pressed again, or stops asking (pages that draw only now and then) */
const onAsk = (fn) => { redraws.push(fn); };
const asked = () => redraws.forEach((fn) => fn());
const SIGNS = { '-': 'minus', '+': 'plus', '<': 'left', '>': 'right' };
const light = (c) => { const m = /^#(..)(..)(..)/.exec(c); return !m || (parseInt(m[1], 16) * 3 + parseInt(m[2], 16) * 6 + parseInt(m[3], 16)) / 10 > 140; };

/**
 * A button (only where the app runs the screen; elsewhere the HMI's bar has them). opts: key, primary (filled in
 * opts.color), color, busy (nothing to do now), confirm (asks "Sure?" and wants a second press within 5 s).
 */
function button(cv, t, x, y, w, h, label, run, opts) {
    if (!cv.own) return 0;
    let o = opts || {};
    const key = o.key || label;
    if (o.confirm && run) {
        const act = run, live = () => armed.has(key) && Date.now() - armed.get(key) < 5000;
        if (live()) { label = 'Sure?'; o = Object.assign({}, o, { color: t.crit, primary: true }); }
        run = () => {
            if (live()) { armed.delete(key); asked(); return act(); }
            armed.set(key, Date.now()); asked(); setTimeout(asked, 5050);
            return null;
        };
    }
    const c = o.color || t.text, r = 8, size = Math.min(30, h * 0.46), op = { align: 'center', font: 'bold' }, q = Math.min(16, h * 0.26);
    if (o.primary && !o.busy) {
        for (let i = 2; i >= 1; i--) slant(cv, x - i * 4, y - i * 4, w + i * 8, h + i * 8, withAlpha(c, 0.12), q);
        slant(cv, x, y, w, h, c, q);
    } else {
        slant(cv, x, y, w, h, white(o.busy ? 0.06 : 0.17), q);
        if (!o.busy) slant(cv, x, y + h - 4, w - q * (1 - 4 / h), 4, o.color || (t.sel || t.accent), q * 4 / h);
    }
    const fg = o.busy ? withAlpha(t.dim, 0.6) : o.primary ? (light(c) ? '#0b0e13' : '#ffffff') : t.text;
    if (SIGNS[label]) G.glyph(cv, SIGNS[label], x + w / 2, y + h / 2, h * 0.2, fg);
    else cv.text(label, x + w / 2, y + h / 2 + size * 0.36, fit(cv, label, size, w - 2 * q - 10, op), fg, op);
    if (!o.busy && run) cv.target(x, y, w, h, run, key, r);
    return w;
}

/** Choices side by side, the chosen one filled: items = [{ label, on, run, key }]. */
function segment(cv, t, x, y, w, h, items, c) {
    const p = 5, iw = (w - 2 * p) / items.length, o = { align: 'center', font: 'bold' }, size = Math.min(26, h * 0.42);
    const q = h * 0.24;
    slant(cv, x, y, w, h, white(0.1), q);
    items.forEach((it, i) => {
        const ix = x + p + i * iw, col = c || t.sel || t.text;
        if (it.on) { slant(cv, ix - 3, y + p - 3, iw + 6, h - 2 * p + 6, withAlpha(col, 0.25), q); slant(cv, ix, y + p, iw, h - 2 * p, col, q); }
        cv.text(it.label, ix + iw / 2, y + h / 2 + size * 0.36, fit(cv, it.label, size, iw - 2 * q, o), it.on ? (light(col) ? '#0b0e13' : '#ffffff') : t.dim, o);
        if (cv.own && it.run) cv.target(ix, y + p, iw, h - 2 * p, it.run, it.key || it.label, 9);
    });
}

/** A line with a switch: title, a note under it; the whole line is the target. */
function toggle(cv, t, x, y, w, h, title, note, on, run, key, off) {
    const c = off ? t.dim : t.text, sw = 76, sh = 40, sx = x + w - 20 - sw, sy = y + (h - sh) / 2;
    card(cv, x, y, w, h, undefined, on && !off ? GO : undefined);
    put(cv, title, x + 20, y + h / 2 - (note ? 4 : -9), 26, w - sw - 60, c, { font: 'bold' });
    if (note) put(cv, note, x + 20, y + h / 2 + 24, 20, w - sw - 60, t.dim);
    cv.roundRect(sx, sy, sw, sh, sh / 2, on ? withAlpha(GO, off ? 0.35 : 1) : white(0.18));
    cv.circle(on ? sx + sw - sh / 2 : sx + sh / 2, sy + sh / 2, sh / 2 - 5, '#ffffff');
    if (cv.own && run) cv.target(x, y, w, h, run, key, 12);
}

/* ---------- charts ---------- */
/** As kit/gauges.js chart (same options), with larger figures. */
function chart(cv, t, x, y, w, h, g) {
    const x0 = g.xMin || 0, x1 = g.xMax === undefined ? 1 : g.xMax, y0 = g.yMin || 0, y1 = g.yMax === undefined ? 1 : g.yMax;
    const px = x + (g.padLeft || 58), pw = w - (g.padLeft || 58) - (g.padRight || 14), py = y + (g.padTop || 12), ph = h - (g.padTop || 12) - 34;
    const X = (v) => px + (v - x0) / (x1 - x0) * pw, Y = (v) => py + ph - (v - y0) / (y1 - y0) * ph;
    const ys = g.yStep || G.niceStep(y1 - y0, 4), xs = g.xStep || G.niceStep(x1 - x0, 5), F = 20;
    const yf = g.yFmt || ((v) => v.toFixed(ys % 1 ? 1 : 0)), xf = g.xFmt || ((v) => v.toFixed(xs % 1 ? 1 : 0));
    for (let v = y0; v <= y1 + 1e-9; v += ys) {
        cv.fillRect(px, Math.round(Y(v)), pw, 1, white(Math.abs(v - y0) < 1e-9 ? 0.25 : 0.1));
        cv.text(yf(v), px - 10, Y(v) + 7, F, t.dim, { align: 'right' });
    }
    for (let v = x0; v <= x1 + 1e-9; v += xs) cv.text(xf(v) + (g.xUnit && v + xs > x1 + 1e-9 ? ' ' + g.xUnit : ''), X(v), py + ph + 27, F, t.dim, { align: v + xs > x1 + 1e-9 ? 'right' : 'center' });
    if (g.yUnit) cv.text(g.yUnit, px + 8, py + 16, 18, t.dim);
    (g.marks || []).forEach((m) => {
        cv.fillRect(px, Math.round(Y(m.y)), pw, 2, withAlpha(m.color || t.warn, 0.7));
        if (m.label) cv.text(m.label, px + pw - 6, Y(m.y) + (m.below ? 23 : -9), 21, m.color || t.warn, { align: 'right' });
    });
    let any = false;
    cv.clip(px, py - 4, pw, ph + 8);
    (g.series || []).forEach((s) => {
        const pts = (s.pts || []).filter((p) => G.isNum(p[0]) && G.isNum(p[1])).map((p) => [X(p[0]), Y(G.clamp(p[1], y0, y1))]);
        if (pts.length < 2) return;
        any = true;
        const c = s.color || t.accent;
        if (s.fill) cv.fillUnder(pts, Y(y0), withAlpha(c, s.fill));
        cv.polyline(pts, s.width || 3, c);
    });
    cv.noclip();
    if (!any && g.empty) put(cv, g.empty, px + pw / 2, py + ph / 2 + 8, 26, pw - 20, t.dim, { align: 'center' });
    return { X, Y, px, py, pw, ph };
}

/* ---------- a list that scrolls (a finger on it, or the controller) ---------- */
function list() {
    let off = 0, box = { h: 0, total: 0 };
    const max = () => Math.max(0, box.total - box.h);
    return {
        reset() { off = 0; },
        scroll(dy) { const was = off; off = Math.max(0, Math.min(max(), off + dy)); return off !== was; },
        /** row(i, y, whole): draw row i at y; whole: none of it is cut off (no target on a cut one). Returns the rows that fit. */
        draw(cv, t, x, y, w, h, n, rh, row) {
            box = { h, total: n * rh };
            off = cv.own ? Math.min(off, max()) : 0;
            // (drawn in software: nothing is cut there, so only whole rows)
            if (cv.own) cv.clip(x, y, w, h);
            for (let i = Math.floor(off / rh); i < n; i++) {
                const ry = y + i * rh - off;
                if (ry >= y + h || (!cv.own && ry + rh > y + h + 1)) break;
                row(i, ry, ry >= y - 2 && ry + rh <= y + h + 2);
            }
            if (cv.own) cv.noclip();
            if (cv.own && max()) {
                const bh = Math.max(44, h * h / box.total), bar = { x: x + w + 5, y: y + (h - bh) * off / max(), w: 6, h: bh };
                cv.roundRect(bar.x, bar.y, bar.w, bar.h, 3, white(0.35));
                cv.scroll = { y, bar };
            }
            return Math.floor(h / rh);
        },
    };
}

/** An empty page: what to do to fill it. */
function empty(cv, t, x, y, w, h, title, lines) {
    card(cv, x, y, w, h);
    const y0 = y + h / 2 - lines.length * 18;
    slashes(cv, t, x + w / 2 - 34, y0 - 96, 40);
    cv.text(title, x + w / 2, y0, 42, t.text, { align: 'center', font: 'bold' });
    lines.forEach((l, i) => put(cv, l, x + w / 2, y0 + 48 + i * 36, 26, w - 60, t.dim, { align: 'center' }));
}

const { when, day, stamp } = require('./usdate');

/** A card of short texts: rows [[title, [lines]]] */
function lines(cv, t, x, y, w, h, title, rows) {
    card(cv, x, y, w, h); heading(cv, t, title, x + 24, y + 44, 30);
    let ly = y + 90; rows.forEach(([head, l]) => { cv.text(head, x + 24, ly, 27, t.text, { font: 'bold' }); l.forEach((s) => { ly += 32; put(cv, s, x + 24, ly, 24, w - 48, t.dim); }); ly += 46; });
}
module.exports = Object.assign({}, G, { GO, X0, X1, TOP, GAP, tone, bottom, fit, put, backdrop, slant, slashes, glow, heading, card, panel, big, tile, status, onAsk, button, segment, toggle, chart, list, empty, lines, when, day, stamp });
