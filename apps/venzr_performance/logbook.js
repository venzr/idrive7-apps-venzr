'use strict';
/**
 * logbook.js - the logger's recordings as files, in data/logs. After Live Data's logger.js (NOTICE), with what
 * datazap.me reads: a "Time" column in seconds, plain column names with the unit in brackets as MHD writes them, a
 * line for every reading.
 *
 *   const l = new Logbook({ dir, log, now, space, usb })  space(cb): cb(free MB of the disk, or null when not known)
 *   l.start([{ name, u, d }], demo)   null, or why not (a line for the page)
 *   l.row([number | null, ...])       one line; the time starts at 0 with the first
 *   l.stop(why)                       also by itself: MAX_MS, MAX_MB, the disk nearly full, a write that fails
 *   l.list()                          the saved ones, newest first: { file, at, ms, rows, size, demo, cols: [{ name, u, d, min, max }] }
 *   l.remove(file)
 *   l.toUsb(file, cb)                 a copy on the USB stick, in its folder USB_DIR; cb(line for the page, true when done)
 *
 * Beside each <YYYYMMDD-HHMMSS>.csv a .json of the same name with what list() shows. Lines are written once a second.
 * A column that never got a value is left out of the copy. Nothing is deleted by itself: with TOTAL_MB of logs there a
 * new one does not start.
 */
const fs = require('fs');
const path = require('path');
const Store = require('./store');
const Clock = require('./clock');

const MAX_MS = 60 * 60000, MAX_MB = 8, TOTAL_MB = 40, FREE_MB = 100;
const FLUSH_MS = 1000, SPACE_MS = 15000;
const NAME = /^(demo-)?\d{8}-\d{6}\.csv$/;
const MB = 1024 * 1024;
const USB_DIR = 'Performance logs';

/** where a USB stick that can be written to is mounted, or null */
function usbStick(mounts) {
    let text = mounts;
    if (text === undefined) { try { text = fs.readFileSync('/proc/mounts', 'utf8'); } catch (e) { return null; } }
    const m = text.split('\n').map((l) => l.split(' ')).find((f) => /^\/media\/usb\d*$/.test(f[1] || '') && String(f[3]).split(',').indexOf('rw') >= 0);
    return m ? m[1] : null;
}

const two = (n) => (n < 10 ? '0' : '') + n;
const isNum = (v) => typeof v === 'number' && isFinite(v);
function stamp(ms) {
    const d = new Date(ms);
    return d.getFullYear() + two(d.getMonth() + 1) + two(d.getDate()) + '-' + two(d.getHours()) + two(d.getMinutes()) + two(d.getSeconds());
}
/** the name on the stick: Performance_2026-12-29_13-45-00.csv */
const usbName = (file) => file.replace(/^(demo-)?(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)/, (m, demo, y, mo, d, h, mi, s) => 'Performance_' + (demo ? 'demo_' : '') + [y, mo, d].join('-') + '_' + [h, mi, s].join('-'));
/** toFixed without a minus on a zero */
const fixed = (v, d) => v.toFixed(d).replace(/^-(0(\.0*)?)$/, '$1');
const title = (c) => (c.name + (c.u ? ' (' + c.u + ')' : '')).replace(/[",\r\n]/g, ' ');
/** the table without the columns nothing came for */
function filled(text, cols) {
    const keep = [true].concat(cols.map((c) => c.min !== null));
    if (keep.every(Boolean)) return text;
    return text.split('\n').map((l) => (l ? l.split(',').filter((x, i) => keep[i]).join(',') : l)).join('\n');
}

class Logbook {
    constructor(o) {
        this.dir = o.dir; this.log = o.log; this.now = o.now || Date.now; this.space = o.space || ((cb) => cb(null)); this.usb = o.usb || usbStick;
        this.cur = null; this.message = ''; this._list = null; this.free = null;
        this._look();
    }
    get on() { return !!this.cur; }

    _look() { this.space((mb) => { this.free = isNum(mb) ? mb : null; }); }

    start(cols, demo) {
        if (this.cur) return null;
        this.message = '';
        if (!cols.length) return (this.message = 'Nothing to log: choose something first');
        if (this.free !== null && this.free < FREE_MB) return (this.message = 'Not started: the car\'s storage is nearly full');
        if (this.list().reduce((n, x) => n + x.size, 0) > TOTAL_MB * MB) return (this.message = 'Not started: delete a saved log first');
        const at = this.now(), head = ['Time'].concat(cols.map(title)).join(',') + '\n';
        let file = '';
        try {
            if (!fs.existsSync(this.dir)) fs.mkdirSync(this.dir);
            // (one started in the same second as the last: named a second later)
            let named = Clock.wall(at);
            do { file = (demo ? 'demo-' : '') + stamp(named) + '.csv'; named += 1000; } while (fs.existsSync(path.join(this.dir, file)));
            fs.writeFileSync(path.join(this.dir, file), head, { flag: 'wx' });
        } catch (e) {
            this.log.warn('log: ' + e);
            return (this.message = 'Not started: the file cannot be written');
        }
        this.cur = { file, at, jumps: Clock.jumps, t0: null, rows: 0, size: head.length, buf: '', flushT: at, spaceT: at,
            cols: cols.map((c) => ({ name: c.name, u: c.u || '', d: c.d || 0, min: null, max: null })) };
        this.log.info('log ' + file + ': started, ' + cols.length + ' values');
        return null;
    }

    row(values) {
        const c = this.cur;
        if (!c || !values.some(isNum)) return;
        const t = this.now();
        if (c.jumps !== Clock.jumps) { this.stop('the car\'s clock was changed'); return; }
        if (c.t0 === null) c.t0 = t;
        const ms = t - c.t0;
        if (ms < 0 || t < c.at) { this.stop('the clock was set back'); return; }
        c.buf += (ms / 1000).toFixed(3) + ',' + c.cols.map((col, i) => {
            const v = values[i];
            if (!isNum(v)) return '';
            if (col.min === null || v < col.min) col.min = v;
            if (col.max === null || v > col.max) col.max = v;
            return fixed(v, col.d);
        }).join(',') + '\n';
        c.rows++; c.lastT = t;
        if (t - c.flushT >= FLUSH_MS) { c.flushT = t; this._write(c); }
        if (!this.cur) return;
        if (t - c.spaceT >= SPACE_MS) { c.spaceT = t; this._look(); }
        if (ms >= MAX_MS) this.stop('an hour is the longest');
        else if (c.size >= MAX_MB * MB) this.stop('the file is full');
        else if (this.free !== null && this.free < FREE_MB) this.stop('the car\'s storage is nearly full');
    }

    _write(c) {
        if (!c.buf) return;
        const buf = c.buf;
        c.buf = '';
        try { fs.appendFileSync(path.join(this.dir, c.file), buf); c.size += buf.length; } catch (e) {
            this.log.warn('log ' + c.file + ': ' + e);
            this.stop('the file cannot be written');
        }
    }

    stop(why) {
        const c = this.cur;
        if (!c) return;
        this.cur = null; this._list = null;
        const t = this.now();
        this._write(c);
        const info = { at: Clock.wall(c.at), ms: c.t0 === null ? 0 : Math.max(0, (c.jumps === Clock.jumps ? t : c.lastT || c.t0) - c.t0), rows: c.rows, cols: c.cols };
        try { Store.write(path.join(this.dir, c.file.replace(/csv$/, 'json')), JSON.stringify(info)); } catch (e) { this.log.warn('log ' + c.file + ': ' + e); }
        this.message = why ? 'Stopped: ' + why : '';
        this.log.info('log ' + c.file + ': ' + c.rows + ' rows in ' + Math.round(info.ms / 1000) + ' s' + (why ? ', stopped: ' + why : ''));
        if (!c.rows) { this.remove(c.file); this.message = (why ? 'Stopped: ' + why + '. ' : '') + 'Nothing was read, so nothing was saved'; }
    }

    list() {
        if (this._list) return this._list;
        let names = [];
        try { names = fs.readdirSync(this.dir).filter((f) => NAME.test(f)); } catch (e) { names = []; }
        const at = (f) => f.replace('demo-', '');
        return (this._list = names.filter((f) => !this.cur || f !== this.cur.file).sort((a, b) => (at(a) < at(b) ? 1 : -1)).map((file) => {
            let size = 0, info = null;
            try { size = fs.statSync(path.join(this.dir, file)).size; } catch (e) { size = 0; }
            try { info = JSON.parse(fs.readFileSync(path.join(this.dir, file.replace(/csv$/, 'json')), 'utf8')); } catch (e) { info = null; }     // (the unit switched off while it ran)
            const good = info && Array.isArray(info.cols), m = /(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)/.exec(file);
            return { file, size, demo: /^demo-/.test(file), at: good ? info.at : new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime(), ms: good ? info.ms : null, rows: good ? info.rows : null, cols: good ? info.cols.filter((c) => c && c.name) : [] };
        }));
    }

    toUsb(file, cb) {
        const say = (line, done) => { this.message = line; cb(line, !!done); };
        const fail = (e) => { this.log.warn('log ' + file + ' to USB: ' + e); say(e.code === 'ENOSPC' ? 'The USB stick is full' : 'The USB stick cannot be written to'); };
        const entry = this.list().find((x) => x.file === file);
        if (!NAME.test(file) || !entry) return;
        const stick = this.usb();
        if (!stick) { say('No USB stick found. Plug one into the car and try again.'); return; }
        const dir = path.join(stick, USB_DIR), to = path.join(dir, usbName(file));
        fs.readFile(path.join(this.dir, file), 'utf8', (e0, text) => {
            if (e0) { this.log.warn('log ' + file + ': ' + e0); say('The log cannot be read'); return; }
            fs.mkdir(dir, (e) => {
                if (e && e.code !== 'EEXIST') { fail(e); return; }
                // on the stick itself before it says so: it may be pulled out right after
                fs.open(to, 'w', (e2, fd) => {
                    if (e2) { fail(e2); return; }
                    fs.writeFile(fd, entry.cols.length ? filled(text, entry.cols) : text, (e3) => {
                        const synced = (e4) => fs.close(fd, () => {
                            if (e4) { fail(e4); return; }
                            this.log.info('log ' + file + ': copied to ' + to);
                            say('Copied to the USB stick, folder "' + USB_DIR + '". You can take it out now.', true);
                        });
                        if (e3) synced(e3); else fs.fsync(fd, synced);
                    });
                });
            });
        });
    }

    remove(file) {
        if (!NAME.test(file) || (this.cur && this.cur.file === file)) return;
        [file, file.replace(/csv$/, 'json')].forEach((f) => { try { fs.unlinkSync(path.join(this.dir, f)); } catch (e) { if (e.code !== 'ENOENT') this.log.warn('log ' + f + ': ' + e); } });
        this._list = null; this.message = '';
        this.log.info('log ' + file + ': deleted');
    }
}

module.exports = { Logbook, usbStick, usbName, filled, fixed, MAX_MS, FREE_MB, TOTAL_MB, USB_DIR };
