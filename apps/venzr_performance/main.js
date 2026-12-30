'use strict';
/**
 * Performance - Drag Timer, Virtual Dyno, G-Force and Flex Fuel behind one tile, with Live and Logger of its own.
 *
 * draggy.js, dyno.js, gforce.js and flex.js are those apps' main.js files, exporting
 * { start(ctx), background? } instead of calling mgu.run. Each gets a ctx of its own (partFor)
 * that looks like the kit's: what it draws, its buttons, taps and tabs only reach the screen
 * while it is the one shown. All are started together, so each keeps measuring while
 * another is on screen (Flex Fuel reads the engine unit only on its own pages and, for E%, on the menu; Live, live.js,
 * a part of this app's own, only while its pages show; Logger, log.js, while it records).
 */
require('./clock');                       // (first of all: a steady Date.now)
const font = require('./font');            // (before anything is drawn)
const usdate = require('./usdate');
const titles = require('./titles');
const mgu = require('./kit/mgu');
const { watchCondition, CONDITIONS } = require('./kit/condition');
const G = require('./kit/gauges');
const Look = require('./look');
const createMenu = require('./menu');
const Old = require('./oldhistory');
const { guard } = require('./plausible');

const PARTS = [
    { id: 'draggy', name: 'Drag Timer', action: 'Reset run', mod: require('./draggy') },
    { id: 'dyno', name: 'Virtual Dyno', action: 'Baseline', mod: require('./dyno') },
    { id: 'log', name: 'Logger', action: 'Start log', mod: require('./log') },
    { id: 'gforce', name: 'G-Force', action: 'Reset max', mod: require('./gforce') },
    { id: 'flex', name: 'Ethanol', action: 'Check sources again', mod: require('./flex') },
    { id: 'live', name: 'Live', action: 'Reset low, high', mod: require('./live') },
];
const TIMED = ['draggy', 'dyno'];         // runs and pulls: kept with what they were made in (conditions.js)
// settings two apps both have with different meanings: each keeps its own (app.json)
const OWN_KEYS = { draggy: { flat: 'draggy_flat', air: 'draggy_air' }, dyno: { air: 'dyno_air' }, log: {}, gforce: {}, flex: {}, live: {} };
// bar buttons each part uses (Menu and Settings are the host's / the kit's)
const BUTTONS = {
    menu: [],
    draggy: ['BTN_ACTION', 'BTN_PAGE', 'BTN_PREV'],
    dyno: ['BTN_ACTION', 'BTN_PAGE', 'BTN_PREV'],
    log: ['BTN_ACTION', 'BTN_PAGE', 'BTN_PREV'],
    gforce: ['BTN_ACTION', 'BTN_PAGE', 'BTN_PREV', 'BTN_PLAY', 'BTN_RATE', 'BTN_START'],
    flex: ['BTN_ACTION', 'BTN_PAGE'],
    live: ['BTN_ACTION', 'BTN_PAGE', 'BTN_PREV'],
};
const ALL_BUTTONS = ['BTN_MENU', 'BTN_ACTION', 'BTN_PAGE', 'BTN_PREV', 'BTN_PLAY', 'BTN_RATE', 'BTN_START'];

/** The settings as one part knows them: its own keys mapped to the shared app's. */
function settingsFor(base, id) {
    const map = OWN_KEYS[id], back = {};
    Object.keys(map).forEach((k) => { back[map[k]] = k; });
    const to = (k) => map[k] || k;
    const others = Object.keys(OWN_KEYS).filter((x) => x !== id)
        .reduce((a, x) => a.concat(Object.keys(OWN_KEYS[x]).map((k) => OWN_KEYS[x][k])), []);
    return {
        get: (k) => base.get(to(k)),
        set: (k, v, by) => base.set(to(k), v, by),
        item: (k) => base.item(to(k)),
        display: (k) => base.display(to(k)),
        onChange: (fn) => base.onChange((k, v) => { if (k.charAt(0) !== '_' && others.indexOf(k) < 0) fn(back[k] || k, v); }),
    };
}

/* the old apps' history, put into data/import by kit/history-import: added at the start, or while the app runs */
const history = { parts: [], news: null, timer: null };
const LOOK_MS = Number(process.env.PERF_LOOK_MS) || 15000, NEWS_MS = 3 * 60000;
function addHistory(o) {
    if (!Old.waiting(o.dataDir)) return;
    const each = (what) => history.parts.forEach((h) => { if (h[what]) try { h[what](); } catch (e) { o.log.error('old history, ' + what + ': ' + (e && e.stack || e)); } });
    each('save');               // what a part still holds goes to its file first
    const n = Old.take(o.dataDir, o);
    if (!n) return;
    each('load');
    history.news = n;
}

/** Now and then on, once: whichever of background and start comes first. */
function lookForHistory(o) {
    if (history.timer) return;
    addHistory(o);
    history.timer = setInterval(() => addHistory(o), LOOK_MS);
    if (history.timer.unref) history.timer.unref();
}

/** G-Force's recorder also runs without screens (app.json "autostart"). */
function background(bg) {
    guard(bg.signals);
    lookForHistory(bg);
    return PARTS[3].mod.background(Object.assign({}, bg, { settings: settingsFor(bg.settings, 'gforce') }));
}

mgu.run({
    background,
    async start(ctx) {
        const { ui, settings, log, display } = ctx;
        guard(ctx.signals);
        lookForHistory(ctx);            // (before the parts read their files)
        font.watch(log);
        usdate.watch(() => settings.get('speedUnit') === 'mph');
        let current = 'menu';
        const parts = {};

        const barIsKits = () => display.ownable() && !display.blocked;
        /** Show only the current part's buttons. */
        function applyBar() {
            const used = BUTTONS[current];
            const hidden = current === 'menu' ? [] : Array.from(parts[current].hidden);
            display.ownHidden = new Set(ALL_BUTTONS.filter((b) => used.indexOf(b) < 0).concat(hidden));
            display._btns = null;
            if (display.place) display._place();
            // the HMI's own bar (standard layout, software drawing)
            if (!barIsKits()) ALL_BUTTONS.forEach((b) => ui.visible(b, b === 'BTN_MENU' || used.indexOf(b) >= 0));
        }

        // the engine off (the car's own state: not starting, not ready to drive; an automatic stop at a light is still
        // ready): the menu asks the engine unit nothing. A car that doesn't say its state: as if it runs
        let engineOff = false;
        watchCondition(ctx.signals, log, (n) => {
            const off = n !== undefined && n !== CONDITIONS.FAHREN && n !== CONDITIONS.FAHRBEREITSCHAFT_HERSTELLEN;
            if (off === engineOff) return;
            engineOff = off;
            log.info('menu: engine ' + (off ? 'off: nothing asked of the engine unit' : 'on: its values again'));
            syncGlance();
        }, { strict: true });

        /** The menu is on screen (or not): parts that show a live value there read it only then. */
        function syncGlance() {
            const on = current === 'menu' && !!ui.isVisible('MAIN');
            // (the engine off: flex keeps the fuel level, which the cluster sends by itself, and looks at engineOff too)
            PARTS.forEach((p) => { if (parts[p.id] && parts[p.id].glance) parts[p.id].glance((on && !(engineOff && p.id === 'live')) || (p.id === 'flex' && (current === 'log' || TIMED.indexOf(current) >= 0) && !!ui.isVisible('MAIN'))); });      // (E% goes into the logs and is kept with each run)
        }

        let loop = null;
        /** Open a part (id), at one of its pages if given, or the menu. */
        function show(id, page) {
            if (id !== 'menu' && parts[id].error) return null;
            current = id;
            log.info('showing ' + id);
            if (display.screen) display.screen.title = titles.of(id);
            display.closeSheet();
            display.focusKey = null; display.focused = null; display.focusTab = null;
            // which settings are offered (app.json "when"); kept out of the settings history
            settings.values._mode = id;
            settings.listeners.forEach((fn) => { try { fn('_mode', id); } catch (e) { log.error(e); } });
            PARTS.forEach((p) => parts[p.id] && parts[p.id].visibility.forEach((fn) => fn('MAIN', p.id === id && ui.isVisible('MAIN'))));
            syncGlance();
            if (id !== 'menu') {
                const l = parts[id].labels;
                Object.keys(l).forEach((b) => ui.text(b, l[b]));
            }
            applyBar();
            if (id !== 'menu' && page !== undefined && parts[id].tab) parts[id].tab(page);
            if (loop) loop.kick();
            return null;
        }

        function partFor(def) {
            const id = def.id;
            const part = { click: {}, labels: { BTN_ACTION: def.action }, visibility: [], hidden: new Set(), rows: [], loop: null, tab: null, tap: null, touch: null, scroll: null, glance: null, share: null, error: null };
            const on = () => current === id;
            const partUi = {
                onClick: (name, fn) => { part.click[name] = fn; },
                onVisible: (fn) => { part.visibility.push(fn); ui.onVisible((name, v) => fn(name, on() && v)); },
                isVisible: (name) => on() && ui.isVisible(name),
                hasFocus: (name) => ui.hasFocus(name),
                text: (name, value) => {
                    if (name.indexOf('BTN_') === 0) part.labels[name] = value;
                    return on() ? ui.text(name, value) : Promise.resolve();
                },
                visible: (name, v) => (on() ? ui.visible(name, v) : Promise.resolve()),
                image: (name, cv, cell) => {
                    if (!on()) return Promise.resolve();
                    // the header's tabs: Menu first, then the part's pages
                    if (cv && cv.chrome && cv.chrome.tabs) {
                        const t = cv.chrome.tabs;
                        cv.chrome.tabs = { tabs: ['Home'].concat(t.tabs), sel: t.sel >= 0 ? t.sel + 1 : t.sel, badges: t.badges };
                    }
                    return ui.image(name, cv, cell);
                },
            };
            part.ctx = Object.assign({}, ctx, {
                ui: partUi,
                settings: settingsFor(settings, id),
                loop: (screen, fps, fn) => { part.loop = fn; return { stop() {}, kick: () => { if (on() && loop) loop.kick(); } }; },
                onTab: (fn) => { part.tab = fn; },
                onTap: (fn) => { part.tap = fn; },
                onTouch: (fn) => { part.touch = fn; },
                onScroll: (fn) => { part.scroll = fn; },
                hideButton: (b) => { part.hidden.add(b); if (on()) applyBar(); },
                onGlance: (fn) => { part.glance = fn; },
                menuQuiet: () => engineOff && (current === 'menu' || TIMED.indexOf(current) >= 0),
                engineOff: () => engineOff,
                share: (fn) => { part.share = fn; },
                peek: (other) => (parts[other] && parts[other].share ? parts[other].share() : null),
                settingsRow: (row) => { part.rows.push(row); },
                onHistory: (h) => { history.parts.push(h); },
            });
            return part;
        }

        /* ---------- the menu page ---------- */
        const menuPage = createMenu(ctx);
        function drawMenu() {
            const t = ctx.theme(), cv = Look.backdrop(ctx.canvas(1600, 520).clear(t.bg), t);
            G.frame(cv, t, ['Home'], 0, []);
            menuPage(cv, t, PARTS.map((p) => ({ id: p.id, error: parts[p.id].error })), show, parts.flex.share ? parts.flex.share() : null,
                Object.assign({ log: parts.log.share ? parts.log.share() : null }, parts.live.share ? parts.live.share() : {}),
                history.news && Date.now() - history.news.at < NEWS_MS ? Old.words(history.news) || 'nothing new in it' : null);
            return ui.image('MAIN_GFX', cv);
        }

        /* ---------- input, to the part shown ---------- */
        const cur = () => (current === 'menu' ? null : parts[current]);
        const next = () => {
            const order = ['menu'].concat(PARTS.map((p) => p.id).filter((id) => !parts[id].error));
            return show(order[(order.indexOf(current) + 1) % order.length]);
        };
        ui.onClick('BTN_MENU', next);
        ALL_BUTTONS.slice(1).forEach((b) => ui.onClick(b, (ev) => { const p = cur(); return p && p.click[b] ? p.click[b](ev) : null; }));
        ctx.onTab((i, closed) => {
            const p = cur();
            if (!p) return null;
            if (i === 0) return show('menu');
            return p.tab ? p.tab(i - 1, closed) : null;
        });
        ctx.onTap((x, y) => { const p = cur(); return p && p.tap ? p.tap(x, y) : null; });
        ctx.onTouch((phase, x, y) => { const p = cur(); return p && p.touch ? p.touch(phase, x, y) : false; });
        ctx.onScroll((dy) => { const p = cur(); return p && p.scroll ? p.scroll(dy) : false; });

        // the current part's "... as QR" rows (Settings)
        [0, 1].forEach((n) => {
            const row = () => { const p = cur(); return p && p.rows[n]; };
            ctx.settingsRow({
                label: n ? 'More results as QR' : 'Results as QR',
                value: () => { const r = row(); return r ? r.label : 'Open an app first'; },
                open: () => { const r = row(); return r ? r.open() : null; },
            });
        });

        ctx.settingsRow({
            label: 'History from the old apps',
            value: () => { const n = Old.last(ctx.dataDir); return n ? 'Added ' + Look.day(n.at, settings.get('speedUnit') === 'mph') + (Old.words(n) ? ': ' + Old.words(n) : '') : 'Install "bring over old history" in the Store'; },
            open: () => null,
        });

        loop = ctx.loop('MAIN', 8, () => {
            settings.values._mode = current;       // (a settings rollback brings back the old one)
            const p = cur();
            if (!p) return drawMenu();
            return p.loop ? p.loop() : null;
        });
        ui.onVisible((name) => { if (name === 'MAIN') syncGlance(); });
        ctx.onLayout(() => applyBar());
        settings.values._mode = 'menu';

        for (const def of PARTS) {
            const part = parts[def.id] = partFor(def);
            try {
                await def.mod.start(part.ctx);
            } catch (e) {
                part.error = e;
                log.error(def.id + ' did not start', e);
            }
        }
        show('menu');
    },
});
