// Add or change a workout. People use this between sets, so it fills in what they did last time.
import { h, api, field, choiceRow, formDialog, values, readNumber, logName, icon, iconButton, toast, unit, toUser, fromUser, dateShort } from './ui.js';
import { setsText } from './forms.js';
import { measureParts, moveParts, unfold, slideIn } from './effects.js';

const tidy = (n) => String(Math.round(n * 100) / 100);
/** What one set holds in each mode. `show` turns a stored value into yours, `read` turns it back. */
const COLUMNS = {
  sets: [
    { key: 'reps', head: () => 'Reps', say: () => 'reps', show: tidy, read: (v) => v, keys: 'numeric' },
    { key: 'kg', head: () => 'Weight (kg)', say: () => 'weight in kg', show: tidy, read: (v) => v, keys: 'decimal' },
  ],
  time: [
    { key: 'minutes', head: () => 'Minutes', say: () => 'minutes', show: tidy, read: (v) => v, keys: 'decimal' },
    { key: 'km', head: () => `Distance (${unit.distance})`, say: () => `distance in ${unit.distance}`, show: (v) => tidy(toUser.distance(v)), read: fromUser.distance, keys: 'decimal' },
  ],
};
const MODES = [['sets', 'Sets and reps'], ['time', 'Time and distance']];
const EFFORT = [['', 'Leave empty'], ['1', '1, very easy'], ['2', '2'], ['3', '3, easy'], ['4', '4'], ['5', '5, medium'], ['6', '6'], ['7', '7, hard'], ['8', '8'], ['9', '9, very hard'], ['10', '10, all I had']];

const isTime = (sets) => sets.some((s) => s.km != null || s.minutes != null);
/** A carry holds minutes and kilos. The form shows them apart, so it keeps both kinds whichever one you look at. */
const hasBoth = (sets) => isTime(sets) && sets.some((s) => s.reps != null || s.kg != null);
const isFilled = (s) => Object.values(s).some((v) => v != null);
/**
 * One exercise while it is being typed. `auto` means its sets came from last time and nobody changed them yet.
 * `switched` means the person picked the mode, so only that mode's numbers are saved, unless it opened with `both` kinds.
 * `own` holds the sets that were saved in this workout or typed in now. The others still show last time.
 */
const modeOf = (e) => (isTime(e?.sets ?? []) ? 'time' : 'sets');
const exerciseFrom = (e) => ({ name: e?.name ?? '', mode: modeOf(e), both: hasBoth(e?.sets ?? []), sets: e?.sets?.length ? e.sets.map((s) => ({ ...s })) : [{}], own: new Set(), auto: false, switched: false, removed: false });

/** New workouts closed before saving, so a wrong tap mid-workout loses nothing. Each log has its own; the last one comes back first. */
const drafts = {};
let groups = 0;

/**
 * workout: change this one. copyFrom: do this one again, today.
 * exercises: [{name, date, sets}], what was done last time. names: workout names used before.
 */
export function workoutDialog({ today, date = today, workout, copyFrom, exercises: known = [], names = [], fresh = false }) {
  const from = workout ?? copyFrom;
  const waiting = (drafts[logName()] ??= []);
  const kept = from || fresh ? null : waiting.at(-1);
  const first = kept?.fields ?? { name: from?.name, date: workout?.date ?? date, minutes: from?.minutes, effort: workout?.effort, note: workout?.note };
  const list = kept?.list ?? (from?.exercises ?? []).map(exerciseFrom);
  if (workout) for (const ex of list) ex.own = new Set(ex.sets);
  if (!list.length) list.push(exerciseFrom());
  let touched = Boolean(kept);
  let saved = false;

  const group = ++groups;
  const lastTime = (name) => { const k = name.trim().toLowerCase(); return k ? known.find((x) => x.name.toLowerCase() === k && (!workout || x.date < workout.date)) : null; };
  const nameOf = (ex) => ex.name.trim() || `Exercise ${list.indexOf(ex) + 1}`;
  const parts = new Map();
  const box = h('div', { class: 'workout-form-list' });

  let blocks = new Map(); // the element of each exercise
  /** Draws every exercise again from `list`, then puts the focus where it helps. What was added or removed opens or closes. */
  const draw = (focus) => {
    const before = measureParts(blocks);
    blocks = new Map(list.map((ex, i) => [ex, block(ex, i)]));
    box.replaceChildren(...blocks.values());
    focus?.()?.focus();
    moveParts(before, blocks, { kind: (el) => el.classList[0], follow: true });
  };
  const change = () => { touched = true; };

  function block(ex, i) {
    if (ex.removed) {
      const back = h('button', { type: 'button', class: 'btn', 'aria-label': `Put it back: ${nameOf(ex)}`, onclick: () => { ex.removed = false; draw(() => parts.get(ex).name); } }, 'Put it back');
      parts.set(ex, { back });
      return h('div', { class: 'workout-form-gone' }, h('span', {}, `${nameOf(ex)} is removed.`), back);
    }
    const id = `wx${group}-${i}`;
    const el = { inputs: [], removes: [] };
    parts.set(ex, el);
    const last = h('p', { class: 'muted small', 'aria-live': 'polite' });
    const sets = h('div', { class: 'workout-form-sets' });
    const modes = h('fieldset', {});
    const showLast = () => {
      const l = lastTime(ex.name);
      const had = last.textContent;
      last.textContent = l && setsText(l.sets) ? `Last time: ${setsText(l.sets)} on ${dateShort(l.date, today)}` : '';
      if (!had && last.textContent && last.isConnected) unfold(last);
    };

    const pick = (v) => {
      ex.mode = v;
      ex.switched = true;
      ex.auto = false;
      change();
      drawSets();
      slideIn(el.inputs, v === 'time' ? 1 : -1);
    };
    const drawModes = () => modes.replaceChildren(el.legend, choiceRow(`${id}-mode`, MODES, ex.mode, pick));

    let rows = new Map(); // the element of each set
    const drawSets = () => {
      const before = measureParts(rows);
      const columns = COLUMNS[ex.mode];
      const [other, otherName] = MODES.find(([m]) => m !== ex.mode);
      const more = h('p', { class: 'muted small' });
      const showMore = () => {
        const n = ex.both || ex.switched ? ex.sets.flatMap((s, i) => (COLUMNS[other].some((c) => s[c.key] != null) ? i + 1 : [])) : [];
        const also = ex.both ? ' also' : '';
        more.hidden = !n.length;
        more.textContent = n.length ? `${n.length === 1 ? `Set ${n[0]}${also} has` : `Sets ${n.join(', ')}${also} have`} numbers under “${otherName}”${ex.both ? '' : ' that won’t be saved'}.` : '';
      };
      showMore();
      el.inputs = [];
      el.removes = [];
      el.add = h('button', { type: 'button', class: 'btn workout-form-add', onclick: () => {
        ex.sets.push({ ...ex.sets.at(-1) });
        ex.auto = false;
        change();
        drawSets();
        el.inputs.at(-columns.length).focus();
      } }, icon('plus'), 'Add set');
      rows = new Map(ex.sets.map((s, n) => [s, h('div', { class: 'workout-form-set' }, h('span', { class: 'num', 'aria-hidden': 'true' }, n + 1),
        columns.map((c) => {
          const input = h('input', { inputmode: c.keys, autocomplete: 'off', enterkeyhint: 'next', value: s[c.key] == null ? '' : typeof s[c.key] === 'string' ? s[c.key] : c.show(s[c.key]), onfocus: (e) => e.target.select(),
            // Only a number you type is converted, so opening and saving in miles never shifts what was stored in kilometres.
            // Something that isn't a number stays as the text it is, for Save to point at.
            oninput: (e) => {
              ex.auto = false;
              // A set is counted in reps or in time, and weight goes with both. So reps you type take the place of last time's minutes, and the other way round.
              if (ex.both && c.key !== 'kg' && !ex.own.has(s)) {
                ex.own.add(s);
                if (columns.every((k) => k.key === 'kg' || s[k.key] == null) && (ex.mode === 'sets' || s.reps != null)) { for (const k of COLUMNS[other]) delete s[k.key]; showMore(); }
              }
              const v = readNumber(e.target.value);
              if (v == null) delete s[c.key]; else s[c.key] = Number.isNaN(v) ? e.target.value : c.read(v);
            } });
          input.say = () => `${nameOf(ex)}, set ${n + 1}, ${c.say()}`;
          el.inputs.push(input);
          return input;
        }),
        el.removes[n] = iconButton('close', '', () => {
          ex.sets.splice(n, 1);
          ex.auto = false;
          change();
          drawSets();
          (el.removes[Math.min(n, ex.sets.length - 1)] ?? el.add).focus();
        }))]));
      sets.replaceChildren(
        more,
        ...(ex.sets.length ? [h('div', { class: 'workout-form-set small muted', 'aria-hidden': 'true' }, h('span', {}, 'Set'), columns.map((c) => h('span', {}, c.head())))] : []),
        ...rows.values(),
        el.add);
      label();
      moveParts(before, rows);
    };
    const label = () => {
      el.inputs.forEach((x) => x.setAttribute('aria-label', x.say()));
      el.removes.forEach((b, n) => { b.setAttribute('aria-label', `Remove ${nameOf(ex)}, set ${n + 1}`); b.title = 'Remove set'; });
      el.add.setAttribute('aria-label', `Add set to ${nameOf(ex)}`);
      el.remove.setAttribute('aria-label', `Remove ${nameOf(ex)}`);
      el.legend.textContent = `What to write down for ${nameOf(ex)}`;
    };

    el.legend = h('legend', { class: 'sr' });
    el.remove = iconButton('trash', 'Remove exercise', () => {
      change();
      if (ex.name.trim() || ex.sets.some(isFilled)) { ex.removed = true; draw(() => parts.get(ex).back); return; }
      list.splice(list.indexOf(ex), 1);
      draw(() => addExercise);
    });
    el.name = h('input', { id, list: `wx${group}-known`, value: ex.name, maxlength: 60, autocomplete: 'off', autocapitalize: 'sentences', enterkeyhint: 'next', oninput: (e) => {
      ex.name = e.target.value;
      const l = lastTime(ex.name);
      if (l?.sets.length && (ex.auto || !ex.sets.some(isFilled))) Object.assign(ex, exerciseFrom(l), { name: ex.name, auto: true });
      else if (!l?.sets.length && ex.auto) Object.assign(ex, exerciseFrom(), { name: ex.name });
      else { showLast(); label(); return; }
      showLast();
      drawModes();
      drawSets();
    } });
    showLast();
    drawModes();
    drawSets();
    return h('div', { class: 'workout-form-exercise' },
      h('div', { class: 'stack workout-form-what' },
        h('div', { class: 'field' }, h('label', { for: id }, `Exercise ${i + 1}`), h('div', { class: 'workout-form-name' }, el.name, el.remove), last),
        modes),
      sets);
  }

  const addExercise = h('button', { type: 'button', class: 'btn', onclick: () => { const ex = exerciseFrom(); list.push(ex); change(); draw(() => parts.get(ex).name); } }, icon('plus'), 'Add exercise');

  const content = h('div', { class: 'workout-form', oninput: change, onkeydown: (e) => {
    // Enter goes to the next box. Saving half a workout by accident would be worse than one more tap.
    if (e.key !== 'Enter' || e.isComposing || !e.target.matches('input:not([type=radio])')) return;
    e.preventDefault();
    const stops = [...content.querySelectorAll('input:not([type=radio]), select, textarea, .workout-form-add')];
    stops[stops.indexOf(e.target) + 1]?.focus();
  } },
  kept && h('div', { class: 'workout-form-gone' }, h('span', {}, 'You didn’t save this workout last time. Go on from here.'),
    h('button', { type: 'button', class: 'btn', onclick: () => { touched = false; waiting.pop(); d.close(); workoutDialog({ today, date, exercises: known, names, fresh: true }); } }, 'Start a new one')),
  h('div', { class: 'fields rows' }, field('Name', { name: 'name', value: first.name, maxlength: 80, list: `wx${group}-names`, placeholder: 'Push day', enterkeyhint: 'next' }), field('Date', { name: 'date', type: 'date', value: first.date, max: today })),
  h('div', { class: 'stack' }, box, h('div', {}, addExercise)),
  // You only know these when you finish, so they come after the exercises.
  h('div', { class: 'fields rows' },
    field('How long', { name: 'minutes', type: 'number', unit: 'min', min: 1, value: first.minutes }),
    field('How hard it felt', { name: 'effort', options: EFFORT, value: first.effort == null ? '' : String(first.effort) })),
  field('Note', { name: 'note', multiline: true, rows: 2, maxlength: 500, value: first.note }),
  h('datalist', { id: `wx${group}-known` }, known.map((x) => h('option', { value: x.name }))),
  h('datalist', { id: `wx${group}-names` }, names.map((x) => h('option', { value: x }))));
  draw();

  const stop = (message, el) => { el?.focus(); throw new Error(message); };
  const d = formDialog(workout ? 'Edit workout' : 'Add workout', content, {
    wide: true,
    submit: async (v, form) => {
      if (!v.name) stop('Give the workout a name, like “Push day”.', form.elements.name);
      if (!v.date) stop('Pick the day you did it.', form.elements.date);
      if (v.date > today) stop('That day is still to come. Pick today or an earlier day.', form.elements.date);
      if (v.minutes != null && v.minutes < 1) stop('How long needs to be 1 minute or more.', form.elements.minutes);
      const done = [];
      list.forEach((ex, i) => {
        if (ex.removed) return;
        // What isn't a number may be in the mode that isn't on screen, so show it before pointing at it.
        for (const mode of ex.both ? ['sets', 'time'] : [ex.mode]) ex.sets.forEach((s, n) => COLUMNS[mode].forEach(({ key }, c) => {
          if (typeof s[key] !== 'string') return;
          if (mode !== ex.mode) { ex.mode = mode; draw(); }
          const input = parts.get(ex).inputs[n * COLUMNS[mode].length + c];
          stop(`${input.say()} needs to be a number.`, input);
        }));
        const sets = ex.sets.map((s) => (ex.switched && !ex.both ? Object.fromEntries(COLUMNS[ex.mode].map(({ key }) => [key, s[key]])) : s)).filter(isFilled);
        if (!sets.length && !ex.name.trim()) return;
        if (!ex.name.trim()) stop(`Exercise ${i + 1} has no name. Type what it was, or remove it.`, parts.get(ex).name);
        // Typed in a hurry as "bench press"? Keep the spelling you used before. A name that was already saved here stays as it is.
        const typed = ex.name.trim();
        done.push({ name: typed === typed.toLowerCase() && !workout?.exercises.some((e) => e.name === typed) ? lastTime(typed)?.name ?? typed : typed, sets });
      });
      const body = { name: v.name, date: v.date, minutes: v.minutes, effort: v.effort || null, note: v.note, exercises: done };
      const r = await (workout ? api('PATCH', `/api/workouts/${workout.id}`, body) : api('POST', '/api/workouts', body));
      saved = true;
      if (kept) waiting.pop();
      return workout ? { ...r, label: v.name } : r;
    },
    remove: workout && (async () => {
      const r = await api('DELETE', `/api/workouts/${workout.id}`);
      return { label: `Deleted: ${workout.name}, ${dateShort(workout.date, today)}`, change: r.change };
    }),
  });
  d.addEventListener('close', () => {
    if (workout || saved || !touched) return;
    if (kept) waiting.pop();
    const form = d.querySelector('form');
    waiting.push({ fields: { ...values(form), minutes: form.elements.minutes.value }, list }); // the text, even if it isn't a number
    if (waiting === drafts[logName()]) toast('Not saved yet. Press “Add workout” to go on.');
  });
  return d;
}
