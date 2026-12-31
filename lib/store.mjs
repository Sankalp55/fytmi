// The one place that reads and writes data. The web app, the terminal and the agent all go through it,
// so every change is checked the same way and can be undone the same way.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, rmSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import * as G from './goal.mjs';

export class InputError extends Error {}

/** Named after the app's first name, so a log started before it was called Fytmi stays where it is. */
export const DATA_ROOT = process.env.REPBOOK_DATA || join(homedir(), 'Library', 'Application Support', 'Repbook');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS goals (
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL, start_date TEXT NOT NULL, target_date TEXT,
  start_kg REAL, target_kg REAL, lift_name TEXT, lift_start_kg REAL, lift_target_kg REAL,
  workouts_per_week INTEGER NOT NULL, kcal INTEGER, protein INTEGER, carbs INTEGER, fat INTEGER,
  own_targets INTEGER NOT NULL DEFAULT 0, why TEXT, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS weights (id INTEGER PRIMARY KEY, date TEXT NOT NULL UNIQUE, kg REAL NOT NULL, note TEXT);
CREATE TABLE IF NOT EXISTS measurements (
  id INTEGER PRIMARY KEY, date TEXT NOT NULL UNIQUE,
  waist REAL, chest REAL, hips REAL, arm REAL, thigh REAL, body_fat REAL);
CREATE TABLE IF NOT EXISTS meals (
  id INTEGER PRIMARY KEY, date TEXT NOT NULL, slot TEXT NOT NULL, name TEXT NOT NULL,
  kcal REAL NOT NULL, protein REAL NOT NULL DEFAULT 0, carbs REAL NOT NULL DEFAULT 0, fat REAL NOT NULL DEFAULT 0,
  estimated INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS meals_date ON meals(date);
CREATE TABLE IF NOT EXISTS water (id INTEGER PRIMARY KEY, date TEXT NOT NULL UNIQUE, ml INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS workouts (
  id INTEGER PRIMARY KEY, date TEXT NOT NULL, name TEXT NOT NULL, minutes INTEGER, effort INTEGER, note TEXT,
  exercises TEXT NOT NULL DEFAULT '[]');
CREATE INDEX IF NOT EXISTS workouts_date ON workouts(date);
CREATE TABLE IF NOT EXISTS photos (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, date TEXT NOT NULL, pose TEXT, note TEXT, w INTEGER, h INTEGER, added TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS facts (id INTEGER PRIMARY KEY, topic TEXT NOT NULL, text TEXT NOT NULL, date TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY, role TEXT NOT NULL, text TEXT NOT NULL, at TEXT NOT NULL, turn TEXT, photo_id TEXT, failed INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS changes (
  id INTEGER PRIMARY KEY, at TEXT NOT NULL, source TEXT NOT NULL, turn TEXT, tbl TEXT NOT NULL, row_id TEXT NOT NULL,
  before TEXT, after TEXT, label TEXT NOT NULL, colour TEXT NOT NULL, undone INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS changes_turn ON changes(turn);
`;

export const SLOTS = ['breakfast', 'lunch', 'dinner', 'snack'];
export const POSES = ['front', 'side', 'back', 'other'];
export const KINDS = ['lose', 'gain', 'strength', 'maintain'];
export const TOPICS = ['health', 'food', 'training', 'life'];
export const MEASURES = ['waist', 'chest', 'hips', 'arm', 'thigh', 'body_fat'];
const COLOUR = { weights: 'body', measurements: 'body', photos: 'body', meals: 'food', water: 'food', workouts: 'training', goals: 'me', facts: 'me', kv: 'me' };

/* ---- checking input ---- */
const bad = (msg) => { throw new InputError(msg); };
function num(v, name, { min, max, optional = false, int = false } = {}) {
  const t = typeof v === 'string' ? v.trim() : v;
  if (t == null || t === '') return optional ? null : bad(`${name} is missing.`);
  // "1,500" is fifteen hundred, "80,5" is eighty and a half.
  const n = typeof t === 'string' ? Number(/^[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(t) ? t.replaceAll(',', '') : t.replace(',', '.')) : t;
  if (typeof n !== 'number' || !Number.isFinite(n)) bad(`${name} needs to be a number.`);
  if (min != null && n < min) bad(`${name} needs to be ${min} or more.`);
  if (max != null && n > max) bad(`${name} needs to be ${max} or less.`);
  return int ? Math.round(n) : n;
}
function str(v, name, { max = 200, optional = false } = {}) {
  if (v != null && !['string', 'number'].includes(typeof v)) bad(`${name} needs to be text.`);
  const s = v == null ? '' : String(v).trim();
  if (!s) return optional ? null : bad(`${name} is missing.`);
  if (s.length > max) bad(`${name} is too long. Keep it under ${max} characters.`);
  return s;
}
const oneOf = (v, name, list) => (list.includes(v) ? v : bad(`${name} needs to be one of: ${list.join(', ')}.`));
function day(v, today) {
  const d = v == null || v === '' ? today : v;
  if (!G.isDate(d)) bad('The date needs to look like 2026-12-29.');
  if (d > today) bad('That date is in the future.');
  if (d < '1950-01-01') bad('That date is too far back.');
  return d;
}
const orZero = (v) => (v == null || v === '' ? 0 : v);
const isObject = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
/** The details that decide daily calories. */
const bodyOf = (p) => JSON.stringify([p.sex, p.birth_year, p.height_cm, p.activity]);
const TARGETS = ['kcal', 'protein', 'carbs', 'fat'];

export class Store {
  /**
   * `zone` is the time zone that decides which day it is; without one, this computer's. `gone` is told when a photo's files
   * have to go, for photos that aren't kept as files here. `journal` is WAL where several programs share the file.
   */
  constructor(dir, { source = 'app', turn = null, now = () => new Date(), zone = undefined, gone = null, journal = 'WAL' } = {}) {
    this.dir = dir;
    this.photoDir = join(dir, 'photos');
    this.source = source;
    this.turn = turn;
    this.now = now;
    this.zone = zone;
    this.gone = gone;
    mkdirSync(this.photoDir, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(join(dir, 'repbook.db'));
    this.db.exec(`PRAGMA busy_timeout = 5000; PRAGMA journal_mode = ${journal}; PRAGMA secure_delete = ON;`);
    this.db.exec(SCHEMA);
    this.statements = new Map();
  }

  close() { this.db.close(); }
  get today() { return G.localDate(this.now(), this.zone); }
  q(sql) {
    if (!this.statements.has(sql)) this.statements.set(sql, this.db.prepare(sql));
    return this.statements.get(sql);
  }
  all(sql, ...a) { return this.q(sql).all(...a).map((r) => ({ ...r })); }
  get(sql, ...a) { const r = this.q(sql).get(...a); return r ? { ...r } : null; }
  run(sql, ...a) { return this.q(sql).run(...a); }
  tx(fn) {
    if (this.inTx) return fn();
    this.db.exec('BEGIN IMMEDIATE');
    this.inTx = true;
    try { const r = fn(); this.db.exec('COMMIT'); return r; } catch (e) { this.db.exec('ROLLBACK'); throw e; } finally { this.inTx = false; }
  }
  /** Goes up whenever another program (the agent, the terminal) writes to the file. */
  dataVersion() { return this.q('PRAGMA data_version').get().data_version; }
  /** Goes up with every row this program itself writes, so reading leaves it as it was. */
  writes() { return this.q('SELECT total_changes() AS n').get().n; }

  /* ---- change log and undo ---- */
  row(tbl, id) { return tbl === 'kv' ? this.get('SELECT * FROM kv WHERE key = ?', id) : this.get(`SELECT * FROM ${tbl} WHERE id = ?`, id); }
  log(tbl, id, before, label) {
    const after = this.row(tbl, id);
    const r = this.run('INSERT INTO changes (at, source, turn, tbl, row_id, before, after, label, colour) VALUES (?,?,?,?,?,?,?,?,?)',
      this.now().toISOString(), this.source, this.turn, tbl, String(id), before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null, label, COLOUR[tbl]);
    return { change: Number(r.lastInsertRowid), label, colour: COLOUR[tbl] };
  }
  put(tbl, row) {
    const cols = Object.keys(row);
    this.run(`INSERT OR REPLACE INTO ${tbl} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, ...cols.map((c) => row[c]));
  }
  /** Ids are never used twice, so an old undo can't touch or be blocked by a newer entry. */
  insert(tbl, row) {
    const { id, ...rest } = row;
    const cols = Object.keys(rest);
    const next = `(SELECT 1 + max(ifnull((SELECT max(id) FROM ${tbl}), 0), ifnull((SELECT max(CAST(row_id AS INTEGER)) FROM changes WHERE tbl = '${tbl}'), 0)))`;
    const r = this.run(`INSERT INTO ${tbl} (id, ${cols.join(', ')}) VALUES (${id == null ? next : '?'}, ${cols.map(() => '?').join(', ')})`, ...(id == null ? [] : [id]), ...cols.map((c) => rest[c]));
    return id ?? Number(r.lastInsertRowid);
  }
  remove(tbl, id, label) {
    return this.tx(() => {
      const before = this.row(tbl, id) ?? bad('That entry is already gone.');
      this.run(`DELETE FROM ${tbl} WHERE id = ?`, id);
      return this.log(tbl, id, before, label(before));
    });
  }
  undo(changeId) {
    return this.tx(() => {
      const c = this.get('SELECT * FROM changes WHERE id = ?', changeId) ?? bad('That change can’t be found.');
      if (c.undone) return { label: c.label, already: true };
      const now = this.row(c.tbl, c.row_id);
      const profile = this.profile();
      // Worked-out calories follow your details by themselves, so that doesn't count as a later edit.
      const typed = (row) => JSON.stringify(c.tbl === 'goals' && row && !row.own_targets ? { ...row, kcal: 0, protein: 0, carbs: 0, fat: 0 } : row);
      if (typed(now) !== typed(c.after && JSON.parse(c.after))) bad('This was changed again later, so it can’t be undone. Edit it directly instead.');
      const was = c.tbl === 'weights' && this.lastPlan();
      const key = c.tbl === 'kv' ? 'key' : 'id';
      const before = c.before && JSON.parse(c.before);
      if (before && !now) {
        const clash = ['weights', 'measurements', 'water'].includes(c.tbl) && this.get(`SELECT id FROM ${c.tbl} WHERE date = ?`, before.date);
        if (clash) bad('There’s a newer entry for that day, so this can’t be undone.');
      }
      if (before) this.put(c.tbl, before);
      else this.run(`DELETE FROM ${c.tbl} WHERE ${key} = ?`, c.row_id);
      if (c.tbl === 'goals') {
        this.keepOneGoal(before ? null : c.row_id);
        if (this.outOfOrder(changeId)) this.refreshTargets();
      }
      const old = this.setting(`targets:${changeId}`);
      if (c.tbl === 'kv' ? bodyOf(profile) !== bodyOf(this.profile()) : c.tbl === 'weights' && old) {
        // Back to the very calories there were, unless something else they depend on has changed too.
        const g = this.goal();
        if (old && g?.id === old.id && !g.own_targets && !this.outOfOrder(changeId)) this.setTargets(g.id, old);
        else if (c.tbl === 'kv' || this.weights().length) this.refreshTargets();
      }
      if (c.tbl === 'weights') {
        // A weigh-in from before the goal can still be the one the goal started from.
        const plan = !old && this.outOfOrder(changeId) && this.movedPlan(was);
        if (plan && !this.goal().own_targets) this.setTargets(this.goal().id, plan);
        this.fillTargets();
      }
      this.run('UPDATE changes SET undone = (SELECT max(id) FROM changes) WHERE id = ?', changeId);
      return { label: c.label };
    });
  }
  /** Whether something else the calories follow was changed after this and still stands, or was changed before it and taken back since. `undone` holds the newest change there was then. */
  outOfOrder(changeId) {
    return Boolean(this.get(`SELECT 1 FROM changes c WHERE (tbl = 'goals' OR EXISTS (SELECT 1 FROM kv WHERE key = 'targets:' || c.id))
      AND ((id > ?1 AND undone = 0) OR (id < ?1 AND undone >= ?1)) LIMIT 1`, changeId));
  }
  changesFor(turn) { return this.all('SELECT id AS change, label, colour, undone > 0 AS undone FROM changes WHERE turn = ? ORDER BY id', turn); }

  /** A weight, length or distance. Its limits are said in kg, or in the units the person uses for lengths, so they match what was typed. */
  amount(v, name, lo, hi, kind, optional = false) {
    const n = num(v, name, { optional });
    if (n == null || (n >= lo && n <= hi)) return n;
    const [per, unit] = (this.profile().units === 'imperial' && { cm: [2.54, 'in'], km: [1.609344, 'mi'] }[kind]) || [1, kind];
    return bad(`${name} needs to be between ${Math.ceil(lo / per)} and ${Math.floor(hi / per)} ${unit}.`);
  }

  /* ---- you ---- */
  setting(key, fallback = null) { const r = this.get('SELECT value FROM kv WHERE key = ?', key); return r ? JSON.parse(r.value) : fallback; }
  /** Does `fn` and remembers what came of it by its number. On a bad connection something can be saved without whoever asked hearing of it: asked again with the
      same number, they get the same answer. */
  onlyOnce(once, fn) {
    const had = (once && this.setting('once')) || [];
    const again = had.find((x) => x.once === once);
    if (again) return again.out;
    const before = this.writes();
    const out = fn();
    if (once && this.writes() !== before) this.setSetting('once', [{ once, out }, ...had].slice(0, 10));
    return out;
  }
  setSetting(key, value) { this.run('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)', key, JSON.stringify(value)); }
  profile() { return { name: null, sex: null, birth_year: null, height_cm: null, activity: 'light', units: 'metric', ...this.setting('profile', {}) }; }
  /** Your details with some of them changed, checked but not saved. */
  checkProfile(input) {
    const next = this.profile();
    if ('name' in input) next.name = str(input.name, 'Name', { max: 60, optional: true });
    if ('sex' in input) next.sex = input.sex ? oneOf(input.sex, 'Sex', ['male', 'female', 'other']) : null;
    if ('birth_year' in input) next.birth_year = num(input.birth_year, 'Birth year', { min: 1910, max: Number(this.today.slice(0, 4)) - 10, optional: true, int: true });
    if ('height_cm' in input) next.height_cm = num(input.height_cm, 'Height in cm', { min: 100, max: 250, optional: true });
    if ('activity' in input) next.activity = oneOf(input.activity, 'Activity', Object.keys(G.ACTIVITY));
    if ('units' in input) next.units = oneOf(input.units, 'Units', ['metric', 'imperial']);
    return next;
  }
  saveProfile(input) {
    // Read inside the lock: the app and the terminal may save different details at the same moment.
    return this.tx(() => {
      const p = this.profile();
      const next = this.checkProfile(input);
      const before = this.row('kv', 'profile');
      this.setSetting('profile', next);
      const c = this.log('kv', 'profile', before, 'Your details updated');
      if (bodyOf(p) !== bodyOf(next)) {
        this.keepTargets(c.change);
        this.refreshTargets();
      }
      return { profile: next, ...c };
    });
  }

  facts() { return this.all('SELECT * FROM facts ORDER BY topic, id'); }
  addFact({ topic = 'life', text }) {
    const t = str(text, 'Text', { max: 300 });
    oneOf(topic, 'Topic', TOPICS);
    return this.tx(() => {
      const same = this.get('SELECT * FROM facts WHERE lower(text) = lower(?)', t);
      if (same) return { id: same.id, already: true, label: `About you: ${t}`, colour: 'me' };
      const id = this.insert('facts', { topic, text: t, date: this.today });
      return { id, ...this.log('facts', id, null, `About you: ${t}`) };
    });
  }
  editFact(id, { topic, text }) {
    return this.tx(() => {
      const f = this.row('facts', id) ?? bad('That note is already gone.');
      this.put('facts', { ...f, topic: topic ? oneOf(topic, 'Topic', TOPICS) : f.topic, text: text == null ? f.text : str(text, 'Text', { max: 300 }) });
      return this.log('facts', id, f, `About you: ${this.row('facts', id).text}`);
    });
  }
  removeFact(id) { return this.remove('facts', id, (f) => `Deleted: ${f.text}`); }

  /* ---- goal ---- */
  goal() { return this.get('SELECT * FROM goals WHERE active = 1 ORDER BY id DESC LIMIT 1'); }
  pastGoals() { return this.all('SELECT * FROM goals WHERE active = 0 ORDER BY id DESC'); }
  keepOneGoal(removedId) {
    if (removedId && !this.goal()) {
      const last = this.get('SELECT id FROM goals ORDER BY id DESC LIMIT 1');
      if (last) this.run('UPDATE goals SET active = 1 WHERE id = ?', last.id);
    }
  }
  bestLift(name) { return this.lifts().find((l) => l.name.toLowerCase() === name.toLowerCase())?.best.est ?? null; }
  /**
   * Checks a goal without saving it, and works out daily targets for it.
   * `was` is the goal being edited: what it already holds stays allowed, even if it has been reached or its date has passed.
   */
  draftGoal(input, was = null) {
    const kind = oneOf(input.kind, 'Goal', KINDS);
    const g = { kind, target_date: null, start_kg: null, target_kg: null, lift_name: null, lift_start_kg: null, lift_target_kg: null };
    const last = this.weights().at(-1);
    const nowKg = this.amount(input.current_kg, 'Current weight', 25, 400, 'kg', true) ?? last?.kg ?? was?.start_kg ?? null;
    g.start_kg = nowKg;
    if (kind === 'lose' || kind === 'gain') {
      if (!nowKg) bad('Add your current weight first.');
      g.target_kg = this.amount(input.target_kg, 'Target weight', 25, 400, 'kg');
      // A target said in pounds comes back a few grams off. That is not a change.
      const same = was?.target_kg != null && Math.abs(g.target_kg - was.target_kg) <= 0.05 * G.LB + 1e-6;
      if (same) g.target_kg = was.target_kg;
      else if (kind === 'lose' && g.target_kg >= nowKg) bad('To lose weight, the target needs to be lower than your current weight.');
      else if (kind === 'gain' && g.target_kg <= nowKg) bad('To build up, the target needs to be higher than your current weight.');
    }
    if (kind === 'strength') {
      g.lift_name = str(input.lift_name, 'Lift', { max: 60 });
      g.lift_start_kg = this.amount(input.lift_start_kg, 'Current best', 1, 600, 'kg', true) ?? this.bestLift(g.lift_name) ?? was?.lift_start_kg ?? bad('Add your current best for that lift.');
      g.lift_target_kg = this.amount(input.lift_target_kg, 'Target lift', 1, 600, 'kg');
      if (g.lift_target_kg <= g.lift_start_kg) bad('The target lift needs to be higher than your current best.');
    }
    if (was && input.target_date === was.target_date) g.target_date = was.target_date;
    else if (input.target_date) {
      if (!G.isDate(input.target_date)) bad('The date needs to look like 2027-03-10.');
      if (input.target_date <= this.today) bad('Pick a target date in the future.');
      if (G.daysBetween(this.today, input.target_date) > 3650) bad('Pick a target date within ten years.');
      g.target_date = input.target_date;
    }
    g.workouts_per_week = num(input.workouts_per_week ?? 3, 'Workouts a week', { min: 1, max: 7, int: true });
    g.why = str(input.why, 'Why', { max: 300, optional: true });
    const suggested = G.suggestTargets({ profile: this.profile(), goal: g, weightKg: nowKg, today: this.today });
    return { goal: g, suggested };
  }
  /** Daily targets: what was typed, and `base` for the rest, adjusted so the grams still add up to the calories. */
  targetsFrom(input, base) {
    const typed = {
      kcal: num(input.kcal, 'Calories', { min: 1000, max: 8000, optional: true, int: true }), protein: num(input.protein, 'Protein', { min: 0, max: 500, optional: true, int: true }),
      carbs: num(input.carbs, 'Carbs', { min: 0, max: 1200, optional: true, int: true }), fat: num(input.fat, 'Fat', { min: 0, max: 400, optional: true, int: true }),
    };
    const t = Object.fromEntries(TARGETS.map((k) => [k, typed[k] ?? base[k] ?? null]));
    if (TARGETS.every((k) => typed[k] == null)) return { ...t, own_targets: 0 };
    const five = (n) => Math.max(0, Math.round(n / 5) * 5);
    if (typed.kcal == null && typed.protein != null && typed.carbs != null && typed.fat != null) t.kcal = num(typed.protein * 4 + typed.carbs * 4 + typed.fat * 9, 'Calories from these', { min: 1000, max: 8000 });
    else if (TARGETS.every((k) => t[k] != null)) {
      if (typed.carbs == null) {
        if (typed.fat == null) t.fat = Math.min(t.fat, five(t.kcal * 0.3 / 9));
        t.carbs = five((t.kcal - t.protein * 4 - t.fat * 9) / 4);
      } else if (typed.fat == null) t.fat = five((t.kcal - t.protein * 4 - t.carbs * 4) / 9);
      else if (typed.protein == null) t.protein = five((t.kcal - t.carbs * 4 - t.fat * 9) / 4);
    }
    if (t.kcal == null) bad('Say the calories too. They can only be worked out once your weight, height and birth year are saved.');
    return { ...t, own_targets: 1 };
  }
  /** You may set your own calories, but not without being told they are low. */
  warnLow(targets, suggested) {
    if (!targets.own_targets) return;
    // The plan's advice still holds. That it keeps them at maintenance doesn't, because they typed the calories.
    suggested.notes = suggested.notes.map((n) => n.replace('so this keeps you at maintenance calories. Please', 'so please').replace('This keeps you at maintenance calories; talk', 'Talk').replace(', so this holds you there', ''));
    const floor = G.lowestSafe(this.profile().sex);
    if (targets.kcal < floor) suggested.notes.push(`${targets.kcal.toLocaleString('en-GB')} kcal a day is under ${floor.toLocaleString('en-GB')}, the lowest this app would plan for you. Please talk to a doctor before eating that little.`);
  }
  goalLabel(g) {
    const by = g.target_date ? ` by ${this.dayText(g.target_date)}` : '';
    return {
      lose: `Goal: down to ${G.weightText(g.target_kg)}${by}`, gain: `Goal: up to ${G.weightText(g.target_kg)}${by}`,
      strength: `Goal: ${g.lift_name} ${G.weightText(g.lift_target_kg)}${by}`, maintain: `Goal: train ${g.workouts_per_week} times a week`,
    }[g.kind];
  }
  trendKg() { return G.trend(this.weights()).at(-1)?.trend; }
  /** Progress follows the trend, so a target the trend is already past would count as reached on day one. */
  checkAhead({ kind, target_kg }, kg) {
    const left = kg == null ? null : { lose: kg - target_kg, gain: target_kg - kg }[kind];
    if (left != null && G.round(left, 1) <= 0) bad(`Your trend weight is already ${G.weightText(kg)}, so the target needs to be ${kind === 'lose' ? 'lower' : 'higher'} than that. Earlier weigh-ins count in the trend: if one is wrong, correct it on Body first.`);
  }
  /** Starts a new goal and files the old one. Gives back the change that added today's weigh-in, if it did, so both can be undone. */
  setGoal(input) {
    return this.tx(() => {
      const { goal, suggested } = this.draftGoal(input);
      const weighIn = goal.start_kg && input.current_kg && !this.weights().some((w) => w.date === this.today) ? this.logWeight({ kg: goal.start_kg }).change : null;
      this.run('UPDATE goals SET active = 0 WHERE active = 1');
      // Progress is measured on the trend, so it starts there too. Otherwise a new goal could show progress on day one.
      if (goal.start_kg != null) goal.start_kg = this.trendKg() ?? goal.start_kg;
      this.checkAhead(goal, goal.start_kg);
      const row = { ...goal, ...this.targetsFrom(input, suggested.ok ? suggested : {}), start_date: this.today, active: 1 };
      this.warnLow(row, suggested);
      const id = this.insert('goals', row);
      return { goal: this.shownGoal(), notes: suggested.notes, realisticDate: suggested.realisticDate ?? null, weighIn, ...this.log('goals', id, null, this.goalLabel(row)) };
    });
  }
  /** Changes the current goal and keeps its starting point. */
  editGoal(input) { return this.tx(() => this.changeGoal(input)); }
  changeGoal(input) {
    const g = this.goal() ?? bad('Set a goal first.');
    const merged = { ...g, ...input, kind: input.kind ?? g.kind };
    if (merged.kind !== g.kind) return this.setGoal(input);
    // A different lift has its own starting point; everything else keeps the one it had.
    const sameLift = String(merged.lift_name).trim().toLowerCase() === String(g.lift_name).toLowerCase();
    const { goal: next, suggested } = this.draftGoal({ ...merged, lift_start_kg: sameLift ? g.lift_start_kg : input.lift_start_kg }, g);
    if (next.target_kg !== g.target_kg) this.checkAhead(next, this.trendKg() ?? g.start_kg);
    const own = g.own_targets && !input.recalculate;
    const newPlan = input.recalculate || g.kcal == null || next.target_kg !== g.target_kg || next.target_date !== g.target_date;
    const base = own || !newPlan ? g : suggested.ok ? suggested : {};
    const targets = this.targetsFrom(input, base);
    if (own) targets.own_targets = 1;
    this.warnLow(targets, suggested);
    this.put('goals', { ...g, ...next, ...targets, start_kg: g.start_kg, start_date: g.start_date });
    return { goal: this.shownGoal(), notes: suggested.notes, realisticDate: suggested.realisticDate ?? null, ...this.log('goals', g.id, g, this.goalLabel(this.goal())) };
  }
  /** Keeps worked-out calories in step with your details. Targets you typed yourself are left alone. */
  refreshTargets() {
    const g = this.goal();
    if (!g || g.own_targets) return;
    const s = G.suggestTargets({ profile: this.profile(), goal: g, weightKg: this.weights().at(-1)?.kg, today: this.today });
    this.setTargets(g.id, s);
  }
  setTargets(id, t) { this.run('UPDATE goals SET kcal = ?, protein = ?, carbs = ?, fat = ? WHERE id = ?', ...TARGETS.map((k) => t[k] ?? null), id); }
  keepTargets(change) {
    const g = this.goal();
    if (g) this.setSetting(`targets:${change}`, Object.fromEntries(['id', ...TARGETS].map((k) => [k, g[k]])));
  }
  /** Where a goal started: the trend on its first day. Correcting that day's weigh-in corrects the goal, instead of showing it as progress. */
  startKg(g) { return G.trend(this.weights('0000', g.start_date)).at(-1)?.trend ?? (g.start_kg == null ? null : this.weights()[0]?.kg ?? g.start_kg); }
  shownGoal(g = this.goal()) { return g && { ...g, start_kg: this.startKg(g) }; }
  /** The day the calories were last worked out: the goal's first day, or a later one on which its calories, target or date, or your details changed. */
  planDay(g) {
    const c = this.get(`SELECT at FROM changes c WHERE undone = 0 AND ((tbl = 'goals' AND row_id = ? AND (json_extract(before, '$.kcal') IS NOT json_extract(after, '$.kcal')
      OR json_extract(before, '$.target_kg') IS NOT json_extract(after, '$.target_kg') OR json_extract(before, '$.target_date') IS NOT json_extract(after, '$.target_date')))
      OR (tbl = 'kv' AND EXISTS (SELECT 1 FROM kv WHERE key = 'targets:' || c.id))) ORDER BY id DESC LIMIT 1`, String(g.id));
    const d = c && G.localDate(new Date(c.at), this.zone);
    return d > g.start_date ? d : g.start_date;
  }
  /** The plan as it was on that day, for the weigh-in it came from. */
  lastPlan() {
    const g = this.goal();
    if (!g) return null;
    const today = this.planDay(g);
    const from = this.weights('0000', today).at(-1) ?? this.weights()[0];
    return G.suggestTargets({ profile: this.profile(), goal: g, weightKg: from?.kg, today });
  }
  /** That plan, if a weigh-in just changed it and the calories are still the ones it gave. `was` is that plan before the change. */
  movedPlan(was) {
    const g = this.goal();
    const plan = this.lastPlan();
    return plan?.ok && this.weights().length && TARGETS.some((k) => plan[k] !== was[k]) && (g.own_targets || g.kcal === was.kcal) ? plan : null;
  }
  /** After a weigh-in changed: worked-out calories follow the one they came from. */
  followWeight(change, was) {
    const g = this.goal();
    const plan = this.movedPlan(was);
    if (plan) {
      this.keepTargets(change);
      if (!g.own_targets) this.setTargets(g.id, plan);
    }
    this.fillTargets();
  }
  /** A goal set before the first weigh-in has no calories until there is one. */
  fillTargets() {
    const g = this.goal();
    if (g && (g.kcal == null || (g.start_kg == null && !this.weights().length))) this.refreshTargets();
  }
  status() {
    const goal = this.shownGoal();
    if (!goal) return null;
    const lift = goal.kind === 'strength'
      ? this.lifts(goal.start_date).find((l) => l.name.toLowerCase() === goal.lift_name.toLowerCase())?.best.est ?? goal.lift_start_kg : null;
    let weeksHit = [];
    let weekOpen = false;
    if (goal.kind === 'maintain') {
      const { today } = this;
      const hit = (w) => w.trained >= goal.workouts_per_week;
      // The week you started in only counts if you started on its first day, or hit it anyway.
      const weeks = this.weeks(10).filter((w) => w.end >= goal.start_date && (w.start >= goal.start_date || w.end >= today || hit(w)));
      weeksHit = weeks.map(hit);
      const daysLeft = G.daysBetween(today, weeks.at(-1).end) + (this.workouts(today, today).length ? 0 : 1);
      weekOpen = weeks.at(-1).start < goal.start_date || weeks.at(-1).trained + daysLeft >= goal.workouts_per_week;
    }
    const weights = this.weights();
    const s = G.goalStatus({ goal, weights, today: this.today, lift, weeksHit, weekOpen });
    if (s.state === 'reached' && !goal.own_targets && goal.kcal != null) {
      // Up to 50 kcal is what a kilo or two of ordinary ups and downs does to maintenance.
      const { maintenance } = G.suggestTargets({ profile: this.profile(), goal, weightKg: weights.at(-1)?.kg, today: this.today });
      s.oldCalories = goal.kind === 'lose' ? maintenance - goal.kcal > 50 : goal.kind === 'gain' && goal.kcal - maintenance > 50;
    }
    return s;
  }

  /* ---- body ---- */
  weights(from = '0000', to = '9999') { return this.all('SELECT * FROM weights WHERE date BETWEEN ? AND ? ORDER BY date', from, to); }
  logWeight({ date, kg, note }) {
    const d = day(date, this.today);
    const v = G.round(this.amount(kg, 'Weight', 25, 400, 'kg'), 2);
    return this.tx(() => {
      const before = this.get('SELECT * FROM weights WHERE date = ?', d);
      const was = this.lastPlan();
      const row = { date: d, kg: v, note: note === undefined ? before?.note ?? null : str(note, 'Note', { optional: true }) };
      let id = before?.id;
      if (before) this.put('weights', { id, ...row }); else id = this.insert('weights', row);
      const c = this.log('weights', id, before, `Weight, ${G.weightText(v)}${this.onDay(d)}`);
      if (before?.kg === v) this.fillTargets(); else this.followWeight(c.change, was);
      return { id, ...c };
    });
  }
  removeWeight(id) {
    return this.tx(() => {
      const was = this.lastPlan();
      const c = this.remove('weights', id, (w) => `Deleted weight, ${G.weightText(w.kg)} on ${this.dayText(w.date)}`);
      this.followWeight(c.change, was);
      return c;
    });
  }
  measurements() { return this.all('SELECT * FROM measurements ORDER BY date'); }
  logMeasurements({ date, ...input }) {
    const d = day(date, this.today);
    const v = {};
    const gone = [];
    for (const k of MEASURES) {
      // Blank means "not measured" on a new entry and "take it away" on one that has it.
      if (input[k] == null || input[k] === '') { if (k in input) gone.push(k); continue; }
      v[k] = G.round(k === 'body_fat' ? num(input[k], 'Body fat', { min: 2, max: 70 }) : this.amount(input[k], k[0].toUpperCase() + k.slice(1), 10, 250, 'cm'), 1);
    }
    return this.tx(() => {
      const before = this.get('SELECT * FROM measurements WHERE date = ?', d);
      const cleared = gone.filter((k) => before?.[k] != null);
      if (!MEASURES.some((k) => v[k] != null || (before?.[k] != null && !cleared.includes(k))) || !(Object.keys(v).length + cleared.length)) bad('Add at least one measurement.');
      let id = before?.id;
      if (before) this.put('measurements', { ...before, ...Object.fromEntries(cleared.map((k) => [k, null])), ...v }); else id = this.insert('measurements', { date: d, ...v });
      const inches = this.profile().units === 'imperial';
      const text = Object.entries(v).map(([k, n]) => (k === 'body_fat' ? `body fat ${n}%` : `${k} ${inches ? `${G.round(n / 2.54)} in` : `${n} cm`}`)).join(', ');
      return { id, ...this.log('measurements', id, before, text ? `Measured ${text}${this.onDay(d)}` : `Changed measurements${this.onDay(d)}`) };
    });
  }
  removeMeasurements(id) { return this.remove('measurements', id, (m) => `Deleted measurements from ${this.dayText(m.date)}`); }

  /* ---- food ---- */
  onDay(d) { return d === this.today ? '' : ` on ${this.dayText(d)}`; }
  /** "28 December", with the year when it isn't this one. */
  dayText(d) { return new Date(`${d}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', ...(d.slice(0, 4) === this.today.slice(0, 4) ? {} : { year: 'numeric' }) }); }
  mealRow(input, base = {}) {
    const m = { ...base, ...input };
    return {
      date: day(input.date || base.date, this.today), slot: oneOf(m.slot, 'Meal', SLOTS), name: str(m.name, 'Food', { max: 200 }),
      kcal: G.round(num(m.kcal, 'Calories', { min: 0, max: 10000 }), 0), protein: G.round(num(orZero(m.protein), 'Protein', { min: 0, max: 1000 }), 1),
      carbs: G.round(num(orZero(m.carbs), 'Carbs', { min: 0, max: 2000 }), 1), fat: G.round(num(orZero(m.fat), 'Fat', { min: 0, max: 1000 }), 1),
      estimated: m.estimated ? 1 : 0,
    };
  }
  meals(from, to = from) { return this.all('SELECT * FROM meals WHERE date BETWEEN ? AND ? ORDER BY date, id', from, to); }
  logMeal(input) {
    const row = this.mealRow(input);
    return this.tx(() => {
      const id = this.insert('meals', row);
      return { id, ...this.log('meals', id, null, `${row.name}, ${row.kcal.toLocaleString('en-GB')} kcal, ${G.round(row.protein, 0)} g protein${this.onDay(row.date)}`), day_so_far: this.eatenSoFar(row.date) };
    });
  }
  editMeal(id, input) {
    return this.tx(() => {
      const before = this.row('meals', id) ?? bad('That food entry is already gone.');
      const row = this.mealRow(input, before);
      this.put('meals', { id: before.id, ...row });
      return { id: before.id, ...this.log('meals', before.id, before, `Changed ${row.name}, ${row.kcal.toLocaleString('en-GB')} kcal, ${G.round(row.protein, 0)} g protein`), day_so_far: this.eatenSoFar(row.date) };
    });
  }
  removeMeal(id) { return this.remove('meals', id, (m) => `Deleted ${m.name}`); }
  /** Protein and calories eaten on a day against what the goal asks for. A need of null means there is no target yet. */
  eatenSoFar(date) {
    const { totals, targets } = this.day(date);
    const need = (k) => targets?.[k] ?? null;
    const left = (k) => (need(k) == null ? null : Math.max(0, G.round(need(k), 0) - G.round(totals[k], 0)));
    return { date, protein_eaten_g: G.round(totals.protein, 0), protein_needed_g: need('protein'), protein_left_g: left('protein'), kcal_eaten: G.round(totals.kcal, 0), kcal_needed: need('kcal'), kcal_left: left('kcal') };
  }
  recentFoods(limit = 12) {
    return this.all(`SELECT name, slot, kcal, protein, carbs, fat, MAX(estimated) AS estimated, COUNT(*) AS times, MAX(date) AS last FROM meals
      WHERE date >= ? GROUP BY lower(name), kcal ORDER BY times DESC, last DESC LIMIT ?`, G.addDays(this.today, -60), limit);
  }
  water(date) { return this.get('SELECT ml FROM water WHERE date = ?', date)?.ml ?? 0; }
  addWater({ date, ml }) {
    const d = day(date, this.today);
    const delta = num(ml, 'Water in ml', { min: -5000, max: 5000, int: true });
    return this.tx(() => {
      const before = this.get('SELECT * FROM water WHERE date = ?', d);
      const total = G.clamp((before?.ml ?? 0) + delta, 0, 20000);
      let id = before?.id;
      if (before) this.put('water', { ...before, ml: total }); else id = this.insert('water', { date: d, ml: total });
      return { ml: total, ...this.log('water', id, before, `Water, ${G.round(total / 1000, 2)} L${d === this.today ? ' today' : this.onDay(d)}`) };
    });
  }

  /* ---- training ---- */
  exercisesFrom(list) {
    if (list == null) return [];
    if (!Array.isArray(list)) bad('Exercises need to be a list.');
    if (list.length > 40) bad('That’s more than 40 exercises. Split it into two workouts.');
    return list.map((e) => {
      const sets = isObject(e) ? e.sets ?? [] : bad('Each exercise needs a name and its sets.');
      if (!Array.isArray(sets) || !sets.every(isObject)) bad('Sets need to be a list, with reps, weight, minutes or distance in each.');
      if (sets.length > 60) bad('That’s more than 60 sets for one exercise.');
      return {
        name: str(e.name, 'Exercise', { max: 60 }),
        sets: sets.map((s) => {
          const out = {};
          const put = (k, n, d) => { if (n != null) out[k] = G.round(n, d); };
          put('reps', num(s.reps, 'Reps', { min: 0, max: 1000, optional: true }), 0); put('kg', this.amount(s.kg, 'Weight', 0, 1000, 'kg', true), 2);
          put('minutes', num(s.minutes, 'Minutes', { min: 0, max: 1440, optional: true }), 1); put('km', this.amount(s.km, 'Distance', 0, 1000, 'km', true), 2);
          return out;
        }).filter((s) => Object.keys(s).length),
      };
    });
  }
  workoutRow(input, base = {}) {
    const w = { ...base, ...input };
    return {
      date: day(input.date || base.date, this.today), name: str(w.name, 'Workout name', { max: 80 }),
      minutes: num(w.minutes, 'Minutes', { min: 1, max: 1440, optional: true, int: true }), effort: num(w.effort, 'Effort', { min: 1, max: 10, optional: true, int: true }),
      note: str(w.note, 'Note', { max: 500, optional: true }), exercises: JSON.stringify(this.exercisesFrom(input.exercises ?? base.exercises)),
    };
  }
  unpack(w) { return w && { ...w, exercises: JSON.parse(w.exercises) }; }
  workouts(from = '0000', to = '9999') { return this.all('SELECT * FROM workouts WHERE date BETWEEN ? AND ? ORDER BY date, id', from, to).map((w) => this.unpack(w)); }
  logWorkout(input) {
    const row = this.workoutRow(input);
    return this.tx(() => {
      const id = this.insert('workouts', row);
      const n = JSON.parse(row.exercises).length;
      const extra = [row.minutes && `${row.minutes} min`, n && `${n} ${n === 1 ? 'exercise' : 'exercises'}`].filter(Boolean).join(', ');
      return { id, ...this.log('workouts', id, null, `${row.name}${extra ? `, ${extra}` : ''}${this.onDay(row.date)}`) };
    });
  }
  editWorkout(id, input) {
    return this.tx(() => {
      const before = this.row('workouts', id) ?? bad('That workout is already gone.');
      const row = this.workoutRow(input, this.unpack(before));
      this.put('workouts', { id: before.id, ...row });
      return { id: before.id, ...this.log('workouts', before.id, before, `Changed ${row.name}`) };
    });
  }
  removeWorkout(id) { return this.remove('workouts', id, (w) => `Deleted ${w.name} on ${this.dayText(w.date)}`); }
  lifts(from) { return G.liftHistory(this.workouts(from)); }
  /** Names you have used, most recent first, each with what you did last time. */
  exerciseNames() {
    const seen = new Map();
    for (const w of this.workouts().reverse()) for (const e of w.exercises) {
      const k = e.name.toLowerCase();
      if (!seen.has(k) || (e.sets.length && !seen.get(k).sets.length)) seen.set(k, { name: e.name, date: w.date, sets: e.sets });
    }
    return [...seen.values()];
  }

  /* ---- photos ---- */
  photos(kind = 'progress') { return this.all('SELECT * FROM photos WHERE kind = ? ORDER BY date, added', kind).map((p) => { const w = this.weightNear(p.date); return { ...p, kg: w?.kg ?? null, kg_date: w?.date ?? null }; }); }
  photo(id) { return this.row('photos', id); }
  weightNear(date) {
    return this.get('SELECT kg, date FROM weights WHERE date BETWEEN ? AND ? ORDER BY abs(julianday(date) - julianday(?)), date DESC LIMIT 1', G.addDays(date, -4), G.addDays(date, 4), date);
  }
  photoPath(id, thumb = false) { return join(this.photoDir, `${id}${thumb ? '-small' : ''}.jpg`); }
  /** A photo's entry, checked but not saved. */
  photoRow({ kind = 'progress', date, pose, note, w, h }, id = randomUUID()) {
    return {
      id, kind: oneOf(kind, 'Kind', ['progress', 'chat']), date: day(date, this.today), pose: kind === 'progress' ? oneOf(pose || 'front', 'Pose', POSES) : null,
      note: str(note, 'Note', { max: 300, optional: true }), w: num(w, 'Width', { min: 1, max: 20000, optional: true, int: true }), h: num(h, 'Height', { min: 1, max: 20000, optional: true, int: true }),
      added: this.now().toISOString(),
    };
  }
  addPhoto(input, writeFiles, id = undefined) {
    const row = this.photoRow(input, id);
    try {
      writeFiles(this.photoPath(row.id), this.photoPath(row.id, true));
      this.insert('photos', row);
    } catch (e) { this.removeFiles(row.id); throw e; }
    return { ...row, kg: this.weightNear(row.date)?.kg ?? null };
  }
  editPhoto(id, input) {
    return this.tx(() => {
      const p = this.photo(id) ?? bad('That photo is already gone.');
      this.put('photos', {
        ...p, kind: input.kind ? oneOf(input.kind, 'Kind', ['progress', 'chat']) : p.kind, date: input.date ? day(input.date, this.today) : p.date,
        pose: input.pose ? oneOf(input.pose, 'Pose', POSES) : p.pose ?? 'front', note: 'note' in input ? str(input.note, 'Note', { max: 300, optional: true }) : p.note,
      });
      const now = this.photo(id);
      return { ...now, ...this.log('photos', id, p, `Progress photo, ${now.pose}${this.onDay(now.date)}`) };
    });
  }
  /** Permanent: the files go too, so there is no undo. */
  removePhoto(id) {
    return this.tx(() => {
      this.photo(id) ?? bad('That photo is already gone.');
      this.run('DELETE FROM photos WHERE id = ?', id);
      this.run('UPDATE messages SET photo_id = NULL WHERE photo_id = ?', id);
      this.run("DELETE FROM changes WHERE tbl = 'photos' AND row_id = ?", id);
      this.removeFiles(id);
      return { label: 'Photo deleted' };
    });
  }
  removeFiles(id) {
    if (this.gone) { this.gone(id); return; }
    for (const small of [false, true]) rmSync(this.photoPath(id, small), { force: true });
  }
  hasPhotoFile(id) { return existsSync(this.photoPath(id)); }

  /* ---- summaries ---- */
  totals(meals) {
    return Object.fromEntries(TARGETS.map((k) => [k, G.round(meals.reduce((sum, m) => sum + m[k], 0), 1)]));
  }
  /** On target means within 10% of the calorie goal. */
  ateOnTarget(kcal, target) { return Boolean(target && kcal && Math.abs(kcal - target) <= target * 0.1); }
  week(date) {
    const start = G.weekStart(date);
    const end = G.addDays(start, 6);
    const goal = this.goal();
    const weighed = new Set(this.weights(start, end).map((w) => w.date));
    const trained = new Set(this.workouts(start, end).map((w) => w.date));
    const meals = this.meals(start, end);
    return Array.from({ length: 7 }, (_, i) => {
      const d = G.addDays(start, i);
      const kcal = this.totals(meals.filter((m) => m.date === d)).kcal;
      return { date: d, weighed: weighed.has(d), trained: trained.has(d), kcal, onTarget: this.ateOnTarget(kcal, goal?.kcal) };
    });
  }
  weeks(n = 12) {
    const first = G.addDays(G.weekStart(this.today), -7 * (n - 1));
    const goal = this.goal();
    const workouts = this.workouts(first);
    const meals = this.meals(first, '9999');
    const weights = this.weights(first);
    const byDay = new Map();
    for (const m of meals) byDay.set(m.date, (byDay.get(m.date) ?? 0) + m.kcal);
    const protein = new Map();
    for (const m of meals) protein.set(m.date, (protein.get(m.date) ?? 0) + m.protein);
    return Array.from({ length: n }, (_, i) => {
      const start = G.addDays(first, i * 7);
      const end = G.addDays(start, 6);
      const inWeek = (d) => d >= start && d <= end;
      const days = [...byDay].filter(([d]) => inWeek(d));
      const ws = workouts.filter((w) => inWeek(w.date));
      const kgs = weights.filter((w) => inWeek(w.date)).map((w) => w.kg);
      const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
      return {
        start, end, trained: new Set(ws.map((w) => w.date)).size, volume: ws.reduce((s, w) => s + G.volume(w), 0), minutes: ws.reduce((s, w) => s + (w.minutes ?? 0), 0),
        daysLogged: days.length, daysOnTarget: days.filter(([, k]) => this.ateOnTarget(k, goal?.kcal)).length,
        kcal: G.round(avg(days.map(([, k]) => k)), 0), protein: G.round(avg([...protein].filter(([d]) => inWeek(d)).map(([, p]) => p)), 0), kg: G.round(avg(kgs), 1),
      };
    });
  }
  day(date) {
    const d = day(date, this.today);
    const meals = this.meals(d);
    const goal = this.goal();
    return {
      date: d, meals, totals: this.totals(meals), targets: goal && { kcal: goal.kcal, protein: goal.protein, carbs: goal.carbs, fat: goal.fat },
      water: this.water(d), weight: this.get('SELECT * FROM weights WHERE date = ?', d), workouts: this.workouts(d, d), week: this.week(d),
    };
  }
  state() {
    const profile = this.profile();
    const goal = this.shownGoal();
    return { today: this.today, profile, goal, status: this.status(), facts: this.get('SELECT COUNT(*) AS n FROM facts').n, ready: Boolean(goal) };
  }
  progress() {
    return {
      today: this.today, goal: this.shownGoal(), status: this.status(), weights: G.trend(this.weights()), measurements: this.measurements(), weeks: this.weeks(12),
      lifts: this.lifts().sort((a, b) => b.points.length - a.points.length), pastGoals: this.pastGoals().map((g) => this.shownGoal(g)), photos: this.photos(),
    };
  }

  /* ---- conversation ---- */
  messages(limit = 60) {
    const list = this.all('SELECT * FROM (SELECT * FROM messages ORDER BY id DESC LIMIT ?) ORDER BY id', limit);
    // What a turn saved goes with the answer. If the app was closed before there was one, it goes with the question.
    const answered = new Set(list.filter((m) => m.role === 'agent').map((m) => m.turn));
    return list.map((m) => ({ ...m, changes: m.turn && (m.role === 'agent' || !answered.has(m.turn)) ? this.changesFor(m.turn) : [] }));
  }
  addMessage({ role, text, turn = null, photo_id = null, failed = 0 }) {
    return this.insert('messages', { role, text, at: this.now().toISOString(), turn, photo_id, failed: failed ? 1 : 0 });
  }
  /** The answer to the message with this number, if there is one that came to something. */
  answerTo(turn) {
    const m = this.get("SELECT * FROM messages WHERE turn = ? AND role = 'agent' AND failed = 0 ORDER BY id DESC", turn);
    return m && { ...m, changes: this.changesFor(turn) };
  }
  /** The end of the answer with this number, also when it came to nothing. There is one for each message, whoever wrote it first. */
  endOf(turn) {
    const m = this.get('SELECT * FROM messages WHERE turn = ? ORDER BY id DESC', turn);
    return m?.role === 'agent' ? { ...m, changes: this.changesFor(turn) } : null;
  }
  clearMessages() {
    this.tx(() => {
      for (const p of this.all("SELECT id FROM photos WHERE kind = 'chat'")) this.removePhoto(p.id);
      this.run('DELETE FROM messages');
    });
  }

  /** Everything except the photo files, for a backup you can read. */
  exportAll() {
    const out = { exported: this.now().toISOString(), profile: this.profile() };
    for (const t of ['goals', 'weights', 'measurements', 'meals', 'water', 'photos', 'facts', 'messages']) out[t] = this.all(`SELECT * FROM ${t}`);
    out.workouts = this.workouts();
    return out;
  }
}
