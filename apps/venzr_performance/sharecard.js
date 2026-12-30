'use strict';
/**
 * sharecard.js - a run, a pull or two of them as a QR code: it opens PAGE on the phone, which draws a results card to save or
 * share as a picture (docs/run, its card.js reads this). Everything is in the code itself, after the address's #, which a
 * browser never sends anywhere. No places and no car details are in it.
 *
 *   make(card)                    { size, runs, bytes } to draw, or null.  card: plain data, see docs/run/card.js
 *   draw(cv, t, qr, { title, lines, done })      the page with the code
 *   conditions(c, us)             a run's conditions as the card has them: [intake air, ethanol, outside, tune, ethanol by hand]
 *   wall(ms)                      the car's own clock time as seconds
 */
const G = require('./look');
const { encode, digitsFit } = require('./qrdigits');
const { digitsOf, crc24 } = require('./logqr');
const Qr = require('./qrdraw');

const PAGE = 'https://venzr.github.io/idrive7-apps-venzr/run/#';
const VERSIONS = [6, 8, 10, 12, 14, 16, 18, 20, 21, 22, 24], FORMAT = 2;
const isNum = G.isNum;

function make(card) {
    const text = JSON.stringify(card), bytes = [];
    for (let i = 0; i < text.length; i++) bytes.push(text.charCodeAt(i) & 127);
    const id = crc24(bytes), digits = digitsOf([FORMAT, id >>> 16, (id >>> 8) & 255, id & 255].concat(bytes));
    const v = VERSIONS.find((x) => digitsFit(PAGE, x) >= digits.length);
    if (!v) return null;
    const q = encode(PAGE, digits, v);
    return { size: q.size, runs: Qr.lines(q), bytes: bytes.length, version: v, address: PAGE + digits };
}
const wall = (ms) => { const p = new Date(ms); return Date.UTC(p.getFullYear(), p.getMonth(), p.getDate(), p.getHours(), p.getMinutes(), p.getSeconds()) / 1000; };
function conditions(c, us) {
    const deg = (x) => (isNum(x) ? Math.round(us ? x * 1.8 + 32 : x) : null);
    return [deg(c.iat), isNum(c.e) ? c.e : null, deg(c.out), c.tune || null, c.hand ? 1 : 0];
}

function draw(cv, t, qr, o) {
    const B = G.bottom(cv), h = B - G.TOP - 36;
    G.card(cv, G.X0, G.TOP, G.X1 - G.X0, B - G.TOP);
    const x = G.X0 + 18, tx = x + Qr.draw(cv, qr, x, G.TOP + 18, h) + 44, tw = G.X1 - 24 - tx, y = G.TOP + 18;
    G.heading(cv, t, 'Scan with your phone', tx, y + 40, 38);
    ['Point your phone\'s camera at the code and open the link.', 'It shows your results as a card. Save it, or post it.'].forEach((s, i) => G.put(cv, s, tx, y + 94 + i * 38, 26, tw, t.text));
    G.put(cv, o.title, tx, y + 206, 30, tw, t.text, { font: 'bold' });
    (o.lines || []).slice(0, 3).forEach((s, i) => G.put(cv, s, tx, y + 244 + i * 34, 24, tw, t.dim));
    G.button(cv, t, tx, y + h - 66, 260, 66, 'Done', o.done, { key: 'share-done', primary: true, color: t.sel || t.accent });
}
module.exports = { make, draw, wall, conditions, PAGE, EVERY_MS: Qr.EVERY_MS };
