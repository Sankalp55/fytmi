// Charts, drawn as SVG at the size they are shown so text stays readable. Every chart has a table with the same numbers.
import { h, dateShort, dateFull, daysBetween, addDays, weekdayShort, dateLong } from './ui.js';

const NS = (tag, attrs, ...kids) => h(tag, attrs, ...kids);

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

/** Calls draw(width) now and whenever the space changes. */
function responsive(box, draw) {
  let last = 0;
  new ResizeObserver(([e]) => { const w = Math.floor(e.contentRect.width); if (w && w !== last) { last = w; draw(w); } }).observe(box);
}

function tipBox(box) {
  const tip = h('div', { class: 'tip', hidden: true });
  box.append(tip);
  return {
    show(x, y, head, rows) {
      tip.replaceChildren(h('span', {}, head), ...rows.map((r) => h('div', {}, h('b', {}, r.value), r.name && ' ', r.name && h('span', {}, r.name))));
      tip.hidden = false;
      const w = tip.offsetWidth;
      tip.style.left = `${Math.max(0, Math.min(box.clientWidth - w, x - w / 2))}px`;
      tip.style.top = `${Math.max(0, y - tip.offsetHeight - 12)}px`;
    },
    hide() { tip.hidden = true; },
  };
}

const tableView = (head, rows) => h('details', { class: 'data' }, h('summary', {}, 'Show as a table'),
  h('div', { class: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, head.map((t, i) => h('th', { scope: 'col', class: i && 'r' }, t)))),
    h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c, i) => (i ? h('td', { class: 'r' }, c) : h('th', { scope: 'row' }, c)))))))));

/**
 * Lines over time on one axis.
 * series: [{name, color, points: [{date, y}], dots: true for loose points without a line}]
 * ref: {value, label} draws the dashed target line. format(y) gives the text for a value.
 */
export function lineChart({ label, series, ref, format, today, height = 260, table = true }) {
  const box = h('div', { class: 'chart' });
  const wrap = h('div', { class: 'stack-s' }, series.length > 1 && h('div', { class: 'key' }, series.map((s) => h('span', { class: `tag${s.dots ? ' dots' : ''}`, style: { '--c': s.color } }, s.name))), box);
  const dates = [...new Set(series.flatMap((s) => s.points.map((p) => p.date)))].sort();
  if (!dates.length) return wrap;
  const ys = series.flatMap((s) => s.points.map((p) => p.y)).concat(ref ? [ref.value] : []);
  const tk = ticks(Math.min(...ys), Math.max(...ys), 4, 0.1); // the labels have one decimal
  const lo = tk[0];
  const hi = tk.at(-1);
  const span = Math.max(1, daysBetween(dates[0], dates.at(-1)));
  const years = dates[0].slice(0, 4) !== today.slice(0, 4); // then the dates have a year behind them and need more room
  const lookup = series.map((s) => new Map(s.points.map((p) => [p.date, p.y])));
  const tip = tipBox(box);
  let svg = null;

  responsive(box, (W) => {
    const pad = { l: 46, r: 14, t: 14, b: 28 };
    const X = (d) => pad.l + (dates.length === 1 ? 0.5 : daysBetween(dates[0], d) / span) * (W - pad.l - pad.r);
    const Y = (v) => pad.t + (1 - (v - lo) / (hi - lo || 1)) * (height - pad.t - pad.b);
    const every = Math.max(1, Math.ceil(span / (years ? Math.max(1, Math.floor((W - pad.l - pad.r) / 130)) : Math.max(2, Math.floor(W / 110)))));
    const xs = [];
    for (let i = 0; i <= (dates.length > 1 ? span : 0); i += every) xs.push(addDays(dates[0], i));
    const cross = NS('line', { class: 'axis', y1: pad.t, y2: height - pad.b, visibility: 'hidden' });
    const next = NS('svg', { viewBox: `0 0 ${W} ${height}`, height, role: 'img', 'aria-label': label, tabindex: 0 },
      tk.map((v) => [NS('line', { class: 'grid', x1: pad.l, x2: W - pad.r, y1: Y(v), y2: Y(v) }), NS('text', { x: pad.l - 8, y: Y(v) + 4, 'text-anchor': 'end' }, format(v, true))]),
      xs.map((d, i) => NS('text', { x: X(d), y: height - 8, 'text-anchor': dates.length === 1 ? 'middle' : i ? (X(d) > W - (years ? 46 : 34) ? 'end' : 'middle') : 'start' }, dateShort(d, today))),
      ref && [NS('line', { class: 'ref', x1: pad.l, x2: W - pad.r, y1: Y(ref.value), y2: Y(ref.value) }), NS('text', { class: 'strong', x: W - pad.r, y: Y(ref.value) - 7, 'text-anchor': 'end' }, ref.label)],
      cross,
      series.map((s) => (s.dots
        ? s.points.map((p) => NS('circle', { cx: X(p.date), cy: Y(p.y), r: 3, fill: s.color, 'fill-opacity': 0.45 }))
        : [NS('polyline', { points: s.points.map((p) => `${X(p.date)},${Y(p.y)}`).join(' '), fill: 'none', stroke: s.color, 'stroke-width': 2.5, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }),
          s.points.length && NS('circle', { cx: X(s.points.at(-1).date), cy: Y(s.points.at(-1).y), r: 5, fill: s.color, stroke: '#fff', 'stroke-width': 2 })])),
      NS('rect', { class: 'hit', x: pad.l, y: 0, width: Math.max(0, W - pad.l - pad.r), height }));
    let at = dates.length - 1;
    const show = (i) => {
      at = Math.max(0, Math.min(dates.length - 1, i));
      const d = dates[at];
      const rows = series.map((s, k) => ({ name: s.name, y: lookup[k].get(d) })).filter((r) => r.y != null);
      cross.setAttribute('x1', X(d)); cross.setAttribute('x2', X(d)); cross.setAttribute('visibility', 'visible');
      tip.show(X(d), Math.min(...rows.map((r) => Y(r.y))), dateFull(d), rows.map((r) => ({ value: format(r.y), name: series.length > 1 ? r.name : '' })));
    };
    const hide = () => { cross.setAttribute('visibility', 'hidden'); tip.hide(); };
    next.addEventListener('pointermove', (e) => {
      const x = e.clientX - next.getBoundingClientRect().left;
      let best = 0;
      dates.forEach((d, i) => { if (Math.abs(X(d) - x) < Math.abs(X(dates[best]) - x)) best = i; });
      show(best);
    });
    next.addEventListener('pointerleave', hide);
    next.addEventListener('focus', () => { if (next.matches(':focus-visible')) show(at); });
    next.addEventListener('blur', hide);
    next.addEventListener('keydown', (e) => { const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (step) { e.preventDefault(); show(at + step); } });
    if (svg) svg.replaceWith(next); else box.prepend(next);
    svg = next;
  });
  if (table) wrap.append(tableView(['Date', ...series.map((s) => s.name)], [...dates].reverse().map((d) => [dateFull(d), ...lookup.map((m) => (m.has(d) ? format(m.get(d)) : '–'))])));
  return wrap;
}

/** Columns for one measure. `by` names the first table column; `whole` keeps the axis to whole numbers. items: [{label, value, full}] where full is the longer name used in the tooltip and table. */
export function barChart({ label, items, color, ref, format, measure, by = 'Week', whole = false, height = 200 }) {
  const box = h('div', { class: 'chart' });
  const tip = tipBox(box);
  const tk = ticks(0, Math.max(1, ref?.value ?? 0, ...items.map((i) => i.value ?? 0)), 3, whole ? 1 : 0);
  const hi = tk.at(-1);
  let svg = null;
  responsive(box, (W) => {
    const pad = { l: 46, r: 6, t: 18, b: 26 };
    const slot = (W - pad.l - pad.r) / items.length;
    const bw = Math.min(24, slot * 0.64);
    const Y = (v) => pad.t + (1 - v / hi) * (height - pad.t - pad.b);
    const base = height - pad.b;
    const skip = Math.ceil(52 / slot);
    const next = NS('svg', { viewBox: `0 0 ${W} ${height}`, height, role: 'group', 'aria-label': label },
      tk.map((v) => [NS('line', { class: v ? 'grid' : 'axis', x1: pad.l, x2: W - pad.r, y1: Y(v), y2: Y(v) }), NS('text', { x: pad.l - 8, y: Y(v) + 4, 'text-anchor': 'end' }, format(v, true))]),
      items.map((it, i) => {
        const cx = pad.l + slot * (i + 0.5);
        const y = Y(it.value ?? 0);
        const r = Math.min(4, base - y, bw / 2);
        const say = () => tip.show(cx, y, it.full ?? it.label, [{ value: it.value == null ? 'Nothing logged' : format(it.value) }]);
        return [
          it.value > 0 && NS('path', { d: `M${cx - bw / 2} ${base}V${y + r}q0 ${-r} ${r} ${-r}h${bw - 2 * r}q${r} 0 ${r} ${r}V${base}z`, fill: color }),
          (items.length - 1 - i) % skip === 0 && NS('text', { x: cx, y: height - 6, 'text-anchor': 'middle' }, it.label),
          NS('rect', { class: 'hit', x: cx - slot / 2, y: 0, width: slot, height: base, tabindex: 0, role: 'img', 'aria-label': `${it.full ?? it.label}: ${it.value == null ? 'nothing logged' : format(it.value)}`, onpointerenter: say, onpointerleave: () => tip.hide(), onfocus: say, onblur: () => tip.hide() }),
        ];
      }),
      ref && [NS('line', { class: 'ref', x1: pad.l, x2: W - pad.r, y1: Y(ref.value), y2: Y(ref.value), 'pointer-events': 'none' }), NS('text', { class: 'strong', x: W - pad.r, y: Y(ref.value) - 6, 'text-anchor': 'end', 'pointer-events': 'none' }, ref.label)]);
    if (svg) svg.replaceWith(next); else box.prepend(next);
    svg = next;
  });
  return h('div', { class: 'stack-s' }, box, tableView([by, measure], [...items].reverse().map((i) => [i.full ?? i.label, i.value == null ? '–' : format(i.value)])));
}

/** A small line with no axes, for cards. Needs two points or more. */
export function sparkline(points, color, label) {
  const lo = Math.min(...points);
  const hi = Math.max(...points);
  const xy = points.map((v, i) => [6 + (i / (points.length - 1)) * 226, 8 + (hi === lo ? 0.5 : 1 - (v - lo) / (hi - lo)) * 40]);
  return NS('svg', { viewBox: '0 0 240 56', role: 'img', 'aria-label': label, style: 'width:100%;max-width:320px' },
    NS('polyline', { points: xy.map((p) => p.join()).join(' '), fill: 'none', stroke: color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }),
    NS('circle', { cx: xy.at(-1)[0], cy: xy.at(-1)[1], r: 5, fill: color, stroke: '#fff', 'stroke-width': 2 }));
}

/** The goal as a barbell: ten plates, one for every tenth of the way. For a habit goal, one plate per week. */
export function barbell(status, label, fresh = false) {
  const sizes = [100, 100, 90, 90, 80, 80, 68, 68, 56, 56];
  const bar = h('div', { class: `barbell${fresh ? ' fresh' : ''}`, role: 'img', 'aria-label': label });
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
