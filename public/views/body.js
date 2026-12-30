import { h, api, toast, weight, weightNumber, length, number, dateShort, dateLong, weekdayShort, addDays, choices, iconButton } from '../lib/ui.js';
import { lineChart, sparkline } from '../lib/charts.js';
import { weightDialog, measureDialog, MEASURES } from '../lib/forms.js';
import { play, still, EASE } from '../lib/motion.js';

const RANGES = [['4w', '4 weeks'], ['3m', '3 months'], ['1y', '1 year'], ['all', 'All']];
const DAYS = { '4w': 28, '3m': 91, '1y': 365 };
const PAST = { '4w': 'the last 4 weeks', '3m': 'the last 3 months', '1y': 'the last year' };
const FIRST_ROWS = 14;
let showAll = false;

/** Always one decimal, so a column of weights lines up. */
const oneDecimal = (kg) => Number(weightNumber(kg)).toFixed(1); // rounded as everywhere else, with a zero to line up
const inColumn = (kg) => [oneDecimal(kg), h('span', { class: 'body-unit' }, ' kg')];
const measure = (key, n) => (key === 'body_fat' ? `${number(n, 1)}%` : length(n));
/** ["3.2 kg", "down"], or null when it rounds to no change. */
function moved(diff, show) {
  const amount = show(Math.abs(diff));
  return parseFloat(amount) ? [amount, diff < 0 ? 'down' : 'up'] : null;
}
const fact = (name, change, after = '') => h('div', { class: 'body-fact' }, h('dt', { class: 'muted' }, name),
  h('dd', {}, change ? [h('span', { class: 'big' }, change[0]), ` ${change[1]}${after}`] : h('span', { class: 'big' }, 'No change')));

/** The table under "Show each entry" rolls out from under its name, and back in. */
function rollsOut(details) {
  const [name, box] = details.children;
  let closing = false;
  name.addEventListener('click', (e) => {
    if (still()) return;
    e.preventDefault();
    const from = details.open ? box.offsetHeight : 0; // it may be on its way still
    closing = details.open && !closing;
    details.toggleAttribute('data-closing', closing); // a redraw meanwhile leaves it closed
    details.open = true;
    box.getAnimations().forEach((a) => a.cancel());
    const to = closing ? 0 : box.offsetHeight;
    const a = play(box, [{ height: `${from}px`, overflow: 'hidden' }, { height: `${to}px`, overflow: 'hidden' }], { ms: closing ? 240 : 420, ease: closing ? 'cubic-bezier(.4, 0, .6, 1)' : EASE.out, fill: closing ? 'both' : 'backwards' });
    if (closing) a.onfinish = () => { details.open = closing = false; details.removeAttribute('data-closing'); a.cancel(); };
    else play(box.firstChild, [{ transform: 'translateY(-28px)' }, { transform: 'none' }], { ms: 460, ease: EASE.land });
  });
  return details;
}

let removed = 0;
async function removeWeight(w, ctx) {
  // The next day moves up under the pointer, so the second half of a double-click would delete that one too.
  if (Date.now() - removed < 500) return;
  removed = Date.now();
  try {
    const id = w.id ?? (await api('GET', `/api/day?date=${w.date}`)).weight?.id;
    if (!id) { ctx.refresh(); return; }
    const r = await api('DELETE', `/api/weights/${id}`);
    toast(r.label, { change: r.change, deleted: true });
    ctx.refresh();
  } catch (e) { toast(e.message); }
}

function weightCard({ all, shown, range, setRange, empty }, ctx) {
  const { goal, status, today } = ctx.state;
  const add = () => weightDialog({ today, last: all.at(-1)?.kg });
  const title = h('h2', { class: 'tag' }, 'Weight');
  if (!all.length) {
    return h('section', { class: 'card is-body' }, title, h('p', { class: 'empty' }, 'Your weight and its trend go here. Add your first weigh-in to start.'),
      h('div', {}, h('button', { type: 'button', class: `btn${empty ? ' main-action' : ''}`, onclick: add }, 'Add weight')));
  }
  const last = all.at(-1);
  if (!shown.length) {
    return h('section', { class: 'card is-body' }, title, h('p', { class: 'empty' }, `No weigh-ins in ${PAST[range]}. Your last one was ${weight(last.kg)} on ${dateShort(last.date, today)}.`),
      h('div', {}, h('button', { type: 'button', class: 'btn', onclick: () => setRange('all') }, 'Show all weigh-ins')));
  }
  const first = shown[0];
  const target = ['lose', 'gain'].includes(goal?.kind) ? goal.target_kg : null;
  const points = (key) => shown.map((w) => ({ date: w.date, y: w[key] }));
  return h('section', { class: 'card is-body' }, title,
    h('div', { class: 'body-now' },
      h('div', { class: 'stack-s', style: { gap: '2px' } }, h('div', { class: 'muted' }, 'Trend weight'), h('div', {}, h('span', { class: 'huge' }, weightNumber(last.trend)), ' ', h('span', { class: 'unit' }, 'kg'))),
      h('dl', { class: 'body-facts' },
        // Measured on the numbers shown, as in the goal's sentence.
        shown.length > 1 && fact(`Since ${dateShort(first.date, today)}`, moved(Number(weightNumber(last.trend)) - Number(weightNumber(first.trend)), (n) => `${number(n, 1)} kg`)),
        status?.rate != null && fact('Pace, last 4 weeks', moved(status.rate, weight), ' a week'))),
    shown.length > 1
      ? h('div', { class: 'body-chart' }, lineChart({
        label: `Weight from ${dateShort(first.date, today)} to ${dateShort(last.date, today)}. The trend went from ${weight(first.trend)} to ${weight(last.trend)}. The same numbers are in the weigh-ins table below.`,
        series: [{ name: 'Trend', color: 'var(--body)', points: points('trend') }, { name: 'Weigh-ins', color: 'var(--body)', points: points('kg'), dots: true }],
        ref: target && { value: target, label: `Goal ${weight(target)}` },
        format: (v, axis) => (axis ? number(v, 1) : `${oneDecimal(v)} kg`), today, height: 280, table: false }))
      : h('p', { class: 'empty' }, all.length > 1 ? `Only one weigh-in in ${PAST[range]}. Choose a longer time to see the line.` : 'Add one more weigh-in and the line starts here.'),
    shown.length > 1 && h('p', { class: 'muted prose' }, 'Daily weight jumps around with water and food. The trend smooths that out.'));
}

function measurementsCard({ rows, from, range }, ctx) {
  const { today } = ctx.state;
  const title = h('h2', { class: 'tag' }, 'Measurements');
  const used = MEASURES.filter(([k]) => rows.some((r) => r[k] != null));
  if (!used.length) {
    return h('section', { class: 'card is-body' }, title, h('p', { class: 'empty' }, 'Waist, chest, hips, arm, thigh and body fat go here. Add the ones you want to follow.'),
      h('div', {}, h('button', { type: 'button', class: 'btn', onclick: () => measureDialog({ today }) }, 'Add measurements')));
  }
  const lines = used.map(([key, name]) => {
    const all = rows.filter((r) => r[key] != null);
    const shown = all.filter((r) => r.date >= from);
    return { key, name, all, shown, last: all.at(-1) };
  });
  const newest = rows.at(-1).date;
  // When every row starts on the same day, the column heading says it once.
  const starts = new Set(lines.filter((l) => l.shown.length > 1).map((l) => l.shown[0].date));
  const since = starts.size === 1 && `Since ${dateShort([...starts][0], today)}`;
  const change = ({ key, all, shown, last }) => {
    if (shown.length < 2) return h('span', { class: `muted${all.length > 1 ? ' body-few' : ''}` }, all.length === 1 ? 'First entry' : `${shown.length ? 'Only one' : 'None'} in ${PAST[range]}`);
    const m = moved(last[key] - shown[0][key], (n) => measure(key, n));
    return [m ? m.join(' ') : 'No change', !since && h('span', { class: 'muted small body-under' }, `since ${dateShort(shown[0].date, today)}`)];
  };
  return h('section', { class: 'card is-body' },
    h('div', { class: 'row between' }, title, h('span', { class: 'muted' }, `Last measured ${dateShort(newest, today)}`)),
    h('table', { class: 'body-measures' },
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, h('span', { class: 'sr' }, 'Measurement')), h('th', { scope: 'col', class: 'r' }, 'Latest'), h('th', { scope: 'col', class: 'r' }, since || 'Change'), h('th', { scope: 'col' }, h('span', { class: 'sr' }, 'Line')))),
      h('tbody', {}, lines.map((l) => h('tr', {}, h('th', { scope: 'row' }, l.name),
        h('td', { class: 'r' }, h('strong', {}, measure(l.key, l.last[l.key])), l.last.date !== newest && h('span', { class: 'muted small body-under' }, dateShort(l.last.date, today))),
        h('td', { class: 'r' }, change(l)),
        h('td', { class: 'body-spark' }, l.shown.length > 1 && sparkline(l.shown.map((r) => r[l.key]), 'var(--body)', `${l.name}, ${l.shown.length} entries from ${measure(l.key, l.shown[0][l.key])} to ${measure(l.key, l.last[l.key])}`)))))),
    rollsOut(h('details', { class: 'data' }, h('summary', {}, 'Show each entry'),
      h('div', { class: 'table-wrap body-entries' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Date'), used.map(([, name]) => h('th', { scope: 'col', class: 'r' }, name)), h('th', { scope: 'col' }, h('span', { class: 'sr' }, 'Change')))),
        h('tbody', {}, [...rows].reverse().filter((r) => r.date >= from).map((r) => h('tr', { 'data-id': `m${r.date}` }, h('th', { scope: 'row' }, dateShort(r.date, today)),
          used.map(([k]) => h('td', { class: 'r' }, r[k] == null ? '–' : measure(k, r[k]))),
          h('td', { class: 'body-actions' }, h('button', { type: 'button', class: 'btn quiet', 'aria-label': `Change measurements from ${dateLong(r.date)}`, onclick: () => measureDialog({ today, date: r.date, row: r }) }, 'Change'))))))))));
}

function historyCard(shown, ctx) {
  const { today } = ctx.state;
  const newest = [...shown].reverse();
  const notes = newest.some((w) => w.note);
  const row = (w) => h('tr', { 'data-id': `w${w.date}` },
    h('th', { scope: 'row' }, h('span', { class: 'body-weekday' }, `${weekdayShort(w.date)} `), dateShort(w.date, today)),
    h('td', { class: 'r' }, inColumn(w.kg)), h('td', { class: 'r muted body-trend' }, inColumn(w.trend)),
    notes && h('td', { class: `body-note${w.note ? '' : ' none'}` }, w.note),
    h('td', { class: 'body-actions' },
      h('button', { type: 'button', class: 'btn quiet', 'aria-label': `Change weight on ${dateLong(w.date)}`, onclick: () => weightDialog({ today, date: w.date, kg: w.kg }) }, 'Change'),
      iconButton('trash', `Delete weight on ${dateLong(w.date)}`, () => removeWeight(w, ctx))));
  const list = h('tbody', {});
  const box = h('div', { class: 'table-wrap body-history' }, h('table', { class: notes && 'with-notes' },
    h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Date'), h('th', { scope: 'col', class: 'r' }, 'Weight'), h('th', { scope: 'col', class: 'r' }, 'Trend'), notes && h('th', { scope: 'col', class: 'body-note' }, 'Note'), h('th', { scope: 'col' }, h('span', { class: 'sr' }, 'Change or delete')))),
    list));
  const fill = () => list.replaceChildren(...(showAll ? newest : newest.slice(0, FIRST_ROWS)).map(row));
  const words = () => (showAll ? `Show the latest ${FIRST_ROWS}` : `Show all ${newest.length}`);
  fill();
  /** More rows roll out under the last one, and the page stays where it is. */
  const toggle = (e) => {
    const button = e.currentTarget;
    showAll = !showAll;
    button.textContent = words();
    const tall = box.offsetHeight; // it may be on its way still
    box.getAnimations().forEach((a) => a.cancel());
    // Nobody sees more than one window of it move. The rest is there at once.
    const roll = (from, to, ms, ease) => play(box, [{ height: `${from}px`, overflow: 'hidden' }, { height: `${to}px`, overflow: 'hidden' }], { ms, ease });
    if (showAll) {
      fill();
      roll(tall, Math.min(box.offsetHeight, tall + innerHeight), 560, EASE.out);
      [...list.rows].slice(FIRST_ROWS, FIRST_ROWS + 16).forEach((tr, i) => play(tr, [{ transform: 'translateY(-22px)', opacity: 0 }, { transform: 'none', opacity: 1 }], { ms: 380, delay: 30 + i * 26, ease: EASE.land }));
      return;
    }
    const short = list.rows[FIRST_ROWS].getBoundingClientRect().top - box.getBoundingClientRect().top;
    const a = roll(Math.min(tall, short + 480), short, 280, 'cubic-bezier(.4, 0, .6, 1)');
    if (a) a.onfinish = fill; else fill();
    button.scrollIntoView({ block: 'nearest' });
  };
  return h('section', { class: 'card is-body' }, h('h2', { class: 'tag' }, 'Weigh-ins'), box,
    newest.length > FIRST_ROWS && h('div', {}, h('button', { type: 'button', class: 'btn', onclick: toggle }, words())));
}

export default {
  title: 'Body',
  async load() {
    const { weights, measurements } = await api('GET', '/api/progress');
    return { weights, measurements };
  },
  render({ weights, measurements }, ctx) {
    const { today } = ctx.state;
    if (ctx.fresh) showAll = false;
    // The chart is drawn a moment after the page, so on a redraw find the button you were on by its name.
    const held = !ctx.fresh && document.activeElement?.closest('.main button')?.getAttribute('aria-label');
    if (held) queueMicrotask(() => document.querySelector(`.main [aria-label="${CSS.escape(held)}"]`)?.focus({ preventScroll: true }));
    const asked = ctx.params.get('range');
    const range = RANGES.some(([v]) => v === asked) ? asked : '3m';
    const from = DAYS[range] ? addDays(today, -DAYS[range]) : '0000';
    const shown = weights.filter((w) => w.date >= from);
    const empty = !weights.length && !measurements.length;
    const setRange = async (v) => {
      await ctx.go(`/body?range=${v}`, { replace: true });
      document.querySelector('.body-range input:checked')?.focus({ preventScroll: true });
    };
    return h('div', { class: 'view' },
      h('div', { class: 'page-head' }, h('h1', {}, 'Body'),
        !empty && h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn', onclick: () => measureDialog({ today }) }, 'Add measurements'),
          h('button', { type: 'button', class: 'btn main-action', onclick: () => weightDialog({ today, last: weights.at(-1)?.kg }) }, 'Add weight'))),
      !empty && h('div', { class: 'body-range' }, choices('Time to show', 'range', RANGES, range, setRange)),
      weightCard({ all: weights, shown, range, setRange, empty }, ctx),
      measurementsCard({ rows: measurements, from, range }, ctx),
      shown.length > 0 && historyCard(shown, ctx));
  },
};
