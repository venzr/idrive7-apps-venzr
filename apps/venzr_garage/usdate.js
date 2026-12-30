'use strict';
/**
 * usdate.js - dates and times as the Units setting wants them: "12/28/2026 10:19 PM" (US) or "28.12.2026 22:19".
 *   when(ms, us)    a moment: "Today 10:19 PM" / "12/28/2026 10:19 PM"
 *   day(ms, us)     a day: "Today" / "12/28/2026"
 *   stamp(ms, us)   a moment written out in full, for text that leaves the car
 *   watch(isUs)     the kit's own pages (Settings history) in this app as well: they write "28.12. 22:19"
 */
const p = (x) => String(x).padStart(2, '0');
const date = (d, us) => (us ? p(d.getMonth() + 1) + '/' + p(d.getDate()) + '/' + d.getFullYear() : p(d.getDate()) + '.' + p(d.getMonth() + 1) + '.' + d.getFullYear());
const time = (d, us) => { const h = d.getHours(); return us ? (h % 12 || 12) + ':' + p(d.getMinutes()) + (h < 12 ? ' AM' : ' PM') : p(h) + ':' + p(d.getMinutes()); };
const today = (d) => d.toDateString() === new Date().toDateString();
const when = (ms, us) => { const d = new Date(ms); return (today(d) ? 'Today' : date(d, us)) + ' ' + time(d, us); };
const day = (ms, us) => { const d = new Date(ms); return today(d) ? 'Today' : date(d, us); };
const stamp = (ms, us) => { const d = new Date(ms); return date(d, us) + ' ' + time(d, us); };

const KIT = /^(\d{1,2})\.(\d\d)\. (\d\d):(\d\d)(?=$| {3})/;
/** The kit's "28.12. 22:19" at the start of a line; it leaves out the year, so the latest one that isn't ahead of now. */
const fromKit = (s) => String(s).replace(KIT, (m, dd, mo, h, mi) => {
    const d = new Date(new Date().getFullYear(), mo - 1, +dd, +h, +mi);
    if (d.getTime() > Date.now() + 86400000) d.setFullYear(d.getFullYear() - 1);
    return when(d.getTime(), true);
});
function watch(isUs) {
    [require('./kit/record').Recorder, require('./kit/canvas').Canvas].filter(Boolean).forEach((C) => {
        ['text', 'textWidth'].forEach((k) => {
            const was = C.prototype[k];
            if (typeof was === 'function') C.prototype[k] = function (s, ...a) { return was.call(this, typeof s === 'string' && KIT.test(s) && isUs() ? fromKit(s) : s, ...a); };
        });
    });
}
module.exports = { when, day, stamp, watch };
