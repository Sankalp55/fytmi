import { h, api, weight, weightNumber, length, number, unit, toUser, dateShort, dateFull, addDays, daysBetween } from '../lib/ui.js';
import { lineChart, barChart } from '../lib/charts.js';
import { goalWords, goalEnds, goalTitle } from '../lib/words.js';
import { weightDialog } from '../lib/forms.js';
import { EASE, highlight, moment, play, still } from '../lib/motion.js';

const REVIEW = 'Review my last 7 days against my goal: what went well, what slipped, and one thing to do next week.';
const sum = (list, get) => list.reduce((t, x) => t + get(x), 0);
const one = (n) => number(n, 1);
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const isWeightGoal = (g) => g?.kind === 'lose' || g?.kind === 'gain';

/* ---- what the numbers say ---- */

/** First day a workout was logged, as far as this data shows. Weeks before it are "nothing logged", not zero. */
const firstWorkout = ({ weeks, lifts }) => [weeks.find((w) => w.trained)?.start, ...lifts.map((l) => l.first.date)].filter(Boolean).sort()[0] ?? null;

/** Average of a daily number over weeks, counting only days with food logged. */
const perDay = (weeks, key) => sum(weeks, (w) => (w[key] ?? 0) * w.daysLogged) / sum(weeks, (w) => w.daysLogged);

/**
 * One line each for body, food and training: {now, before}.
 * It compares the last 4 full weeks (Monday to Sunday) with the 4 before. The week you are in is left out because it isn't over.
 * Too little to go on means saying so:
 *   body      a weigh-in within 7 days of each end, or else 3 weigh-ins that span a week
 *   food      7 days with food logged
 *   training  2 full weeks since the first workout
 * `before` is empty unless those 4 weeks pass the same test.
 */
export function reportLines({ today, goal, weights, weeks, lifts }) {
  const full = weeks.filter((w) => w.end < today);
  const last = full.slice(-4);
  const prior = full.slice(-8, -4);
  const thin = (needs) => ({ now: 'Not enough logged yet.', before: needs });
  return { from: last[0].start, to: last[3].end, body: body(), food: food(), training: training() };

  function body() {
    const trendOn = (d) => weights.findLast((w) => w.date <= d && daysBetween(w.date, d) <= 7)?.trend;
    // Measured on the numbers shown, as in the goal's sentence.
    const moved = (to, from) => { const n = Number(weightNumber(to)) - Number(weightNumber(from)); return Math.abs(n) < 0.05 ? 'no change' : `${n < 0 ? 'down' : 'up'} ${one(Math.abs(n))} ${unit.weight}`; };
    const [a, b, c] = [last[3].end, addDays(last[0].start, -1), addDays(prior[0].start, -1)].map(trendOn);
    if (a != null && b != null) return { now: `${cap(moved(a, b))}.`, before: c == null ? '' : `In the 4 weeks before, ${moved(b, c)}.` };
    const recent = weights.filter((w) => w.date >= last[0].start);
    if (recent.length < 3 || daysBetween(recent[0].date, recent.at(-1).date) < 7) return thin('It takes 3 weigh-ins over a week or more.');
    return { now: `${cap(moved(recent.at(-1).trend, recent[0].trend))} since ${dateShort(recent[0].date, today)}.`, before: '' };
  }

  function food() {
    const logged = (list) => sum(list, (w) => w.daysLogged);
    const hit = (list) => sum(list, (w) => w.daysOnTarget);
    if (logged(last) < 7) return thin('It takes 7 days of food in full weeks, Monday to Sunday.');
    const compare = logged(prior) >= 7;
    if (goal?.kcal) return { now: `On target ${hit(last)} of the ${logged(last)} days you logged.`, before: compare ? `In the 4 weeks before, ${hit(prior)} of ${logged(prior)}.` : '' };
    const about = (list) => `about ${number(Math.round(perDay(list, 'kcal') / 10) * 10)} kcal a day`;
    return { now: `You logged ${logged(last)} of 28 days, ${about(last)}.`, before: compare ? `In the 4 weeks before, ${about(prior)}.` : '' };
  }

  function training() {
    const first = firstWorkout({ weeks, lifts });
    const since = (list) => list.filter((w) => first && w.end >= first);
    const n = since(last).length;
    if (n < 2) return thin('It takes 2 full weeks, Monday to Sunday.');
    const average = (list) => sum(list, (w) => w.trained) / since(list).length;
    const now = average(last);
    const text = now ? `${one(now)} ${one(now) === '1' ? 'workout' : 'workouts'} a week` : 'No workouts';
    return { now: `${text}${n < 4 ? ` over your first ${n} full weeks` : ''}${goal ? `, goal ${goal.workouts_per_week}` : ''}.`, before: since(prior).length === 4 ? `In the 4 weeks before, ${one(average(prior))}.` : '' };
  }
}

/** Lifts logged on two days or more since `from`, biggest gain first. Gains are measured on the numbers shown. */
export function movedLifts(lifts, from) {
  return lifts.map(({ name, points }) => {
    const recent = points.filter((p) => p.date >= from);
    if (!recent.length || recent[0].date === recent.at(-1).date) return null;
    const first = recent[0].est;
    const best = Math.max(...recent.map((p) => p.est));
    return { name, first, best, change: Number(weightNumber(best)) - Number(weightNumber(first)) };
  }).filter(Boolean).sort((a, b) => b.change - a.change);
}

/** First and latest photo of the pose with the longest time between them. "Other" isn't one pose, so it can't be compared. */
export function photoPair(photos) {
  return ['front', 'side', 'back'].map((pose) => photos.filter((p) => p.pose === pose))
    .filter((set) => set.length > 1 && set[0].date !== set.at(-1).date)
    .map((set) => [set[0], set.at(-1)])
    .sort((a, b) => daysBetween(b[0].date, b[1].date) - daysBetween(a[0].date, a[1].date))[0] ?? null;
}

/* ---- parts of the report: words on the left, the evidence on the right. A part with nothing logged is left out. ---- */
const part = (colour, title, words, ...evidence) => h('section', { class: `prog-part ${colour}` },
  h('div', { class: 'prog-words' }, h('h2', { class: colour && 'tag' }, title), words), h('div', { class: 'prog-evidence' }, evidence));
const goTo = (href, text) => h('a', { class: 'link prog-link', href }, text);
const p = (...text) => h('p', { class: 'muted' }, text);
const inYours = (v, axis) => (axis ? number(v, 2) : `${number(v, 1)} ${unit.weight}`);

function weightPart({ goal, weights, weeks, measurements, today }) {
  let points = goal ? weights.filter((w) => w.date >= goal.start_date) : [];
  const sinceGoal = points.length > 1;
  if (!sinceGoal) points = weights.filter((w) => w.date >= weeks[0].start);
  if (!points.length) return null;
  if (points.length === 1) return part('is-body', 'Weight', null, p(`${weight(points[0].kg)} on ${dateShort(points[0].date, today)}. The line starts with your next weigh-in.`));
  const start = sinceGoal && isWeightGoal(goal) ? { date: goal.start_date, kg: goal.start_kg } : { date: points[0].date, kg: points[0].trend };
  const end = points.at(-1);
  const waist = measurements.filter((m) => m.waist != null && m.date >= weeks[0].start);
  const target = isWeightGoal(goal) ? goal.target_kg : null;
  const fromTo = `${weight(start.kg)} on ${dateShort(start.date, today)}, ${weight(end.trend)} on ${dateShort(end.date, today)}.`;
  return part('is-body prog-weight', 'Weight', [p(sinceGoal ? 'Since your goal started.' : 'Last 12 weeks.', ' ', fromTo),
    waist.length > 1 && p(`Waist: ${length(waist[0].waist)} on ${dateShort(waist[0].date, today)}, ${length(waist.at(-1).waist)} on ${dateShort(waist.at(-1).date, today)}.`)],
  lineChart({
    label: `Weight. ${fromTo}${target ? ` Target ${weight(target)}.` : ''}`, today, format: inYours, height: 250,
    series: [{ name: 'Weigh-in', color: 'var(--body)', dots: true, points: points.map((w) => ({ date: w.date, y: toUser.weight(w.kg) })) }, { name: 'Trend', color: 'var(--body)', points: points.map((w) => ({ date: w.date, y: toUser.weight(w.trend) })) }],
    ref: target && { value: toUser.weight(target), label: `Target ${weight(target)}` },
  }));
}

/** With a strength goal, the lift is the thing to watch, so it comes before weight. */
function goalLiftPart({ goal, lifts, today }) {
  const lift = lifts.find((l) => l.name.toLowerCase() === goal.lift_name.toLowerCase());
  const name = cap(lift?.name ?? goal.lift_name);
  const best = new Map();
  for (const x of lift?.points ?? []) if (x.date >= goal.start_date) best.set(x.date, Math.max(x.est, best.get(x.date) ?? 0));
  const text = p(`Estimated one-rep max since your goal started. ${weight(goal.lift_start_kg)} on ${dateShort(goal.start_date, today)}.`);
  if (best.size < 2) return part('is-training', name, text, p(`The line starts after you log ${goal.lift_name} with weight on 2 days.`), goTo('/workouts', 'Go to Workouts'));
  return part('is-training', name, text, lineChart({
    label: `${name}, estimated one-rep max. Target ${weight(goal.lift_target_kg)}.`, today, format: inYours, height: 250,
    series: [{ name: 'Estimated max', color: 'var(--training)', points: [...best].map(([date, est]) => ({ date, y: toUser.weight(est) })) }],
    ref: { value: toUser.weight(goal.lift_target_kg), label: `Target ${weight(goal.lift_target_kg)}` },
  }));
}

/** Columns for the 12 weeks. value(week) is null when nothing was logged. */
const weekItems = ({ weeks, today }, value, extra = () => '') => weeks.map((w) => {
  const current = w.end >= today;
  return { label: current ? 'Now' : dateShort(w.start), full: `${current ? 'This week so far' : `Week of ${dateShort(w.start, today)}`}${extra(w)}`, value: value(w) };
});
const whole = (v) => (Number.isInteger(v) ? String(v) : '');

function workoutsPart(d) {
  const first = firstWorkout(d);
  const target = d.goal?.workouts_per_week;
  if (!d.weeks.some((w) => w.trained)) return null;
  const full = d.weeks.filter((w) => w.end < d.today && w.end >= first);
  const hit = full.filter((w) => w.trained >= target).length;
  const thisWeek = d.weeks.at(-1).trained;
  return part('is-training', 'Workouts a week', [
    target && full.length > 0 && p(hit ? `You reached ${target} in ${hit} of ${full.length} full ${full.length === 1 ? 'week' : 'weeks'}.` : `No full week has reached ${target} yet.`),
    p(`${thisWeek || 'None'} so far this week.`)],
  barChart({
    label: 'Workouts in each of the last 12 weeks', color: 'var(--training)', measure: 'Workouts', height: 190,
    items: weekItems(d, (w) => (w.end < first ? null : w.trained)), format: (v, axis) => (axis ? whole(v) : `${v} ${v === 1 ? 'workout' : 'workouts'}`),
    ref: target && { value: target, label: `Goal ${target}` },
  }));
}

function foodPart(d) {
  const { goal, weeks, today } = d;
  const recent = weeks.filter((w) => w.end < today).slice(-4);
  const target = goal?.kcal;
  const title = target ? 'Days on calorie target' : 'Calories a day';
  if (!weeks.some((w) => w.daysLogged)) return null;
  if (!target) {
    return part('is-food', title, [p('Average of the days you logged.'), goTo('/goal', goal ? 'Set a calorie target' : 'Set a goal to get a target')], barChart({
      label: 'Average calories a day in each of the last 12 weeks', color: 'var(--food)', measure: 'Calories a day', height: 190,
      items: weekItems(d, (w) => w.kcal), format: (v, axis) => (axis ? number(v) : `${number(v)} kcal a day`),
    }));
  }
  return part('is-food', title, [
    recent.some((w) => w.daysLogged) && p(`In the last 4 full weeks, the days you logged averaged ${number(perDay(recent, 'kcal'))} of ${number(target)}\u00a0kcal${goal.protein ? ` and ${number(perDay(recent, 'protein'))} of ${goal.protein}\u00a0g protein` : ''}.`),
    p(`On target means within 10% of ${number(target)}\u00a0kcal. ${goal.start_date > weeks[0].start ? 'Days before your goal are checked against it too.' : ''}`)],
  barChart({
    label: 'Days on calorie target in each of the last 12 weeks', color: 'var(--food)', measure: 'Days on target', height: 190,
    items: weekItems(d, (w) => (w.daysLogged ? w.daysOnTarget : null), (w) => `, ${w.daysLogged} ${w.daysLogged === 1 ? 'day' : 'days'} logged`), format: (v, axis) => (axis ? whole(v) : `${v} ${v === 1 ? 'day' : 'days'} on target`),
  }));
}

function liftsPart({ lifts, weeks }) {
  if (!lifts.some((l) => l.latest.date >= weeks[0].start)) return null;
  const all = movedLifts(lifts, weeks[0].start);
  const moved = all.filter((l) => l.change > 0).slice(0, 5);
  const about = p('Estimated one-rep max, worked out from your best set each day. Last 12 weeks.');
  if (!all.length) return part('is-training', 'Lifts that moved most', about, p('Not enough logged yet. A lift shows here once you log it with weight on 2 days.'));
  if (!moved.length) return part('is-training', 'Lifts that moved most', about, p('No lift has gone up in the last 12 weeks.'));
  return part('is-training', 'Lifts that moved most', about, h('div', { class: 'table-wrap prog-lifts' }, h('table', {},
    h('thead', {}, h('tr', {}, ['Lift', 'First', 'Best', 'Change'].map((t, i) => h('th', { scope: 'col', class: i > 0 && 'r' }, t)))),
    h('tbody', {}, moved.map((l) => h('tr', {}, h('th', { scope: 'row' }, l.name), h('td', { class: 'r' }, weight(l.first)), h('td', { class: 'r' }, weight(l.best)), h('td', { class: 'r prog-change' }, `+${inYours(l.change)}`)))))));
}

function photosPart({ photos, today }) {
  const pair = photoPair(photos);
  if (!pair) return null;
  const apart = daysBetween(pair[0].date, pair[1].date);
  return part('is-body', 'Photos', [p(`Your first and latest ${pair[0].pose} photo, ${apart < 14 ? `${apart} ${apart === 1 ? 'day' : 'days'}` : `${Math.round(apart / 7)} weeks`} apart.`), goTo('/photos', 'See all photos')],
    h('div', { class: 'prog-photos' }, pair.map((x) => h('figure', { class: 'stack-s' },
      h('img', { src: `/photos/${x.id}.jpg`, alt: `${cap(x.pose)} photo from ${dateFull(x.date)}`, width: x.w, height: x.h }),
      h('figcaption', {}, dateShort(x.date, today), x.kg != null && h('span', { class: 'muted' }, `, ${weight(x.kg)}`))))));
}

function pastGoalsPart({ pastGoals, goal, weights, today }) {
  if (!pastGoals.length) return null;
  // Newest first, so each goal ended when the one above it started.
  return part('is-me', 'Past goals', null, h('ul', { class: 'list prog-goals' }, pastGoals.map((g, i) => {
    const end = (i ? pastGoals[i - 1] : goal)?.start_date;
    const what = { lose: `down to ${weight(g.target_kg)}`, gain: `up to ${weight(g.target_kg)}`, strength: `${g.lift_name} at ${weight(g.lift_target_kg)}`, maintain: `${g.workouts_per_week} ${g.workouts_per_week === 1 ? 'workout' : 'workouts'} a week` }[g.kind];
    const last = isWeightGoal(g) && weights.findLast((w) => w.date > g.start_date && (!end || w.date <= end));
    return h('li', {}, h('span', {}, `${goalTitle(g)}: ${what}`),
      h('span', { class: 'muted' }, dateShort(g.start_date, today), end && end !== g.start_date && ` to ${dateShort(end, today)}`, last && `, ${weight(g.start_kg)} to ${weight(last.trend)}`));
  })));
}

/* ---- the line down the side: it follows your scrolling and takes the colour of the part you are at ---- */
/** How far down the report the line is, in pixels. Kept here, so a redraw goes on from there. */
let reached = 0;

function trace(sheet) {
  const line = h('div', { class: 'prog-line', 'aria-hidden': 'true' }, h('i', { class: 'prog-track' }), h('i', { class: 'prog-lit' }), h('i', { class: 'prog-head' }));
  // One mark for every part, in its colour.
  const marks = [...sheet.children].map((part) => ({ part, title: part.querySelector('h2'), top: 0, on: false,
    el: h('i', { class: `prog-mark ${[...part.classList].find((c) => c.startsWith('is-')) ?? 'is-me'}` }) }));
  line.append(...marks.map((m) => m.el));
  sheet.append(line);

  let at = moment() === 'enter' ? 0 : reached;
  let end = 0;
  let speed = 0;
  let frame = 0;
  let last = 0;
  /** Where you are reading: just above the middle of the window at the top of the page, and at the end of the page all the way down. */
  const target = () => {
    const room = document.documentElement.scrollHeight - innerHeight;
    const eye = innerHeight * (0.46 + 0.54 * (room > 0 ? Math.min(1, scrollY / room) : 1));
    return Math.max(marks[0].top, Math.min(end, eye - sheet.getBoundingClientRect().top));
  };
  /** Draws the line up to `at`. A mark lights up when the line touches it, with a small hop, unless it was there already. */
  const draw = (hop) => {
    reached = at;
    line.style.setProperty('--y', `${at.toFixed(1)}px`);
    for (const m of marks) {
      const on = at >= m.top - 9; // half the head of the line
      if (on === m.on) continue;
      m.on = on;
      m.el.classList.toggle('prog-reached', on);
      if (on && hop) play(m.el, [{ transform: 'scale(.3)' }, { transform: 'none' }], { ms: 480, ease: EASE.hop });
    }
  };
  const step = (now) => {
    const time = Math.max(0, Math.min(0.03, (now - last) / 1000));
    last = now;
    const to = target();
    speed += ((to - at) * 70 - speed * 15) * time;
    at += speed * time;
    const there = still() || (Math.abs(to - at) < 0.3 && Math.abs(speed) < 4);
    if (there) at = to;
    draw(!there);
    frame = there || !sheet.isConnected ? 0 : requestAnimationFrame(step);
  };
  const follow = () => {
    if (frame || !line.offsetParent) return; // on its way already, or no room for it in this window
    last = performance.now();
    speed = 0;
    frame = requestAnimationFrame(step);
  };
  /** Finds the headings again. Charts draw a moment later and the window can change, and both move them. */
  const measure = () => {
    for (const m of marks) { m.top = m.title.offsetTop + parseFloat(getComputedStyle(m.title).lineHeight) / 2; m.el.style.top = `${m.top}px`; }
    end = sheet.clientHeight - 24;
    line.style.setProperty('--from', `${marks[0].top}px`);
    line.style.setProperty('--to', `${end}px`);
    // The colours pass into each other just before each heading.
    const colour = (m) => getComputedStyle(m.el).getPropertyValue('--c');
    line.style.setProperty('--colours', `linear-gradient(${marks.flatMap((m, i) => [i && `${colour(marks[i - 1])} ${m.top - 46}px`, `${colour(m)} ${m.top - 6}px`]).filter(Boolean).join(', ')})`);
  };

  const gone = new AbortController();
  const size = new ResizeObserver(() => {
    if (!sheet.isConnected) { size.disconnect(); gone.abort(); return; } // it also tells when the sheet leaves the page
    measure();
    draw(false);
    follow();
  });
  size.observe(sheet);
  addEventListener('scroll', follow, { passive: true, signal: gone.signal });
  addEventListener('resize', follow, { signal: gone.signal });
  return sheet;
}

/* ---- the screen ---- */
function verdict({ goal, status, today }) {
  if (!goal) return h('section', { class: 'prog-verdict' }, h('h2', {}, 'No goal yet.'), h('p', { class: 'prose' }, 'This is what you’ve logged so far. With a goal, it also says if you’re on track.'), goTo('/goal', 'Set a goal'));
  const words = goalWords(goal, status, today);
  const next = { reached: 'Set a new goal', 'past-date': 'Change the date' }[status.state];
  const [from, to] = goalEnds(goal, status, today);
  return h('section', { class: 'prog-verdict' }, h('h2', {}, highlight(h('span', {}, words.lead))), words.rest && h('p', { class: 'prose' }, words.rest),
    goal.kind !== 'maintain' && status.now != null && h('p', { class: 'muted' }, `${goal.kind === 'strength' ? `${cap(goal.lift_name)}: from` : 'From'} ${from} to a goal of ${to}.`), next && goTo('/goal', next));
}

export default {
  title: 'Progress',
  load: () => api('GET', '/api/progress'),
  render(d, ctx) {
    const { today, goal, weights, weeks } = d;
    const hasData = weights.length || d.measurements.length || d.photos.length || d.lifts.length || d.pastGoals.length || weeks.some((w) => w.trained || w.daysLogged);
    if (!hasData) {
      return h('div', { class: 'view' }, h('div', { class: 'page-head' }, h('h1', {}, 'Progress')),
        h('div', { class: 'prog-sheet' }, goal && verdict(d), h('div', { class: 'stack prog-start' },
          h('p', { class: 'empty' }, 'Nothing to report yet. Log your weight, food and workouts for a week or two, and this page tells you if it’s working.'),
          h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn main-action', onclick: () => weightDialog({ today }) }, 'Add weight'), !goal && h('a', { class: 'btn', href: '/goal' }, 'Set a goal')))));
    }
    const lines = reportLines(d);
    return h('div', { class: 'view' },
      h('div', { class: 'page-head' }, h('h1', {}, 'Progress'), h('button', { type: 'button', class: 'btn main-action', onclick: () => ctx.ask(REVIEW) }, 'Ask the agent for a weekly review')),
      trace(h('div', { class: 'prog-sheet' },
        verdict(d),
        part('', 'Last 4 full weeks', p(`${dateShort(lines.from, today)} to ${dateShort(lines.to, today)}`),
          h('dl', { class: 'prog-lines' }, [['is-body', 'Body', lines.body], ['is-food', 'Food', lines.food], ['is-training', 'Training', lines.training]].map(([colour, name, line]) => h('div', { class: colour },
            h('dt', { class: 'tag' }, name), h('dd', {}, line.now, line.before && h('span', { class: 'muted' }, ` ${line.before}`)))))),
        goal?.kind === 'strength' && goalLiftPart(d),
        weightPart(d), workoutsPart(d), foodPart(d), liftsPart(d), photosPart(d), pastGoalsPart(d))));
  },
};
