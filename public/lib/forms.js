// The small add and edit dialogs that more than one screen uses.
import { h, api, field, choices, formDialog, unit, toUser, fromUser, weightNumber, number, dateShort, dateFull } from './ui.js';
import { slotNow, slotName, proteinWords } from './words.js';

const dateField = (value, today) => field('Date', { name: 'date', type: 'date', value, max: today });

export function weightDialog({ today, date = today, kg, last }) {
  // Changing a weight keeps its day: a new day would be a second weigh-in, not a change.
  return formDialog(kg ? 'Change weight' : 'Add weight', h('div', { class: 'fields' },
    field('Weight', { name: 'w', type: 'number', unit: unit.weight, value: kg ? weightNumber(kg) : null, placeholder: last ? weightNumber(last) : '' }), kg ? h('p', { class: 'muted', style: { 'padding-bottom': '11px' } }, dateFull(date)) : dateField(date, today)), {
    submit: (v) => {
      if (v.w == null) throw new Error('Type your weight.');
      if (!kg && !v.date) throw new Error('Pick the day.');
      if (kg && v.w === Number(weightNumber(kg))) return null; // shown rounded, so saving it untouched would change it
      return api('POST', '/api/weights', { kg: fromUser.weight(v.w), date: kg ? date : v.date });
    },
  });
}

export const MEASURES = [['waist', 'Waist'], ['chest', 'Chest'], ['hips', 'Hips'], ['arm', 'Arm'], ['thigh', 'Thigh'], ['body_fat', 'Body fat']];
export function measureDialog({ today, date = today, row }) {
  const shown = (k) => (row?.[k] == null ? null : Math.round((k === 'body_fat' ? row[k] : toUser.length(row[k])) * 10) / 10);
  return formDialog(row ? 'Change measurements' : 'Add measurements', [
    h('p', { class: 'muted' }, row ? dateFull(row.date) : 'Fill in any you have.'),
    h('div', { class: 'fields' }, MEASURES.map(([k, name]) => field(name, { name: k, type: 'number', unit: k === 'body_fat' ? '%' : unit.length, value: shown(k) }))),
    !row && dateField(date, today)], {
    submit: (v) => {
      if (!row && !v.date) throw new Error('Pick the day.');
      const out = { date: row ? row.date : v.date };
      // Only what was typed is sent, so inches never nudge a value saved in cm. A cleared box removes that value.
      for (const [k] of MEASURES) if (v[k] !== shown(k)) out[k] = v[k] == null ? null : k === 'body_fat' ? v[k] : fromUser.length(v[k]);
      if (row && Object.keys(out).length === 1) return null;
      return api('POST', '/api/measurements', out);
    },
    remove: row && (() => api('DELETE', `/api/measurements/${row.id}`)),
  });
}

const MACROS = [['protein', 'Protein'], ['carbs', 'Carbs'], ['fat', 'Fat']];
const numbersText = (f) => [`${number(f.kcal)} kcal`, ...MACROS.map(([k, n]) => `${number(f[k])} g ${n.toLowerCase()}`)].join(', ');
/**
 * Add or change food. You type what it was and the agent works out the numbers.
 * `foods` are things eaten before: their numbers are known, so they are saved as they are.
 * `tell(what, {slot, date})` sends it to the agent. Without it (no Claude on this Mac) you type the numbers yourself.
 */
export function mealDialog({ today, date = today, slot = slotNow(), meal, foods = [], tell }) {
  let known = meal ?? null; // the food these numbers belong to
  const what = field('What did you eat?', { name: 'name', value: meal?.name, placeholder: '2 rotis, a bowl of dal and curd', maxlength: 500, oninput: () => show() });
  const box = what.querySelector('input');
  const numbers = h('div', { class: 'fields', hidden: Boolean(tell) }, field('Calories', { name: 'kcal', type: 'number', unit: 'kcal', value: meal?.kcal }), MACROS.map(([k, n]) => field(n, { name: k, type: 'number', unit: 'g', value: meal?.[k] })));
  const about = h('p', { class: 'muted', 'aria-live': 'polite' });
  const own = tell && h('div', {}, h('button', { type: 'button', class: 'link', onclick: () => { numbers.hidden = false; own.hidden = true; show(); numbers.querySelector('input').focus(); } }, 'Type the numbers yourself'));
  const same = () => known && box.value.trim() === known.name;
  const show = () => { about.hidden = !numbers.hidden; about.textContent = same() ? numbersText(known) : 'The agent works out the calories and protein.'; };
  const fill = (f) => { known = f; box.value = f.name; for (const k of ['kcal', 'protein', 'carbs', 'fat']) numbers.querySelector(`[name=${k}]`).value = f[k] ?? ''; show(); };
  show();
  return formDialog(meal ? 'Change food' : 'Add food', [
    what, about, numbers,
    !meal && foods.length > 0 && h('div', { class: 'stack-s' }, h('h3', {}, 'Eaten before'), h('div', { class: 'choices' }, foods.slice(0, 6).map((f) => h('button', { type: 'button', class: 'btn quiet', style: { background: 'var(--chalk)', 'white-space': 'normal', 'text-align': 'left' }, onclick: () => fill(f) }, f.name)))),
    choices('Meal', 'slot', Object.entries(slotName), meal?.slot ?? slot),
    dateField(meal?.date ?? date, today), own], {
    submit: async (v) => {
      if (!v.name) throw new Error('Type what you ate.');
      if (!v.date) throw new Error('Pick the day.');
      const typed = !numbers.hidden;
      if (typed && v.kcal == null) throw new Error('Type the calories.');
      if (!typed && !same()) {
        if (meal && (v.slot !== meal.slot || v.date !== meal.date)) await api('PATCH', `/api/meals/${meal.id}`, { slot: v.slot, date: v.date });
        tell(v.name, v);
        return null;
      }
      const from = typed ? v : known;
      const body = { slot: v.slot, date: v.date, name: v.name, kcal: from.kcal, protein: from.protein ?? 0, carbs: from.carbs ?? 0, fat: from.fat ?? 0 };
      // Still an estimate if these are the numbers the agent worked out.
      body.estimated = Boolean(known?.estimated && ['kcal', 'protein', 'carbs', 'fat'].every((k) => body[k] === known[k]));
      const r = await (meal ? api('PATCH', `/api/meals/${meal.id}`, body) : api('POST', '/api/meals', body));
      return { ...r, label: `${r.label}. ${proteinWords(r.day_so_far, today)}` };
    },
    remove: meal && (() => api('DELETE', `/api/meals/${meal.id}`)),
  });
}

/** "3 × 8 at 70 kg", "8, 8, 7 at 70 kg", "5.2 km in 31 min" */
const load = (kg) => weightNumber(kg, unit.imperial ? 1 : 2);
const repsText = (n) => `${n ?? '–'} ${n === 1 ? 'rep' : 'reps'}`;
const setText = (s) => (s.kg ? `${s.reps ?? '–'} × ${load(s.kg)} ${unit.weight}` : repsText(s.reps));
const timeText = (s) => [s.km != null && `${Math.round(toUser.distance(s.km) * 100) / 100} ${unit.distance}`, s.minutes != null && `${s.minutes} min`].filter(Boolean).join(' in ') + (s.kg ? ` with ${load(s.kg)} ${unit.weight}` : '') + (s.reps ? ` for ${repsText(s.reps)}` : '');
export function setsText(sets) {
  if (!sets.length) return '';
  const timed = (s) => s.km != null || s.minutes != null;
  if (sets.some(timed)) return sets.map((s) => (timed(s) ? timeText(s) : setText(s))).join(', ');
  const kgs = [...new Set(sets.map((s) => s.kg ?? null))];
  const reps = sets.map((s) => s.reps ?? '–');
  const same = new Set(reps).size === 1;
  if (kgs.length === 1) return `${same ? `${sets.length} × ${reps[0]}` : reps.join(', ')}${kgs[0] ? ` at ${load(kgs[0])} ${unit.weight}` : ''}`;
  // With a set that has no weight, one "kg" at the end would read as if its reps were kilos.
  return sets.some((s) => !s.kg) ? sets.map(setText).join(', ') : `${sets.map((s) => `${s.reps ?? '–'} × ${load(s.kg)}`).join(', ')} ${unit.weight}`;
}
export { dateShort };
