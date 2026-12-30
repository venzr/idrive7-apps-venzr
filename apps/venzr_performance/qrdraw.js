'use strict';
/**
 * qrdraw.js - a QR code on a page, as sharp as the screen allows (a module is a whole number of screen pixels).
 *   lines(q)                    the dark stretches of the code, row by row: [x, y, length]
 *   draw(cv, qr, x, y, h)       qr: { size, runs: lines(q) }; returns the width it takes
 *   EVERY_MS                    a page with a code on it needn't be drawn more often
 */
const EVERY_MS = 500;
function lines(q) {
    const runs = [];
    for (let y = 0; y < q.size; y++) for (let x = 0; x < q.size; x++) if (q.get(x, y)) { let e = x; while (e < q.size && q.get(e, y)) e++; runs.push([x, y, e - x]); x = e; }
    return runs;
}
function draw(cv, qr, x, y, h) {
    const sc = cv.textScale || 1, n = qr.size + 8, dev = Math.max(1, Math.floor(h * sc / n)), side = dev * n / sc, box = Math.max(side, h);
    const ox = Math.round((x + (box - side) / 2) * sc), oy = Math.round((y + (h - side) / 2) * sc), at = (o, k) => (o + k * dev) / sc;
    cv.fillRect(at(ox, 0), at(oy, 0), side, side, '#ffffff');
    qr.runs.forEach(([a, b, l]) => cv.fillRect(at(ox, a + 4), at(oy, b + 4), l * dev / sc, dev / sc, '#000000'));
    return box;
}
module.exports = { lines, draw, EVERY_MS };
