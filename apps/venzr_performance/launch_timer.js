'use strict';
/**
 * launch_timer.js - the kit's run timer for launches, over as soon as the car just cruises: no faster for STEADY_MS. (The kit's
 * goes on for 40 s, so a rolling pull soon after a stop counted as part of the start before it.)
 */
const { RunTimer } = require('./kit/run_timer');
const STEADY_MS = 3000, MORE_KMH = 1, CREEP_KMH = 5;

class LaunchTimer extends RunTimer {
    feed(t, v) { super.feed(t, v); this._cruising(t); }
    idle(now) { super.idle(now); this._cruising(now); }
    _cruising(t) {
        if (this.state !== 'run') { this.top = null; return; }
        if (!this.top || this.vmax > this.top.v + MORE_KMH || this.vmax < CREEP_KMH) this.top = { t, v: this.vmax };
        else if (t - this.top.t > STEADY_MS) { this.top = null; this._finish(t); }
    }
}
module.exports = { LaunchTimer, STEADY_MS };
