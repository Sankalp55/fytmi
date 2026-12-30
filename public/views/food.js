// One day of food and water, and the calories for the 14 days up to it.
import { h, api, toast, icon, number, unit, addDays, dateLong, dateFull, dateShort, weekdayShort } from '../lib/ui.js';
import { barChart, meterRow } from '../lib/charts.js';
import { mealDialog } from '../lib/forms.js';
import { slotName, slotNow, foodWords, proteinLeft } from '../lib/words.js';

const SLOTS = Object.keys(slotName);
const FIRST_DAY = '2000-01-01';
const kcalText = (v) => `${number(v)} kcal`;
const plural = (n, one, many) => `${number(n)} ${n === 1 ? one : many}`;

const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d ?? '') && !Number.isNaN(Date.parse(d)) && addDays(d, 0) === d;
/** The day in the address, or today when it is missing, wrong or still to come. */
function dayFrom(ctx) {
  const d = ctx.params.get('date');
  return isDay(d) && d >= FIRST_DAY && d <= ctx.state.today ? d : ctx.state.today;
}
/** "today", "yesterday", "on Sun 20 December", "on 20 December 2025" */
function onDay(d, today) {
  if (d === today) return 'today';
  if (d === addDays(today, -1)) return 'yesterday';
  return d.slice(0, 4) === today.slice(0, 4) ? `on ${weekdayShort(d)} ${dateFull(d).slice(0, -5)}` : `on ${dateFull(d)}`;
}

/** Changes the day and leaves the keyboard on the control that did it. */
async function goTo(ctx, d, id) {
  await ctx.go(d === ctx.state.today ? '/food' : `/food?date=${d}`);
  document.getElementById(id)?.focus({ preventScroll: true });
}

function dayPicker(date, ctx) {
  const { today } = ctx.state;
  const last = date === today;
  let typing = false;
  const commit = (el) => {
    const d = el.value;
    typing = false;
    if (d === date) return;
    if (isDay(d) && d >= FIRST_DAY && d <= today) {
      // The click that left the box must not land on a button of the day that is about to go.
      el.closest('.food-view').inert = true;
      goTo(ctx, d, 'food-date');
      return;
    }
    el.value = date;
    if (d) toast('Pick today or an earlier day.');
  };
  const step = (id, name, label, to, off) => h('button', { type: 'button', id, class: 'icon-btn', 'aria-label': label, title: label, disabled: off, onclick: () => goTo(ctx, to, id) }, icon(name));
  return h('div', { class: 'food-days', role: 'group', 'aria-label': 'Choose a day' },
    !last && h('button', { type: 'button', class: 'btn', onclick: () => goTo(ctx, today, 'food-date') }, 'Today'),
    step('food-prev', 'left', 'Previous day', addDays(date, -1), date <= FIRST_DAY),
    // Typing a date changes it one part at a time, so a typed date waits for Enter or for leaving the box.
    h('input', {
      type: 'date', id: 'food-date', 'aria-label': 'Go to a day', value: date, min: FIRST_DAY, max: today,
      onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); commit(e.target); } else if (/^(\d|Arrow.*|Backspace|Delete)$/.test(e.key)) typing = true; },
      onchange: (e) => { if (!typing) commit(e.target); },
      onblur: (e) => { if (typing && e.target.isConnected) commit(e.target); },
    }),
    step('food-next', 'right', 'Next day', addDays(date, 1), last));
}

/** Eaten against target, filled in yellow. Past the target, a mark shows where it was. */
function eatenBar(name, eaten, target, text) {
  const over = eaten > target;
  return h('div', { class: 'food-bar', role: 'meter', 'aria-label': name, 'aria-valuenow': eaten, 'aria-valuemin': 0, 'aria-valuemax': Math.max(eaten, target), 'aria-valuetext': `${number(eaten)} of ${text(target)}` },
    h('i', { style: { width: `${over ? 100 : (eaten / target) * 100}%` } }), over && h('b', { style: { left: `${(target / eaten) * 100}%` } }));
}

function calories(day, ctx) {
  const target = day.targets?.kcal;
  const eaten = day.totals.kcal;
  const gap = target - eaten;
  const isToday = day.date === ctx.state.today;
  const [amount, rest] = !isToday && !day.meals.length ? ['', 'Nothing logged'] : gap === 0 ? ['Right on target', ''] : gap < 0 ? [kcalText(-gap), 'over target'] : [kcalText(gap), isToday ? 'left' : 'under target'];
  const protein = Math.round(day.totals.protein);
  const need = day.targets?.protein;
  const [short, about] = need ? proteinLeft(protein, need, !isToday) : [];
  return h('section', { class: 'card is-food' }, h('h2', { class: 'tag' }, 'Calories and protein'),
    h('div', { class: 'food-sum' },
      h('div', {}, h('span', { class: 'huge' }, number(eaten)), ' ', h('span', { class: 'unit' }, target ? `of ${kcalText(target)}` : 'kcal eaten')),
      target ? h('p', { class: 'food-left' }, amount && h('strong', {}, amount), rest && ` ${rest}`)
        : h('p', { class: 'prose' }, h('a', { class: 'link food-link', href: '/goal' }, day.targets ? 'Add your details' : 'Set a goal'), ' to see how much to eat each day.')),
    target > 0 && eatenBar('Calories', eaten, target, kcalText),
    h('div', { class: 'food-sum food-protein' },
      h('div', {}, h('span', { class: 'big' }, number(protein)), ' ', h('span', { class: 'unit' }, need ? `of ${number(need)} g protein` : 'g protein eaten')),
      need > 0 && h('p', { class: 'food-left' }, h('strong', {}, short), about && ` ${about}`)),
    need > 0 && eatenBar('Protein', protein, need, (g) => `${number(g)} g`),
    h('div', { class: 'stack food-macros' }, [['Carbs', 'carbs'], ['Fat', 'fat']].map(([name, k]) => meterRow(name, day.totals[k], day.targets?.[k]))));
}

function water(day) {
  const ounces = (ml) => (unit.imperial ? ` (${number(ml / 29.5735)} fl oz)` : '');
  const add = async (ml) => {
    try { const r = await api('POST', '/api/water', { date: day.date, ml }); toast(`Saved: ${r.label}`, { change: r.change }); } catch (e) { toast(e.message); }
  };
  const none = day.water <= 0;
  const less = Math.min(250, day.water) || 250;
  return h('section', { class: 'card is-food' }, h('h2', { class: 'tag' }, 'Water'),
    h('div', {}, h('span', { class: 'big' }, `${number(day.water / 1000, 2)} L`), unit.imperial && ` ${ounces(day.water).trim()}`),
    h('div', { class: 'food-water' },
      [250, 500].map((ml) => h('button', { type: 'button', class: 'btn', onclick: () => add(ml) }, `Add ${ml} ml${ounces(ml)}`)),
      // Stays focusable at zero, so the keyboard doesn't lose its place on the last tap.
      h('button', { type: 'button', class: 'btn quiet', 'aria-disabled': none && 'true', onclick: () => { if (!none) add(-less); } }, `Take off ${less} ml${ounces(less)}`)));
}

let copying = false;
async function copyFood(from, date, fromName) {
  if (copying) return;
  copying = true;
  const changes = [];
  try {
    for (const { slot, name, kcal, protein, carbs, fat, estimated } of from) changes.push((await api('POST', '/api/meals', { date, slot, name, kcal, protein, carbs, fat, estimated })).change);
    toast(`Copied ${plural(from.length, 'food', 'foods')} from ${fromName}`, { change: changes });
  } catch (e) {
    toast(changes.length ? `Copied ${changes.length} of ${from.length}. ${e.message}` : e.message, { change: changes.length ? changes : undefined });
  } finally { copying = false; }
}

function eaten(day, before, foods, ctx) {
  const { today } = ctx.state;
  const { date } = day;
  const isToday = date === today;
  const open = (options, words) => mealDialog({ today, date, ...options, tell: ctx.tell && ((text, picked) => ctx.tell(words(text, picked))) });
  const add = (slot) => open({ slot, foods: [...foods.filter((f) => f.slot === slot), ...foods.filter((f) => f.slot !== slot)] },
    (text, picked) => foodWords(`I had ${text}`, picked, today));
  // Asking again about a food already here should change it, not add it a second time.
  const change = (meal) => open({ meal }, (text, picked) => `Change ${meal.name} (${slotName[picked.slot].toLowerCase()}, ${dateFull(picked.date)}) to ${text} and work out the numbers again`);
  const nextSlot = () => (isToday ? slotNow() : SLOTS.find((s) => !day.meals.some((m) => m.slot === s)) ?? 'snack'); // when you press it: the page can be open for hours
  const fromName = isToday ? 'yesterday' : dateLong(addDays(date, -1));

  const nums = (kcal, protein) => h('span', { class: 'food-nums num' }, h('span', {}, kcalText(kcal)), ' ', h('span', {}, `${number(protein)} g protein`));
  return h('section', { class: 'card' },
    h('div', { class: 'row between' }, h('h2', {}, 'What you ate'),
      h('div', { class: 'row' },
        before.length > 0 && h('button', { type: 'button', class: 'btn', onclick: () => copyFood(before, date, fromName) }, isToday ? 'Copy yesterday’s food' : `Copy food from ${fromName}`),
        h('button', { type: 'button', class: 'btn main-action', onclick: () => add(nextSlot()) }, 'Add food'))),
    !day.meals.length && h('p', { class: 'empty' }, 'Nothing here yet. Say what you ate, and the agent works out the calories and protein.'),
    h('div', { class: 'food-log' }, SLOTS.map((slot) => {
      const list = day.meals.filter((m) => m.slot === slot);
      const sum = (k) => list.reduce((t, m) => t + m[k], 0);
      return h('div', { class: 'food-group' },
        h('div', { class: 'food-row food-group-head' }, h('h3', {}, slotName[slot]),
          list.length ? nums(sum('kcal'), sum('protein')) : day.meals.length > 0 && h('span', { class: 'food-none muted' }, isToday ? 'Nothing yet' : 'Nothing logged'),
          h('button', { type: 'button', class: 'btn food-end', onclick: () => add(slot) }, 'Add', h('span', { class: 'sr' }, ` to ${slotName[slot].toLowerCase()}`))),
        list.length > 0 && h('ul', {}, list.map((m) => h('li', { 'data-id': m.id }, h('button', { type: 'button', class: 'food-row food-item', onclick: () => change(m) },
          h('span', { class: 'food-name' }, m.name, m.estimated ? [' ', h('span', { class: 'muted small' }, 'estimated')] : ''),
          ' ', nums(m.kcal, m.protein), ' ', h('span', { class: 'food-end food-change' }, 'Change'))))));
    })));
}

function fortnight(day, days, ctx) {
  const { today } = ctx.state;
  const target = day.targets?.kcal;
  const logged = days.filter((d) => d.kcal > 0);
  const isToday = day.date === today;
  // Today isn't over, so it doesn't count for or against.
  const full = logged.filter((d) => d.date !== today);
  const hit = full.filter((d) => d.onTarget).length;
  const average = full.length && full.reduce((t, d) => t + d.kcal, 0) / full.length;
  const words = !full.length ? '' : target
    ? `${isToday ? 'Before today, ' : ''}${number(hit)} of ${plural(full.length, 'logged day was', 'logged days were')} within 10% of your target.`
    : `${isToday ? 'Before today, you' : 'You'} ate ${kcalText(average)} a day on average.`;
  let chart = null;
  if (logged.length) {
    chart = barChart({
      label: `Calories for the 14 days up to ${dateFull(day.date)}`, color: 'var(--food)', measure: 'Calories',
      items: days.map((d) => ({ label: dateShort(d.date), full: dateLong(d.date), value: d.kcal || null })),
      ref: target ? { value: target, label: `Target ${number(target)}` } : null, format: (v, axis) => (axis ? number(v) : kcalText(v)),
    });
    chart.querySelector('thead th').textContent = 'Day';
  }
  return h('section', { class: 'card' },
    h('div', { class: 'stack-s' }, h('h2', { class: 'tag is-food' }, isToday ? 'Calories, last 14 days' : `Calories, 14 days up to ${dateShort(day.date, today)}`), words && h('p', { class: 'muted' }, words)),
    chart ?? h('p', { class: 'empty' }, 'No food in these 14 days. Each day you log shows here as a bar.'));
}

export default {
  title: 'Food',
  async load(ctx) {
    const date = dayFrom(ctx);
    const get = (d) => api('GET', `/api/day?date=${d}`);
    // Each answer covers one Monday to Sunday, so 14 days in a row can touch three of them.
    const [day, week2, week3, foods] = await Promise.all([get(date), get(addDays(date, -7)), get(addDays(date, -13)), api('GET', '/api/foods')]);
    const before = day.meals.length ? [] : (await get(addDays(date, -1))).meals;
    const known = new Map([week3, week2, day].flatMap((x) => x.week).map((d) => [d.date, d]));
    return { day, foods, before, days: Array.from({ length: 14 }, (_, i) => known.get(addDays(date, i - 13))) };
  },
  render({ day, foods, before, days }, ctx) {
    return h('div', { class: 'view food-view' },
      h('div', { class: 'page-head' }, h('h1', {}, `Food ${onDay(day.date, ctx.state.today)}`), dayPicker(day.date, ctx)),
      h('div', { class: 'food-top' }, calories(day, ctx), water(day)),
      eaten(day, before, foods, ctx),
      fortnight(day, days, ctx));
  },
};
