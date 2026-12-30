import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../lib/store.mjs';
import { addDays } from '../lib/goal.mjs';

const SERVER = join(dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'mcp.mjs');
let dir;
let mcp;
let store;

/** Starts the program and talks to it the way Claude does: one line of JSON each way. */
function start(turn = 'turn-1') {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', SERVER], { env: { ...process.env, REPBOOK_DIR: dir, REPBOOK_TURN: turn }, stdio: ['pipe', 'pipe', 'pipe'] });
  const waiting = [];
  const answers = [];
  const m = { child, errors: '', exit: new Promise((r) => { child.once('close', r); }) };
  child.stderr.setEncoding('utf8').on('data', (t) => { m.errors += t; });
  createInterface({ input: child.stdout }).on('line', (l) => { let a; try { a = JSON.parse(l); } catch { a = { cutOff: l.length }; } if (waiting.length) waiting.shift()(a); else answers.push(a); });
  m.next = () => new Promise((ok, no) => {
    if (answers.length) { ok(answers.shift()); return; }
    waiting.push(ok);
    m.exit.then(() => no(new Error(`It stopped: ${m.errors}`)));
  });
  m.write = (line) => child.stdin.write(`${typeof line === 'string' ? line : JSON.stringify(line)}\n`);
  let id = 0;
  m.ask = async (method, params) => { id += 1; m.write({ jsonrpc: '2.0', id, method, params }); const a = await m.next(); assert.equal(a.id, id); return a; };
  m.call = async (name, args) => (await m.ask('tools/call', { name, arguments: args })).result;
  /** The parsed answer of a call that has to work. */
  m.use = async (name, args = {}) => { const r = await m.call(name, args); assert.notEqual(r.isError, true, `${name}: ${r.content[0].text}`); return JSON.parse(r.content[0].text); };
  m.fails = async (name, args) => { const r = await m.call(name, args); assert.equal(r.isError, true, `${name} ${JSON.stringify(args)}: ${r.content?.[0]?.text}`); assert.equal(r.content[0].type, 'text'); assert.doesNotMatch(r.content[0].text, /undefined|NaN|SQLite|not a function|Cannot read|Invalid time|cannot be bound|\[object/, `${name} ${JSON.stringify(args)}`); return r.content[0].text; };
  return m;
}
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'repbook-mcp-')); store = new Store(dir); mcp = start(); });
afterEach(async () => { mcp.child.stdin.end(); await mcp.exit; store.close(); rmSync(dir, { recursive: true, force: true }); });

describe('the protocol', () => {
  test('introduces itself and lists its tools', async () => {
    const hello = await mcp.ask('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    assert.equal(hello.result.protocolVersion, '2025-03-26');
    assert.equal(hello.result.serverInfo.name, 'repbook');
    mcp.write({ jsonrpc: '2.0', method: 'notifications/initialized' }); // gets no answer
    assert.deepEqual((await mcp.ask('ping')).result, {});
    const { tools } = (await mcp.ask('tools/list')).result;
    assert.deepEqual(tools.map((t) => t.name).sort(), ['delete_entry', 'edit_goal', 'edit_meal', 'edit_workout', 'get_day', 'get_history', 'get_progress', 'list_photos', 'log_meal', 'log_measurements', 'log_water', 'log_weight', 'log_workout', 'look_at_photo', 'remember', 'save_progress_photo', 'set_goal', 'update_fact', 'update_profile'], 'these and nothing else');
    for (const t of tools) {
      assert.match(t.name, /^[a-z_]+$/);
      assert.ok(t.description.length > 10);
      assert.equal(t.inputSchema.type, 'object');
      for (const k of t.inputSchema.required) assert.ok(t.inputSchema.properties[k], `${t.name}.${k}`);
    }
    assert.ok(!tools.some((t) => /photo/.test(t.name) && /delete|remove/.test(t.name)), 'the agent can’t delete photos');
  });
  test('survives anything on its input', async () => {
    mcp.write('{nope');
    assert.equal((await mcp.next()).error.code, -32700);
    for (const odd of ['null', '5', '"hi"', '[]', 'true']) mcp.write(odd);
    mcp.write('');
    mcp.write({ jsonrpc: '2.0', id: 'last', method: 'ping' });
    let a;
    do a = await mcp.next(); while (a.id !== 'last');
    assert.equal((await mcp.ask('resources/list')).error.code, -32601);
    assert.equal(mcp.child.exitCode, null);
  });
  test('stops when Claude goes away, after its last answer', async () => {
    const p = store.addPhoto({ kind: 'chat' }, (a, b) => { writeFileSync(a, Buffer.alloc(3e6, 7)); writeFileSync(b, 'x'); });
    mcp.write({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'look_at_photo', arguments: { id: p.id } } });
    mcp.child.stdin.end();
    const { result, cutOff } = await mcp.next();
    assert.equal(cutOff, undefined, 'the answer was cut short');
    assert.equal(Buffer.from(result.content[0].data, 'base64').length, 3e6);
    assert.equal(await mcp.exit, 0);
  });
});

describe('saving', () => {
  test('everything it saves belongs to this turn and can be undone', async () => {
    await mcp.use('log_weight', { kg: 81.2 });
    await mcp.use('log_measurements', { waist: 88 });
    const meal = await mcp.use('log_meal', { slot: 'breakfast', name: '3 eggs', kcal: 230, protein: 19, carbs: 2, fat: 16, estimated: true });
    await mcp.use('edit_meal', { id: meal.id, kcal: 240 });
    await mcp.use('log_water', { ml: 500 });
    const gym = await mcp.use('log_workout', { name: 'Push day', exercises: [{ name: 'Bench press', sets: [{ reps: 8, kg: 70 }] }, { name: 'Dips', sets: [{ reps: 10 }] }] });
    await mcp.use('edit_workout', { id: gym.id, minutes: 45 });
    const fact = await mcp.use('remember', { text: 'Vegetarian', topic: 'food' });
    await mcp.use('update_fact', { id: fact.id, text: 'Vegan' });
    await mcp.use('update_profile', { sex: 'male', birth_year: 1997, height_cm: 178, activity: 'moderate' });
    const goal = await mcp.use('set_goal', { kind: 'lose', target_kg: 76, why: 'Trek' });
    assert.ok(goal.goal.kcal > 1500);
    await mcp.use('edit_goal', { workouts_per_week: 5 });
    await mcp.use('delete_entry', { kind: 'workout', id: gym.id });
    const changes = store.changesFor('turn-1');
    assert.equal(changes.length, 13);
    assert.ok(changes.every((c) => c.label && c.colour));
    assert.equal(store.meals(store.today)[0].kcal, 240);
    assert.deepEqual(store.workouts(), []);
    for (const c of changes.reverse()) store.undo(c.change);
    const { exported, ...left } = store.exportAll();
    assert.ok(Object.values(left).filter(Array.isArray).every((l) => l.length === 0));
  });
  test('food: every answer tells the agent the protein so far, also after a delete', async () => {
    const egg = { slot: 'breakfast', name: '3 eggs', kcal: 230, protein: 19, carbs: 2, fat: 16, estimated: true };
    const first = await mcp.use('log_meal', egg);
    assert.equal((await mcp.use('log_meal', { ...egg, name: 'Whey', protein: 24 })).day_so_far.protein_eaten_g, 43);
    assert.equal((await mcp.use('edit_meal', { id: first.id, protein: 20 })).day_so_far.protein_eaten_g, 44);
    assert.equal((await mcp.use('delete_entry', { kind: 'meal', id: first.id })).day_so_far.protein_eaten_g, 24);
    await mcp.fails('delete_entry', { kind: 'meal', id: 999 });
  });
  test('pounds become kilograms', async () => {
    await mcp.use('log_weight', { lb: 180 });
    assert.equal(store.weights()[0].kg, 81.65);
    await mcp.use('log_workout', { name: 'Gym', exercises: [{ name: 'Squat', sets: [{ reps: 5, lb: 225 }, { reps: 5, kg: 100, lb: 1 }] }] });
    assert.deepEqual(store.workouts()[0].exercises[0].sets, [{ reps: 5, kg: 102.06 }, { reps: 5, kg: 100 }]);
    await mcp.use('set_goal', { kind: 'gain', target_lb: 200 });
    assert.equal(store.goal().target_kg.toFixed(2), '90.72');
    await mcp.use('edit_goal', { target_lb: 190 });
    assert.equal(store.goal().target_kg.toFixed(2), '86.18');
    await mcp.use('set_goal', { kind: 'strength', lift_name: 'Bench press', lift_start_lb: 185, lift_target_lb: 225, lift_target_kg: 100 });
    assert.deepEqual([store.goal().lift_start_kg.toFixed(2), store.goal().lift_target_kg], ['83.91', 100], 'kg wins when both are given');
  });
  test('an edit of a workout without exercises keeps them', async () => {
    const { id } = store.logWorkout({ name: 'Gym', exercises: [{ name: 'Squat', sets: [{ reps: 5, kg: 100 }] }] });
    await mcp.use('edit_workout', { id, name: 'Leg day' });
    assert.deepEqual([store.workouts()[0].name, store.workouts()[0].exercises.length], ['Leg day', 1]);
  });
});

describe('looking back', () => {
  test('a day, the history and the goal', async () => {
    store.logWeight({ kg: 81 });
    store.logMeal({ slot: 'lunch', name: 'Dal', kcal: 400 });
    store.logWorkout({ name: 'Gym', exercises: [{ name: 'Squat', sets: [{ reps: 5, kg: 100 }] }] });
    const d = await mcp.use('get_day');
    assert.deepEqual([d.date, d.weight.kg, d.meals[0].name, d.workouts[0].name, d.totals.kcal], [store.today, 81, 'Dal', 'Gym', 400]);
    for (const [kind, n] of [['weights', 1], ['measurements', 0], ['meals', 1], ['workouts', 1], ['lifts', 1]]) assert.equal((await mcp.use('get_history', { kind })).items.length, n, kind);
    for (const days of [1, 30, 0, -5, 1e9]) assert.ok((await mcp.use('get_history', { kind: 'weeks', days })).items.length <= 52);
    const p = await mcp.use('get_progress');
    assert.deepEqual([p.goal, p.status, p.last_weight.kg], [null, null, 81]);
  });
  test('photos: listed without the picture, seen one at a time', async () => {
    const p = store.addPhoto({ pose: 'side' }, (a, b) => { writeFileSync(a, 'picture'); writeFileSync(b, 'x'); });
    const chat = store.addPhoto({ kind: 'chat' }, (a, b) => { writeFileSync(a, 'other'); writeFileSync(b, 'x'); });
    assert.deepEqual((await mcp.use('list_photos')).items.map((x) => x.id), [p.id]);
    const { content } = await mcp.call('look_at_photo', { id: p.id });
    assert.deepEqual([content[0].type, content[0].mimeType, Buffer.from(content[0].data, 'base64').toString()], ['image', 'image/jpeg', 'picture']);
    await mcp.use('save_progress_photo', { id: chat.id, pose: 'front' });
    assert.equal(store.photos().length, 2);
  });
});

test('mistakes come back as an error Claude can read, and save nothing', async () => {
  const wrong = [
    ['log_weight', {}], ['log_weight', { kg: 'heavy' }], ['log_weight', { kg: 5 }], ['log_weight', { kg: 80, date: '2026-02-30' }], ['log_weight', { kg: 80, date: '2999-01-01' }],
    ['log_measurements', {}], ['log_meal', { slot: 'brunch', name: 'x', kcal: 1, protein: 0, carbs: 0, fat: 0, estimated: true }], ['log_meal', {}], ['edit_meal', {}], ['edit_meal', { id: 5, kcal: 1 }], ['edit_meal', { id: 'five' }],
    ['log_water', {}], ['log_workout', { name: 'x' }], ['log_workout', { name: 'x', exercises: 'squats' }], ['log_workout', { name: 'x', exercises: [null] }], ['log_workout', { name: 'x', exercises: [{ name: 'Squat', sets: [null] }] }], ['log_workout', { name: 'x', exercises: [{ name: 'Squat', sets: 3 }] }], ['edit_workout', { id: 9 }],
    ['delete_entry', {}], ['delete_entry', { kind: 'photo', id: 1 }], ['delete_entry', { kind: 'constructor', id: 1 }], ['delete_entry', { kind: 'meal' }], ['delete_entry', { kind: 'meal', id: 1 }], ['delete_entry', { kind: 'meal', id: { a: 1 } }],
    ['remember', { text: '', topic: 'food' }], ['remember', { text: 'x', topic: 'money' }], ['update_fact', { id: 1, text: 'x' }], ['update_profile', { height_cm: 5 }],
    ['set_goal', {}], ['set_goal', { kind: 'lose', target_kg: 70 }], ['edit_goal', { target_kg: 70 }], ['get_day', { date: 'yesterday' }], ['get_history', {}], ['get_history', { kind: 'secrets' }], ['get_history', { kind: 'weights', days: 'many' }],
    ['look_at_photo', {}], ['look_at_photo', { id: '../../etc/passwd' }], ['look_at_photo', { id: 5 }], ['save_progress_photo', { id: 'x', pose: 'front' }],
    ['no_such_tool', {}], ['constructor', {}], ['__proto__', {}], ['toString', {}], [undefined, {}],
  ];
  for (const [name, args] of wrong) await mcp.fails(name, args);
  await mcp.fails('get_day', 'today');
  const none = await mcp.ask('tools/call');
  assert.equal(none.result.isError, true);
  const { exported, ...left } = store.exportAll();
  assert.ok(Object.values(left).filter(Array.isArray).every((l) => l.length === 0));
  assert.deepEqual(store.all('SELECT * FROM changes'), []);
});

describe('found in review', () => {
  test('null means nothing to say, not clear it', async () => {
    store.saveProfile({ name: 'Sam', sex: 'male', birth_year: 1997, height_cm: 178, activity: 'moderate' });
    store.logWeight({ kg: 82, note: 'before breakfast' });
    const by = addDays(store.today, 120);
    store.setGoal({ kind: 'lose', target_kg: 76, target_date: by, workouts_per_week: 4, why: 'Hike' });
    await mcp.use('log_weight', { kg: 81, note: null, date: null });
    assert.equal(store.weights()[0].note, 'before breakfast');
    await mcp.use('edit_goal', { workouts_per_week: 3, target_date: null, why: null, target_kg: null });
    const g = store.goal();
    assert.deepEqual([g.workouts_per_week, g.target_date, g.why, g.target_kg], [3, by, 'Hike', 76]);
    await mcp.use('edit_goal', { target_date: '' });
    assert.equal(store.goal().target_date, null, 'an empty text takes the date off');
  });
  test('saves on the day the message was written', async () => {
    process.env.REPBOOK_NOW = '2026-03-05T12:00:00.000Z';
    const late = start('turn-late');
    delete process.env.REPBOOK_NOW;
    try { await late.use('log_weight', { kg: 80 }); } finally { late.child.stdin.end(); await late.exit; }
    assert.deepEqual(store.weights().map((w) => w.date), ['2026-03-05']);
  });
});
