'use strict';
/**
 * font.js - this app's typeface, Saira (saira.js), for everything it draws: its pages, the header's tabs and Settings.
 * require() it before anything draws. It takes the place of the kit's families in this app only: text drawn with
 * { font: 'label' | 'bold' | 'num' | 'light' } comes out in it, now and for any page added later.
 *
 *   watch(log)    back to the kit's typeface if the renderer has no room left for this one (its glyph texture is shared
 *                 by every app until the head unit restarts): plain text rather than none
 */
const zlib = require('zlib');
const fonts = require('./kit/fonts');
const data = require('./saira');

const kitGet = fonts.get;
const FAMILY = { label: 'label', bold: 'bold', num: 'num', light: 'bold', gear: 'num' };
let on = true;
const sizes = {};
Object.keys(data).forEach((name) => {
    sizes[name] = data[name].map((s) => ({ size: s.size, ascent: s.ascent, descent: s.descent, atlasW: s.atlasW, atlasH: s.atlasH, glyphs: s.glyphs, _alpha: s.alpha, alpha: null,
        family: name, cacheKey: 'saira1' }));       // (the key: the renderer keeps these apart from the other apps' families)
});
/** Every character is one this size has. */
const covers = (f, text) => { for (const ch of String(text || '')) if (!f.glyphs[ch.codePointAt(0)]) return false; return true; };

/** The app's name: the header writes it in the upright family, here it is slanted like the tabs beside it. */
const TITLE = 'Performance';

fonts.get = (name, size, text) => {
    const list = on && sizes[name === 'label' && text === TITLE ? 'bold' : FAMILY[name]];
    if (!list) return kitGet(name, size, text);
    // the smallest that is large enough and has every character; else the largest that has them (the big numbers' sizes
    // hold digits only); else the kit's (Chinese, Korean ...)
    let best = null, most = null;
    for (const f of list) {
        if (!covers(f, text)) continue;
        most = f;
        if (!best && f.size >= size) best = f;
    }
    const f = best || most;
    if (!f) return kitGet(name, size, text);
    if (!f.alpha) f.alpha = zlib.inflateSync(Buffer.from(f._alpha, 'base64'));
    return f;
};

module.exports = {
    watch(log) {
        const warn = log.warn;
        log.warn = (...a) => {
            if (on && /renderd error/.test(String(a[0])) && /atlas/.test(String(a[0]))) { on = false; warn('font: no room for Saira on the renderer, the kit\'s typeface instead'); }
            return warn(...a);
        };
    },
    active: () => on,
};
