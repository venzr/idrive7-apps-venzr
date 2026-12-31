'use strict';
/**
 * livescreens.js - Live's gauge screens and favorites, kept in live.json: which values, how they are shown.
 *
 *   const s = new Screens({ dir, log })
 *   s.list        [{ id, name, style: 'bars' | 'graphs', dials, rev, own, spots: [value id or null] }]
 *                 bars: eight with a bar each, rev: with the engine speed along the top; graphs: a large one and six, each with its last minutes
 *   s.at, s.now   the one shown;  s.go(n)
 *   s.put(spot, id)   a value (null: none) into a spot of the one shown;  s.make(), s.drop(), s.reset(), s.rename(name), s.flip(what)
 *   s.star(id), s.stars   the favorites
 * Pull, Temps and Fuel come with more values than they have places: one the car doesn't give is left out and the next takes its
 * place (spots(gone)), until a gauge of the screen is changed.
 */
const fs = require('fs'), path = require('path');
const store = require('./store');
const { VALUES } = require('./livelist');

const MOST = 6, LETTERS = 12, PLACES = { bars: 8, graphs: 7 };
const READY = {
    pull: { name: 'Pull', style: 'bars', rev: true, spots: ['iat', 'boost', 'timing', 'rail', 'lambda', 'low', 'retard', 'load', 'throttle', 'chargeAir', 'volt'] },
    temps: { name: 'Temps', style: 'bars', rev: false, spots: ['oil', 'coolant', 'iat', 'chargeAir', 'gearbox', 'outside', 'radiator', 'exhaust', 'ecu'] },
    fuel: { name: 'Fuel', style: 'bars', rev: false, spots: ['rail', 'low', 'lambda', 'trimShort', 'trimLong', 'load', 'throttle', 'volt'] },
    daily: { name: 'Daily', style: 'graphs', rev: false, spots: ['oil', 'boost', 'gearbox', 'iat', 'rail', 'oilPress', 'volt'] },
};
const STARS = ['oil', 'coolant', 'gearbox', 'iat', 'boost', 'oilPress'];
const known = (id) => typeof id === 'string' && Object.prototype.hasOwnProperty.call(VALUES, id);
const clean = (s) => String(s).replace(/[^A-Za-z0-9 ]/g, '').replace(/\s+/g, ' ').slice(0, LETTERS);
const fresh = (id) => Object.assign({ id, dials: false, changed: false, own: false }, READY[id], { spots: READY[id].spots.slice() });

class Screens {
    constructor(o) {
        this.file = path.join(o.dir, 'live.json'); this.log = o.log; this.fs = o.fs || fs;
        this.at = 0; this.stars = STARS.slice(); this.list = Object.keys(READY).map(fresh);
        let d = null;
        try { d = JSON.parse(this.fs.readFileSync(this.file, 'utf8')); } catch (e) { if (e.code !== 'ENOENT' && this.log) this.log.warn('live.json: ' + e); }
        if (d && typeof d === 'object') this._take(d);
    }
    _take(d) {
        if (Array.isArray(d.stars)) this.stars = d.stars.filter((x, i, a) => known(x) && a.indexOf(x) === i);
        if (!Array.isArray(d.screens)) return;
        const ids = {}, own = [];
        d.screens.forEach((s) => {
            if (!s || typeof s !== 'object' || typeof s.id !== 'string' || ids[s.id]) return;
            const ready = Object.prototype.hasOwnProperty.call(READY, s.id);
            if (!ready && (!/^own\d+$/.test(s.id) || own.length >= MOST - Object.keys(READY).length)) return;
            ids[s.id] = true;
            const x = ready ? this.list.find((q) => q.id === s.id) : { id: s.id, name: 'My screen', style: 'graphs', rev: false, dials: false, changed: true, own: true, spots: [] };
            if (typeof s.name === 'string' && clean(s.name).trim()) x.name = clean(s.name).trim();
            x.dials = s.dials === true;
            if (x.style === 'bars' && typeof s.rev === 'boolean') x.rev = s.rev;
            if (!ready || (s.changed === true && Array.isArray(s.spots))) {
                const l = Array.isArray(s.spots) ? s.spots : [];
                x.changed = true; x.spots = Array.from({ length: PLACES[x.style] }, (_, i) => (known(l[i]) && l.indexOf(l[i]) === i ? l[i] : null));
            }
            if (!ready) own.push(x);
        });
        this.list = this.list.concat(own);
        const n = this.list.findIndex((s) => s.id === d.at);
        if (n >= 0) this.at = n;
    }
    save() {
        const d = { v: 1, at: this.now.id, stars: this.stars, screens: this.list.map((s) => Object.assign({ id: s.id, name: s.name, dials: s.dials, rev: s.rev }, s.changed ? { changed: true, spots: s.spots } : {})) };
        try { store.write(this.file, JSON.stringify(d), this.fs); } catch (e) { if (this.log) this.log.warn('live.json: ' + e); }
    }
    get now() { return this.list[this.at]; }
    get room() { return this.list.length < MOST; }
    go(n) { if (n < 0 || n >= this.list.length || n === this.at) return; this.at = n; this.save(); }
    /** the values in the places of the one shown; gone(id): the car doesn't give it */
    spots(gone) {
        const s = this.now, n = PLACES[s.style];
        const l = s.changed ? s.spots : s.spots.filter((id) => !gone(id)).slice(0, n);
        return Array.from({ length: n }, (_, i) => (l[i] === undefined ? null : l[i]));
    }
    put(spot, id, gone) {
        const s = this.now;
        if (spot < 0 || spot >= PLACES[s.style] || (id !== null && !known(id))) return;
        const l = this.spots(gone || (() => false)), was = id === null ? -1 : l.indexOf(id);
        // (already on this screen: the two change places)
        if (was >= 0) l[was] = l[spot];
        l[spot] = id; s.spots = l; s.changed = true; this.save();
    }
    make() {
        if (!this.room) return false;
        let n = 1; while (this.list.some((s) => s.id === 'own' + n)) n++;
        let k = 1; while (this.list.some((s) => s.name === 'Screen ' + k)) k++;
        this.list.push({ id: 'own' + n, name: 'Screen ' + k, style: 'graphs', rev: false, dials: false, changed: true, own: true, spots: Array(PLACES.graphs).fill(null) });
        this.at = this.list.length - 1; this.save();
        return true;
    }
    drop() { if (!this.now.own) return; this.list.splice(this.at, 1); this.at = Math.max(0, this.at - 1); this.save(); }
    reset() { const s = this.now; if (s.own) return; this.list[this.at] = fresh(s.id); this.save(); }
    rename(name) { const n = clean(name).trim(); if (!n) return; this.now.name = n; this.save(); }
    flip(what) { this.now[what] = !this.now[what]; this.save(); }
    star(id) { const i = this.stars.indexOf(id); if (i >= 0) this.stars.splice(i, 1); else if (known(id)) this.stars.push(id); this.save(); }
}
module.exports = { Screens, READY, MOST, LETTERS, PLACES, clean };
