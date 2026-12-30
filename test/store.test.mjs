import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, InputError } from '../lib/store.mjs';
import { fillExample } from '../lib/example.mjs';
import { addDays, daysBetween, weekStart } from '../lib/goal.mjs';

// A clock the tests can move. Noon on Tuesday 29 December 2026, local time.
let clock;
let dir;
let s;
const setDay = (d) => { clock = new Date(`${d}T12:00:00`); };
const TODAY = '2026-12-29';
const ago = (n) => addDays(TODAY, -n);
const open = (o = {}) => new Store(dir, { now: () => new Date(clock), ...o });
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'repbook-store-')); setDay(TODAY); s = open(); });
afterEach(() => { s.close(); rmSync(dir, { recursive: true, force: true }); });

/** Everything saved, to compare before and after. */
const all = (store = s) => { const { exported, ...rest } = store.exportAll(); return structuredClone(rest); };
const refused = (fn, words) => assert.throws(fn, (e) => {
  assert.ok(e instanceof InputError, `should be a plain message, not ${e.name}: ${e.message}`);
  assert.doesNotMatch(e.message, /undefined|null|NaN|\[object|SQLite|not a function/i);
  if (words) assert.match(e.message, words);
  return true;
});
const PROFILE = { name: 'Sam', sex: 'male', birth_year: 1997, height_cm: 178, activity: 'moderate' };
const MEAL = { slot: 'lunch', name: 'Rajma, rice', kcal: 610, protein: 26, carbs: 98, fat: 11, estimated: true };
const GYM = { name: 'Push day', minutes: 50, effort: 7, note: 'Good', exercises: [{ name: 'Bench press', sets: [{ reps: 8, kg: 70 }, { reps: 7, kg: 70 }] }] };
const LOSE = { kind: 'lose', target_kg: 76, target_date: addDays(TODAY, 120), workouts_per_week: 4, why: 'Hike in spring' };
const ready = () => { s.saveProfile(PROFILE); s.logWeight({ kg: 82 }); };

describe('weight', () => {
  test('one a day: the second replaces the first', () => {
    const a = s.logWeight({ kg: 81.4, note: 'before breakfast' });
    const b = s.logWeight({ kg: 81.1 });
    assert.equal(a.id, b.id);
    assert.deepEqual(s.weights(), [{ id: a.id, date: TODAY, kg: 81.1, note: 'before breakfast' }]);
    s.logWeight({ kg: 81.2, note: '' });
    assert.equal(s.weights()[0].note, null, 'a blank note clears it');
    s.logWeight({ kg: 82, date: ago(1) });
    assert.deepEqual(s.weights().map((w) => w.kg), [82, 81.2], 'in date order, not the order typed');
  });
});

describe('undo', () => {
  /** name, how to get there, the change itself */
  const CHANGES = [
    ['new weight', () => {}, () => s.logWeight({ kg: 80 })],
    ['changed weight', () => s.logWeight({ kg: 80, note: 'x' }), () => s.logWeight({ kg: 79, note: 'y' })],
    ['removed weight', () => s.logWeight({ kg: 80 }), () => s.removeWeight(s.weights()[0].id)],
    ['new measurements', () => {}, () => s.logMeasurements({ waist: 88, body_fat: 20 })],
    ['changed measurements', () => s.logMeasurements({ waist: 88, chest: 100 }), () => s.logMeasurements({ waist: 87, arm: 35 })],
    ['removed measurements', () => s.logMeasurements({ waist: 88 }), () => s.removeMeasurements(s.measurements()[0].id)],
    ['new food', () => {}, () => s.logMeal(MEAL)],
    ['changed food', () => s.logMeal(MEAL), () => s.editMeal(s.meals(TODAY)[0].id, { kcal: 500, date: ago(1) })],
    ['removed food', () => s.logMeal(MEAL), () => s.removeMeal(s.meals(TODAY)[0].id)],
    ['first water', () => {}, () => s.addWater({ ml: 250 })],
    ['more water', () => s.addWater({ ml: 250 }), () => s.addWater({ ml: 500 })],
    ['new workout', () => {}, () => s.logWorkout(GYM)],
    ['changed workout', () => s.logWorkout(GYM), () => s.editWorkout(s.workouts()[0].id, { name: 'Chest', exercises: [] })],
    ['removed workout', () => s.logWorkout(GYM), () => s.removeWorkout(s.workouts()[0].id)],
    ['new fact', () => {}, () => s.addFact({ topic: 'food', text: 'Vegetarian' })],
    ['changed fact', () => s.addFact({ topic: 'food', text: 'Vegetarian' }), () => s.editFact(s.facts()[0].id, { text: 'Vegan', topic: 'health' })],
    ['removed fact', () => s.addFact({ topic: 'food', text: 'Vegetarian' }), () => s.removeFact(s.facts()[0].id)],
    ['first details', () => {}, () => s.saveProfile(PROFILE)],
    ['changed details', () => s.saveProfile(PROFILE), () => s.saveProfile({ height_cm: 180, units: 'imperial' })],
    ['details with a goal', () => { ready(); s.setGoal(LOSE); }, () => s.saveProfile({ height_cm: 190, activity: 'low' })],
    ['details that made the first calories', () => { s.logWeight({ kg: 82 }); s.setGoal(LOSE); }, () => s.saveProfile(PROFILE)],
    ['first goal', () => ready(), () => s.setGoal(LOSE)],
    ['second goal', () => { ready(); s.setGoal(LOSE); }, () => s.setGoal({ kind: 'maintain', workouts_per_week: 3 })],
    ['changed goal', () => { ready(); s.setGoal(LOSE); }, () => s.editGoal({ target_kg: 74, kcal: 2000 })],
    ['a different kind of goal', () => { ready(); s.setGoal(LOSE); }, () => s.editGoal({ kind: 'gain', target_kg: 90 })],
  ];
  for (const [name, before, change] of CHANGES) {
    test(`${name}, and undoing twice does nothing more`, () => {
      before();
      const was = all();
      const c = change();
      assert.ok(Number.isInteger(c.change) && c.label && c.colour, 'every save says what it did and can be undone');
      assert.notDeepEqual(all(), was);
      assert.equal(s.undo(c.change).label, c.label);
      assert.deepEqual(all(), was);
      assert.equal(s.undo(c.change).already, true);
      assert.deepEqual(all(), was);
    });
  }
  test('after a later edit is refused and changes nothing; in reverse order it all comes off', () => {
    const empty = all();
    const a = s.logMeal(MEAL);
    const b = s.editMeal(a.id, { kcal: 500 });
    const c = s.editMeal(a.id, { kcal: 400 });
    const now = all();
    refused(() => s.undo(a.change), /changed again later/);
    refused(() => s.undo(b.change), /changed again later/);
    assert.deepEqual(all(), now);
    for (const x of [c, b, a]) s.undo(x.change);
    assert.deepEqual(all(), empty);
  });
  test('a deleted entry comes back even after something new was added', () => {
    const lunch = s.logMeal(MEAL);
    const gone = s.removeMeal(lunch.id);
    const dinner = s.logMeal({ ...MEAL, slot: 'dinner', name: 'Fish curry' });
    assert.notEqual(dinner.id, lunch.id, 'an id is never used for two different things');
    s.undo(gone.change);
    assert.deepEqual(s.meals(TODAY).map((m) => m.name).sort(), ['Fish curry', 'Rajma, rice']);
  });
  test('undoing an old add never takes away a newer entry', () => {
    const a = s.addFact({ text: 'Vegetarian', topic: 'food' });
    s.removeFact(a.id);
    s.addFact({ text: 'Vegetarian', topic: 'food' });
    try { s.undo(a.change); } catch (e) { assert.ok(e instanceof InputError); }
    assert.equal(s.facts().length, 1);
  });
  test('a deleted weight can’t come back on top of a new one', () => {
    const a = s.logWeight({ kg: 80 });
    const gone = s.removeWeight(a.id);
    s.logWeight({ kg: 79 });
    refused(() => s.undo(gone.change), /newer entry/);
    assert.deepEqual(s.weights().map((w) => w.kg), [79]);
  });
  test('a new goal can be undone after your details changed, and the old goal gets the new calories', () => {
    ready();
    s.setGoal(LOSE);
    const oldKcal = s.goal().kcal;
    const g = s.setGoal({ kind: 'maintain', workouts_per_week: 3 });
    s.saveProfile({ height_cm: 190 });
    s.undo(g.change);
    assert.equal(s.goal().kind, 'lose');
    assert.ok(s.goal().kcal > oldKcal, 'taller needs more');
    assert.equal(s.pastGoals().length, 0);
  });
  test('undoing your details weeks later brings back the very calories you had', () => {
    ready();
    s.setGoal(LOSE);
    const { kcal } = s.goal();
    setDay(addDays(TODAY, 30));
    s.logWeight({ kg: 79 });
    const c = s.saveProfile({ height_cm: 195 });
    assert.notEqual(s.goal().kcal, kcal);
    s.undo(c.change);
    assert.equal(s.goal().kcal, kcal);
    const d = s.saveProfile({ height_cm: 195 });
    s.editGoal({ target_kg: 74 });
    s.undo(d.change);
    assert.ok(s.goal().kcal < kcal + 200 && s.goal().target_kg === 74, 'with a new plan they are worked out again');
  });
  test('three goals come off one by one', () => {
    ready();
    const goals = [LOSE, { kind: 'maintain' }, { kind: 'gain', target_kg: 88 }].map((g) => s.setGoal(g));
    refused(() => s.undo(goals[1].change), /changed again later/);
    for (const [i, kind] of [[2, 'maintain'], [1, 'lose'], [0, undefined]]) {
      s.undo(goals[i].change);
      assert.equal(s.goal()?.kind, kind);
      assert.equal(s.all('SELECT * FROM goals WHERE active = 1').length, kind ? 1 : 0);
    }
  });
  test('any mix of changes comes off in reverse, back to exactly the start', () => {
    let seed = 7;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const pick = (list) => list[Math.floor(rnd() * list.length)];
    const id = (list) => pick(list)?.id ?? 1;
    const kg = () => 60 + rnd() * 40;
    const date = () => ago(Math.floor(rnd() * 5));
    const meals = () => s.meals('0000', '9999');
    const OPS = [
      () => s.logWeight({ kg: kg(), date: date() }), () => s.removeWeight(id(s.weights())), () => s.logMeal({ ...MEAL, date: date() }), () => s.editMeal(id(meals()), { kcal: Math.floor(rnd() * 900) }), () => s.removeMeal(id(meals())),
      () => s.addWater({ ml: Math.floor(rnd() * 900) - 200, date: date() }), () => s.logMeasurements({ waist: kg(), date: date() }), () => s.removeMeasurements(id(s.measurements())),
      () => s.logWorkout({ name: 'Legs', date: date(), exercises: [{ name: 'Squat', sets: [{ reps: 5, kg: kg() }] }] }), () => s.removeWorkout(id(s.workouts())), () => s.addFact({ topic: 'food', text: pick(['a', 'b', 'c']) }), () => s.removeFact(id(s.facts())),
      () => s.saveProfile({ height_cm: pick([170, 180, null]), birth_year: pick([1990, 2010]) }), () => s.saveProfile({ units: pick(['metric', 'imperial']) }),
      () => s.setGoal({ kind: pick(['lose', 'gain', 'maintain', 'strength']), target_kg: kg(), lift_name: 'Squat', lift_target_kg: 140, target_date: pick([null, addDays(TODAY, 60)]) }),
      () => s.editGoal({ workouts_per_week: pick([1, 4, 7]) }), () => s.editGoal({ target_kg: kg() }), () => s.editGoal({ kcal: 1500 + Math.floor(rnd() * 900) }), () => s.editGoal({ recalculate: true }), () => s.editGoal({ target_date: null }),
    ];
    const done = [];
    for (let i = 0; i < 400; i += 1) {
      const was = all();
      try { const c = pick(OPS)(); if (c.change) done.push([c, was]); } catch (e) { assert.ok(e instanceof InputError, e.stack); assert.deepEqual(all(), was, 'refused means nothing changed'); }
      assert.ok(s.all('SELECT * FROM goals WHERE active = 1').length <= 1);
    }
    assert.ok(done.length > 200);
    for (const [c, was] of done.reverse()) { s.undo(c.change); assert.deepEqual(all(), was, `after undoing ${c.label}`); }
  });
  test('something that was never saved', () => { for (const id of [999, 0, -1, 1.5, 1e30]) refused(() => s.undo(id)); });
  test('only your own turn’s changes are listed for it', () => {
    const one = open({ source: 'agent', turn: 'one' });
    const two = open({ source: 'agent', turn: 'two' });
    one.logWeight({ kg: 80 }); two.logMeal(MEAL); one.addWater({ ml: 500 }); s.addFact({ text: 'Runs', topic: 'training' });
    assert.deepEqual(s.changesFor('one').map((c) => c.label), ['Weight, 80 kg', 'Water, 0.5 L today']);
    assert.equal(s.changesFor('two').length, 1);
    one.close(); two.close();
  });
});

describe('bad input is refused in plain words and nothing is saved', () => {
  const BAD_NUMBER = ['abc', NaN, Infinity, -Infinity, -5, 1e12, true, {}, [], [80], '12kg', '1e999', '   '];
  const BAD_IF_GIVEN = BAD_NUMBER.filter((v) => v !== '   '); // spaces in a field you may skip are just a blank
  const BAD_DATE = ['2026-02-30', '2026-13-01', '29/12/2026', 'yesterday', 5, true, {}, ['2026-12-29'], '1949-12-31', '0000-00-00', addDays(TODAY, 1), addDays(TODAY, 400), '9999-12-31'];
  const nothing = (fn, what) => { const was = all(); try { refused(fn); } catch (e) { throw new Error(`${what}: ${e.message}`, { cause: e }); } assert.deepEqual(all(), was, what); };
  const text = (v) => (typeof v === 'number' || v === undefined ? String(v) : JSON.stringify(v));
  test('weights', () => {
    for (const kg of [...BAD_NUMBER, null, undefined, '', 0, 24.9, 401]) nothing(() => s.logWeight({ kg }), text(kg));
    for (const date of BAD_DATE) nothing(() => s.logWeight({ kg: 80, date }), text(date));
    for (const note of [{}, [], true, 'x'.repeat(201)]) nothing(() => s.logWeight({ kg: 80, note }), text(note));
  });
  test('food', () => {
    for (const v of BAD_NUMBER) for (const k of ['kcal', 'protein', 'carbs', 'fat']) nothing(() => s.logMeal({ ...MEAL, [k]: v }), `${k} ${text(v)}`);
    for (const kcal of [null, undefined, '']) nothing(() => s.logMeal({ ...MEAL, kcal }), text(kcal));
    for (const name of ['', '   ', null, undefined, {}, [], true, 'x'.repeat(201)]) nothing(() => s.logMeal({ ...MEAL, name }), text(name));
    for (const slot of ['brunch', '', null, undefined, 1, 'LUNCH']) nothing(() => s.logMeal({ ...MEAL, slot }), text(slot));
    for (const date of BAD_DATE) nothing(() => s.logMeal({ ...MEAL, date }), text(date));
    const { id } = s.logMeal(MEAL);
    for (const v of BAD_NUMBER) nothing(() => s.editMeal(id, { kcal: v }), text(v));
    nothing(() => s.editMeal(id, { name: '' }), 'empty name');
    nothing(() => s.editMeal(999, { kcal: 5 }), 'not there');
    nothing(() => s.removeMeal(999), 'not there');
  });
  test('water', () => {
    for (const ml of [...BAD_NUMBER.filter((v) => v !== -5), null, undefined, '', 5001, -5001]) nothing(() => s.addWater({ ml }), text(ml));
    for (const date of BAD_DATE) nothing(() => s.addWater({ ml: 100, date }), text(date));
  });
  test('measurements', () => {
    for (const v of BAD_NUMBER) nothing(() => s.logMeasurements({ waist: v }), text(v));
    nothing(() => s.logMeasurements({}), 'none');
    nothing(() => s.logMeasurements({ waist: '', chest: null }), 'all blank');
    nothing(() => s.logMeasurements({ waist: 80, body_fat: 90 }), 'one good, one bad');
    for (const date of BAD_DATE) nothing(() => s.logMeasurements({ waist: 80, date }), text(date));
  });
  test('workouts', () => {
    for (const v of BAD_IF_GIVEN) for (const k of ['minutes', 'effort']) nothing(() => s.logWorkout({ ...GYM, [k]: v }), `${k} ${text(v)}`);
    for (const v of BAD_IF_GIVEN) for (const k of ['reps', 'kg', 'km', 'minutes']) nothing(() => s.logWorkout({ ...GYM, exercises: [{ name: 'Run', sets: [{ [k]: v }] }] }), `${k} ${text(v)}`);
    for (const exercises of ['bench', 5, true, {}, [null], ['bench'], [5], [{}], [{ name: '' }], [{ name: 'Bench', sets: 'three' }], [{ name: 'Bench', sets: [null] }], [{ name: 'Bench', sets: [8] }], [{ name: 'Bench', sets: {} }], Array(41).fill({ name: 'x', sets: [] }), [{ name: 'x', sets: Array(61).fill({ reps: 1 }) }]]) nothing(() => s.logWorkout({ ...GYM, exercises }), text(exercises).slice(0, 80));
    for (const name of ['', null, undefined, {}, 'x'.repeat(81)]) nothing(() => s.logWorkout({ ...GYM, name }), text(name));
    for (const date of BAD_DATE) nothing(() => s.logWorkout({ ...GYM, date }), text(date));
  });
  test('details about you', () => {
    for (const v of BAD_IF_GIVEN) for (const k of ['height_cm', 'birth_year']) nothing(() => s.saveProfile({ [k]: v }), `${k} ${text(v)}`);
    for (const birth_year of [1909, 2017, 2030]) nothing(() => s.saveProfile({ birth_year }), text(birth_year));
    for (const [k, v] of [['sex', 'x'], ['activity', 'extreme'], ['activity', null], ['units', 'stone'], ['name', {}], ['name', 'x'.repeat(61)]]) nothing(() => s.saveProfile({ [k]: v }), `${k} ${text(v)}`);
  });
  test('goals', () => {
    ready();
    for (const kind of ['', null, undefined, 'win', 5]) nothing(() => s.setGoal({ kind }), text(kind));
    for (const v of [...BAD_NUMBER, null, undefined, '']) for (const kind of ['lose', 'gain']) nothing(() => s.setGoal({ kind, target_kg: v }), `${kind} ${text(v)}`);
    nothing(() => s.setGoal({ kind: 'lose', target_kg: 82 }), 'same as now');
    nothing(() => s.setGoal({ kind: 'lose', target_kg: 90 }), 'lose upwards');
    nothing(() => s.setGoal({ kind: 'gain', target_kg: 70 }), 'gain downwards');
    for (const target_date of ['2027-02-30', TODAY, ago(1), addDays(TODAY, 3651), 'June', 5, {}]) nothing(() => s.setGoal({ ...LOSE, target_date }), text(target_date));
    for (const workouts_per_week of [...BAD_NUMBER, 0, 8]) nothing(() => s.setGoal({ ...LOSE, workouts_per_week }), text(workouts_per_week));
    for (const v of BAD_IF_GIVEN) for (const k of ['kcal', 'protein', 'carbs', 'fat']) nothing(() => s.setGoal({ ...LOSE, [k]: v }), `${k} ${text(v)}`);
    nothing(() => s.setGoal({ kind: 'strength', lift_target_kg: 100 }), 'no lift');
    nothing(() => s.setGoal({ kind: 'strength', lift_name: 'Bench press', lift_target_kg: 100 }), 'no best');
    nothing(() => s.setGoal({ kind: 'strength', lift_name: 'Bench press', lift_start_kg: 100, lift_target_kg: 100 }), 'no progress');
    nothing(() => s.editGoal({ target_kg: 70 }), 'edit with no goal');
  });
  test('a goal for weight needs a weight', () => { nothing(() => s.setGoal(LOSE), 'none'); });
  test('facts and photos', () => {
    for (const v of ['', '  ', null, undefined, {}, [], 'x'.repeat(301)]) nothing(() => s.addFact({ topic: 'food', text: v }), text(v));
    for (const topic of ['money', '', null, 3]) nothing(() => s.addFact({ topic, text: 'x' }), text(topic));
    let wrote = 0;
    for (const bad of [{ kind: 'other' }, { pose: 'top' }, { date: '2026-02-30' }, { date: addDays(TODAY, 1) }, { w: 'wide' }, { h: -1 }, { note: {} }]) nothing(() => s.addPhoto(bad, () => { wrote += 1; }), text(bad));
    assert.equal(wrote, 0, 'no files left behind');
  });
  test('viewing a day', () => { for (const d of ['2026-02-30', 'x', addDays(TODAY, 9)]) refused(() => s.day(d)); assert.equal(s.day(null).date, TODAY); });
});

describe('numbers typed as text', () => {
  test('a decimal comma, spaces and a thousands comma are understood', () => {
    assert.equal((s.logWeight({ kg: ' 80,5 ' }), s.weights()[0].kg), 80.5);
    s.logMeal({ ...MEAL, kcal: '1,500', protein: '32.5' });
    assert.deepEqual([s.meals(TODAY)[0].kcal, s.meals(TODAY)[0].protein], [1500, 32.5]);
  });
});

describe('food and water', () => {
  test('blank macros are zero, and totals add up', () => {
    s.logMeal({ slot: 'snack', name: 'Tea', kcal: 40, protein: '', carbs: null });
    s.logMeal(MEAL);
    const d = s.day(TODAY);
    assert.deepEqual(d.totals, { kcal: 650, protein: 26, carbs: 98, fat: 11 });
    assert.equal(d.targets, null);
  });
  test('changing one thing leaves the rest, the day included', () => {
    const { id } = s.logMeal({ ...MEAL, date: ago(3) });
    s.editMeal(id, { kcal: 700 });
    s.editMeal(id, { date: '' });
    s.editMeal(id, { date: null });
    assert.deepEqual(s.meals(ago(3)), [{ id, date: ago(3), slot: 'lunch', name: 'Rajma, rice', kcal: 700, protein: 26, carbs: 98, fat: 11, estimated: 1 }]);
  });
  test('each food saved says how the day stands against what you need', () => {
    assert.deepEqual(s.logMeal(MEAL).day_so_far, { date: TODAY, protein_eaten_g: 26, protein_needed_g: null, protein_left_g: null, kcal_eaten: 610, kcal_needed: null, kcal_left: null });
    ready();
    const need = s.setGoal(LOSE).goal;
    const second = s.logMeal(MEAL);
    assert.deepEqual([second.day_so_far.protein_eaten_g, second.day_so_far.protein_needed_g, second.day_so_far.protein_left_g], [52, need.protein, need.protein - 52]);
    assert.equal(s.editMeal(second.id, { protein: 900 }).day_so_far.protein_left_g, 0, 'never less than nothing to go');
    assert.equal(s.logMeal({ ...MEAL, date: ago(1) }).day_so_far.protein_eaten_g, 26, 'counts the day the food was on');
  });
  test('a food eaten before remembers that its numbers were an estimate', () => {
    s.logMeal(MEAL);
    s.logMeal({ ...MEAL, name: 'Protein bar', estimated: false });
    assert.deepEqual(s.recentFoods().map((f) => [f.name, f.estimated]).sort(), [['Protein bar', 0], ['Rajma, rice', 1]]);
  });
  test('water adds up and never goes under zero', () => {
    s.addWater({ ml: 500 });
    assert.equal(s.addWater({ ml: 250 }).ml, 750);
    assert.equal(s.addWater({ ml: -2000 }).ml, 0);
    assert.equal(s.water(ago(1)), 0);
  });
  test('foods you eat often come first, once each', () => {
    for (let i = 1; i < 4; i += 1) s.logMeal({ ...MEAL, date: ago(i) });
    s.logMeal({ ...MEAL, name: 'RAJMA, RICE' });
    s.logMeal({ ...MEAL, name: 'Idli', kcal: 200 });
    s.logMeal({ ...MEAL, name: 'Old', kcal: 100, date: ago(90) });
    assert.deepEqual(s.recentFoods().map((f) => [f.name, f.times]), [['RAJMA, RICE', 4], ['Idli', 1]]);
  });
});

describe('training', () => {
  test('sets keep only what was filled in', () => {
    s.logWorkout({ name: 'Mixed', exercises: [{ name: ' Run ', sets: [{ km: '5,2', minutes: 31, reps: null, kg: '' }] }, { name: 'Plank', sets: [{}] }] });
    assert.deepEqual(s.workouts()[0].exercises, [{ name: 'Run', sets: [{ minutes: 31, km: 5.2 }] }, { name: 'Plank', sets: [] }]);
  });
  test('an edit keeps the exercises unless they are given', () => {
    const { id } = s.logWorkout({ ...GYM, date: ago(2) });
    s.editWorkout(id, { minutes: 40, date: '' });
    assert.equal(s.workouts()[0].exercises[0].sets.length, 2);
    assert.equal(s.workouts()[0].date, ago(2));
    s.editWorkout(id, { exercises: [] });
    assert.deepEqual(s.workouts()[0].exercises, []);
  });
  test('last time for each exercise', () => {
    s.logWorkout({ ...GYM, date: ago(9), exercises: [{ name: 'Bench press', sets: [{ reps: 5, kg: 60 }] }] });
    s.logWorkout(GYM);
    assert.deepEqual(s.exerciseNames(), [{ name: 'Bench press', date: TODAY, sets: GYM.exercises[0].sets }]);
  });
  test('weeks and days count what was logged', () => {
    s.logWorkout(GYM); s.logWorkout({ ...GYM, name: 'Evening walk' }); s.logWeight({ kg: 80 }); s.logWeight({ kg: 82, date: ago(1) }); s.logMeal(MEAL);
    const w = s.weeks(4);
    assert.equal(w.length, 4);
    assert.equal(w[3].start, weekStart(TODAY));
    assert.deepEqual([w[3].trained, w[3].minutes, w[3].volume, w[3].kg, w[3].kcal, w[3].daysLogged], [1, 100, 2100, 81, 610, 1]);
    assert.deepEqual([w[0].trained, w[0].kg, w[0].kcal], [0, null, null]);
    const days = s.day(TODAY).week;
    assert.deepEqual(days.map((d) => d.weighed), [true, true, false, false, false, false, false]);
    assert.equal(days[1].trained, true);
  });
});

describe('units', () => {
  test('switching to feet and inches changes lengths, never weight, the numbers or the calories', () => {
    ready();
    s.setGoal(LOSE);
    setDay(addDays(TODAY, 20));
    s.logWeight({ kg: 79.3 });
    const { goals, weights } = all();
    s.saveProfile({ units: 'imperial' });
    s.saveProfile({ name: 'Samir' });
    assert.deepEqual([all().goals, all().weights], [goals, weights]);
    const c = s.logWeight({ kg: 81.6 });
    assert.equal(c.label, 'Weight, 81.6 kg');
    assert.match(s.removeWeight(c.id).label, /81\.6 kg/);
    assert.match(s.logMeasurements({ waist: 32 * 2.54, body_fat: 20 }).label, /waist 32 in, body fat 20%/);
    assert.match(s.editGoal({ target_kg: 77 }).label, /77 kg/);
    assert.match(s.setGoal({ kind: 'strength', lift_name: 'Squat', lift_start_kg: 80, lift_target_kg: 102 }).label, /Squat 102 kg/);
    s.saveProfile({ units: 'metric' });
    assert.match(s.logWeight({ kg: 80 }).label, /80 kg/);
  });
  test('weights said in pounds and lengths in inches survive being stored', () => {
    for (let lb = 100; lb < 400; lb += 0.7) { s.logWeight({ kg: lb * 0.45359237 }); assert.equal(Math.round(s.weights()[0].kg / 0.45359237 * 10), Math.round(lb * 10)); }
    for (let inch = 10; inch < 60; inch += 0.3) { s.logMeasurements({ waist: inch * 2.54 }); assert.equal(Math.round(s.measurements()[0].waist / 2.54 * 10), Math.round(inch * 10)); }
  });
});

describe('goals', () => {
  test('a new goal works out calories, saves the weight it started from and files the old goal', () => {
    s.saveProfile(PROFILE);
    const g = s.setGoal({ ...LOSE, current_kg: 82 });
    assert.deepEqual(s.weights().map((w) => [w.date, w.kg]), [[TODAY, 82]]);
    assert.equal(g.goal.start_kg, 82);
    assert.equal(g.goal.own_targets, 0);
    assert.ok(g.goal.kcal > 1500 && g.goal.kcal < 2800);
    s.setGoal({ kind: 'maintain', workouts_per_week: 3 });
    assert.equal(s.goal().kind, 'maintain');
    assert.deepEqual(s.pastGoals().map((x) => x.kind), ['lose']);
  });
  test('checking a goal saves nothing', () => { ready(); const was = all(); s.draftGoal(LOSE); assert.deepEqual(all(), was); });
  test('without your details the calories stay empty until you add them', () => {
    s.logWeight({ kg: 82 });
    s.setGoal(LOSE);
    assert.equal(s.goal().kcal, null);
    s.saveProfile(PROFILE);
    assert.ok(s.goal().kcal > 0);
    s.saveProfile({ height_cm: null });
    assert.equal(s.goal().kcal, null, 'and they don’t outlive the details they came from');
  });
  test('typed calories get macros that add up to them', () => {
    ready();
    const sum = (g) => g.protein * 4 + g.carbs * 4 + g.fat * 9;
    s.setGoal({ ...LOSE, kcal: 1700 });
    assert.deepEqual([s.goal().kcal, s.goal().own_targets], [1700, 1]);
    assert.ok(Math.abs(sum(s.goal()) - 1700) <= 15, `${sum(s.goal())}`);
    s.editGoal({ protein: 180 });
    assert.deepEqual([s.goal().kcal, s.goal().protein], [1700, 180]);
    assert.ok(Math.abs(sum(s.goal()) - 1700) <= 15, `${sum(s.goal())}`);
    s.editGoal({ protein: 150, carbs: 200, fat: 60 });
    assert.deepEqual([s.goal().protein, s.goal().carbs, s.goal().fat], [150, 200, 60], 'numbers you typed are kept as typed');
    assert.equal(s.goal().kcal, 1940, 'all three macros decide the calories');
    s.editGoal({ kcal: 2000, protein: 150, carbs: 200, fat: 60 });
    assert.equal(s.goal().kcal, 2000);
  });
  test('an edit keeps the starting point', () => {
    ready();
    const { goal: g } = s.setGoal(LOSE);
    setDay(addDays(TODAY, 21));
    s.logWeight({ kg: 80 });
    const { goal } = s.editGoal({ target_kg: 74, workouts_per_week: 5 });
    assert.deepEqual([goal.id, goal.start_date, goal.start_kg, goal.target_kg, goal.workouts_per_week, goal.why, goal.target_date], [g.id, TODAY, 82, 74, 5, LOSE.why, LOSE.target_date]);
    assert.equal(s.pastGoals().length, 0);
  });
  test('an edit that doesn’t touch the plan doesn’t change the calories', () => {
    ready();
    s.setGoal(LOSE);
    const { kcal, protein, carbs, fat } = s.goal();
    s.editGoal({ why: 'Trek to Kedarkantha' });
    s.editGoal({ workouts_per_week: 5 });
    s.editGoal({ target_date: LOSE.target_date });
    assert.deepEqual([s.goal().kcal, s.goal().protein, s.goal().carbs, s.goal().fat], [kcal, protein, carbs, fat]);
    s.editGoal({ target_date: addDays(TODAY, 300) });
    assert.ok(s.goal().kcal > kcal, 'a later date is a gentler plan');
  });
  test('your own calories survive every edit until you ask for new ones', () => {
    ready();
    s.setGoal({ ...LOSE, kcal: 1900, protein: 150, carbs: 190, fat: 60 });
    s.editGoal({ target_kg: 75 });
    s.saveProfile({ activity: 'high' });
    assert.deepEqual([s.goal().kcal, s.goal().protein, s.goal().carbs, s.goal().fat, s.goal().own_targets], [1900, 150, 190, 60, 1]);
    s.editGoal({ recalculate: true });
    assert.equal(s.goal().own_targets, 0);
    assert.notEqual(s.goal().kcal, 1900);
  });
  test('the date can be taken off', () => {
    ready();
    s.setGoal(LOSE);
    for (const target_date of ['', null]) { s.editGoal({ target_date }); assert.equal(s.goal().target_date, null); assert.equal(s.status().daysLeft, null); s.editGoal({ target_date: LOSE.target_date }); }
  });
  test('a goal whose date has passed can still be changed', () => {
    ready();
    s.setGoal({ ...LOSE, target_date: addDays(TODAY, 10) });
    setDay(addDays(TODAY, 30));
    assert.equal(s.status().state, 'past-date');
    s.editGoal({ workouts_per_week: 5 });
    assert.deepEqual([s.goal().workouts_per_week, s.goal().target_date], [5, addDays(TODAY, 10)]);
    refused(() => s.editGoal({ target_date: addDays(TODAY, 12) }), /future/);
    s.editGoal({ target_date: addDays(TODAY, 90) });
    assert.equal(s.goal().target_date, addDays(TODAY, 90));
    assert.notEqual(s.status().state, 'past-date');
  });
  test('a goal you reached can still be changed', () => {
    ready();
    s.setGoal(LOSE);
    setDay(addDays(TODAY, 60));
    for (let i = 20; i >= 0; i -= 1) s.logWeight({ kg: 75, date: addDays(TODAY, 60 - i) });
    assert.equal(s.status().state, 'reached');
    s.editGoal({ workouts_per_week: 5 });
    assert.equal(s.goal().workouts_per_week, 5);
    assert.equal(s.goal().target_kg, 76);
    s.editGoal({ target_kg: 73 });
    assert.notEqual(s.status().state, 'reached');
    refused(() => s.editGoal({ target_kg: 80 }), /lower than your current weight/);
  });
  test('saying the same target in pounds doesn’t nudge it', () => {
    ready();
    s.setGoal(LOSE);
    const shown = Math.round(76 / 0.45359237 * 10) / 10;
    s.editGoal({ target_kg: shown * 0.45359237, why: 'x' });
    assert.equal(s.goal().target_kg, 76);
    s.editGoal({ target_kg: (shown - 0.1) * 0.45359237 });
    assert.notEqual(s.goal().target_kg, 76);
  });
  test('a small edit weeks later leaves the calories alone', () => {
    ready();
    s.setGoal(LOSE);
    const { kcal } = s.goal();
    setDay(addDays(TODAY, 40));
    s.logWeight({ kg: 79 });
    s.editGoal({ why: 'Trek', target_kg: 76, target_date: LOSE.target_date });
    assert.equal(s.goal().kcal, kcal);
    s.editGoal({ recalculate: true });
    assert.notEqual(s.goal().kcal, kcal);
  });
  test('a habit set before the first weigh-in gets its calories from it', () => {
    s.saveProfile(PROFILE);
    const g = s.setGoal({ kind: 'maintain' });
    assert.equal(s.goal().kcal, null);
    const w = s.logWeight({ kg: 82 });
    assert.ok(s.goal().kcal > 0);
    s.undo(w.change);
    assert.equal(s.goal().kcal, null);
    s.undo(g.change);
    assert.equal(s.goal(), null);
  });
  test('and so can one with every weigh-in deleted', () => {
    ready();
    s.setGoal(LOSE);
    s.removeWeight(s.weights()[0].id);
    s.editGoal({ why: 'Still on' });
    assert.deepEqual([s.goal().why, s.goal().start_kg], ['Still on', 82]);
  });
  test('strength starts from your best set and counts what you lift after that', () => {
    s.logWorkout({ ...GYM, date: ago(30), exercises: [{ name: 'bench press', sets: [{ reps: 1, kg: 80 }] }] });
    const g = s.setGoal({ kind: 'strength', lift_name: 'Bench press', lift_target_kg: 100 });
    assert.equal(g.goal.lift_start_kg, 80);
    assert.equal(s.status().now, 80);
    setDay(addDays(TODAY, 28));
    s.logWorkout({ ...GYM, exercises: [{ name: 'Bench Press', sets: [{ reps: 1, kg: 90 }] }] });
    const st = s.status();
    assert.deepEqual([st.now, st.state, st.fraction], [90, 'on-track', 0.5]);
    assert.equal(st.projectedDate, addDays(TODAY, 56));
    assert.equal(s.editGoal({ lift_target_kg: 110 }).goal.lift_start_kg, 80);
    refused(() => s.editGoal({ lift_target_kg: 70 }), /higher/);
  });
  test('changing which lift it is starts from that lift, not the old one', () => {
    s.logWorkout({ ...GYM, exercises: [{ name: 'Bench press', sets: [{ reps: 1, kg: 80 }] }, { name: 'Squat', sets: [{ reps: 1, kg: 120 }] }] });
    s.setGoal({ kind: 'strength', lift_name: 'Bench press', lift_target_kg: 100 });
    s.editGoal({ lift_name: 'Squat', lift_target_kg: 150 });
    assert.deepEqual([s.goal().lift_name, s.goal().lift_start_kg], ['Squat', 120]);
    s.editGoal({ lift_name: 'Squats' });
    assert.equal(s.goal().lift_start_kg, 120, 'a lift with no history keeps the number');
  });
  test('a habit: this week only counts against you once it can’t be saved', () => {
    const monday = '2026-12-28';
    setDay(addDays(monday, -14));
    s.setGoal({ kind: 'maintain', workouts_per_week: 3 });
    const train = (d) => s.logWorkout({ ...GYM, date: d });
    setDay(monday);
    for (const d of [-14, -12, -10, -7, -5, -3]) train(addDays(monday, d));
    assert.deepEqual(s.status().weeks, [true, true, false]);
    assert.equal(s.status().state, 'on-track', 'it is only Monday');
    setDay(addDays(monday, 4));
    assert.equal(s.status().state, 'on-track', 'Friday, Saturday and Sunday are still enough');
    setDay(addDays(monday, 5));
    assert.equal(s.status().state, 'behind', 'two days left for three workouts');
    train(monday); train(addDays(monday, 1)); train(addDays(monday, 5));
    assert.deepEqual([s.status().state, s.status().now], ['on-track', 3]);
    setDay(addDays(monday, 14));
    assert.equal(s.status().state, 'behind', 'last week was missed');
  });
  test('a habit in its first week', () => {
    s.setGoal({ kind: 'maintain', workouts_per_week: 7 });
    assert.deepEqual([s.status().weeks.length, s.status().now], [1, 0]);
    assert.notEqual(s.status().state, 'behind', 'you can’t be behind on the day you start');
    setDay(addDays(weekStart(TODAY), 7));
    assert.deepEqual([s.status().weeks.length, s.status().state], [1, 'on-track'], 'half a first week isn’t held against you');
  });
});

describe('what it remembers', () => {
  test('the same fact is kept once', () => {
    const a = s.addFact({ topic: 'food', text: 'Doesn’t eat beef' });
    const b = s.addFact({ topic: 'food', text: ' doesn’t eat beef ' });
    assert.deepEqual([b.id, b.already, s.facts().length], [a.id, true, 1]);
    s.editFact(a.id, { text: 'Eats beef' });
    assert.deepEqual([s.facts()[0].text, s.facts()[0].topic], ['Eats beef', 'food']);
    refused(() => s.editFact(99, { text: 'x' }));
    refused(() => s.editFact(a.id, { text: '' }));
  });
});

describe('photos', () => {
  const add = (o = {}) => s.addPhoto(o, (a, b) => { writeFileSync(a, 'full'); writeFileSync(b, 'small'); });
  test('add, change, delete for good', () => {
    s.logWeight({ kg: 81, date: ago(3) });
    const p = add({ date: ago(1), pose: 'side', w: 1200, h: 1600 });
    assert.deepEqual([p.kind, p.pose, p.kg, p.w], ['progress', 'side', 81, 1200]);
    assert.ok(existsSync(s.photoPath(p.id)) && existsSync(s.photoPath(p.id, true)));
    s.editPhoto(p.id, { pose: 'back', note: 'After the trek', date: ago(2) });
    const [q] = s.photos();
    assert.deepEqual([q.pose, q.note, q.date], ['back', 'After the trek', ago(2)]);
    s.editPhoto(p.id, { note: '' });
    assert.equal(s.photos()[0].note, null);
    refused(() => s.editPhoto(p.id, { date: '2026-02-30' }));
    const m = s.addMessage({ role: 'user', text: 'look', photo_id: p.id });
    s.removePhoto(p.id);
    assert.deepEqual(readdirSync(s.photoDir), [], 'both files are gone');
    assert.deepEqual(s.photos(), []);
    assert.equal(s.messages().find((x) => x.id === m).photo_id, null);
    refused(() => s.removePhoto(p.id), /already gone/);
    refused(() => s.editPhoto(p.id, {}), /already gone/);
  });
  test('a photo that couldn’t be written leaves nothing behind', () => {
    assert.throws(() => s.addPhoto({}, (a) => { writeFileSync(a, 'full'); throw new Error('disk full'); }), /disk full/);
    assert.deepEqual(readdirSync(s.photoDir), []);
    assert.deepEqual(s.photos(), []);
  });
  test('no weight nearby is no weight', () => { s.logWeight({ kg: 81, date: ago(10) }); assert.equal(add().kg, null); });
  test('clearing the conversation deletes its photos, not your progress or your log', () => {
    const progress = add();
    const chat = add({ kind: 'chat' });
    const kept = add({ kind: 'chat' });
    s.editPhoto(kept.id, { kind: 'progress', pose: 'front' });
    for (const p of [progress, chat, kept]) s.addMessage({ role: 'user', text: 'see', photo_id: p.id, turn: 't' });
    s.logMeal(MEAL);
    s.addFact({ topic: 'food', text: 'Vegetarian' });
    assert.equal(s.photos('chat').length, 1);
    s.clearMessages();
    assert.deepEqual(s.messages(), []);
    assert.deepEqual(s.photos().map((p) => p.id).sort(), [progress.id, kept.id].sort());
    assert.equal(readdirSync(s.photoDir).length, 4);
    assert.deepEqual([s.meals(TODAY).length, s.facts().length], [1, 1]);
  });
});

describe('the whole log', () => {
  test('the export has everything and is plain JSON', () => {
    ready(); s.setGoal(LOSE); s.logMeal(MEAL); s.logWorkout(GYM); s.addWater({ ml: 500 }); s.logMeasurements({ waist: 88 });
    s.addFact({ topic: 'food', text: 'Vegetarian <b>' }); s.addMessage({ role: 'user', text: 'hi' }); s.addPhoto({}, () => {});
    const out = JSON.parse(JSON.stringify(s.exportAll()));
    for (const k of ['goals', 'weights', 'measurements', 'meals', 'water', 'photos', 'facts', 'messages', 'workouts']) assert.equal(out[k].length, 1, k);
    assert.equal(out.profile.name, 'Sam');
    assert.deepEqual(out.workouts[0].exercises, GYM.exercises);
    assert.equal(out.facts[0].text, 'Vegetarian <b>');
    assert.ok(!Number.isNaN(Date.parse(out.exported)));
  });
  test('it is all still there after closing', () => { ready(); s.setGoal(LOSE); const was = all(); s.close(); s = open(); assert.deepEqual(all(), was); });
  test('two programs can write to it at the same time and notice each other', () => {
    const other = open({ source: 'agent', turn: 't' });
    const v = s.dataVersion();
    s.logWeight({ kg: 80 });
    assert.equal(s.dataVersion(), v, 'your own writes don’t count');
    other.logMeal(MEAL);
    assert.notEqual(s.dataVersion(), v);
    for (let i = 0; i < 20; i += 1) { s.addWater({ ml: 10 }); other.addWater({ ml: 10 }); }
    assert.equal(s.water(TODAY), 400);
    other.close();
  });
  test('an empty log has an answer for everything', () => {
    assert.deepEqual([s.state().ready, s.state().goal, s.state().status, s.state().facts], [false, null, null, 0]);
    const p = s.progress();
    assert.deepEqual([p.goal, p.status, p.weights, p.lifts, p.photos, p.weeks.length], [null, null, [], [], [], 12]);
    assert.deepEqual(s.day(TODAY).totals, { kcal: 0, protein: 0, carbs: 0, fat: 0 });
    assert.deepEqual([s.recentFoods(), s.exerciseNames(), s.messages(), s.facts()], [[], [], [], []]);
  });
});

describe('example data', () => {
  test('makes sense on any day of the year', () => {
    for (const d of [TODAY, '2026-12-28', '2027-01-03', '2027-03-01', '2028-02-29', '2026-07-15']) {
      const at = mkdtempSync(join(tmpdir(), 'repbook-example-'));
      const x = new Store(at, { now: () => new Date(`${d}T09:00:00`) });
      try {
        fillExample(x);
        const st = x.state();
        assert.equal(st.goal.kind, 'lose', d);
        assert.ok(st.goal.kcal >= 1500 && st.goal.protein > 0, d);
        assert.ok(['ahead', 'on-track', 'behind'].includes(st.status.state), `${d}: ${st.status.state}`);
        assert.ok(st.status.fraction > 0.2 && st.status.fraction < 0.8, `${d}: ${st.status.fraction}`);
        assert.ok(x.weights().every((w) => w.date <= d) && x.weights().at(-1).date === d);
        assert.ok(x.meals('0000', '9999').every((m) => m.date <= d));
        assert.ok(x.lifts().length >= 5 && x.measurements().length >= 3 && x.facts().length === 6);
        assert.ok(daysBetween(x.weights()[0].date, d) >= 70);
        const was = all(x);
        fillExample(x);
        assert.deepEqual(all(x), was, 'filling it twice adds nothing');
        const c = x.logWeight({ kg: 81 });
        x.undo(c.change);
        assert.deepEqual(all(x), was);
      } finally { x.close(); rmSync(at, { recursive: true, force: true }); }
    }
  });
});

describe('found in review', () => {
  test('correcting the first weigh-in corrects the calories, also after a later change to the goal', () => {
    const day = (n) => setDay(addDays(TODAY, n));
    s.saveProfile(PROFILE);
    s.logWeight({ kg: 91.5 });
    s.setGoal({ kind: 'lose', target_kg: 70 });
    day(5);
    s.editGoal({ target_kg: 72 });
    const wrong = s.goal().kcal;
    const c = s.logWeight({ kg: 81.5, date: TODAY });
    const right = s.goal().kcal;
    assert.ok(right < wrong - 30, `${wrong} became ${right}`);
    s.undo(c.change);
    assert.equal(s.goal().kcal, wrong, 'and undo gives them back');
    // A plan made from a newer weigh-in has nothing to do with the first one.
    day(6);
    s.logWeight({ kg: 90 });
    s.editGoal({ target_kg: 71 });
    const { kcal } = s.goal();
    s.logWeight({ kg: 81.5, date: TODAY });
    assert.equal(s.goal().kcal, kcal);
  });
  test('protein alone asks for the calories while they can’t be worked out', () => {
    const was = all();
    refused(() => s.setGoal({ kind: 'gain', current_kg: 72, target_kg: 80, protein: 160 }), /Say the calories too/);
    assert.deepEqual(all(), was);
    s.setGoal({ kind: 'gain', current_kg: 72, target_kg: 80 });
    refused(() => s.editGoal({ protein: 160 }), /Say the calories too/);
    s.editGoal({ protein: 160, kcal: 2800 });
    assert.deepEqual([s.goal().kcal, s.goal().protein], [2800, 160]);
  });
  test('a target refused because of a wrong weigh-in says where to look', () => {
    s.saveProfile(PROFILE);
    s.logWeight({ kg: 60, date: ago(1) });
    s.logWeight({ kg: 80 });
    refused(() => s.setGoal({ kind: 'lose', target_kg: 75 }), /if one is wrong, correct it on Body first/);
    s.logWeight({ kg: 80, date: ago(1) });
    assert.equal(s.setGoal({ kind: 'lose', target_kg: 75 }).goal.start_kg, 80);
  });
  test('undoing in the order things were done brings the same calories back', () => {
    s.saveProfile({ ...PROFILE, birth_year: 1990 });
    s.logWeight({ kg: 91.5 });
    s.setGoal({ kind: 'lose', target_kg: 70 });
    const { kcal } = s.goal();
    const steps = [() => s.logWeight({ kg: 81.5 }), () => s.editGoal({ target_kg: 65 }), () => s.saveProfile({ height_cm: 185 }), () => s.editGoal({ kcal: 2000 }), () => s.editGoal({ target_date: addDays(TODAY, 170) }), () => s.removeWeight(s.weights()[0].id), () => s.setGoal({ kind: 'maintain' })];
    for (const [i, one] of steps.entries()) for (const [j, two] of steps.entries()) {
      if (i === j) continue;
      const changes = [one().change, two().change];
      // One that was changed again has to wait for the later one. An edit to a goal that is gone again has nothing left to undo.
      const stay = (list) => list.filter((c) => { try { s.undo(c); return false; } catch (e) { assert.ok(e instanceof InputError); return true; } });
      stay(stay(changes));
      assert.deepEqual([s.goal().kcal, s.goal().target_kg, s.goal().own_targets], [kcal, 70, 0], `${i} then ${j}`);
    }
  });
  test('a late weigh-in for the first day only moves the calories by what it changes', () => {
    s.saveProfile({ ...PROFILE, activity: 'high' });
    s.logWeight({ kg: 91, date: ago(40) });
    setDay(ago(39));
    s.setGoal({ kind: 'lose', target_kg: 85, target_date: addDays(TODAY, 50) });
    const { kcal } = s.goal();
    setDay(TODAY);
    s.logWeight({ kg: 90.8 });
    const c = s.logWeight({ kg: 91, date: ago(39) });
    assert.equal(s.goal().kcal, kcal, 'the same weight changes nothing');
    s.undo(c.change);
    s.logWeight({ kg: 90.8, date: ago(39) });
    assert.ok(Math.abs(s.goal().kcal - kcal) <= 30, `${kcal} became ${s.goal().kcal}`);
  });
  test('deleting or correcting a mistyped weight before the goal corrects its start and calories', () => {
    const right = () => { s.saveProfile(PROFILE); s.logWeight({ kg: 81.5 }); return s.setGoal({ kind: 'lose', target_kg: 70 }).goal.kcal; };
    const kcal = right();
    s.close(); rmSync(dir, { recursive: true, force: true }); dir = mkdtempSync(join(tmpdir(), 'repbook-store-')); setDay(ago(1)); s = open();
    s.saveProfile(PROFILE);
    const typo = s.logWeight({ kg: 91.5 });
    setDay(TODAY);
    s.setGoal({ kind: 'lose', target_kg: 70 });
    const back = s.logWeight({ kg: 81.5, date: ago(1) });
    assert.deepEqual([s.status().start, s.status().changed, s.goal().kcal], [81.5, 0, kcal], 'corrected the day after');
    s.undo(back.change);
    s.removeWeight(typo.id);
    setDay(addDays(TODAY, 1));
    s.logWeight({ kg: 81.5 });
    assert.deepEqual([s.status().start, s.status().changed, s.goal().kcal], [81.5, 0, kcal], 'deleted, then weighed again');
  });
  test('undoing an older weigh-in the goal started from corrects the calories too', () => {
    s.saveProfile(PROFILE);
    s.logWeight({ kg: 81.5, date: ago(1) });
    const kcal = s.setGoal({ kind: 'lose', target_kg: 70 }).goal.kcal;
    const typo = s.logWeight({ kg: 91.5 });
    s.setGoal({ kind: 'lose', target_kg: 70 });
    assert.notEqual(s.goal().kcal, kcal);
    s.undo(typo.change);
    assert.deepEqual([s.status().start, s.goal().kcal], [81.5, kcal]);
  });
  test('a target the trend is already past is refused', () => {
    s.saveProfile(PROFILE);
    for (let i = 20; i > 0; i--) s.logWeight({ kg: 75, date: ago(i) });
    s.logWeight({ kg: 78 });
    const was = all();
    refused(() => s.setGoal({ kind: 'lose', target_kg: 77 }), /trend weight is already 75\.\d kg.*lower/);
    assert.deepEqual(all(), was);
    s.setGoal({ kind: 'lose', target_kg: 74 });
    refused(() => s.editGoal({ target_kg: 77 }), /already/);
    s.editGoal({ why: 'Still on' });
  });
  test('a new goal says which weigh-in it added, so both can be undone', () => {
    ready();
    setDay(addDays(TODAY, 1));
    const was = all();
    const r = s.setGoal({ ...LOSE, current_kg: 81 });
    assert.ok(r.weighIn);
    s.undo(r.change);
    s.undo(r.weighIn);
    assert.deepEqual(all(), was);
    s.logWeight({ kg: 81 });
    assert.equal(s.setGoal({ ...LOSE, current_kg: 81 }).weighIn, null, 'nothing added when there was one');
  });
  test('says the calories are for losing only while they are', () => {
    s.saveProfile(PROFILE);
    s.logWeight({ kg: 81 });
    s.setGoal({ kind: 'lose', target_kg: 78 });
    for (let i = 1; i < 12; i++) { setDay(addDays(TODAY, i)); s.logWeight({ kg: 77 }); }
    assert.deepEqual([s.status().state, s.status().oldCalories], ['reached', true]);
    s.saveProfile({ activity: 'high' });
    assert.equal(s.status().oldCalories, false, 'worked out again, they are maintenance');
  });
  test('0,750 is three quarters and 1,500 is fifteen hundred', () => {
    s.logWorkout({ name: 'Run', exercises: [{ name: 'Run', sets: [{ km: '0,750' }, { km: '1,5' }] }] });
    assert.deepEqual(s.workouts()[0].exercises[0].sets.map((x) => x.km), [0.75, 1.5]);
    assert.equal(s.logMeal({ ...MEAL, kcal: '1,500' }).id && s.meals(TODAY)[0].kcal, 1500);
    refused(() => s.logWeight({ kg: '0,082' }), /between 25 and 400/);
  });
  test('an exercise saved without numbers doesn’t hide the last time', () => {
    s.logWorkout({ ...GYM, date: ago(5) });
    s.logWorkout({ name: 'Push day', exercises: [{ name: 'Bench press', sets: [] }] });
    assert.deepEqual(s.exerciseNames()[0].sets, GYM.exercises[0].sets);
  });
  test('photo details can be undone', () => {
    const p = s.addPhoto({ kind: 'progress', pose: 'front', date: TODAY }, (a, b) => { writeFileSync(a, 'x'); writeFileSync(b, 'x'); });
    const was = s.photo(p.id);
    const c = s.editPhoto(p.id, { pose: 'side', note: 'After the trek', date: ago(3) });
    assert.match(c.label, /side/);
    assert.ok(c.change, 'the change is on record');
    s.undo(c.change);
    assert.deepEqual(s.photo(p.id), was);
  });
  test('photos say which weigh-in they show', () => {
    s.logWeight({ kg: 82, date: ago(5) });
    s.addPhoto({ kind: 'progress', pose: 'front', date: ago(4) }, (a, b) => { writeFileSync(a, 'x'); writeFileSync(b, 'x'); });
    s.addPhoto({ kind: 'progress', pose: 'front', date: ago(200) }, (a, b) => { writeFileSync(a, 'x'); writeFileSync(b, 'x'); });
    assert.deepEqual(s.photos().map((p) => [p.kg, p.kg_date]), [[null, null], [82, ago(5)]]);
  });
  test('two programs saving different details keep both', () => {
    s.saveProfile(PROFILE);
    const other = open({ source: 'agent' });
    try {
      other.saveProfile({ height_cm: 181 });
      s.saveProfile({ activity: 'high' });
      assert.deepEqual([s.profile().height_cm, s.profile().activity, s.profile().name], [181, 'high', 'Sam']);
    } finally { other.close(); }
  });
  test('typed calories don’t get told they are maintenance', () => {
    s.saveProfile({ ...PROFILE, birth_year: 2009 });
    s.logWeight({ kg: 82 });
    const typed = s.setGoal({ ...LOSE, kcal: 1700 });
    assert.ok(typed.notes.length);
    assert.ok(typed.notes.some((n) => /doctor/.test(n)));
    assert.ok(typed.notes.every((n) => !/maintenance/.test(n)), typed.notes.join(' '));
    const again = s.editGoal({ why: 'Still on' });
    assert.ok(again.notes.every((n) => !/keeps you at maintenance/.test(n)));
    assert.match(s.setGoal(LOSE).notes.join(' '), /keeps you at maintenance/, 'worked-out calories still say it');
  });
  test('what a turn saved shows even when it never got an answer', () => {
    s.addMessage({ role: 'user', text: 'I had dal', turn: 't1' });
    const agent = open({ source: 'agent', turn: 't1' });
    try { agent.logWater({ ml: 250 }); } catch { agent.addWater({ ml: 250 }); } finally { agent.close(); }
    assert.equal(s.messages()[0].changes.length, 1);
    s.addMessage({ role: 'agent', text: 'Saved.', turn: 't1' });
    assert.deepEqual(s.messages().map((m) => m.changes.length), [0, 1], 'once, under the answer');
  });
  test('correcting the first weigh-in isn’t progress', () => {
    ready();
    s.setGoal(LOSE);
    const first = s.goal();
    const was = all();
    const c = s.logWeight({ kg: 92 });
    assert.deepEqual([s.status().start, s.status().changed], [92, 0]);
    assert.equal(s.state().goal.start_kg, 92);
    assert.notEqual(s.goal().kcal, first.kcal, 'calories follow the corrected weight');
    assert.equal(s.goal().kcal, s.draftGoal({ ...LOSE, current_kg: 92 }).suggested.kcal);
    s.undo(c.change);
    assert.deepEqual(all(), was);
    setDay(addDays(TODAY, 7));
    s.logWeight({ kg: 81 });
    assert.equal(s.status().start, 82);
    assert.ok(s.status().changed < 0, 'later weigh-ins still count');
    assert.equal(s.goal().kcal, first.kcal, 'and leave the calories alone');
  });
  test('typed calories stay when the first weigh-in is corrected', () => {
    ready();
    s.setGoal({ ...LOSE, kcal: 2000 });
    s.logWeight({ kg: 92 });
    assert.equal(s.goal().kcal, 2000);
  });
  test('limits are said in kg, and for lengths in the units you use', () => {
    refused(() => s.logWeight({ kg: 5 }), /between 25 and 400 kg/);
    refused(() => s.logMeasurements({ waist: 900 }), /between 10 and 250 cm/);
    s.saveProfile({ ...PROFILE, units: 'imperial' });
    refused(() => s.logWeight({ kg: 5 }), /between 25 and 400 kg/);
    refused(() => s.logMeasurements({ waist: 900 }), /between 4 and 98 in/);
    refused(() => s.logWorkout({ name: 'Run', exercises: [{ name: 'Run', sets: [{ km: 5000 }] }] }), /between 0 and 621 mi/);
  });
});
