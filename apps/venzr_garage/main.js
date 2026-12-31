'use strict';
/**
 * Garage - the car's health behind one tile, in Performance's look: Fault Scanner, Battery, Service and Warm-Up.
 * (Live values are in Performance.)
 *
 * car.js keeps what the car sends by itself, batt.js the battery's readings around each start, warm.js the
 * temperatures and the drives: all work with or without the
 * screen (app.json "autostart"). scan.js reads and clears the fault memories when asked. faults.js, battery.js, service.js,
 * warmup.js and home.js draw; each page is { tabs, page, draw, tab, enter, scroll, action, shown }.
 */
require('./clock');                       // (first of all: a steady Date.now)
const font = require('./font');            // (before anything is drawn)
const usdate = require('./usdate');
const titles = require('./titles');
const mgu = require('./kit/mgu');
const Look = require('./look');
const Car = require('./car');
const Batt = require('./batt');
const { Scanner } = require('./scan');
const { Warm } = require('./warm');
const { Trans } = require('./trans');
const { Starts } = require('./starts');
const Engine = require('./kit/engine');
const Home = require('./home');

let shared = null;
/** the parts that work without the screen, once: whichever of background and start comes first */
function parts(o) {
    if (shared) return shared;
    const engine = new Engine({ settings: o.settings, dataDir: o.dataDir, log: o.log }), car = Car.watch({ signals: o.signals, log: o.log, engine }), starts = new Starts({ car, dir: o.dataDir, log: o.log });       // (before the parts that go by it)
    const trans = new Trans({ signals: o.signals, log: o.log }), warm = new Warm({ car, engine, trans, starts, settings: o.settings, dir: o.dataDir, log: o.log });
    const scanner = new Scanner({ signals: o.signals, log: o.log, dir: o.dataDir, speed: () => car.speed, state: () => car.state });
    const watch = Batt.of({ signals: o.signals, log: o.log, dir: o.dataDir, car, starts });
    let stopped = false;
    watch.hold = () => stopped || scanner.busy;
    if (o.onPanic) o.onPanic((on) => { stopped = !!on; scanner.stop(on); });       // (Stop all, in any app's settings)
    car.on((what) => { if (what === 'state' && car.state <= 5) scanner.fresh = false; });
    shared = { car, scanner, watch, warm, trans };
    return shared;
}

mgu.run({
    background: (bg) => { parts(bg); return {}; },
    async start(ctx) {
        const { ui, settings, log } = ctx, { car, scanner, watch, warm, trans } = parts(ctx);
        font.watch(log); usdate.watch(() => settings.get('speedUnit') === 'mph');
        const U = require('./units')(settings);
        let at = 'home', loop = null;
        const kick = () => { if (loop) loop.kick(); return null; };
        scanner.onChange = kick; Look.onAsk(kick);
        const o = { car, scanner, watch, warm, wrap: require('./faults').wrap, U, log, dir: ctx.dataDir, kick };
        const pages = { faults: require('./faults')(o), battery: require('./battery')(o), service: require('./service')(o), warm: require('./warmup')(o) };
        trans.want = () => pages.warm.wants && !watch.hold();
        o.service = pages.service;
        const cur = () => pages[at] || null;

        const tell = () => { const on = !!ui.isVisible('MAIN'); Object.keys(pages).forEach((id) => pages[id].shown(on && id === at)); };
        function show(id) {
            const p = cur(); if (p) p.enter();
            at = id;
            if (ctx.display) { ctx.display.focusKey = null; ctx.display.focused = null; ctx.display.focusTab = null; }
            if (cur()) cur().enter();
            if (ctx.display && ctx.display.screen) ctx.display.screen.title = titles.of(id);
            log.info('showing ' + id); tell();
            return kick();
        }
        function render() {
            const t = ctx.theme(), cv = Look.backdrop(ctx.canvas(1600, 520).clear(t.bg), t), p = cur();
            Look.frame(cv, t, ['Home'].concat(p ? p.tabs : []), p ? p.page + 1 : 0, p ? p.badges() : []);
            if (p) p.draw(cv, t); else Home.draw(cv, t, o, show);
            return ui.image('MAIN_GFX', cv);
        }
        const ORDER = ['home', 'faults', 'battery', 'service', 'warm'];
        ui.onClick('BTN_MENU', () => show(ORDER[(ORDER.indexOf(at) + 1) % ORDER.length]));
        ui.onClick('BTN_PAGE', () => { const p = cur(); if (p) p.tab((p.page + 1) % p.tabs.length); return kick(); });
        ui.onClick('BTN_ACTION', () => { const p = cur(); if (p) p.action(); return kick(); });
        ['BTN_MENU', 'BTN_PAGE', 'BTN_ACTION'].forEach((b) => ctx.hideButton(b));
        ctx.onTab((i) => { if (i === 0) return show('home'); const p = cur(); if (p) p.tab(i - 1); return kick(); });
        ctx.onScroll((dy) => { const p = cur(); return p ? p.scroll(dy) : false; });
        ui.onVisible((name) => { if (name === 'MAIN') tell(); });
        loop = ctx.loop('MAIN', 8, render);
        tell();
    },
});
