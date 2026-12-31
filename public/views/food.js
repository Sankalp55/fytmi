// One day of food and water, and the calories for the 14 days up to it.
import { h, api, toast, icon, roundButton, number, unit, addDays, dateLong, dateFull, dateShort, weekdayShort } from '../lib/ui.js';
import { barChart, meterRow } from '../lib/charts.js';
import { mealDialog } from '../lib/forms.js';
import { slotName, slotNow, foodWords, proteinLeft } from '../lib/words.js';
import { moment, play, EASE } from '../lib/motion.js';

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
    el.parentElement.classList.remove('typing');
    if (d) toast('Pick today or an earlier day.');
  };
  const step = (id, name, label, to, off) => h('button', { type: 'button', id, class: 'icon-btn', 'aria-label': label, title: label, disabled: off, onclick: () => goTo(ctx, to, id) }, icon(name));
  return h('div', { class: 'food-days', role: 'group', 'aria-label': 'Choose a day' },
    !last && h('button', { type: 'button', class: 'btn', onclick: () => goTo(ctx, today, 'food-date') }, 'Today'),
    step('food-prev', 'left', 'Previous day', addDays(date, -1), date <= FIRST_DAY),
    // Typing a date changes it one part at a time, so a typed date waits for Enter or for leaving the box.
    h('label', { class: 'food-day' }, h('span', { 'aria-hidden': 'true' }, last ? 'Today' : date === addDays(today, -1) ? 'Yesterday' : `${weekdayShort(date)} ${dateShort(date)}`), h('input', {
      type: 'date', id: 'food-date', 'aria-label': 'Go to a day', value: date, min: FIRST_DAY, max: today,
      onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); commit(e.target); } else if (e.key === 'Escape' && typing) { typing = false; e.target.value = date; e.target.parentElement.classList.remove('typing'); } else if (/^(\d|Arrow.*|Backspace|Delete)$/.test(e.key)) { typing = true; e.target.parentElement.classList.add('typing'); } },
      onkeyup: (e) => { if (e.key === 'Tab') e.target.parentElement.classList.add('typing'); }, // with the keyboard you see which part you are on
      onclick: (e) => { try { e.target.showPicker(); } catch { /* it opens by itself, or you type */ } },
      onchange: (e) => { if (!typing) commit(e.target); },
      onblur: (e) => { e.target.parentElement.classList.remove('typing'); if (typing && e.target.isConnected) commit(e.target); },
    })),
    step('food-next', 'right', 'Next day', addDays(date, 1), last));
}

/** Eaten against target, filled in. Past the target, a mark shows where it was. */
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
  return h('section', { class: 'card is-food' }, h('h2', { class: 'tag', style: { '--icon': 'var(--i-flame)' } }, 'Calories and protein'),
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

/* ---- the water, in glasses of 250 ml. Only a picture: the number above says it too ---- */
const GLASS = 250;
const RIM = 5; // where the water stands in a full glass, from the top
const FLOOR = 26;
const tank = { ml: 0, stir: [], glasses: 0 }; // what the glasses show at this moment and how rough the water is, kept when the screen is drawn again
const side = (y) => 1.6 + (y - 1) * 0.1; // a glass is narrower at the bottom
/** The shape of the water in one glass, `full` from 0 to 1. The surface is a wave that is `rough` pixels high. */
function waterShape(full, rough, time) {
  if (full <= 0) return '';
  const top = FLOOR - (FLOOR - RIM) * full;
  const left = side(top);
  const wide = 22 - 2 * left;
  const line = Array.from({ length: 9 }, (_, i) => `${(left + (wide * i) / 8).toFixed(2)} ${(top + Math.min(rough, (FLOOR - top) / 2) * Math.sin(i * 0.95 - time / 75)).toFixed(2)}`);
  return `M${line.join('L')}L${22 - side(FLOOR)} ${FLOOR}H${side(FLOOR)}Z`;
}
function glass() {
  return h('svg', { class: 'food-glass', viewBox: '0 0 22 28' }, h('path', { class: 'food-glass-water' }), h('path', { class: 'food-glass-wall', d: `M1 1L3.4 25Q3.6 27 5.6 27H16.4Q18.4 27 18.6 25L21 1` }));
}
/** The row of glasses. It pours or drains from what was shown before, at the speed of a tap: fast at first, and slower at the end. */
function glasses(ml) {
  const when = moment();
  if (when !== 'change') Object.assign(tank, { ml: when === 'enter' ? 0 : ml, stir: [] });
  const count = (n) => Math.max(1, Math.ceil(n / GLASS));
  const all = Array.from({ length: Math.max(count(tank.ml), count(ml)) }, glass);
  const row = h('div', { class: 'food-glasses', 'aria-hidden': 'true' }, all);
  const draw = (time) => all.forEach((g, i) => g.firstChild.setAttribute('d', waterShape(Math.min(1, tank.ml / GLASS - i), (tank.stir[i] ?? 0) * 2.6, time)));
  /** The last glass is empty: it goes, and with it perhaps a whole line of them. */
  const clear = () => {
    const g = all.pop();
    tank.glasses = all.length;
    const go = () => { const tall = row.offsetHeight; g.remove(); if (row.offsetHeight < tall) play(row, [{ height: `${tall}px` }, { height: `${row.offsetHeight}px` }], { ms: 240 }); };
    const a = play(g, [{ transform: 'none', opacity: 1 }, { transform: 'translateY(8px)', opacity: 0 }], { ms: 150, ease: EASE.leave });
    if (a) a.onfinish = go; else go();
  };
  let last = performance.now();
  const step = (now) => {
    if (!row.isConnected) return; // drawn again: the new row carries on from here
    const dt = Math.min(40, Math.max(0, now - last));
    last = now;
    const left = ml - tank.ml;
    const flow = Math.sign(left) * Math.min(Math.abs(left), Math.max(0.5, Math.abs(left) * 0.0045) * dt);
    const [from, to] = [tank.ml, tank.ml + flow].sort((a, b) => a - b);
    tank.ml += flow;
    all.forEach((_, i) => { tank.stir[i] = flow && from < (i + 1) * GLASS && to > i * GLASS ? 1 : (tank.stir[i] ?? 0) * Math.exp(-dt / 230); });
    draw(now);
    if (all.length > count(ml) && tank.ml <= (all.length - 1) * GLASS) clear();
    if (tank.ml !== ml || all.length > count(ml) || tank.stir.some((r) => r > 0.03)) requestAnimationFrame(step);
    else { tank.stir = []; draw(now); }
  };
  draw(last);
  // A new glass is put down first, then the water comes.
  if (when === 'change') all.slice(tank.glasses).forEach((g, i) => play(g, [{ transform: 'translateY(-12px)', opacity: 0 }, { opacity: 1, offset: 0.3 }, { transform: 'none' }], { ms: 340, delay: i * 50, ease: EASE.land }));
  tank.glasses = all.length;
  if (tank.ml !== ml || tank.stir.length) requestAnimationFrame(step);
  return row;
}

function water(day) {
  const ounces = (ml) => (unit.imperial ? ` (${number(ml / 29.5735)} fl oz)` : '');
  const add = async (ml) => {
    try { const r = await api('POST', '/api/water', { date: day.date, ml }); toast(`Saved: ${r.label}`, { change: r.change }); } catch (e) { toast(e.message); }
  };
  const none = day.water <= 0;
  const less = Math.min(250, day.water) || 250;
  return h('section', { class: 'card is-water' }, h('h2', { class: 'tag', 'data-home': 'water' }, 'Water'),
    h('div', {}, h('span', { class: 'big' }, `${number(day.water / 1000, 2)} L`), unit.imperial && ` ${ounces(day.water).trim()}`),
    glasses(day.water),
    h('div', { class: 'food-water' },
      // Stays focusable at zero, so the keyboard doesn't lose its place on the last tap.
      h('button', { type: 'button', class: 'btn', 'aria-label': `Take off ${less} ml${ounces(less)}`, title: `Take off ${less} ml${ounces(less)}`, 'aria-disabled': none && 'true', onclick: () => { if (!none) add(-less); } }, icon('minus')),
      [250, 500].map((ml) => h('button', { type: 'button', class: 'btn', onclick: () => add(ml) }, h('span', { class: 'sr' }, 'Add '), icon('plus'), `${ml} ml${ounces(ml)}`))));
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

/* ---- the list, when it is drawn again ---- */
let drawnDay = null;
/** A picture of something that is about to go, laid over the place where it was. Nothing in it can be pressed or found. */
function ghost(el) {
  const copy = el.cloneNode(true);
  copy.querySelectorAll('.roll').forEach((r) => r.remove());
  copy.querySelectorAll('.rolling').forEach((r) => r.classList.remove('rolling'));
  copy.querySelectorAll('button').forEach((b) => b.replaceWith(h('div', { class: b.className }, [...b.childNodes])));
  copy.querySelectorAll('[data-id]').forEach((e) => e.removeAttribute('data-id'));
  copy.removeAttribute('data-id');
  copy.setAttribute('aria-hidden', 'true');
  copy.classList.add('food-ghost');
  const at = el.getBoundingClientRect();
  Object.assign(copy.style, { left: `${at.x - el.closest('.card').getBoundingClientRect().x}px`, top: `${topIn(el)}px`, width: `${at.width}px`, height: `${at.height}px` });
  return copy;
}
/** How far down its card something is now, also when it's on its way. */
const topIn = (el) => el.getBoundingClientRect().top - el.closest('.card').getBoundingClientRect().top;
/** A card gets its new height bit by bit. What is below it has its new place already and moves there by itself, so this takes no room. */
function stretch(card, tall, delay = 0) {
  const now = card.offsetHeight;
  if (tall !== now) play(card, [{ height: `${tall}px`, marginBottom: `${now - tall}px` }, { height: `${now}px`, marginBottom: '0px' }], { ms: 420, delay, ease: EASE.land });
}
/** Another day: the days lie side by side, so the whole list moves over, one meal just behind the other. */
function turnTo(log, old, way, from) {
  const card = log.parentElement;
  // These rows aren't new, they are of another day.
  log.getAnimations({ subtree: true }).forEach((a) => a.cancel());
  card.append(old);
  const far = card.offsetWidth;
  const how = (i) => ({ ms: 440, delay: i * 26, ease: EASE.out });
  const moves = [...log.children].map((g, i) => play(g, [{ transform: `translateX(${way * far}px)` }, { transform: 'none' }], how(i)));
  [...old.children].forEach((g, i) => play(g, [{ transform: `translateX(${from[i]}px)` }, { transform: `translateX(${-way * far}px)` }], { ...how(i), fill: 'both' }));
  Promise.allSettled(moves.map((a) => a?.finished)).then(() => old.remove());
}
/** The same day with other food. What stays moves by itself (settle does that). This takes away what is gone first, and marks what has changed. */
function closeUp(log, rows) {
  const card = log.parentElement;
  let wait = 0;
  for (const [id, { text, copy }] of rows) {
    const now = log.querySelector(`[data-id="${CSS.escape(id)}"]`);
    if (now && now.textContent !== text) play(now, [{ backgroundColor: '#FFF3C9' }, { backgroundColor: '#FFF3C9', offset: 0.4 }, {}], { ms: 1300, ease: 'ease-out' });
    if (now) continue;
    wait = 130;
    card.append(copy);
    play(copy, [{ transform: 'none', opacity: 1 }, { opacity: 1, offset: 0.35 }, { transform: 'translateX(160px)', opacity: 0 }], { ms: 240, ease: 'cubic-bezier(.45, 0, .8, .6)', fill: 'both' })
      .finished.then(() => copy.remove(), () => {});
  }
  // The rows below wait until there is room for them.
  if (wait) for (const el of [...log.querySelectorAll('[data-id]'), card.nextElementSibling]) el.getAnimations().forEach((a) => a.effect.updateTiming({ delay: wait }));
  return wait;
}
/** Call it while the old screen is still there. It moves the new list and the cards once they have taken its place. */
function carryOver(log, date) {
  const from = drawnDay;
  drawnDay = date;
  const old = moment() === 'change' && document.querySelector('.food-log:not(.food-ghost)');
  if (!old) return;
  const [top, card] = ['.food-top', '.food-eaten'].map((c) => document.querySelector(c).offsetHeight);
  const copy = from !== date && ghost(old);
  const at = [...old.children].map((g) => g.getBoundingClientRect().x - old.getBoundingClientRect().x); // not 0 when you go on before the last turn is over
  const rows = copy ? [] : [...old.querySelectorAll('li[data-id]')].map((li) => [li.dataset.id, { text: li.textContent, copy: ghost(li) }]);
  queueMicrotask(() => {
    if (copy) turnTo(log, copy, date > from ? 1 : -1, at);
    stretch(log.parentElement, card, copy ? 0 : closeUp(log, rows));
    stretch(document.querySelector('.food-top'), top);
  });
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

  const nums = (kcal, protein) => h('span', { class: 'food-nums' }, h('span', { class: 'num' }, kcalText(kcal)), ' ', h('span', { class: 'num' }, `${number(protein)} g protein`));
  const log = h('div', { class: 'food-log' }, SLOTS.map((slot) => {
    const list = day.meals.filter((m) => m.slot === slot);
    const sum = (k) => list.reduce((t, m) => t + m[k], 0);
    return h('div', { class: 'food-group' },
      h('div', { class: 'food-row food-group-head', 'data-id': slot }, h('h3', {}, slotName[slot]),
        list.length ? nums(sum('kcal'), sum('protein')) : day.meals.length > 0 && h('span', { class: 'food-none muted' }, isToday ? 'Nothing yet' : 'Nothing logged'),
        Object.assign(roundButton('plus', `Add to ${slotName[slot].toLowerCase()}`, () => add(slot)), { className: 'round food-end' })),
      list.length > 0 && h('ul', {}, list.map((m) => h('li', { 'data-id': m.id }, h('button', { type: 'button', class: 'food-row food-item', onclick: () => change(m) },
        h('span', { class: 'food-name' }, m.name, m.estimated ? [' ', h('span', { class: 'muted small' }, 'estimated')] : ''),
        ' ', nums(m.kcal, m.protein), ' ', h('span', { class: 'food-end chev' }, h('span', { class: 'sr' }, 'Edit')))))));
  }));
  carryOver(log, date);
  return h('section', { class: 'card is-food food-eaten' },
    h('div', { class: 'row between' }, h('h2', { class: 'tag' }, isToday ? 'Meals' : 'Meals that day'),
      h('div', { class: 'row' },
        before.length > 0 && h('button', { type: 'button', class: 'btn', onclick: () => copyFood(before, date, fromName) }, isToday ? 'Copy yesterday’s food' : `Copy food from ${fromName}`),
        h('button', { type: 'button', class: 'btn main-action', onclick: () => add(nextSlot()) }, 'Add food'))),
    !day.meals.length && h('p', { class: 'empty' }, ctx.tell ? 'Nothing here yet. Say what you ate, and the agent works out the calories and protein.' : 'Nothing here yet.'),
    log);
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
  return h('section', { class: 'card is-food' },
    h('div', { class: 'stack-s' }, h('h2', { class: 'tag', style: { '--icon': 'var(--i-chart)' } }, isToday ? 'Calories, last 14 days' : `Calories, 14 days up to ${dateShort(day.date, today)}`), words && h('p', { class: 'muted' }, words)),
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
      h('div', { class: 'page-head' }, h('h1', {}, 'Food', h('span', { class: 'sr' }, ` ${onDay(day.date, ctx.state.today)}`)), dayPicker(day.date, ctx)),
      h('div', { class: 'food-top' }, calories(day, ctx), water(day)),
      eaten(day, before, foods, ctx),
      fortnight(day, days, ctx));
  },
};
