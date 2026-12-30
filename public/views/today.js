import { h, api, weight, weightNumber, unit, dateLong, daysBetween, number } from '../lib/ui.js';
import { barbell, sparkline, weekBar, meter, meterRow } from '../lib/charts.js';
import { goalWords, goalNumber, goalEnds, slotName, foodWords } from '../lib/words.js';
import { weightDialog, mealDialog, setsText } from '../lib/forms.js';
import { workoutDialog } from '../lib/workout-form.js';
import { moment, play, highlight, chalk } from '../lib/motion.js';

/* ---- the goal ---- */
let drawn = null; // the goal as it was last drawn, to see what is new
/** The words about your goal under a marker pen. Other words get a new stroke. */
function lead(text) {
  const el = highlight(h('strong', { style: { 'font-weight': 600 } }, text));
  if (moment() === 'change' && drawn && drawn.lead !== text) play(el, [{ backgroundSize: '0% 100%' }, { backgroundSize: '100% 100%' }], { ms: 620, delay: 300, ease: 'cubic-bezier(.4, 0, .2, 1)' });
  return el;
}
/** The tenth plate is on. Once it has landed, the plates jump one after another, and each throws up chalk where it comes down. */
function celebrate(bar) {
  // From the top of the plate: chalk in the colour of a plate can't be seen in front of one.
  const puff = (after, plate, how) => setTimeout(() => { if (!plate.isConnected) return; const r = plate.getBoundingClientRect(); chalk(r.x + r.width / 2, r.top + 8, how); }, after);
  const plates = [...bar.querySelectorAll('.plate')];
  plates.forEach((p, i) => {
    const delay = 520 + i * 60;
    play(p, [{ transform: 'none', easing: 'cubic-bezier(.2, .7, .4, 1)' }, { transform: 'translateY(-20px)', offset: 0.4, easing: 'cubic-bezier(.6, 0, .9, .6)' }, { transform: 'none', offset: 0.75, easing: 'ease-out' }, { transform: 'translateY(-3px)', offset: 0.88, easing: 'ease-in' }, { transform: 'none' }], { ms: 440, delay, fill: 'none' });
    puff(delay + 330, p, { color: i % 2 ? '#7C868C' : 'var(--ink)', count: 12, reach: 70 });
  });
  const end = 520 + plates.length * 60 + 330;
  puff(end, plates.at(-1), { color: 'var(--ink)', count: 36, reach: 170 });
  puff(end + 60, plates.at(-1), { count: 24, reach: 120 });
  puff(end + 60, plates[0], { color: 'var(--ink)', count: 24, reach: 130 });
}

export default {
  title: 'Today',
  async load(ctx) {
    const { today } = ctx.state;
    const [day, progress, foods, training] = await Promise.all([api('GET', `/api/day?date=${today}`), api('GET', '/api/progress'), api('GET', '/api/foods'), api('GET', '/api/workouts')]);
    return { day, weights: progress.weights, foods, training };
  },
  render({ day, weights, foods, training }, ctx) {
    const { goal, status, today } = ctx.state;
    const words = goalWords(goal, status, today);
    const n = goalNumber(goal, status);
    const ends = goalEnds(goal, status, today);
    const recent = weights.slice(-14);
    const last = weights.at(-1);
    // Only says "on last week" when both weigh-ins are about a week apart and the last one is recent.
    const weekAgo = last && daysBetween(last.date, today) < 7 && [...weights].reverse().find((w) => { const gap = daysBetween(w.date, last.date); return gap >= 6 && gap <= 10; });
    const delta = weekAgo ? Number(weightNumber(last.trend)) - Number(weightNumber(weekAgo.trend)) : null; // on the numbers shown, as in the goal's sentence
    const left = day.targets?.kcal && day.targets.kcal - day.totals.kcal;
    const lastWorkout = training.workouts[0];
    const bar = barbell(status, `${status.plates} of 10 plates loaded. ${words.lead}`);
    const marked = lead(words.lead);
    const done = moment() === 'change' && drawn?.goal === goal.id && drawn.plates < 10 && status.plates >= 10;
    drawn = { goal: goal.id, plates: status.plates, lead: words.lead };
    // Once the screen is in the page, so that it can be measured.
    if (done) queueMicrotask(() => celebrate(bar));

    return h('div', { class: 'view' },
      h('div', { class: 'page-head' }, h('h1', {}, dateLong(today))),
      h('section', { class: 'card', 'aria-label': 'Your goal', style: { padding: '24px 28px', gap: '18px' } },
        h('div', { class: 'goal-now' },
          h('div', { class: 'stack-s', style: { gap: '2px' } }, h('div', { class: 'muted' }, n.label), h('div', {}, h('span', { class: 'huge' }, n.value), ' ', h('span', { class: 'unit' }, n.unit))),
          h('p', { class: 'prose' }, marked, ' ', words.rest)),
        bar,
        h('div', { class: 'ends' }, h('span', {}, ends[0]), h('span', {}, ends[1]))),

      h('div', { class: 'cards' },
        h('section', { class: 'card is-body' }, h('h2', { class: 'tag' }, 'Weigh-in'),
          h('div', { class: 'big' }, day.weight ? weight(day.weight.kg) : 'Not yet'),
          recent.length > 1 && sparkline(recent.map((w) => w.kg), 'var(--body)', `Your last ${recent.length} weigh-ins, from ${weight(recent[0].kg)} to ${weight(last.kg)}`),
          h('p', { class: 'muted' }, delta == null ? 'A few weigh-ins a week is enough to see your trend.' : Math.abs(delta) < 0.05 ? 'Level with last week' : `${delta < 0 ? 'Down' : 'Up'} ${number(Math.abs(delta), 1)} ${unit.weight} on last week`),
          h('button', { class: 'btn', style: { 'margin-top': 'auto' }, onclick: () => weightDialog({ today, kg: day.weight?.kg, last: last?.kg }) }, day.weight ? 'Change weight' : 'Add weight')),
        h('section', { class: 'card is-food' }, h('h2', { class: 'tag' }, 'Food'),
          h('div', {}, h('span', { class: 'big' }, number(left == null ? day.totals.kcal : Math.abs(left))), ' ', left == null ? 'kcal eaten' : left >= 0 ? `kcal left of ${number(day.targets.kcal)}` : `kcal over ${number(day.targets.kcal)}`),
          h('div', { class: 'stack-s' }, h('div', {}, h('span', { class: 'big' }, number(day.totals.protein)), ' ', day.targets?.protein ? `of ${number(day.targets.protein)} g protein` : 'g protein eaten'),
            day.targets?.protein > 0 && meter('Protein', day.totals.protein, day.targets.protein)),
          h('div', { class: 'stack', style: { gap: '10px' } }, meterRow('Carbs', day.totals.carbs, day.targets?.carbs), meterRow('Fat', day.totals.fat, day.targets?.fat)),
          day.meals.length > 0 && h('p', { class: 'muted' }, [...new Set(day.meals.map((m) => slotName[m.slot]))].join(', ')),
          h('button', { class: 'btn', style: { 'margin-top': 'auto' }, onclick: () => mealDialog({ today, foods, tell: ctx.tell && ((text, picked) => ctx.tell(foodWords(`I had ${text}`, picked, today))) }) }, 'Add food')),
        h('section', { class: 'card is-training' }, h('h2', { class: 'tag' }, 'Training'),
          day.workouts.length
            ? day.workouts.map((w) => h('div', { class: 'stack-s' }, h('div', { class: 'big' }, w.name), w.exercises.slice(0, 5).map((e) => h('div', { class: 'pair' }, h('span', {}, e.name), h('span', { class: 'muted num' }, setsText(e.sets))))))
            : [h('div', { class: 'big' }, 'Not yet'), h('p', { class: 'muted' }, lastWorkout ? `Last time: ${lastWorkout.name}, ${dateLong(lastWorkout.date)}` : 'Add your first workout, or just tell the agent what you did.')],
          h('button', { class: 'btn', style: { 'margin-top': 'auto' }, onclick: () => workoutDialog({ today, exercises: training.exercises, names: [...new Set(training.workouts.map((w) => w.name))] }) }, day.workouts.length ? 'Add another workout' : 'Add workout'))),

      h('section', { class: 'card' }, h('div', { class: 'row between' }, h('h2', {}, 'This week'),
        h('span', { class: 'muted' }, `Trained ${day.week.filter((d) => d.trained).length} of ${goal.workouts_per_week} days`)),
      weekBar(day.week, today, (d) => ctx.go(`/food?date=${d}`))));
  },
};
