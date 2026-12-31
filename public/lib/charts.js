// Charts, drawn as SVG at the size they are shown so text stays readable. Every chart has a table with the same numbers.
// A scene says what a chart shows, in days and values. Opening a screen, saving an entry and picking another time range are
// all the same thing: the chart is drawn again and again with a scene that lies between the old one and the new one.
import { h, dateShort, dateFull, daysBetween, addDays, weekdayShort, dateLong } from './ui.js';
import { lens } from './glass.js';
import { play, still, moment, whenSeen, chalk, EASE, SPRING } from './motion.js';

const NS = (tag, attrs, ...kids) => h(tag, attrs, ...kids);
const set = (el, attrs) => { for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, typeof v === 'number' ? Math.round(v * 100) / 100 : v); };
const mix = (a, b, p) => a + (b - a) * p;
const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));

/** Round axis steps: 1, 2, 2.5 or 5 times a power of ten. */
function ticks(lo, hi, count = 4, least = 0) {
  const span = hi - lo || 1;
  const raw = Math.max(span / count, least);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  const out = [];
  for (let v = Math.floor(lo / step) * step; v < hi + step * 0.999; v += step) out.push(Math.round(v * 1e6) / 1e6);
  return out;
}

/* ---- timing ---- */
/** How far along something is that starts at `from` and takes `ms`: 0 to 1. */
const phase = (t, from, ms) => clamp((t - from) / ms);
const { land, hop } = SPRING;
/** Sets off gently and slows to a stop. unglide says when it gets somewhere, so a dot can wait for the line to pass. */
const glide = (t) => 1 - (1 - t ** 1.4) ** 3;
const unglide = (p) => (1 - (1 - p) ** (1 / 3)) ** (1 / 1.4);

/* ---- from one scene to the next ---- */
const last = new Map(); // what each chart shows now, by a name that stays the same when its numbers change

/**
 * Gives draw(svg, scene, paint) for one chart. It paints the scene at once when nothing may move, builds it up when the chart is new,
 * and otherwise starts from what the chart with this name showed. A chart drawn again halfway goes on where it was.
 * nothing(scene) is the empty chart to build up from. way(was, is, opening) gives {ms, at(t), down}: how long it takes, the scene on the way,
 * and when a saved entry is put down. landed() is called then.
 */
function stage(name, el, data, { nothing, way, landed, eye = el }) {
  const why = moment();
  const old = last.get(name);
  let shown = why === 'change' && old?.el.isConnected ? old : null; // asked here, because the old chart is still on the page
  const same = JSON.stringify(data);
  let run = null; // {was, opening, t}
  let first = why !== 'still';
  return (svg, is, paint) => {
    if (first) run = !shown ? { was: nothing(is), opening: true, t: 0 } : shown.same !== same ? { was: shown.now(), opening: false, t: 0 } : shown.run();
    // Where nobody sees it change, it has changed already. Otherwise you would scroll to the old one under the new title.
    if (first && shown) { const r = eye.getBoundingClientRect(); if (r.bottom < 0 || r.top > innerHeight) run = null; }
    first = false;
    shown = null; // it holds its whole screen, and that one the screen before it
    if (still()) run = null;
    const plan = run && way(run.was, is, run.opening);
    last.set(name, { el, same, run: () => run, now: () => (run ? plan.at(run.t) : is) });
    if (!run) { paint(is); return; }
    const end = () => { run = null; paint(is); };
    let from = 0;
    const step = () => {
      if (!run || !svg.isConnected) return;
      const before = run.t;
      run.t = performance.now() - from;
      if (run.t >= plan.ms) { end(); return; }
      paint(plan.at(run.t));
      if (before < plan.down && run.t >= plan.down) landed?.();
      requestAnimationFrame(step);
    };
    paint(plan.at(run.t));
    // whenSeen holds this like any animation. In a table the lines start one after another.
    whenSeen(eye, { playState: 'paused', pause() {}, finish: end, play() {
      if (!run || !svg.isConnected) return;
      from = performance.now() - (run.t || -70 * (run.opening ? svg.closest('tr')?.sectionRowIndex ?? 0 : 0));
      step();
    } });
  };
}

/** Things on an axis, before and after: what stays moves along, what goes makes room first, what is new comes in after that. `o` is how much you see of it. */
function together(was, is, drift = 0) {
  const all = new Map(was.map((x) => [x.key, { ...x, to: x.at + drift, o0: x.o, o1: 0 }]));
  for (const x of is) { const o = all.get(x.key); all.set(x.key, { ...x, at: o ? o.at : x.at - drift, to: x.at, o0: o?.o0 ?? 0, o1: 1 }); }
  return (p, t) => [...all.values()].map((x) => ({ ...x, at: mix(x.at, x.to, p), o: x.o1 ? Math.max(x.o0, phase(t, 0.24, 0.35)) : x.o0 * (1 - phase(t, 0, 0.2)) })).filter((x) => x.o);
}

/** The target line slides in when it's new and out when it's gone. `q` is how much of it there is. */
function refWay(was, is, from) {
  if (!is) return (p, t) => was && { ...was, q: was.q * (1 - glide(phase(t, 0, 220))) };
  return (p, t) => ({ ...is, v: mix(was?.v ?? is.v, is.v, p), q: mix(was?.q ?? 0, 1, glide(phase(t, was ? 0 : from, 420))) });
}

/* ---- scenes with lines: {a, b} the days and {lo, hi} the values in view, `end` the day a line has come to ---- */
const EPOCH = '2000-01-01';
const dayOf = (d) => daysBetween(EPOCH, d);

/** The value of a line on any day, or undefined beyond its ends. */
function on(pts, day) {
  const i = pts.findIndex((p) => p.day >= day);
  if (i < 0 || (i === 0 && pts[0].day > day)) return undefined;
  return pts[i].day === day ? pts[i].y : mix(pts[i - 1].y, pts[i].y, (day - pts[i - 1].day) / (pts[i].day - pts[i - 1].day));
}
/** The part of a line between two days, cut exactly there. */
function cut(pts, from, to) {
  const out = [];
  pts.forEach((p, i) => {
    const q = pts[i - 1];
    for (const day of [from, to]) if (q && q.day < day && day < p.day) out.push({ day, y: mix(q.y, p.y, (day - q.day) / (p.day - q.day)) });
    if (p.day >= from && p.day <= to) out.push(p);
  });
  return out;
}
/** Every day either line has, with its value before and after. A day only one of them has starts or ends on the other line. `k` is the size of a loose dot. */
function pairs(was, is, view) {
  const before = new Map(was.pts.map((p) => [p.day, p]));
  const after = new Map(is.pts.map((p) => [p.day, p]));
  const same = (day) => before.has(day) && before.get(day).y === after.get(day)?.y;
  // Two lines with nothing in common, such as two exercises: beyond its ends the other one counts as flat, or this one would leave the chart.
  const other = !is.dots && was.pts.length > 0 && is.pts.length > 0 && !is.pts.some((p) => same(p.day));
  const beyond = (pts, day) => (other ? (day < pts[0].day ? pts[0] : pts.at(-1)).y : undefined);
  return [...new Set([...before.keys(), ...after.keys()])].sort((x, y) => x - y).map((day) => {
    const o = before.get(day);
    const n = after.get(day);
    return {
      day, same: same(day), y0: o?.y ?? (is.dots ? n.y : on(was.pts, day) ?? beyond(was.pts, day) ?? n.y), y1: n?.y ?? (is.dots ? o.y : on(is.pts, day) ?? beyond(is.pts, day) ?? o.y),
      // What lies further back slides in or out of view at full size.
      k0: o && day <= was.end ? o.k : Number(!o && day < view.was.a), k1: n ? 1 : Number(day < view.is.a),
    };
  });
}

/** A new dot pops up at `from`, a removed one is gone at once. */
function dotSize({ k0, k1 }, t, from) {
  return k1 < k0 ? k0 * (1 - phase(t, 0, 160)) : k1 > k0 ? mix(k0, k1, hop(phase(t, from, 260))) : k1;
}

const noLines = (is) => ({ ...is, ref: null, lines: is.lines.map((l) => ({ ...l, end: is.a - (is.b - is.a) / 100, k: 0 })) });

function lineWay(was, is, opening) {
  const move = opening ? 880 : 620;
  const down = move * 0.8; // the line is as good as there, so its dot is put down
  const lines = is.lines.map((l, n) => {
    const o = was.lines[n];
    const when = (day) => (l.end > o.end ? move * unglide(clamp((day - o.end) / (l.end - o.end))) : 0);
    const all = pairs(o, l, { was, is });
    const rides = l.end !== o.end || l.pts.at(-1)?.y !== o.pts.at(-1)?.y;
    // A saved entry changes the end of a line that otherwise stays. Another exercise changes all of it.
    const saved = !opening && rides && !l.dots && l.end >= o.end && all.some((x) => x.same);
    return { l, o, when, all, rides, saved };
  });
  const tickAt = together(was.ticks, is.ticks);
  const markAt = together(was.marks, is.marks);
  const refAt = refWay(was.ref, is.ref, move * 0.62);
  return {
    ms: move + 300, down: lines.some((x) => x.saved) ? down : null,
    at(t) {
      const far = phase(t, 0, move);
      const p = glide(far);
      // The time in view shrinks or grows by an even rate, as when you zoom.
      const b = mix(was.b, is.b, p);
      const a = b - (was.b - was.a) * ((is.b - is.a) / (was.b - was.a)) ** p;
      const scene = {
        a, b, ticks: tickAt(p, far), marks: markAt(p, far), ref: refAt(p, t),
        lines: lines.map(({ l, o, when, all, rides }) => ({
          dots: l.dots, end: mix(o.end, l.end, p),
          pts: all.map((x) => ({ day: x.day, y: mix(x.y0, x.y1, p), k: dotSize(x, t, x.day > o.end ? when(x.day) : move * 0.4) })),
          // The dot is lifted while it rides on the tip.
          k: !rides ? mix(o.k, 1, p) : t < down ? mix(o.k, 1.4, glide(phase(t, when(l.pts[0]?.day ?? 0), 180))) : mix(1.4, 1, land(phase(t, down, 420))),
        })),
      };
      return Object.assign(scene, fit(scene, mix(was.lo, is.lo, p), mix(was.hi, is.hi, p)));
    },
  };
}
/** Makes room for what is in view on the way, so a line never runs out of the chart. Points count little by little as they come in from the left. */
function fit({ a, b, lines }, lo, hi) {
  let [low, high] = [lo, hi];
  for (const l of lines) for (const { day, y } of l.pts) {
    if (day > l.end) continue;
    const weight = clamp(((day - a) / (b - a) + 0.01) / 0.07);
    low = Math.min(low, mix(lo, y, weight));
    high = Math.max(high, mix(hi, y, weight));
  }
  return { lo: low, hi: high };
}

/* ---- scenes with columns: `at` is a column's place in the row ---- */
const noBars = (is) => ({ ...is, ref: null, bars: is.bars.map((b) => ({ ...b, v: 0 })) });

function barWay(was, is, opening) {
  const old = new Map(was.bars.map((b) => [b.key, b]));
  const kept = is.bars.find((b) => old.has(b.key));
  const drift = kept ? kept.at - old.get(kept.key).at : 0;
  // Another day moves the row along: what drops out is gone at once and what is new waits until its place is free.
  // With no day in common, each column turns into the one that takes its place.
  const all = is.bars.map((b, n) => { const o = kept ? old.get(b.key) : was.bars[n]; return { ...b, at0: o?.at ?? b.at, v0: o?.v ?? 0, wait: opening ? n * 26 : o ? 0 : 130 }; });
  const gone = kept ? was.bars.filter((b) => !is.bars.some((x) => x.key === b.key)).map((b) => ({ ...b, at0: b.at, at: clamp(b.at + drift, 0, is.bars.length - 1) })) : [];
  const tickAt = together(was.ticks, is.ticks);
  const markAt = together(was.marks, is.marks, drift);
  const refAt = refWay(was.ref, is.ref, 480);
  const ms = 540;
  return {
    ms: opening ? 940 : ms + 130,
    at(t) {
      const far = phase(t, 0, ms);
      const p = land(far);
      return {
        hi: mix(was.hi, is.hi, p), ticks: tickAt(p, far), marks: markAt(p, far), ref: refAt(p, t),
        bars: [
          ...gone.map((b) => ({ key: b.key, at: mix(b.at0, b.at, p), v: b.v * (1 - phase(t, 0, 130)) })),
          ...all.map((b) => ({ key: b.key, at: mix(b.at0, b.at, p), v: Math.max(0, mix(b.v0, b.v, land(phase(t, b.wait, ms)))) })),
        ],
      };
    },
  };
}

/* ---- drawing ---- */
/** Keeps one element for each key in a group: makes what is new, takes out what is gone. */
function keyed(group, make, draw) {
  const have = new Map();
  const put = (items) => {
    const gone = new Set(have.keys());
    for (const x of items) {
      if (!have.has(x.key)) { const el = make(x); have.set(x.key, el); group.append(el); }
      gone.delete(x.key);
      draw(have.get(x.key), x);
    }
    for (const key of gone) { have.get(key).remove(); have.delete(key); }
  };
  return Object.assign(put, { get: (key) => have.get(key) });
}
const see = (el, o) => (o > 0.995 ? el.removeAttribute('opacity') : set(el, { opacity: o }));

/** The parts both kinds of chart have: the value axis, the names under it and the target line. */
function frame({ W, pad, base, foot, above }) {
  const [grid, names, aim] = [NS('g'), NS('g'), NS('g', { 'pointer-events': 'none' })];
  const ticksIn = keyed(grid, (x) => NS('g', {}, NS('line', { class: x.axis ? 'axis' : 'grid', x1: pad.l, x2: W - pad.r }), NS('text', { x: W - pad.r + 8 }, x.text)), (el, x) => {
    set(el.firstChild, { y1: x.y, y2: x.y });
    set(el.lastChild, { y: x.y + 4 });
    see(el, x.o * clamp(1 + (x.y - pad.t) / 10) * clamp(1 + (base - x.y) / 10));
  });
  const namesIn = keyed(names, (x) => NS('text', { 'text-anchor': x.anchor }, x.text), (el, x) => {
    set(el, { x: x.x, y: foot });
    see(el, x.o * clamp(1 + (x.x - pad.l) / 16) * clamp(1 + (W - pad.r - x.x) / 16));
  });
  const refIn = keyed(aim, (x) => NS('g', {}, NS('line', { class: 'ref', x2: W - pad.r }), NS('text', { class: 'strong', x: pad.l }, x.text)), (el, x) => {
    set(el.firstChild, { x1: mix(W - pad.r, pad.l, x.q), y1: x.y, y2: x.y });
    if (el.lastChild.textContent !== x.text) el.lastChild.textContent = x.text;
    const up = clamp(x.q * 2); // the name comes down on it
    set(el.lastChild, { y: x.y - above - 14 * (1 - up) });
    see(el.lastChild, up);
  });
  return {
    grid, names, aim,
    paint(s, X, Y) {
      ticksIn(s.ticks.map((x) => ({ ...x, y: Y(x.at) })));
      namesIn(s.marks.map((x) => ({ ...x, x: X(x.at) })));
      refIn(s.ref?.q ? [{ ...s.ref, key: 'ref', y: Y(s.ref.v) }] : []);
    },
  };
}

/** Calls draw(width) now and whenever the space changes. */
function responsive(box, draw) {
  let last = 0;
  new ResizeObserver(([e]) => { const w = Math.floor(e.contentRect.width); if (w && w !== last) { last = w; draw(w); } }).observe(box);
}
/** The space of a chart, at its full height from the start so nothing below it jumps. `eye` is a point well inside: when that is seen, so is the chart. */
function space(height) {
  const eye = h('i', { class: 'chart-eye', 'aria-hidden': 'true' });
  return { eye, box: h('div', { class: 'chart', style: { 'min-height': `${height}px` } }, eye) };
}

const fine = matchMedia('(hover: hover) and (pointer: fine)');
/**
 * The glass label that says what you point at. It pops up, then glides from point to point on a spring, and leans the way it goes until it stops.
 * follow(x) moves what goes along with it, follow(null) puts that away.
 */
function tipBox(box, follow = () => {}) {
  const tip = lens(h('div', { class: 'tip', hidden: true }), { band: 12, bend: 22 });
  box.append(tip);
  const at = { x: 0, y: 0, side: 0, vx: 0, vy: 0, vside: 0 }; // `side` is how far it stands beside the point
  let to = at;
  let size = null;
  let job = 0;
  let then = 0;
  let leaving = null;
  const put = () => {
    tip.style.translate = `${clamp(at.x + at.side - size.w / 2, 0, size.most).toFixed(1)}px ${at.y.toFixed(1)}px`;
    tip.style.rotate = `${clamp(at.vx / 320, -5, 5).toFixed(2)}deg`;
    follow(at.x);
  };
  const halt = () => { cancelAnimationFrame(job); job = 0; };
  const rest = () => { halt(); Object.assign(at, to, { vx: 0, vy: 0, vside: 0 }); put(); };
  const step = (now) => {
    job = 0;
    if (!tip.isConnected) return;
    const dt = Math.min(0.032, (now - then) / 1000) / 4;
    then = now;
    for (let i = 0; i < 4; i++) for (const k of ['x', 'y', 'side']) { at[`v${k}`] += ((to[k] - at[k]) * 1500 - at[`v${k}`] * 66) * dt; at[k] += at[`v${k}`] * dt; }
    if (Math.hypot(to.x - at.x, to.y - at.y, to.side - at.side) < 0.3 && Math.hypot(at.vx, at.vy, at.vside) < 6) { rest(); return; }
    put();
    job = requestAnimationFrame(step);
  };
  const gone = () => { tip.hidden = true; leaving?.cancel(); leaving = null; };
  return {
    show(x, y, head, rows) {
      tip.replaceChildren(h('span', {}, head), ...rows.map((r) => h('div', {}, h('b', {}, r.value), r.name && ' ', r.name && h('span', {}, r.name))));
      const pop = tip.hidden;
      tip.hidden = false;
      leaving?.cancel();
      leaving = null;
      const w = tip.offsetWidth;
      size = { w, most: Math.max(0, box.clientWidth - w) };
      // It stands on the point, or beside it where that would take it out of the chart.
      const tall = tip.offsetHeight;
      const above = y - tall - 12;
      const side = w / 2 + 16;
      to = above >= -4 ? { x, y: above, side: 0 } : { x, y: Math.max(-4, y - tall / 2), side: x + side + w / 2 <= box.clientWidth ? side : -side };
      if (pop) play(tip, [{ scale: 0.6, opacity: 0 }, { opacity: 1, offset: 0.25 }, { scale: 1 }], { ms: 380, ease: EASE.land });
      if (pop || still() || !fine.matches) { rest(); return; }
      if (!job) { then = performance.now(); job = requestAnimationFrame(step); }
    },
    hide() {
      if (tip.hidden || leaving) return;
      halt();
      follow(null);
      leaving = play(tip, [{}, { scale: 0.85, opacity: 0 }], { ms: 110, ease: EASE.leave, fill: 'both' });
      if (leaving) leaving.onfinish = gone; else gone();
    },
  };
}

const tableView = (head, rows) => h('details', { class: 'data' }, h('summary', {}, 'Show all data'),
  h('div', { class: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, head.map((t, i) => h('th', { scope: 'col', class: i && 'r' }, t)))),
    h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c, i) => (i ? h('td', { class: 'r' }, c) : h('th', { scope: 'row' }, c)))))))));

/** The line chart somebody tapped, until they tap somewhere else. */
let tapped = null;
document.addEventListener('pointerdown', (e) => { if (tapped && !tapped.on.contains(e.target)) { tapped.hide(); tapped = null; } }, { passive: true });

/** The points of a line on the screen, as far as it has come, and its dot on the tip. */
function drawLine(line, dot, l, s, X, Y) {
  const pts = cut(l.pts, s.a, l.end);
  set(line, { points: pts.map((p) => `${X(p.day).toFixed(2)},${Y(p.y).toFixed(2)}`).join(' ') });
  dot.style.display = pts.length ? '' : 'none';
  if (pts.length) set(dot, { cx: X(pts.at(-1).day), cy: Y(pts.at(-1).y) });
  dot.style.transform = l.k === 1 ? '' : `scale(${l.k.toFixed(3)})`;
}
const lineParts = (color, width) => [
  NS('polyline', { fill: 'none', stroke: color, 'stroke-width': width, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }),
  NS('circle', { class: 'tip-dot', r: 5, fill: color, stroke: '#fff', 'stroke-width': 2 })];

/**
 * Lines over time on one axis.
 * series: [{name, color, points: [{date, y}], dots: true for loose points without a line}]
 * ref: {value, label} draws the dashed target line. format(y) gives the text for a value.
 * name tells this chart from others when the screen is drawn again.
 */
export function lineChart({ label, series, ref, format, today, height = 260, table = true, name = series.map((s) => s.name).join() }) {
  const { box, eye } = space(height);
  const wrap = h('div', { class: 'stack-s' }, series.length > 1 && h('div', { class: 'key' }, series.map((s) => h('span', { class: `tag${s.dots ? ' dots' : ''}`, style: { '--c': s.color } }, s.name))), box);
  const dates = [...new Set(series.flatMap((s) => s.points.map((p) => p.date)))].sort();
  if (!dates.length) { box.style.minHeight = ''; return wrap; }
  const ys = series.flatMap((s) => s.points.map((p) => p.y)).concat(ref ? [ref.value] : []);
  const [low, high] = [Math.min(...ys), Math.max(...ys)];
  const flat = low === high ? 1 : 0; // room above and below a line that stays the same
  const tk = ticks(low - flat, high + flat, 4, 0.1); // the labels have one decimal
  const span = Math.max(1, daysBetween(dates[0], dates.at(-1)));
  const years = dates[0].slice(0, 4) !== today.slice(0, 4); // then the dates have a year behind them and need more room
  const lookup = series.map((s) => new Map(s.points.map((p) => [p.date, p.y])));
  const one = dates.length === 1; // one date stands in the middle
  const a = dayOf(dates[0]) - (one ? 0.5 : 0);
  const data = {
    a, b: a + span, lo: tk[0], hi: tk.at(-1),
    ticks: tk.map((v) => ({ key: v, at: v, text: format(v, true), o: 1 })),
    ref: ref ? { v: ref.value, text: ref.label, q: 1 } : null,
    lines: series.map((s) => { const pts = s.points.map((p) => ({ day: dayOf(p.date), y: p.y, k: 1 })); return { dots: s.dots, pts, end: pts.at(-1)?.day ?? a, k: 1 }; }),
  };
  let svg = null;
  const landed = () => svg.querySelectorAll('.tip-dot').forEach((dot) => { const r = dot.getBoundingClientRect(); chalk(r.x + r.width / 2, r.bottom, { count: 9, reach: 24 }); });
  const draw = stage(`line ${name}`, box, data, { nothing: noLines, way: lineWay, landed, eye });
  let follow = () => {};
  const tip = tipBox(box, (x) => follow(x));

  responsive(box, (W) => {
    const pad = { l: 5, r: 46, t: 14, b: 28 };
    const inner = W - pad.l - pad.r;
    const XY = (s) => [(day) => pad.l + ((day - s.a) / (s.b - s.a)) * inner, (v) => pad.t + (1 - (v - s.lo) / (s.hi - s.lo || 1)) * (height - pad.t - pad.b)];
    const [X, Y] = XY(data);
    const every = Math.max(1, Math.ceil(span / (years ? Math.max(1, Math.floor(inner / 130)) : Math.max(2, Math.floor(W / 110)))));
    const marks = [];
    for (let i = 0; i <= (one ? 0 : span); i += every) {
      const day = dayOf(dates[0]) + i;
      const anchor = one ? 'middle' : i ? (X(day) > W - (years ? 46 : 34) ? 'end' : 'middle') : 'start';
      marks.push({ key: `${day} ${anchor}`, at: day, anchor, text: dateShort(addDays(dates[0], i), today), o: 1 });
    }
    const f = frame({ W, pad, base: height - pad.b, foot: height - 8, above: 7 });
    const cross = NS('line', { class: 'axis cross', y1: pad.t, y2: height - pad.b });
    const parts = series.map((s) => {
      if (!s.dots) { const [line, dot] = lineParts(s.color, 2.5); return { els: [line, dot], put: (l, sc, x, y) => drawLine(line, dot, l, sc, x, y) }; }
      const g = NS('g');
      const put = keyed(g, () => NS('circle', { class: 'dot', fill: s.color }), (el, p) => set(el, { cx: p.x, cy: p.y, r: 3 * p.k }));
      return { els: [g], get: put.get, put: (l, sc, x, y) => put(l.pts.map((p) => ({ key: p.day, x: x(p.day), y: y(p.y), k: p.k * clamp(1 + (x(p.day) - pad.l) / 8) })).filter((p) => p.k > 0)) };
    });
    // A ring marks the point on each line and runs along it when you go to the next one.
    const rings = series.filter((s) => !s.dots && s.points.length).map((s) => ({ el: NS('circle', { class: 'ring', r: 6, stroke: s.color }), track: s.points.map((p) => ({ day: X(dayOf(p.date)), y: Y(p.y) })) }));
    const next = NS('svg', { viewBox: `0 0 ${W} ${height}`, height, role: 'img', 'aria-label': label, tabindex: 0 },
      f.grid, f.names, f.aim, cross, parts.map((p) => p.els), rings.map((r) => r.el),
      NS('rect', { class: 'hit', x: pad.l, y: 0, width: Math.max(0, inner), height }));
    const lit = new Set();
    const light = (day) => {
      lit.forEach((el) => el.classList.remove('at'));
      lit.clear();
      if (day != null) parts.forEach((p) => { const el = p.get?.(day); if (el) { el.classList.add('at'); lit.add(el); } });
    };
    follow = (x) => {
      next.classList.toggle('on', x != null);
      if (x == null) { light(null); return; }
      set(cross, { x1: x, x2: x });
      for (const { el, track } of rings) { const cx = clamp(x, track[0].day, track.at(-1).day); set(el, { cx, cy: on(track, cx) }); }
    };
    let at = dates.length - 1;
    const show = (i) => {
      at = clamp(i, 0, dates.length - 1);
      const d = dates[at];
      const rows = series.map((s, k) => ({ name: s.name, y: lookup[k].get(d) })).filter((r) => r.y != null);
      light(dayOf(d));
      tip.show(X(dayOf(d)), Math.min(...rows.map((r) => Y(r.y))), dateFull(d), rows.map((r) => ({ value: format(r.y), name: series.length > 1 ? r.name : '' })));
    };
    const spots = dates.map((d) => X(dayOf(d)));
    // A finger that taps doesn't move, and lifting it isn't leaving: what it showed stays until you tap somewhere else.
    for (const type of ['pointerdown', 'pointermove']) next.addEventListener(type, (e) => {
      const x = e.clientX - next.getBoundingClientRect().left;
      let best = 0;
      spots.forEach((s, i) => { if (Math.abs(s - x) < Math.abs(spots[best] - x)) best = i; });
      if (best !== at || !next.classList.contains('on')) show(best);
    });
    next.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') tip.hide(); else tapped = { on: next, hide: tip.hide }; });
    next.addEventListener('focus', () => { if (next.matches(':focus-visible')) show(at); });
    next.addEventListener('blur', tip.hide);
    next.addEventListener('keydown', (e) => { const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (step) { e.preventDefault(); show(at + step); } });
    if (svg) { tip.hide(); svg.replaceWith(next); } else box.prepend(next);
    svg = next;
    draw(next, { ...data, marks }, (s) => {
      const [x, y] = XY(s);
      f.paint(s, x, y);
      parts.forEach((p, i) => p.put(s.lines[i], s, x, y));
    });
  });
  if (table) wrap.append(tableView(['Date', ...series.map((s) => s.name)], [...dates].reverse().map((d) => [dateFull(d), ...lookup.map((m) => (m.has(d) ? format(m.get(d)) : '–'))])));
  return wrap;
}

/** Columns for one measure. `by` names the first table column; `whole` keeps the axis to whole numbers. items: [{label, value, full}] where full is the longer name used in the tooltip and table. */
export function barChart({ label, items, color, ref, format, measure, by = 'Week', whole = false, height = 200, name = measure }) {
  const { box, eye } = space(height);
  const tip = tipBox(box);
  const tk = ticks(0, Math.max(1, ref?.value ?? 0, ...items.map((i) => i.value ?? 0)), 3, whole ? 1 : 0);
  const data = {
    hi: tk.at(-1),
    ticks: tk.map((v) => ({ key: v, at: v, axis: !v, text: format(v, true), o: 1 })),
    ref: ref ? { v: ref.value, text: ref.label, q: 1 } : null,
    bars: items.map((it, i) => ({ key: it.label, at: i, v: it.value ?? 0 })),
  };
  const draw = stage(`bars ${name}`, box, data, { nothing: noBars, way: barWay, eye });
  let svg = null;
  responsive(box, (W) => {
    const pad = { l: 0, r: 42, t: 18, b: 26 };
    const slot = (W - pad.l - pad.r) / items.length;
    const bw = Math.min(24, slot * 0.64);
    const base = height - pad.b;
    const X = (i) => pad.l + slot * (i + 0.5);
    const YFor = (hi) => (v) => pad.t + (1 - v / hi) * (base - pad.t);
    const Y = YFor(data.hi);
    const skip = Math.ceil(52 / slot);
    const marks = items.map((it, i) => ({ key: it.label, at: i, anchor: 'middle', text: it.label, o: 1 })).filter((m) => (items.length - 1 - m.at) % skip === 0);
    const f = frame({ W, pad, base, foot: height - 6, above: 6 });
    const columns = NS('g');
    const bars = keyed(columns, () => NS('path', { class: 'bar', fill: color }), (el, b) => {
      const y = b.y(b.v);
      const cx = X(b.at);
      const r = Math.min(6, base - y, bw / 2);
      set(el, { d: `M${cx - bw / 2} ${base}V${y + r}q0 ${-r} ${r} ${-r}h${bw - 2 * r}q${r} 0 ${r} ${r}V${base}z` });
    });
    /** The column you point at stands out and the others step back. */
    const pick = (key) => {
      columns.querySelector('.at')?.classList.remove('at');
      const el = key != null && bars.get(key);
      columns.classList.toggle('pick', Boolean(el));
      if (el) el.classList.add('at');
    };
    const next = NS('svg', { viewBox: `0 0 ${W} ${height}`, height, role: 'group', 'aria-label': label }, f.grid, columns, f.names,
      items.map((it, i) => {
        const say = () => { pick(it.label); tip.show(X(i), Y(it.value ?? 0), it.full ?? it.label, [{ value: it.value == null ? 'Nothing logged' : format(it.value) }]); };
        const hush = () => { pick(null); tip.hide(); };
        return NS('rect', { class: 'hit', x: X(i) - slot / 2, y: 0, width: slot, height: base, tabindex: 0, role: 'img', 'aria-label': `${it.full ?? it.label}: ${it.value == null ? 'nothing logged' : format(it.value)}`, onpointerenter: say, onpointerleave: hush, onfocus: say, onblur: hush });
      }), f.aim);
    if (svg) { tip.hide(); svg.replaceWith(next); } else box.prepend(next);
    svg = next;
    draw(next, { ...data, marks }, (s) => {
      const y = YFor(s.hi);
      f.paint(s, X, y);
      bars(s.bars.filter((b) => b.v > 0).map((b) => ({ ...b, y })));
    });
  });
  return h('div', { class: 'stack-s' }, box, tableView([by, measure], [...items].reverse().map((i) => [i.full ?? i.label, i.value == null ? '–' : format(i.value)])));
}

/** Small lines have no dates. This finds the old values among the new ones, so a new one makes the line longer and a longer time zooms out. */
function align(was, is) {
  const old = was.lines[0].pts;
  const now = is.lines[0].pts;
  let best = [0, null];
  for (let by = 1 - old.length; by < now.length; by++) {
    let hits = 0;
    old.forEach((p, i) => { const n = now[i + by]; if (n) hits += n.y === p.y ? 1 : i + by === now.length - 1 || i === old.length - 1 ? 0 : -Infinity; });
    if (hits > best[0]) best = [hits, by];
  }
  const rate = best[1] == null ? (is.b - is.a) / (was.b - was.a) : 1;
  const move = (day) => (rate === 1 ? day + (best[1] ?? 0) : is.a + (day - was.a) * rate);
  return { ...was, a: move(was.a), b: move(was.b), lines: was.lines.map((l) => ({ ...l, end: move(l.end), pts: l.pts.map((p) => ({ ...p, day: move(p.day) })) })) };
}

/** A small line with no axes, for cards. Needs two points or more. `name` is what the label says before its numbers. */
export function sparkline(points, color, label, name = label.split(',')[0].replace(/\d+/g, '')) {
  const lo = Math.min(...points);
  const hi = Math.max(...points);
  const [line, dot] = lineParts(color, 2);
  const svg = NS('svg', { class: 'spark', viewBox: '0 0 240 56', role: 'img', 'aria-label': label, style: 'width:100%;max-width:320px' }, line, dot);
  const flat = hi === lo ? 0.5 : 0;
  const is = { a: 0, b: points.length - 1, lo: lo - flat, hi: hi + flat, ticks: [], marks: [], ref: null, lines: [{ end: points.length - 1, k: 1, pts: points.map((y, day) => ({ day, y, k: 1 })) }] };
  stage(`spark ${name}`, svg, points, { nothing: noLines, way: (was, now, opening) => lineWay(opening ? was : align(was, now), now, opening) })(svg, is,
    (s) => drawLine(line, dot, s.lines[0], s, (day) => 6 + ((day - s.a) / (s.b - s.a)) * 226, (v) => 8 + (1 - (v - s.lo) / (s.hi - s.lo)) * 40));
  return svg;
}

/** The goal as a barbell: ten plates, one for every tenth of the way. For a habit goal, one plate per week. */
export function barbell(status, label) {
  const sizes = [100, 100, 90, 90, 80, 80, 68, 68, 56, 56];
  const bar = h('div', { class: 'barbell', role: 'img', 'aria-label': label });
  sizes.forEach((s, i) => {
    const habit = status.kind === 'maintain';
    const loaded = habit ? Boolean(status.weeks?.[i]) : i < status.plates;
    const part = habit || loaded || i !== status.plates ? 0 : status.fraction * 10 - status.plates;
    bar.append(h('div', { class: `plate${loaded ? ' loaded' : ''}`, style: { height: `${s}px`, '--i': i } }, part > 0.04 && h('i', { style: { '--fill': part.toFixed(2) } })));
  });
  return bar;
}

/** Seven days on a bar: weighed, ate on target, trained. */
export function weekBar(week, today, pick) {
  const parts = (d) => [[d.weighed, 'is-body', 'weighed'], [d.onTarget, 'is-food', 'ate on target'], [d.trained, 'is-training', 'trained']].filter((x) => x[0]);
  return h('div', { class: 'stack' },
    h('div', { class: 'week' }, week.map((d) => {
      const did = parts(d);
      const what = `${dateLong(d.date)}: ${d.date > today ? 'not here yet' : did.length ? did.map((x) => x[2]).join(', ') : 'nothing logged'}`;
      const inner = [h('span', { class: 'week-bar', 'aria-hidden': 'true' }, did.map((x) => h('i', { class: x[1] }))), h('span', { class: 'small' }, weekdayShort(d.date))];
      const cls = `week-day${d.date === today ? ' today' : ''}`;
      return pick && d.date <= today ? h('button', { type: 'button', class: cls, 'aria-label': what, title: what, onclick: () => pick(d.date) }, inner) : h('div', { class: cls, role: 'img', 'aria-label': what }, inner);
    })),
    h('div', { class: 'key' }, h('span', { class: 'tag is-body' }, 'Weighed'), h('span', { class: 'tag is-food' }, 'Ate within 10% of target'), h('span', { class: 'tag is-training' }, 'Trained')));
}

/** A bar filled as far as the target is met. The parent sets the colour with is-food, is-body or is-training. */
export const meter = (name, value, target, suffix = 'g') => h('span', { class: 'meter', role: 'meter', 'aria-label': name, 'aria-valuenow': Math.round(value), 'aria-valuemin': 0, 'aria-valuemax': target, 'aria-valuetext': `${Math.round(value)} of ${target} ${suffix}` }, h('i', { style: { '--v': (value / target).toFixed(3) } }));

/** "Carbs ▓▓▓░░ 96 / 150 g" */
export function meterRow(name, value, target, suffix = 'g') {
  const v = Math.round(value);
  return h('div', { class: 'macro' }, h('span', {}, name),
    target ? meter(name, value, target, suffix) : h('span', {}),
    h('span', { class: 'num' }, target ? `${v} / ${target} ${suffix}` : `${v} ${suffix}`));
}
