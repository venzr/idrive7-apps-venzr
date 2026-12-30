'use strict';
/**
 * titles.js - what stands at the top left: the app's logo, as tall as the letters beside it, and the app's name on its home
 * page or the section's name in a section, so that one always sees where one is. require() it before anything is drawn.
 *   of(id)    the title of a section or, for any other id, the app's name (for display.screen.title)
 */
const G = require('./kit/gauges');
const APP = 'Garage', SECTIONS = { faults: 'Fault Scanner', battery: 'Battery', service: 'Service', warm: 'Warm-Up' };
const names = new Set([APP].concat(Object.keys(SECTIONS).map((k) => SECTIONS[k])));
const SIZE = 44, LOGO = 38, PAD = 20, GAP = 12, TAB = { font: 'bold', spacing: 0.3 };

/** The app's logo (icon.png, kit/icons), s wide, its left edge at x and its dial's middle at y. */
function logo(cv, x, y, s) {
    const k = s / 119, white = '#ffffff', dark = '#14181f', P = ([a, b]) => [x + (a - 10.5) * k, y + (b - 63) * k];
    const [cx, cy] = P([70, 70.8]), arc = (a, b, c, round) => {
        cv.arc(cx, cy, 44.5 * k, 59.5 * k, a, b, c);
        if (round) [a, b].forEach((d) => { const r = d * Math.PI / 180; cv.circle(cx + Math.sin(r) * 52 * k, cy - Math.cos(r) * 52 * k, 7.5 * k, c); });
    };
    arc(230.3, 489.7, '#2a313c'); arc(230.3, 319.8, '#81c4ff', true); arc(337.5, 382.5, '#1f6fc0'); arc(400.2, 489.7, '#e7222e', true);
    // the garage with its door closed
    cv.fill([[70, 53.4], [93.8, 69.8], [93.8, 102.6], [46.2, 102.6], [46.2, 69.8]].map(P), white);
    [74.7, 83.3, 91.900].forEach((y) => { const [a, b] = P([53.6, y]); cv.fillRect(a, b, 32.8 * k, 4.900 * k, dark); });
}

// the kit's header with the logo and the name before the tabs; they take the room that is left
const header = G.header;
G.header = function (cv, t, x, y, w, h, title, tabs, sel, badges, flat, compact) {
    if (!compact || !names.has(title)) return header.apply(this, arguments);
    const own = PAD + LOGO + GAP + cv.textWidth(title, SIZE, { font: 'bold' }) + 12;
    // (never at the cost of a tab: Settings is the last one)
    const need = (tabs || []).reduce((a, n) => a + cv.textWidth(String(n), 21, TAB) + 20, 0) + (badges || []).reduce((a, b) => a + Math.max(105, cv.textWidth(b.text, 17, TAB) + 30) + 12, 12);
    if (own + need + 40 > w) return header.call(this, cv, t, x, y, w, h, title, tabs, sel, badges, flat, compact);
    const end = header.call(this, cv, t, x + own, y, w - own, h, null, tabs, sel, badges, flat, compact);
    cv.fillRect(x, y, own, h, t.bg); cv.fillRect(x, y + h - 2, own, 2, G.withAlpha('#ffffff', 0.22));
    logo(cv, x + PAD, y + h / 2, LOGO);
    cv.text(title, x + PAD + LOGO + GAP, y + h / 2 + SIZE * 0.36, SIZE, t.text, { font: 'bold' });
    return end;
};
module.exports = { of: (id) => SECTIONS[id] || APP, logo };
