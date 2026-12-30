// The agent's hands: a small MCP server over stdin/stdout. Claude can only do what is listed here.
// It has no access to files, the shell or the web.
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { Store, SLOTS, POSES, KINDS, TOPICS, MEASURES } from './store.mjs';
import { round, addDays } from './goal.mjs';

const store = new Store(process.env.REPBOOK_DIR, { source: 'agent', turn: process.env.REPBOOK_TURN || null,
  // The moment they wrote, so something said just before midnight stays on that day.
  now: () => new Date(process.env.REPBOOK_NOW || Date.now()) });

const N = (description) => ({ type: 'number', description });
const S = (description) => ({ type: 'string', description });
const DATE = S('YYYY-MM-DD. Leave out for today.');
const macros = { kcal: N('Calories for the whole portion eaten'), protein: N('Protein in grams'), carbs: N('Carbs in grams'), fat: N('Fat in grams') };
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const weightIn = (kg, lb) => (kg != null ? kg : lb != null ? lb * 0.45359237 : undefined);
const setShape = obj({ reps: N('Reps'), kg: N('Load in kg'), lb: N('Load in lb, when said in pounds'), minutes: N('For cardio or timed work'), km: N('Distance in km') });
const exercises = { type: 'array', description: 'One entry per exercise, one item in sets for every set done (3 sets means 3 items).', items: obj({ name: S('Common name, for example Bench press. Reuse the spelling from past workouts.'), sets: { type: 'array', items: setShape } }, ['name', 'sets']) };
// Only turns pounds into kilograms. Anything oddly shaped goes through as it is, for the store to refuse.
const setInKg = (s) => (s?.lb != null && s.kg == null ? { ...s, kg: weightIn(null, s.lb) } : s);
// The same for a goal, whose weights have names: target_lb becomes target_kg.
const pounds = (...names) => Object.fromEntries(names.map((n) => [`${n}_lb`, N(`${n}_kg in lb, when said in pounds`)]));
const goalInKg = (a) => Object.fromEntries(Object.entries(a).map(([k, v]) => (k.endsWith('_lb') ? [k.replace('_lb', '_kg'), a[k.replace('_lb', '_kg')] ?? weightIn(null, v)] : [k, v])));
const withKg = (list) => (Array.isArray(list) ? list.map((e) => (Array.isArray(e?.sets) ? { ...e, sets: e.sets.map(setInKg) } : e)) : list);
const tidy = (w) => ({ id: w.id, date: w.date, name: w.name, minutes: w.minutes, effort: w.effort, note: w.note, exercises: w.exercises });

const TOOLS = {
  log_weight: {
    description: 'Save a body weight. One per day: saving again on the same day replaces it.',
    input: obj({ kg: N('Weight in kg'), lb: N('Weight in lb, when said in pounds'), date: DATE, note: S('Optional note') }),
    run: ({ lb, kg, ...a }) => store.logWeight({ ...a, kg: weightIn(kg, lb) }),
  },
  log_measurements: {
    description: 'Save tape measurements in cm and body fat in percent. Only include what was given.',
    input: obj({ ...Object.fromEntries(MEASURES.map((m) => [m, N(m === 'body_fat' ? 'Body fat percent' : `${m} in cm`)])), date: DATE }),
    run: (a) => store.logMeasurements(a),
  },
  log_meal: {
    description: 'Save one food or one dish. Call once per item so each can be edited alone. Work out calories and macros for the portion yourself and set estimated to true unless the user gave exact numbers. Answers with day_so_far: protein and calories eaten that day against what they need.',
    input: obj({ slot: { type: 'string', enum: SLOTS }, name: S('What it was, with the amount, for example "3 eggs, scrambled"'), ...macros, estimated: { type: 'boolean' }, date: DATE }, ['slot', 'name', 'kcal', 'protein', 'carbs', 'fat', 'estimated']),
    run: (a) => store.logMeal(a),
  },
  edit_meal: {
    description: 'Correct a food entry. Find its id with get_day.',
    input: obj({ id: N('Entry id'), slot: { type: 'string', enum: SLOTS }, name: S('New name'), ...macros, estimated: { type: 'boolean' }, date: DATE }, ['id']),
    run: ({ id, ...a }) => store.editMeal(id, a),
  },
  log_water: {
    description: 'Add water drunk, in ml, on top of what is saved for the day. Use a negative number to take some off.',
    input: obj({ ml: N('Millilitres'), date: DATE }, ['ml']),
    run: (a) => store.addWater(a),
  },
  log_workout: {
    description: 'Save a workout. Cardio is an exercise with one set holding minutes and km.',
    input: obj({ name: S('Short name, for example Push day or Morning run'), date: DATE, minutes: N('Total length'), effort: N('How hard it felt, 1 to 10, only if said'), note: S('Optional note'), exercises }, ['name', 'exercises']),
    run: (a) => store.logWorkout({ ...a, exercises: withKg(a.exercises) }),
  },
  edit_workout: {
    description: 'Correct a workout. If exercises is given it replaces the whole list, so include the ones that stay.',
    input: obj({ id: N('Workout id'), name: S('New name'), date: DATE, minutes: N('Total length'), effort: N('1 to 10'), note: S('Note'), exercises }, ['id']),
    run: ({ id, ...a }) => store.editWorkout(id, a.exercises ? { ...a, exercises: withKg(a.exercises) } : a),
  },
  delete_entry: {
    description: 'Remove one saved entry the user wants gone. They can undo it. Photos can only be deleted by the user in the app.',
    input: obj({ kind: { type: 'string', enum: ['weight', 'measurements', 'meal', 'workout', 'fact'] }, id: N('Entry id') }, ['kind', 'id']),
    run: ({ kind, id }) => ({ weight: () => store.removeWeight(id), measurements: () => store.removeMeasurements(id), meal: () => { const date = store.row('meals', id)?.date; const r = store.removeMeal(id); return { ...r, day_so_far: store.eatenSoFar(date) }; }, workout: () => store.removeWorkout(id), fact: () => store.removeFact(id) }[kind]()),
  },
  remember: {
    description: 'Save one lasting fact about the user in a short plain phrase, for example "Vegetarian", "Left shoulder is sore", "Trains before work". Not for things that belong in a log.',
    input: obj({ text: S('The fact'), topic: { type: 'string', enum: TOPICS } }, ['text', 'topic']),
    run: (a) => store.addFact(a),
  },
  update_fact: {
    description: 'Change a remembered fact that is no longer right, for example an injury that healed.',
    input: obj({ id: N('Fact id'), text: S('The fact as it is now') }, ['id', 'text']),
    run: ({ id, ...a }) => store.editFact(id, a),
  },
  update_profile: {
    description: 'Save the user’s basic details. Used for the calorie calculation.',
    input: obj({ name: S('First name'), sex: { type: 'string', enum: ['male', 'female', 'other'] }, birth_year: N('Four digits'), height_cm: N('Height in cm'), activity: { type: 'string', enum: ['low', 'light', 'moderate', 'high'], description: 'Daily life plus training' }, units: { type: 'string', enum: ['metric', 'imperial'], description: 'For heights, lengths and distances: cm and km, or ft, in and miles. Weight is in kg either way. Only when the user asks to change it.' } }),
    run: (a) => store.saveProfile(a),
  },
  set_goal: {
    description: 'Start a new goal. Daily calories and macros are worked out safely from it; only pass kcal, protein, carbs or fat if the user asked for exact numbers. Tell the user any notes it returns.',
    input: obj({ kind: { type: 'string', enum: KINDS, description: 'lose weight, gain muscle, strength on one lift, or maintain a training habit' }, target_kg: N('For lose or gain'), current_kg: N('Only if no weight is saved yet'), lift_name: S('For strength'), lift_start_kg: N('Current best for that lift'), lift_target_kg: N('For strength'), ...pounds('target', 'current', 'lift_start', 'lift_target'), target_date: S('YYYY-MM-DD'), workouts_per_week: N('Planned workouts a week'), why: S('Their reason, in their words'), ...macros }, ['kind']),
    run: (a) => store.setGoal(goalInKg(a)),
  },
  edit_goal: {
    description: 'Change the current goal without restarting it: target, date, workouts a week, or daily targets. Set recalculate to true to go back to worked-out calories.',
    input: obj({ target_kg: N('New target weight'), lift_target_kg: N('New target lift'), ...pounds('target', 'lift_target'), target_date: S('YYYY-MM-DD. An empty text takes the date off.'), workouts_per_week: N('Workouts a week'), why: S('Reason'), ...macros, recalculate: { type: 'boolean' } }),
    run: (a) => store.editGoal(goalInKg(a)),
  },
  get_day: {
    description: 'Everything saved for one day, with ids.',
    input: obj({ date: DATE }),
    run: ({ date }) => { const d = store.day(date); return { ...d, workouts: d.workouts.map(tidy) }; },
  },
  get_history: {
    description: 'Look back over saved data. Use it before answering any question about the past; never guess.',
    input: obj({ kind: { type: 'string', enum: ['weights', 'measurements', 'meals', 'workouts', 'weeks', 'lifts'] }, days: N('How many days back. Default 30, up to 730.') }, ['kind']),
    run: ({ kind, days = 30 }) => {
      const from = addDays(store.today, -Math.min(730, Math.max(1, days)));
      const cap = (list) => (list.length > 200 ? { note: `Showing the latest 200 of ${list.length}`, items: list.slice(-200) } : { items: list });
      return {
        weights: () => cap(store.weights(from)), measurements: () => cap(store.measurements().filter((m) => m.date >= from)), meals: () => cap(store.meals(from, '9999')),
        workouts: () => cap(store.workouts(from).map(tidy)), weeks: () => ({ items: store.weeks(Math.min(52, Math.ceil(days / 7) + 1)) }),
        lifts: () => ({ items: store.lifts(from).map((l) => ({ name: l.name, first: l.first, best: l.best, latest: l.latest, sessions: l.points.length })) }),
      }[kind]();
    },
  },
  get_progress: {
    description: 'Where the goal stands: start, now, target, weekly rate, projected date and state.',
    input: obj({}),
    run: () => { const w = store.weights().at(-1); return { goal: store.shownGoal(), status: store.status(), last_weight: w ?? null, profile: store.profile() }; },
  },
  list_photos: {
    description: 'List progress photos with date, pose and body weight around that day. Does not show the pictures.',
    input: obj({}),
    run: () => ({ items: store.photos().map(({ id, date, pose, note, kg }) => ({ id, date, pose, note, kg })) }),
  },
  look_at_photo: {
    description: 'See one photo. Only for a photo the user attached to this message, or one they asked you to look at.',
    input: obj({ id: S('Photo id') }, ['id']),
    run: ({ id }) => {
      const p = store.photo(id);
      if (!p) throw new Error('No photo with that id.');
      return { content: [{ type: 'image', data: readFileSync(store.photoPath(id)).toString('base64'), mimeType: 'image/jpeg' }, { type: 'text', text: JSON.stringify({ date: p.date, pose: p.pose, note: p.note }) }] };
    },
  },
  save_progress_photo: {
    description: 'Keep an attached photo as a progress photo. Only when the user says it is one.',
    input: obj({ id: S('Photo id from the attachment'), pose: { type: 'string', enum: POSES }, date: DATE, note: S('Optional note') }, ['id', 'pose']),
    run: ({ id, ...a }) => { const { label, date, pose } = store.editPhoto(id, { ...a, kind: 'progress' }); return { label, date, pose }; },
  },
};

/** Says in plain words what was left out or made up, before anything is saved. */
function check(args, { properties, required }) {
  if (args == null || typeof args !== 'object' || Array.isArray(args)) throw new Error('The arguments need to be an object.');
  for (const k of required) if (args[k] == null) throw new Error(`${k} is missing.`);
  for (const [k, v] of Object.entries(args)) {
    // Null means "nothing to say about this", not "clear it". An empty text clears.
    if (v === null) { delete args[k]; continue; }
    const p = Object.hasOwn(properties, k) ? properties[k] : {};
    if (p.enum && !p.enum.includes(v)) throw new Error(`${k} needs to be one of: ${p.enum.join(', ')}.`);
    if (p.type === 'string' && typeof v !== 'string') throw new Error(`${k} needs to be text.`);
    if (p.type === 'number' && (!['number', 'string'].includes(typeof v) || (k === 'id' || k === 'days') && !Number.isFinite(Number(v)))) throw new Error(`${k} needs to be a number.`);
  }
  return args;
}

const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);
function handle(msg) {
  if (msg == null || typeof msg !== 'object') return send({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Not a request' } });
  const { id, method, params } = msg;
  if (id === undefined) return;
  const ok = (result) => send({ jsonrpc: '2.0', id, result });
  if (method === 'initialize') return ok({ protocolVersion: params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'repbook', version: '1.0.0' } });
  if (method === 'ping') return ok({});
  if (method === 'tools/list') return ok({ tools: Object.entries(TOOLS).map(([name, t]) => ({ name, description: t.description, inputSchema: t.input })) });
  if (method === 'tools/call') {
    const name = String(params?.name ?? '');
    try {
      if (!Object.hasOwn(TOOLS, name)) throw new Error(`There is no tool called "${name}".`);
      const tool = TOOLS[name];
      const result = tool.run(check(params.arguments ?? {}, tool.input));
      return ok(result?.content ? result : { content: [{ type: 'text', text: JSON.stringify(result, (k, v) => (typeof v === 'number' ? round(v, 3) : v)) }] });
    } catch (e) {
      return ok({ content: [{ type: 'text', text: e.message }], isError: true });
    }
  }
  return send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown method ${method}` } });
}

createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Not valid JSON' } }); }
  handle(msg);
}).on('close', () => store.close()); // then it ends by itself, once the last answer is out
process.stdout.on('error', () => process.exit(0));
