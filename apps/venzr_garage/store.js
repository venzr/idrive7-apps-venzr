'use strict';
/**
 * store.js - saved files, written whole or not at all: the new text goes to a file next to the old one, which it replaces only
 * once it is on the disk. (Written over the old one, a full disk or the power going left an empty file, and everything was lost.)
 *   write(file, text, fs)    throws when it can't be written; the old file is as it was. Tried again every minute by itself
 *   Store.failing()          something couldn't be saved and still isn't
 */
const node = require('fs');
const RETRY_MS = 60000;
const waiting = new Map();          // file -> text not saved yet
let timer = null;

function put(file, text, fs) {
    if (!fs.renameSync) { fs.writeFileSync(file, text); return; }
    const tmp = file + '.tmp';
    try {
        fs.writeFileSync(tmp, text);
        if (fs.fsyncSync && fs.openSync) { const fd = fs.openSync(tmp, 'r+'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } }
        fs.renameSync(tmp, file);
    } catch (e) {
        try { fs.unlinkSync(tmp); } catch (x) { /* never made */ }
        throw e;
    }
}
function again() {
    waiting.forEach((w, file) => { try { put(file, w.text, w.fs); waiting.delete(file); } catch (e) { /* still not */ } });
    if (!waiting.size) { clearInterval(timer); timer = null; }
}
function write(file, text, fs) {
    fs = fs || node;
    try { put(file, text, fs); waiting.delete(file); } catch (e) {
        waiting.set(file, { text, fs });
        if (!timer) { timer = setInterval(again, RETRY_MS); if (timer.unref) timer.unref(); }
        throw e;
    }
}
module.exports = { write, failing: () => waiting.size > 0 };
