'use strict';
/** units.js - what is kept in km, \u00b0C and ms, in the units and the date order the Units setting wants. */
const G = require('./look');
const { MI } = require('./items');
const isNum = (x) => typeof x === 'number' && isFinite(x);
const comma = (n) => String(Math.abs(n)).replace(/\B(?=(\d{3})+$)/g, ',').replace(/^/, n < 0 ? '-' : '');
const real = (ms) => isNum(ms) && ms > 0 && ms < 4e12;
const p2 = (n) => String(n).padStart(2, '0');
module.exports = function units(settings) {
    const us = () => settings.get('speedUnit') === 'mph', toKm = (v) => (us() ? v * MI : v), ofKm = (km) => Math.round(us() ? km / MI : km);
    return {
        us, toKm, ofKm, comma,
        dist: () => (us() ? 'mi' : 'km'),
        km: (km) => (isNum(km) ? comma(ofKm(km)) : '--'),
        temp: (c) => (isNum(c) ? String(Math.round(us() ? c * 1.8 + 32 : c)) : '--'),
        tempUnit: () => (us() ? '\u00b0F' : '\u00b0C'),
        day: (ms) => (real(ms) ? G.day(ms, us()) : '--'), when: (ms) => (real(ms) ? G.when(ms, us()) : '--'),
        /** a date as the digits typed for it, and back: MMDDYYYY (US) or DDMMYYYY; null when there is no such day */
        digits: (ms) => { const d = new Date(ms); return (us() ? p2(d.getMonth() + 1) + p2(d.getDate()) : p2(d.getDate()) + p2(d.getMonth() + 1)) + d.getFullYear(); },
        ofDigits: (s) => {
            if (!/^\d{8}$/.test(s)) return null;
            const a = +s.slice(0, 2), b = +s.slice(2, 4), y = +s.slice(4), m = us() ? a : b, dd = us() ? b : a, d = new Date(y, m - 1, dd, 12);
            return y >= 1990 && y <= 2099 && d.getMonth() === m - 1 && d.getDate() === dd ? d.getTime() : null;
        },
        /** the digits so far, with what is missing shown */
        showDigits: (s) => { const f = us() ? 'MMDDYYYY' : 'DDMMYYYY', x = s + f.slice(s.length), q = us() ? '/' : '.'; return x.slice(0, 2) + q + x.slice(2, 4) + q + x.slice(4); },
        order: () => (us() ? 'month, day, year' : 'day, month, year'),
    };
};
