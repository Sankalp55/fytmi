import { h, api, field, weight, weightNumber, number, unit, toUser, dateShort, weekdayShort } from '../lib/ui.js';
import { barChart, lineChart } from '../lib/charts.js';
import { setsText } from '../lib/forms.js';
import { workoutDialog } from '../lib/workout-form.js';
import { moment, play, still, whenSeen, chalk, EASE } from '../lib/motion.js';

const PAGE = 20;
let shown = PAGE;

const plural = (n, word) => `${n} ${n === 1 ? word : `${word}s`}`;
const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** A date that never breaks over two lines. */
const on = (d, today) => dateShort(d, today).replaceAll(' ', '\u00a0');
const monthName = (d, today) => new Date(`${d}T12:00:00`).toLocaleDateString('en-GB', { month: 'long', ...(d.slice(0, 4) !== today.slice(0, 4) ? { year: 'numeric' } : {}) });

/* ---- the goal for this week ---- */
let drawn = null; // the week as it was last drawn, to see when the goal is reached
/** The goal for the week is reached at this very moment: the number jumps, and chalk flies when it lands. */
function celebrate(count, words) {
  const number = count.firstChild;
  play(number, [{ transform: 'none', easing: 'cubic-bezier(.2, .7, .4, 1)' }, { transform: 'translateY(-9px) scale(1.04)', offset: 0.4, easing: 'cubic-bezier(.6, 0, .9, .6)' }, { transform: 'scale(1.08, .84)', offset: 0.64, easing: EASE.hop }, { transform: 'none' }], { ms: 700, delay: 280, fill: 'none' });
  play(words, [{ transform: 'translateY(14px)', opacity: 0 }, { transform: 'none', opacity: 1 }], { ms: 420, delay: 640, ease: EASE.land });
  const puff = (after, side, how) => setTimeout(() => { if (!number.isConnected) return; const r = number.getBoundingClientRect(); chalk(r.x + r.width * side, r.bottom - 12, how); }, after);
  puff(730, 0.5, { color: 'var(--training)', count: 40, reach: 190 });
  puff(760, 0.2, { color: '#EA9A90', count: 24, reach: 110 });
  puff(760, 0.8, { color: '#EA9A90', count: 24, reach: 130 });
  puff(860, 0.5, { color: 'var(--training)', count: 26, reach: 240 });
}

function weekSection({ workouts, weeks }, goal, today) {
  const week = weeks.at(-1);
  const target = goal?.workouts_per_week;
  const left = target ? target - week.trained : 0;
  const count = h('div', { class: 'workouts-count' }, h('span', { class: 'huge' }, week.trained), h('span', { class: 'unit' }, target ? `of ${plural(target, 'workout')}` : week.trained === 1 ? 'workout' : 'workouts'));
  const words = target && h('p', { class: 'muted prose' }, left > 0 ? `${left} more by Sunday to reach your goal.` : 'You reached your goal for this week.');
  // More workouts than before, not a lower goal.
  if (moment() === 'change' && target && drawn?.start === week.start && drawn.trained < target && week.trained >= target) queueMicrotask(() => celebrate(count, words));
  drawn = { start: week.start, trained: week.trained };
  const logged = workouts.filter((w) => w.date >= week.start && w.date <= week.end).length;
  return h('section', { class: 'card workouts-split', 'aria-labelledby': 'wk-week' },
    h('div', { class: 'stack' },
      h('h2', { id: 'wk-week', 'data-home': 'training' }, 'This week'),
      count, words,
      logged > week.trained && h('p', { class: 'muted small' }, 'Two workouts on the same day count as one.')),
    h('div', { class: 'stack' },
      h('h3', {}, 'Workouts in the last 12 weeks'),
      barChart({
        label: 'Workouts in each of the last 12 weeks', color: 'var(--training)', measure: 'Workouts', height: 190,
        items: weeks.map((w, i) => ({ label: dateShort(w.start), full: i === weeks.length - 1 ? 'This week' : `Week from ${dateShort(w.start, today)}`, value: w.trained })),
        format: (v, axis) => (axis ? (Number.isInteger(v) ? String(v) : '') : plural(v, 'workout')),
        ref: target && { value: target, label: `Your goal, ${target}` },
      })));
}

function strengthSection({ lifts, weeks }, ctx) {
  const { goal, today } = ctx.state;
  if (!lifts.length) {
    return h('section', { class: 'card', 'aria-labelledby': 'wk-strength' }, h('h2', { id: 'wk-strength' }, 'Strength'),
      h('p', { class: 'empty' }, 'Add an exercise with weight and up to 12 reps in a set. You’ll see here how your strength changes.'));
  }
  const asked = ctx.params.get('lift') ?? (goal?.kind === 'strength' ? goal.lift_name : '');
  const lift = lifts.find((l) => same(l.name, asked)) ?? lifts[0];
  const { best, latest, first, points } = lift;
  const since = `your first time, on ${on(first.date, today)}`;
  const target = goal?.kind === 'strength' && same(goal.lift_name, lift.name) ? goal.lift_target_kg : null;
  // Your best, as on Today and Progress: since the goal began, or in the last 12 weeks. A light day doesn't lower it.
  const now = points.filter((p) => p.date >= (target ? goal.start_date : weeks[0].start)).reduce((a, b) => (a && a.est >= b.est ? a : b), null) ?? best;
  const moved = Number(weightNumber(now.est)) - Number(weightNumber(first.est)); // on the numbers shown, as on Progress
  const pick = async (e) => {
    await ctx.go(`/workouts?lift=${encodeURIComponent(e.target.value)}`, { replace: true });
    document.querySelector('.workouts-lift select')?.focus({ preventScroll: true });
  };
  return h('section', { class: 'card workouts-split', 'aria-labelledby': 'wk-strength' },
    h('div', { class: 'stack' },
      h('h2', { id: 'wk-strength' }, 'Strength'),
      h('div', { class: 'workouts-lift' }, field('Exercise', { options: lifts.map((l) => [l.name, l.name]), value: lift.name, onchange: pick })),
      h('div', { class: 'stack-s' }, h('div', { class: 'muted' }, 'Estimated max'), h('div', { class: 'big' }, weight(now.est)),
        h('p', { class: 'muted small' }, `The most you could lift once, worked out from your sets on ${on(now.date, today)}.`)),
      h('p', { class: 'prose' }, points.length === 1 ? 'This was your first time. Do it again to see a change.'
        : Math.abs(moved) < 0.05 ? `The same as ${since}.` : `${moved > 0 ? 'Up' : 'Down'} ${number(Math.abs(moved), 1)} ${unit.weight} since ${since}.`),
      h('p', { class: 'prose' }, `Best set: ${plural(best.reps, 'rep')} at ${weight(best.kg, unit.imperial ? 1 : 2)} on ${on(best.date, today)}.`)),
    h('div', { class: 'stack' },
      h('h3', {}, `${lift.name}, estimated max`),
      lineChart({
        label: `${lift.name}, estimated max from ${weight(first.est)} on ${dateShort(first.date, today)} to ${weight(latest.est)} on ${dateShort(latest.date, today)}`,
        series: [{ name: 'Estimated max', color: 'var(--training)', points: points.map((p) => ({ date: p.date, y: toUser.weight(p.est) })) }],
        ref: target && { value: toUser.weight(target), label: `Your goal, ${weight(target)}` },
        format: (v, axis) => `${Math.round(v * 10) / 10}${axis ? '' : ` ${unit.weight}`}`, today, height: 250,
      })));
}

function entry(w, today, again, edit) {
  const facts = [w.minutes && `${w.minutes} min`, w.effort && `felt ${w.effort} out of 10`].filter(Boolean).join(', ');
  const which = `${w.name}, ${dateShort(w.date, today)}`;
  return h('li', { class: 'workouts-entry', 'data-id': w.id },
    h('div', { class: 'stack-s', style: { gap: '2px' } },
      h('h4', {}, w.name),
      h('div', { class: 'muted' }, `${weekdayShort(w.date)} ${dateShort(w.date)}`),
      facts && h('div', { class: 'muted small' }, facts)),
    h('div', { class: 'workouts-did' },
      w.exercises.map((e) => h('div', {}, h('span', {}, e.name), h('span', { class: 'num' }, setsText(e.sets).replaceAll(' × ', '\u00a0×\u00a0')))),
      w.note && h('p', { class: 'muted prose' }, w.note)),
    h('div', { class: 'workouts-do' },
      h('button', { type: 'button', class: 'btn quiet', 'aria-label': `Do this again: ${which}`, onclick: () => again(w) }, 'Do this again'),
      h('button', { type: 'button', class: 'btn quiet', 'aria-label': `Change ${which}`, onclick: () => edit(w) }, 'Change')));
}

/* ---- the line down the history: it goes as far as you have scrolled, and lights a mark at each workout it passes ---- */
let line = { lists: [], far: 0 }; // the lists of the months on the screen, and how far the line has come, from the top of the first
/** Takes the line as far as it should be now. `pop` lets the marks it reaches jump. */
function follow({ pop } = {}) {
  const lists = line.lists.map((ul) => ({ ul, box: ul.getBoundingClientRect(), entries: [...ul.querySelectorAll('.workouts-entry')].map((li) => [li, li.offsetTop]) }));
  const start = lists[0].box.top;
  // The end of the line stays a bit below the middle of the window. Near the end of the page it runs on, so that it gets to the last workout.
  const toGo = document.documentElement.scrollHeight - innerHeight - scrollY;
  const tip = innerHeight * 0.6 + Math.max(0, innerHeight * 0.4 - toGo);
  line.far = Math.max(line.far, tip - start);
  for (const { ul, box, entries } of lists) {
    const part = still() ? box.height : Math.min(box.height, Math.max(0, line.far - (box.top - start)));
    ul.style.setProperty('--reach', (part / box.height).toFixed(4));
    for (const [li, top] of entries) {
      const reached = part >= top + 27;
      if (reached === li.classList.contains('reached')) continue;
      li.classList.toggle('reached', reached);
      if (pop && reached) play(li, [{ transform: 'none' }, { transform: 'scale(1.7)', offset: 0.3 }, { transform: 'none' }], { ms: 460, ease: 'ease-out', pseudoElement: '::before' });
    }
  }
}
let asked = false;
/** Once per frame at most. */
const ask = (how) => { if (asked || !line.lists[0]?.isConnected) return; asked = true; requestAnimationFrame(() => { asked = false; follow(how); }); };
addEventListener('scroll', () => ask({ pop: true }), { passive: true });
addEventListener('resize', () => ask());
const moved = new ResizeObserver(() => ask()); // the charts above the history draw a moment later

/** Older workouts land one after another, and those further down when you get to them. They aren't new, so they get no colour. */
function landFrom(at) {
  let first = 0;
  [...document.querySelectorAll('.workouts-entry')].slice(at).forEach((li) => {
    li.getAnimations().forEach((a) => a.cancel());
    const delay = li.getBoundingClientRect().top < innerHeight ? 90 * first++ : 0;
    whenSeen(li, play(li, [{ transform: 'translateY(34px)', opacity: 0 }, { transform: 'none', opacity: 1 }], { ms: 440, delay, ease: EASE.land }));
  });
}

export default {
  title: 'Workouts',
  async load() {
    const [training, progress] = await Promise.all([api('GET', '/api/workouts'), api('GET', '/api/progress')]);
    return { ...training, lifts: progress.lifts, weeks: progress.weeks };
  },
  render(data, ctx) {
    const { workouts, exercises } = data;
    const { goal, today } = ctx.state;
    const names = [...new Set(workouts.map((w) => w.name))];
    const open = (extra) => workoutDialog({ today, exercises, names, ...extra });
    const add = () => h('button', { type: 'button', class: 'btn main-action', onclick: () => open() }, 'Add workout');

    if (!workouts.length) {
      return h('div', { class: 'view' }, h('div', { class: 'page-head' }, h('h1', {}, 'Workouts')),
        h('section', { class: 'card', 'aria-label': 'No workouts yet' },
          h('p', { class: 'prose' }, 'Your workouts will be here, with the exercises, sets and weights you did. After a few, you’ll see your strength change over time.'),
          goal && h('p', { class: 'muted' }, `Your goal is ${plural(goal.workouts_per_week, 'workout')} a week.`),
          h('div', { class: 'row' }, add(), h('button', { type: 'button', class: 'btn', onclick: () => ctx.ask('Today I trained ') }, 'Tell the agent instead'))));
    }

    /** Shows older workouts and moves the focus to the first of them, so the keyboard carries on from there. */
    const more = async () => {
      const at = shown;
      shown += PAGE;
      await ctx.go(location.pathname + location.search, { replace: true });
      landFrom(at);
      document.querySelectorAll('.workouts-entry')[at]?.querySelector('button').focus({ preventScroll: true });
    };

    const months = [];
    for (const w of workouts.slice(0, shown)) {
      const key = w.date.slice(0, 7);
      if (months.at(-1)?.key !== key) months.push({ key, list: [] });
      months.at(-1).list.push(w);
    }
    const lists = months.map(({ list }) => h('ul', { class: 'card' }, list.map((w) => entry(w, today, (copyFrom) => open({ copyFrom }), (workout) => open({ workout }))), h('li', { class: 'workouts-line', 'aria-hidden': 'true' }, h('i', {}))));
    line = { lists, far: moment() === 'change' ? line.far : 0 };
    const view = h('div', { class: 'view' },
      h('div', { class: 'page-head' }, h('h1', {}, 'Workouts'), add()),
      weekSection(data, goal, today),
      strengthSection(data, ctx),
      h('h2', { style: { 'margin-top': '12px' } }, 'All your workouts'),
      months.map(({ key, list }, i) => h('section', { class: 'workouts-month', 'aria-label': monthName(list[0].date, today) },
        h('div', { class: 'row between' }, h('h3', {}, monthName(list[0].date, today)), h('span', { class: 'muted small' }, plural(workouts.filter((w) => w.date.startsWith(key)).length, 'workout'))),
        lists[i])),
      workouts.length > shown && h('div', { class: 'workouts-more' },
        h('button', { type: 'button', class: 'btn', onclick: more }, 'Show more'),
        h('span', { class: 'muted' }, `${shown} of ${workouts.length} shown`)));
    moved.disconnect();
    moved.observe(view);
    queueMicrotask(follow);
    return view;
  },
};
