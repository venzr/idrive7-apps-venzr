/* A run, a pull or two of them from the Performance app's QR code, as a results card. The app's side: apps/venzr_performance/sharecard.js.
 *
 * The number after the # is [2, check (3), text] with 4 digits for every 13 bits. The text is JSON:
 *   k  's' launch, 'r' rolling, 'd' dyno; with a 2 after it: before and after     u  1: US units
 *   t  when, in seconds of the car's own clock (t0: the one before)                f  1 rollout, 2 downhill, 4 sample data, 8 flat road, 16 standard air,
 *                                                                                   32 other settings (weight ...), 64 other gears
 *   r  runs: [split, hundredths of a second, trap speed or 0, 1 best + 2 as measured]; two: [split, before, after, 2 as measured]
 *   d  pull: [power, at rpm, torque, at rpm, gear, first rpm, step, [power], [torque]] (d0: before)     n  the two units
 *   c  [intake air, ethanol, outside, tune, 1 ethanol by hand] (c0: before)         p  slope in tenths of a percent
 */
(function (root) {
  'use strict';
  const DIST = { ft60: '60 ft', em: '1/8 mile', qm: '1/4 mile', m1000: '1000 m', hm: '1/2 mile' };
  const num = (x) => typeof x === 'number' && isFinite(x), clean = (s, n) => String(s).replace(/[^\w .+\-/]/g, '').slice(0, n);

  function decode(digits) {
    if (!/^(\d{4})+$/.test(digits) || digits.length > 6000) return null;
    const out = [];
    let hold = 0, n = 0;
    for (let i = 0; i < digits.length; i += 4) {
      const v = +digits.slice(i, i + 4);
      if (v > 8191) return null;
      hold = (hold << 13) | v; n += 13;
      while (n >= 8) { n -= 8; out.push((hold >>> n) & 255); hold &= (1 << n) - 1; }
    }
    if (out[0] !== 2) return null;
    // (up to one byte of filling at the end)
    for (const end of [out.length, out.length - 1]) {
      const b = out.slice(4, end);
      let c = -1;
      for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xEDB88320 : c >>> 1; }
      if (((c ^ -1) & 0xFFFFFF) !== ((out[1] << 16) | (out[2] << 8) | out[3])) continue;
      try { return JSON.parse(String.fromCharCode(...b)); } catch (e) { return null; }
    }
    return null;
  }

  const splitName = (k) => { if (DIST[k]) return DIST[k]; const m = /^(\d+-\d+)(mph)?$/.exec(k); return m ? m[1] + (m[2] ? ' mph' : ' km/h') : ''; };
  const secs = (x) => (x / 100).toFixed(2), signed = (d, n) => (d > 0 ? '+' : d < 0 ? '\u2212' : '') + Math.abs(d).toFixed(n || 0);

  /** The card in words: { kind, title, when, hero: [{ label, value, unit, note, good }], rows: [[label, value, note, good]], cond, curves, notes, name } */
  function card(o) {
    if (!o || !/^[srd]2?$/.test(o.k) || !num(o.t)) return null;
    const us = o.u === 1, two = o.k.length > 1, dyno = o.k[0] === 'd', f = o.f | 0, deg = us ? ' \u00b0F' : ' \u00b0C';
    const date = (t) => new Date(t * 1000).toLocaleDateString(us ? 'en-US' : 'en-GB', { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' });
    const time = (t) => new Date(t * 1000).toLocaleTimeString(us ? 'en-US' : 'en-GB', { timeZone: 'UTC', hour: 'numeric', minute: '2-digit' });
    const cond = (c) => (Array.isArray(c) ? [['Intake air', num(c[0]) ? Math.round(c[0]) + deg : null], ['Ethanol', num(c[1]) ? Math.round(c[1]) + ' %' : null], ['Outside', num(c[2]) ? Math.round(c[2]) + deg : null], ['Tune', c[3] ? clean(c[3], 14) : null]] : []);
    const out = { two, dyno, kind: dyno ? 'Dyno' : o.k[0] === 'r' ? 'Rolling' : 'Launch', rows: [], hero: [], curves: [], notes: [], cond: [] };
    out.title = two ? 'Before and after' : dyno ? 'Dyno pull' : o.k[0] === 'r' ? 'Rolling run' : 'Launch';
    out.when = two && num(o.t0) ? (date(o.t0) === date(o.t) ? date(o.t) + ',  ' + time(o.t0) + ' to ' + time(o.t) : date(o.t0) + ' to ' + date(o.t)) : date(o.t) + ',  ' + time(o.t);
    if (dyno) {
      const n = (o.n || []).map((s) => clean(s, 6)), pull = (d) => Array.isArray(d) && num(d[0]) && num(d[2]) && Array.isArray(d[7]) && Array.isArray(d[8]), b = o.d, a = o.d0;
      if (!pull(b) || (two && !pull(a))) return null;
      const line = (d, i) => d[i].slice(0, 60).map((v, j) => [d[5] + j * d[6], v]).filter((q) => num(q[0]) && num(q[1]));
      const dec = b[2] % 1 || (two && a[2] % 1) ? 1 : 0;
      if (two) out.hero = [0, 2].map((i) => { const d = b[i] - a[i]; return { label: i ? 'Peak torque' : 'Peak power', value: signed(d, i ? dec : 0), unit: n[i / 2], note: a[i].toFixed(i ? dec : 0) + ' to ' + b[i].toFixed(i ? dec : 0), good: d > 0 }; });
      else out.hero = [0, 2].map((i) => ({ label: i ? 'Peak torque' : 'Peak power', value: b[i].toFixed(i ? dec : 0), unit: n[i / 2], note: 'at ' + Math.round(b[i + 1]).toLocaleString('en-US') + ' rpm' }));
      if (two) out.curves.push({ pts: line(a, 7), old: true }, { pts: line(a, 8), old: true, torque: true });
      out.curves.push({ pts: line(b, 7) }, { pts: line(b, 8), torque: true });
      if (b[4] && !two) out.cond.push(['Gear', String(b[4] | 0)]);
      if (f & 96) out.notes.push([f & 32 ? 'Different weight or settings' : '', f & 64 ? 'different gears' : ''].filter(Boolean).join(', ').replace(/^d/, 'D') + ': not a like for like gain');
      out.notes.push('Virtual dyno: an estimate from a pull on the road');
    } else {
      const list = (Array.isArray(o.r) ? o.r : []).filter((q) => Array.isArray(q) && splitName(q[0]) && num(q[1])).slice(0, 9);
      if (!list.length) return null;
      const main = ['0-60mph', '60-130mph', '0-100', '100-200'].map((k) => list.find((q) => q[0] === k)).find(Boolean) || list[0];
      const each = (q) => { if (!two) return { label: splitName(q[0]), value: secs(q[1]), unit: 's', note: q[2] ? 'at ' + Math.round(q[2]) + (us ? ' mph' : ' km/h') : q[3] & 1 ? 'Best' : '', good: !!(q[3] & 1) };
        const d = (q[2] - q[1]) / 100; return { label: splitName(q[0]), value: signed(d, 2), unit: 's', note: secs(q[1]) + ' to ' + secs(q[2]), good: d < 0 }; };
      out.hero = [each(main)]; out.rows = list.filter((q) => q !== main).map(each);
      if (f & 2) out.notes.push('Part of the road went downhill');
      if (f & 1) out.notes.push('With one-foot rollout');
      if (f & 24) out.notes.push('Corrected to ' + [f & 8 ? 'a flat road' : '', f & 16 ? 'standard air' : ''].filter(Boolean).join(' and '));
      if (num(o.p) && !two) out.cond.push(['Slope', (o.p > 0 ? '+' : '') + (o.p / 10).toFixed(1) + ' %']);
    }
    const now = cond(o.c), was = two ? cond(o.c0) : [];
    out.cond = now.map(([l, v], i) => (two ? [l, v && was[i] && was[i][1] ? (was[i][1] === v ? v : was[i][1] + ' to ' + v) : null] : [l, v])).filter((x) => x[1]).concat(out.cond);
    if (f & 4) out.notes.unshift('Sample data, not a real run');
    out.sample = !!(f & 4);
    out.name = 'Performance ' + out.title + ' ' + new Date(o.t * 1000).toISOString().slice(0, 10) + '.png';
    return out;
  }

  const LIGHT = '#7fb8ff', BLUE = '#2b5fb0', RED = '#e7222e', INK = '#f3f5f8', DIM = '#a3abb8', GO = '#2fd27a';
  /** The card as a picture, 1080 x 1350. */
  function draw(cx, c) {
    const W = 1080, H = 1350, M = 64, IW = W - 2 * M;
    const font = (size, strong) => { cx.font = (strong ? 'italic 700 ' : '500 ') + size + 'px Saira, system-ui, sans-serif'; };
    const text = (s, x, y, size, colour, o) => { o = o || {}; font(size, o.strong); if (o.w) { const w = cx.measureText(s).width; if (w > o.w) font(Math.floor(size * o.w / w), o.strong); } cx.fillStyle = colour; cx.textAlign = o.right ? 'right' : 'left'; cx.fillText(s, x, y); return cx.measureText(s).width; };
    const slant = (x, y, w, h, k, colour) => { cx.fillStyle = colour; cx.beginPath(); cx.moveTo(x + k, y); cx.lineTo(x + w + k, y); cx.lineTo(x + w, y + h); cx.lineTo(x, y + h); cx.fill(); };
    const box = (x, y, w, h, tone) => { cx.beginPath(); cx.roundRect(x, y, w, h, 18); cx.fillStyle = '#12161eee'; cx.fill(); if (tone) { const g = cx.createLinearGradient(0, y, 0, y + h); g.addColorStop(0.35, tone + '00'); g.addColorStop(1, tone + '3d'); cx.fillStyle = g; cx.fill(); } cx.strokeStyle = '#ffffff24'; cx.lineWidth = 2; cx.stroke(); };
    const main = c.dyno ? RED : c.kind === 'Rolling' ? BLUE : LIGHT;

    cx.fillStyle = '#07090d'; cx.fillRect(0, 0, W, H);
    const g = cx.createLinearGradient(0, 0, 0, 620); g.addColorStop(0, '#5a0d13'); g.addColorStop(1, '#5a0d1300'); cx.fillStyle = g; cx.fillRect(0, 0, W, 620);
    [LIGHT, BLUE, RED].forEach((k, i) => { cx.globalAlpha = 0.13; slant(470 + i * 190, 0, 150, H, 300, k); }); cx.globalAlpha = 1;

    [LIGHT, BLUE, RED].forEach((k, i) => slant(M + i * 22, 70, 16, 50, 14, k));
    text(c.title, M + 92, 116, 62, INK, { strong: true, w: IW - 92 });
    text(c.when, M, 176, 32, DIM, { w: IW });

    const nCond = c.cond.length, perRow = c.two ? 2 : nCond > 4 ? 3 : Math.max(1, nCond), condRows = Math.ceil(nCond / perRow), foot = H - 62, condH = condRows * 104, notesH = c.notes.length ? 14 + c.notes.length * 36 : 0;
    const top = 214, bottom = foot - 44 - notesH - condH - (nCond ? 16 : 0);
    const hero = (h, x, y, w, hh, size) => {
      box(x, y, w, hh, h.good ? GO : main);
      text(h.label, x + 32, y + 58, 36, DIM, { w: w - 64 });
      font(size, true); let z = size; const vw = cx.measureText(h.value).width; const us = Math.max(38, size * 0.3); font(us); const uw = cx.measureText(h.unit).width; if (vw + uw + 82 > w) z = Math.floor(size * (w - uw - 82) / vw);
      const base = y + hh / 2 + z * 0.4, nw = text(h.value, x + 28, base, z, h.good && c.two ? GO : INK, { strong: true });
      text(h.unit, x + 28 + nw + 18, base, us, DIM);
      if (h.note) text(h.note, x + 32, y + hh - 30, 34, h.good ? GO : INK, { w: w - 64 });
    };
    if (c.dyno) {
      const w = (IW - 20) / 2, hh = 280;
      c.hero.forEach((h, i) => hero(h, M + i * (w + 20), top, w, hh, 128));
      const y = top + hh + 20, h = bottom - y, all = c.curves.reduce((a, s) => a.concat(s.pts), []);
      box(M, y, IW, h);
      if (all.length) {
        const x0 = Math.min(...all.map((q) => q[0])), x1 = Math.max(...all.map((q) => q[0]), x0 + 1), top1 = Math.max(...all.map((q) => q[1]), 1) * 1.1, px = M + 84, pw = IW - 116, py = y + 76, ph = h - 136;
        const X = (r) => px + (r - x0) / (x1 - x0) * pw, Y = (v) => py + ph - v / top1 * ph, step = top1 > 500 ? 200 : top1 > 200 ? 100 : 50;
        for (let v = 0; v < top1; v += step) { cx.fillStyle = '#ffffff1f'; cx.fillRect(px, Y(v), pw, 2); text(String(v), px - 14, Y(v) + 9, 26, DIM, { right: true }); }
        for (let r = Math.ceil(x0 / 1000) * 1000; r <= x1; r += 1000) text(r / 1000 + 'k', X(r) - 14, py + ph + 40, 26, DIM);
        c.curves.forEach((s) => { cx.beginPath(); s.pts.forEach((q, i) => cx[i ? 'lineTo' : 'moveTo'](X(q[0]), Y(q[1]))); cx.strokeStyle = s.old ? '#a3abb8' : s.torque ? LIGHT : RED; cx.lineWidth = s.old ? 4 : 7; cx.lineJoin = 'round'; cx.setLineDash(s.old && s.torque ? [12, 10] : []); cx.stroke(); }); cx.setLineDash([]);
        let lx = M + 32; [['Power', RED], ['Torque', LIGHT]].concat(c.two ? [['Before', '#a3abb8']] : []).forEach(([l, k]) => { cx.fillStyle = k; cx.fillRect(lx, y + 38, 34, 7); lx += 46; lx += text(l, lx, y + 52, 30, INK) + 36; });
      }
    } else {
      const n = c.rows.length, cols = n > 4 ? 3 : n > 1 ? 2 : 1, rows = Math.ceil(n / cols), rh = n ? Math.min(210, (bottom - top - 300) / rows - 20) : 0, hh = bottom - top - (n ? rows * (rh + 20) : 0);
      hero(c.hero[0], M, top, IW, hh, Math.min(300, hh * 0.55));
      const w = (IW - (cols - 1) * 20) / cols;
      c.rows.forEach((r, i) => {
        const x = M + (i % cols) * (w + 20), y = top + hh + 20 + Math.floor(i / cols) * (rh + 20);
        box(x, y, w, rh, r.good ? GO : null);
        text(r.label, x + 24, y + 44, 29, DIM, { w: w - 48 });
        const z = Math.min(76, rh * 0.42), base = y + rh * 0.66, nw = text(r.value, x + 22, base, z, r.good && c.two ? GO : INK, { strong: true });
        text('s', x + 22 + nw + 10, base, 28, DIM);
        if (r.note) text(r.note, x + 24, y + rh - 18, 26, r.good ? GO : DIM, { w: w - 48 });
      });
    }
    const cy = bottom + 16;
    c.cond.forEach(([l, v], i) => { const first = i - i % perRow, inRow = Math.min(perRow, nCond - first), cw = (IW - (inRow - 1) * 16) / inRow, x = M + (i - first) * (cw + 16), y = cy + Math.floor(i / perRow) * 104; box(x, y, cw, 90); text(l, x + 20, y + 34, 24, DIM, { w: cw - 40 }); text(v, x + 20, y + 72, 32, INK, { strong: true, w: cw - 40 }); });
    c.notes.forEach((s, i) => text(s, M, cy + condH + 34 + i * 36, 28, (c.sample && !i) || /^Different/.test(s) ? '#ffb84d' : DIM, { w: IW }));
    text('Measured in the car with Performance for iDrive 7', M, foot, 28, DIM, { w: IW });
  }

  root.RunCard = { decode, card, draw };
  if (typeof module !== 'undefined') module.exports = root.RunCard;
}(typeof window !== 'undefined' ? window : globalThis));
