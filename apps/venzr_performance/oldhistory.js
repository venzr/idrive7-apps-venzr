'use strict';
/**
 * oldhistory.js - what Drag Timer, Virtual Dyno, Brake Test, G-Force and Flex Fuel saved, added to this app's own.
 *
 * kit/history-import (a Store item) copies their files into data/import/<app id>/. take() adds them to the files here:
 * the better of two best results, every run once (known by its time), the newest ones up to what each page keeps. It
 * checks each entry first and leaves out what it can't read: a damaged file must never stop this app. The folder is
 * removed when it is in. Bringing the same history over twice changes nothing.
 *
 *   waiting(dir)                      there is something to bring over
 *   take(dir, { settings, log, now }) -> { at, runs, pulls, stops, records, recordings, fills, checks, fuel, settings, bad: [file] } or null
 *   last(dir)                         the same, from the last time (imported.json), or null
 */
const fs = require('fs');
const path = require('path');

const isNum = (x) => typeof x === 'number' && isFinite(x);
const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const obj = (x) => (isObj(x) ? x : {});
const list = (x) => (Array.isArray(x) ? x : []);
const FROM = 1.4e12;                    // times before 2014: a clock that was not set
const okAt = (t) => isNum(t) && t > FROM && t < Date.now() + 2 * 86400000;
/** An object's entries that pass, as they are. */
const only = (o, ok) => { const out = {}; Object.keys(obj(o)).forEach((k) => { if (k !== '__proto__' && ok(o[k], k)) out[k] = o[k]; }); return out; };

const writeWhole = (file, data) => { fs.writeFileSync(file + '.tmp', JSON.stringify(data)); fs.renameSync(file + '.tmp', file); };
const own = (dir, file) => { try { return JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')); } catch (e) { return null; } };
function removeTree(p) {
    let st;
    try { st = fs.lstatSync(p); } catch (e) { return; }
    if (!st.isDirectory()) { fs.unlinkSync(p); return; }
    fs.readdirSync(p).forEach((n) => removeTree(path.join(p, n)));
    fs.rmdirSync(p);
}
/** Mine and theirs in one list, each time once (mine stays), newest first. */
function together(mine, theirs, counted) {
    const seen = {}, out = list(mine).filter((r) => isObj(r));
    out.forEach((r) => { seen[r.at] = true; });
    theirs.forEach((r) => { if (!seen[r.at]) { seen[r.at] = true; out.push(r); counted.push(r); } });
    return out.sort((a, b) => b.at - a.at);
}
/** The better result of each key into mine. */
function better(mine, theirs, isBetter) {
    const out = obj(mine);
    Object.keys(theirs).forEach((k) => { if (!isObj(out[k]) || isBetter(theirs[k], out[k])) out[k] = theirs[k]; });
    return out;
}

/* ---------- each app's saved data, checked ---------- */
const time = (b) => isObj(b) && isNum(b.s) && b.s > 0 && okAt(b.at);
/** Drag Timer 2.6 kept a 60-130 made with rollout on as '60-130mph@ro': rollout changes nothing there, one name for both. */
function plain(best) {
    const out = {};
    Object.keys(best).forEach((k) => { const n = /^[1-9]\d*-\d+(mph)?@ro$/.test(k) ? k.slice(0, -3) : k; if (!out[n] || best[k].s < out[n].s) out[n] = best[k]; });
    return out;
}
function dragRun(r) {
    if (!isObj(r) || !okAt(r.at)) return null;
    const result = only(r.result, (v) => isNum(v) && v > 0);
    if (!Object.keys(result).length) return null;
    const out = Object.assign({}, r, { result, slope: only(r.slope, isNum), trap: only(r.trap, isNum), unit: r.unit === 'mph' ? 'mph' : 'kmh' });
    if (!isObj(r.valid)) delete out.valid;
    if (!isObj(r.air)) delete out.air;
    return out;
}
function dynoRun(r) {
    if (!isObj(r) || !okAt(r.at) || !['peakP', 'peakPrpm', 'peakT', 'peakTrpm', 'weight'].every((k) => isNum(r[k]))) return null;
    const curve = list(r.curve).filter((q) => isObj(q) && isNum(q.rpm) && isNum(q.p) && isNum(q.t));
    return curve.length ? Object.assign({}, r, { curve, loss: isNum(r.loss) && r.loss >= 0 && r.loss < 60 ? r.loss : 0 }) : null;
}
const stop = (b) => isObj(b) && isNum(b.m) && b.m > 0 && isNum(b.s) && b.s > 0;
function brakeRun(r) {
    if (!isObj(r) || !okAt(r.at)) return null;
    const result = only(r.result, stop);
    if (!Object.keys(result).length) return null;
    const out = Object.assign({}, r, { result, unit: r.unit === 'mph' ? 'mph' : 'kmh', peakG: isNum(r.peakG) ? r.peakG : 0, trace: list(r.trace), newBest: obj(r.newBest) });
    if (!isNum(r.vStart)) out.vStart = Math.max.apply(null, Object.keys(result).map((k) => parseInt(k, 10) * (/mph$/.test(k) ? 1.609344 : 1) || 0));
    return out;
}
function fill(f) {
    if (!isObj(f) || !okAt(f.at) || !isNum(f.from) || !isNum(f.to) || typeof f.state !== 'string') return null;
    return Object.assign({}, f, { id: f.id === undefined ? f.at : f.id, readings: list(f.readings).filter((q) => Array.isArray(q) && isNum(q[0]) && isNum(q[1])), driven: isNum(f.driven) ? f.driven : 0,
        before: isObj(f.before) && isNum(f.before.e) && isNum(f.before.at) ? f.before : null, after: isObj(f.after) && isNum(f.after.e) && isNum(f.after.at) ? f.after : null, n: isNum(f.n) ? f.n : 1,
        e: isNum(f.e) ? f.e : null, err: isNum(f.err) ? f.err : null, pos: isObj(f.pos) && isNum(f.pos.lat) && isNum(f.pos.lon) ? f.pos : null });
}
function pull(p) {
    if (!isObj(p) || !okAt(p.at) || !isNum(p.rpm0) || !isNum(p.rpm1) || !isNum(p.ms) || typeof p.level !== 'string') return null;
    return Object.assign({}, p, { reasons: list(p.reasons).filter((r) => isObj(r) && typeof r.text === 'string'), trace: list(p.trace).filter((q) => isObj(q) && isNum(q.rpm)), peaks: obj(p.peaks) });
}

/* ---------- into this app's files ---------- */
const MERGE = [
    ['draggy/draggy_runs.json', (o, mine, n) => {
        const out = Object.assign({}, obj(mine));
        ['best', 'bestStd', 'bestFlat', 'bestFlatStd'].forEach((k) => { out[k] = better(out[k], plain(only(o[k], time)), (a, b) => a.s < b.s); });
        const added = [];
        out.runs = together(out.runs, list(o.runs).map(dragRun).filter(Boolean), added).slice(0, 40);
        n.runs += added.length;
        return out;
    }],
    ['dyno/dyno_runs.json', (o, mine, n) => {
        const out = Object.assign({ baseline: null }, obj(mine)), added = [], wheelP = (r) => r.peakP * (1 - (r.loss || 0) / 100);
        const all = together(out.runs, list(o.runs).map(dynoRun).filter(Boolean), added);
        const top = all.reduce((a, r) => (!a || wheelP(r) > wheelP(a) ? r : a), null);
        out.runs = all.filter((r, i) => i < 20 || r === top);           // (as dyno.js keeps them)
        if (!out.baseline) out.baseline = dynoRun(o.baseline);
        n.pulls += added.length;
        return out;
    }],
    ['brake_test/brake_runs.json', (o, mine, n) => {
        const out = Object.assign({}, obj(mine)), added = [];
        ['best', 'bestFlat'].forEach((k) => { out[k] = better(out[k], only(o[k], (b) => stop(b) && okAt(b.at)), (a, b) => a.m < b.m); });
        out.runs = together(out.runs, list(o.runs).map(brakeRun).filter(Boolean), added).slice(0, 40);
        n.stops += added.length;
        return out;
    }],
    ['gforce/gforce_records.json', (o, mine, n) => {
        const keys = ['acc', 'brk', 'left', 'right', 'comb', 'vmax'];
        const rec = only(o, (r, k) => keys.indexOf(k) >= 0 && isObj(r) && isNum(r.v) && r.v > 0 && okAt(r.at));
        n.records += Object.keys(rec).length;
        return better(mine, rec, (a, b) => a.v > b.v);
    }],
    ['flex_fuel/ethanol-history.json', (o, mine, n) => {
        const seen = {}, good = (q) => Array.isArray(q) && okAt(q[0]) && isNum(q[1]) && q[1] >= 0 && q[1] <= 100;
        const pts = list(obj(mine).points).filter(good), had = pts.length;
        pts.forEach((q) => { seen[q[0]] = true; });
        list(o.points).filter(good).forEach((q) => { if (!seen[q[0]]) { seen[q[0]] = true; pts.push(q); } });
        n.fuel += pts.length - had;
        return { v: 1, points: pts.sort((a, b) => a[0] - b[0]).slice(-3000) };
    }],
    ['flex_fuel/stations.json', (o, mine, n) => {
        const m = obj(mine), added = [], last = (x) => (isObj(x) && isNum(x.e) && okAt(x.at) ? x : null);
        const fills = together(m.fills, list(o.fills).map(fill).filter(Boolean), added).slice(0, 200);
        // only the newest fill-up can still wait for its reading
        fills.forEach((f, i) => { if (i && f.state === 'waiting') { f.state = 'noafter'; f.why = 'no settled reading before the next fill-up'; } });
        n.fills += added.length;
        const a = last(m.last), b = last(o.last);
        return { v: 1, fills, last: a && b ? (a.at >= b.at ? a : b) : a || b, pick: isObj(m.pick) ? m.pick : isObj(o.pick) ? o.pick : null };
    }],
    ['flex_fuel/tank.json', (o, mine) => {
        const m = obj(mine), l = (x) => (isNum(x) && x > 0 && x < 200 ? x : null), a = l(m.maxL), b = l(o.maxL);
        return { v: 1, maxL: a === null ? b : b === null ? a : Math.max(a, b), filled: m.filled === true || o.filled === true, lastL: l(m.lastL) === null ? l(o.lastL) : m.lastL };
    }],
    ['flex_fuel/pulls.json', (o, mine, n) => {
        const m = obj(mine), added = [], full = only(m.full, isNum), theirs = only(o.full, (v) => isNum(v) && v > 0);
        Object.keys(theirs).forEach((k) => { full[k] = Math.max(full[k] || 0, theirs[k]); });
        const pulls = together(m.pulls, list(o.pulls).map(pull).filter(Boolean), added).slice(0, 50);
        n.checks += added.length;
        return { pulls, full };
    }],
    // where bootmod3 keeps its value, once found: only when this app hasn't looked itself
    ['flex_fuel/bm3find.json', (o, mine) => mine || (isObj(o.found) ? o : null)],
];

function recordings(dir, from, keep, n) {
    const src = path.join(from, 'gforce', 'recordings'), to = path.join(dir, 'recordings');
    const theirs = list(own(src, 'index.json')).filter((e) => isObj(e) && /^[A-Za-z0-9_-]+\.csv$/.test(e.file || '') && okAt(e.at) && isNum(e.ms) && typeof e.kind === 'string');
    if (!theirs.length) return;
    try { fs.mkdirSync(to); } catch (e) { /* there */ }
    const mine = list(own(to, 'index.json')), have = {}, added = [];
    mine.forEach((e) => { have[e.file] = true; });
    theirs.sort((a, b) => b.at - a.at).forEach((e) => {
        if (have[e.file] || mine.length + added.length >= keep) return;     // (this app's own are never pushed out)
        let st = null;
        try { st = fs.lstatSync(path.join(src, e.file)); } catch (err) { return; }
        if (!st.isFile()) return;
        fs.renameSync(path.join(src, e.file), path.join(to, e.file));
        have[e.file] = true; added.push(e);
    });
    if (!added.length) return;
    writeWhole(path.join(to, 'index.json'), mine.concat(added).sort((a, b) => b.at - a.at));
    n.recordings += added.length;
}

/* ---------- settings ---------- */
// old app: { its setting: the one here }. Units, theme and layout stay as this app has them
const SAME = (keys) => keys.reduce((o, k) => { o[k] = k; return o; }, {});
const SETTINGS = {
    draggy: Object.assign(SAME(['distance', 'rollout', 'slopeLimit', 'highSpeed']), { flat: 'draggy_flat', air: 'draggy_air' }),
    dyno: Object.assign(SAME(['weight', 'body', 'loss', 'calc', 'engine', 'maxRpm', 'ecuTorque']), { air: 'dyno_air' }),
    gforce: SAME(['scale', 'trail', 'flipLat', 'flipLong', 'bbRecord', 'bbBrake', 'bbBrakeG', 'bbPower', 'bbSport', 'bbKeep', 'bbPeakKw']),
    flex_fuel: SAME(['source', 'interval', 'target', 'fillMode', 'e85Share', 'pumpName', 'pumpShare', 'manualE', 'pullGuard', 'historyDays']),
};
/** The old apps' settings where this app still has its default. */
function takeSettings(from, settings, fresh) {
    const now = settings.values, set = {};
    const put = (key, v) => {
        const it = settings.item(key);
        if (!it || v === it.default || now[key] !== it.default) return;
        const ok = it.type === 'choice' ? (it.options || []).some((o) => o[0] === v) : it.type === 'bool' ? typeof v === 'boolean' : isNum(v) && (!it.steps || !it.steps.length || (v >= it.steps[0] && v <= it.steps[it.steps.length - 1]));
        if (ok) set[key] = v;
    };
    Object.keys(SETTINGS).forEach((id) => {
        const o = own(path.join(from, id), 'settings.json');
        if (!isObj(o)) return;
        // rollout keeps best times of its own: switched on here it would hide those already made without it
        Object.keys(SETTINGS[id]).forEach((k) => { if (k !== 'rollout' || fresh) put(SETTINGS[id][k], o[k]); });
        // these numbers mean what the unit beside them says
        if (id === 'draggy' && o.speedUnit === now.speedUnit) ['custom', 'customFrom', 'customTo'].forEach((k) => put(k, o[k]));
        if (id === 'flex_fuel' && (o.volumeUnit || 'l') === now.volumeUnit) put('fillAmount', o.fillAmount);
        // a tank size set by hand, as gallons (one worked out by the old app isn't taken: it could be too small)
        if (id === 'flex_fuel' && o.tankMode === 'manual' && isNum((o.volumeUnit || 'l') === 'l' ? o.tankSize : o.tankSizeGal)) {
            const gal = Math.round(((o.volumeUnit || 'l') === 'l' ? o.tankSize / 3.785412 : o.tankSizeGal) * 10) / 10;
            if (gal > 0 && !(now.tankMode === 'manual' && (now.tankSizeGal > 0 || now.tankSize > 0))) { put('tankSizeGal', gal); if (set.tankSizeGal) set.tankMode = 'manual'; }
        }
        if (id === 'flex_fuel' && (o.source === 'RAM' || isObj(obj(own(path.join(from, id), 'bm3find.json')).found))) put('tune', 'bm3');
    });
    if (Object.keys(set).length) settings._replace(Object.assign({}, now, set), 'app');
    return Object.keys(set).length;
}

const HERE = 'import', TAKING = 'import-taking', DONE = 'imported.json';
const waiting = (dir) => fs.existsSync(path.join(dir, HERE));
const last = (dir) => { const d = own(dir, DONE); return isObj(d) && isNum(d.at) ? d : null; };

function take(dir, o) {
    const { settings, log } = o, from = path.join(dir, TAKING);
    if (settings.memoryOnly) return null;                       // safe mode: nothing is written
    try {
        // left from a time that didn't get through: not again
        if (fs.existsSync(from)) { log.warn('old history: the last time did not finish, its copy is removed'); removeTree(from); }
        if (!waiting(dir)) return null;
        fs.renameSync(path.join(dir, HERE), from);
    } catch (e) { log.warn('old history: ' + e); return null; }
    const n = { at: (o.now || Date.now)(), runs: 0, pulls: 0, stops: 0, records: 0, recordings: 0, fills: 0, checks: 0, fuel: 0, settings: 0, bad: [] };
    const fresh = !list(obj(own(dir, 'draggy_runs.json')).runs).length;         // no runs of this app's own yet
    const step = (name, fn) => { try { fn(); } catch (e) { n.bad.push(name); log.warn('old history: ' + name + ': ' + (e && e.message || e)); } };
    MERGE.forEach(([rel, merge]) => {
        const src = path.join(from, rel), file = path.basename(rel);
        if (!fs.existsSync(src)) return;
        step(file, () => {
            const theirs = JSON.parse(fs.readFileSync(src, 'utf8'));
            if (!isObj(theirs)) throw new Error('not what was expected');
            const out = merge(theirs, own(dir, file), n);
            if (out) writeWhole(path.join(dir, file), out);
        });
    });
    step('recordings', () => recordings(dir, from, Math.max(1, Number(settings.get('bbKeep')) || 30), n));
    step('settings', () => { n.settings = takeSettings(from, settings, fresh); });
    step('clean-up', () => removeTree(from));
    step('note', () => writeWhole(path.join(dir, DONE), n));
    log.info('old history added: ' + JSON.stringify(n));
    return n;
}

const one = (n, a, b) => (n ? n + ' ' + (n === 1 ? a : b) : null);
/** "12 runs, 5 pulls, 3 stops" */
const words = (n) => [one(n.runs, 'run', 'runs'), one(n.pulls, 'pull', 'pulls'), one(n.stops, 'stop', 'stops'), one(n.records, 'record', 'records'), one(n.recordings, 'recording', 'recordings'),
    one(n.fills, 'fill-up', 'fill-ups'), one(n.checks, 'pull check', 'pull checks'), n.fuel ? 'ethanol history' : null].filter(Boolean).join(', ');

module.exports = { waiting, take, last, words };
