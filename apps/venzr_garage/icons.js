'use strict';
/** icons.js - the tools' signs, drawn for the badges on Home: badge(cv, id, x, y, r, c). */
const { withAlpha } = require('./kit/canvas');
const ICONS = {
    fault(cv, x, y, c) { cv.polyline([[x, y - 32], [x + 36, y + 30], [x - 36, y + 30], [x, y - 32]], 6, c); cv.line(x, y - 8, x, y + 10, 7, c); cv.circle(x, y + 20, 4.5, c); },
    battery(cv, x, y, c) {
        cv.strokeRoundRect(x - 36, y - 20, 72, 46, 6, 6, c); cv.line(x - 22, y - 28, x - 10, y - 28, 7, c); cv.line(x + 10, y - 28, x + 22, y - 28, 7, c);
        cv.line(x - 24, y + 3, x - 10, y + 3, 5, c); cv.line(x + 10, y + 3, x + 24, y + 3, 5, c); cv.line(x + 17, y - 4, x + 17, y + 10, 5, c);
    },
    service(cv, x, y, c) { cv.arc(x + 14, y - 14, 13, 20, 100, 350, c); cv.line(x + 2, y - 2, x - 26, y + 26, 11, c); },
    warm(cv, x, y, c) {
        cv.line(x - 8, y - 32, x - 8, y + 8, 7, c); cv.arc(x - 8, y + 20, 8, 14, 0, 360, c); cv.circle(x - 8, y + 20, 6, c);
        [-24, -10, 4].forEach((d) => cv.line(x + 8, y + d, x + 26, y + d, 5, withAlpha(c, 0.7)));
    },
    live(cv, x, y, c) { cv.arc(x, y + 8, 28, 34, 240, 480, c); cv.line(x, y + 8, x + 16, y - 10, 6, c); cv.circle(x, y + 8, 6, c); },
};
/** the same shapes, k times the size around x, y */
function small(cv, x, y, k) {
    const X = (v) => x + (v - x) * k, Y = (v) => y + (v - y) * k;
    return {
        arc: (a, b, r0, r1, p, q, c) => cv.arc(X(a), Y(b), r0 * k, r1 * k, p, q, c), circle: (a, b, r, c) => cv.circle(X(a), Y(b), r * k, c), line: (a, b, c, d, w, e) => cv.line(X(a), Y(b), X(c), Y(d), w * k, e),
        polyline: (p, w, c) => cv.polyline(p.map((q) => [X(q[0]), Y(q[1])]), w * k, c), strokeRoundRect: (a, b, w, h, r, l, c) => cv.strokeRoundRect(X(a), Y(b), w * k, h * k, r * k, l * k, c),
    };
}
function badge(cv, id, x, y, r, c) { for (let k = 2; k >= 0; k--) cv.circle(x, y, r - k * r * 0.13, withAlpha(c, 0.055)); ICONS[id](small(cv, x, y, r / 62), x, y, c); }
module.exports = { badge };
