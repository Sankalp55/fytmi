// Goal and me. Until there is a goal this is also the first screen: it asks what you want and works out your food for each day.
import { h, api, addDays, cardHead, choices, dateFull, dateShort, field, formDialog, labelled, logOut, number, readNumber as parse, roundButton, toast, weightNumber, wrong, online } from '../lib/ui.js';
import { barbell } from '../lib/charts.js';
import { weightDialog } from '../lib/forms.js';
import { goalEnds, goalTitle, goalWords } from '../lib/words.js';
import { EASE, after, chalk, hold, holdLeft, moment, play, roll, still, thud } from '../lib/motion.js';
import { pullUps } from '../lib/lifter.js';

const KINDS = [['lose', 'Lose weight', 'Get down to a target weight'], ['gain', 'Build muscle', 'Get up to a target weight'], ['strength', 'Get stronger', 'Lift more on one exercise'], ['maintain', 'Keep training', 'Train a set number of times a week']];
const SEXES = [['male', 'Male'], ['female', 'Female'], ['other', 'Prefer not to say']];
const ACTIVITY = [['low', 'Low', 'Sitting most of the day, little exercise'], ['light', 'Light', 'Some walking, or training 1 or 2 days a week'], ['moderate', 'Moderate', 'Training 3 to 5 days a week'], ['high', 'High', 'Hard training most days, or physical work']];
const UNITS = [['metric', 'kg and cm'], ['imperial', 'kg, ft and in']];
const TOPICS = [['health', 'Health'], ['food', 'Food'], ['training', 'Training'], ['life', 'Life']];
const MODELS = { opus: ['Opus', 'The most capable'], sonnet: ['Sonnet', 'Balanced'], haiku: ['Haiku', 'The fastest'] };
const LIFTS = ['Bench press', 'Back squat', 'Deadlift', 'Overhead press', 'Barbell row', 'Pull-up'];
const MACROS = [['protein', 'Protein'], ['carbs', 'Carbs'], ['fat', 'Fat']];

const tidy = (n, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
const listed = (a) => (a.length > 1 ? `${a.slice(0, -1).join(', ')} and ${a.at(-1)}` : a[0]);
const kgText = (kg) => `${tidy(kg)} kg`;
const feet = (cm) => { const t = Math.round(cm / 2.54); return [Math.floor(t / 12), t % 12]; };
const heightText = (cm, imperial) => (imperial ? `${feet(cm)[0]} ft ${feet(cm)[1]} in` : `${tidy(cm)} cm`);
/** A choice with a line under it that says what it means. */
const explained = ([v, name, text]) => [v, [h('b', {}, name), h('small', {}, text)]];

/* ---- what has been typed ---- */

/** A goal and a person, still being typed. A height keeps the units it was typed in, so switching units back and forth changes nothing. */
class Draft {
  constructor(known) { this.known = known; this.typed = {}; this.problems = {}; this.answer = null; this.failed = ''; }
  get imperial() { return this.text('units') === 'imperial'; }
  text(k) { return String(this.typed[k] ?? this.known[k] ?? ''); }
  kg(k) {
    const t = this.typed[k];
    if (t == null) return (k === 'lift_start_kg' ? this.known.lifts.find((l) => l.name.toLowerCase() === this.text('lift_name').trim().toLowerCase())?.best.est : this.known[k]) ?? null;
    return parse(t);
  }
  kgShown(k) {
    const v = this.kg(k);
    return this.typed[k] ?? (v == null ? '' : String(tidy(v)));
  }
  /** Height as the texts in its fields: [cm] or [ft, in]. */
  get heightShown() {
    const t = this.typed.height;
    const v = this.cm;
    if (t && (t.imperial === this.imperial || Number.isNaN(v))) return t.texts;
    return v == null ? ['', ''] : this.imperial ? feet(v).map(String) : [String(tidy(v))];
  }
  setHeight(i, text) { const texts = [...this.heightShown]; texts[i] = text; this.typed.height = { texts, imperial: this.imperial }; }
  get cm() {
    const t = this.typed.height;
    if (!t) return this.known.height_cm;
    const [a, b] = t.texts.map(parse);
    if (!t.imperial) return a;
    return a == null && b == null ? null : ((a ?? 0) * 12 + (b ?? 0)) * 2.54;
  }

  /** What is missing or wrong, by field, in the order of the form. */
  check() {
    const out = {};
    const kind = this.text('kind');
    const { today } = this.known;
    const amount = (k, name, lo, hi, needed = true) => {
      const v = this.kg(k);
      if (v == null) { if (needed) out[k] = { missing: name }; return null; }
      if (v >= lo && v <= hi) return v;
      out[k] = { wrong: `Your ${name} needs to be between ${lo} and ${hi} kg.` };
      return null;
    };
    if (kind === 'lose' || kind === 'gain') {
      const now = amount('current_kg', 'current weight', 25, 400);
      const target = amount('target_kg', 'target weight', 25, 400);
      if (now && target && (kind === 'lose' ? target >= now : target <= now)) out.target_kg = { wrong: kind === 'lose' ? 'To lose weight, the target needs to be lower than your current weight.' : 'To build muscle, the target needs to be higher than your current weight.' };
    }
    if (kind === 'strength') {
      if (!this.text('lift_name').trim()) out.lift_name = { missing: 'lift' };
      const now = amount('lift_start_kg', 'current best', 1, 600);
      const target = amount('lift_target_kg', 'target lift', 1, 600);
      if (now && target && target <= now) out.lift_target_kg = { wrong: 'The target needs to be higher than your current best.' };
    }
    const date = kind !== 'maintain' && this.text('target_date');
    if (date && date <= today) out.target_date = { wrong: 'Pick a target date after today.' };
    else if (date && date > addDays(today, 3650)) out.target_date = { wrong: 'Pick a target date within ten years.' };
    if (kind) {
      const n = parse(this.text('workouts_per_week'));
      if (n == null) out.workouts_per_week = { missing: 'workouts a week' };
      else if (!(Number.isInteger(n) && n >= 1 && n <= 7)) out.workouts_per_week = { wrong: 'Type a whole number from 1 to 7.' };
    }
    if (kind === 'strength' || kind === 'maintain') amount('current_kg', 'current weight', 25, 400, false);
    const born = parse(this.text('birth_year'));
    if (born != null && !(Number.isInteger(born) && born >= 1910 && born <= Number(today.slice(0, 4)) - 10)) out.birth_year = { wrong: 'Type your birth year in full, like 1998.' };
    if (this.cm != null && !(this.cm >= 100 && this.cm <= 250)) out.height = { wrong: `Your height needs to be between ${this.imperial ? '3 ft 4 in and 8 ft 2 in' : '100 and 250 cm'}.` };
    return out;
  }
  goal() {
    const kind = this.text('kind');
    const g = { kind, workouts_per_week: parse(this.text('workouts_per_week')), why: this.text('why') };
    if (kind !== 'maintain') g.target_date = this.text('target_date') || null;
    if (kind === 'lose' || kind === 'gain') g.target_kg = this.kg('target_kg');
    if (kind === 'strength') Object.assign(g, { lift_name: this.text('lift_name').trim(), lift_start_kg: this.kg('lift_start_kg'), lift_target_kg: this.kg('lift_target_kg') });
    // Only a weight typed here is logged for today. Otherwise the last weigh-in counts.
    if (this.typed.current_kg) g.current_kg = this.kg('current_kg');
    return g;
  }
  profile() { return { sex: this.text('sex') || null, birth_year: parse(this.text('birth_year')), height_cm: this.cm, activity: this.text('activity'), units: this.text('units') }; }
  async saveGoal() {
    const goal = this.goal();
    const w = goal.current_kg && this.known.weighedToday ? await api('POST', '/api/weights', { kg: goal.current_kg }) : null;
    const r = await api('POST', '/api/goal', goal).catch(async (e) => { if (w) await api('POST', `/api/undo/${w.change}`); throw e; });
    const weighIn = w?.change ?? r.weighIn;
    return weighIn ? { ...r, change: [weighIn, r.change] } : r; // undoing the goal also undoes the weigh-in saved with it
  }
}

const knownFrom = ({ profile, today }, { weights, lifts }) => ({ ...profile, today, lifts, workouts_per_week: 3, current_kg: weights.at(-1)?.kg ?? null, weighedToday: weights.at(-1)?.date === today });
const say = (p) => p.wrong ?? `Add your ${p.missing}.`;

/* ---- how things come in ---- */
const land = (el, delay = 0) => play(el, [{ transform: 'translateY(26px)', opacity: 0 }, { opacity: 1, offset: 0.4 }, { transform: 'none' }], { ms: 480, delay, ease: EASE.land });
/** Lets things land one after the other, in the order you read them. */
const landInSteps = (els) => els.map((el) => [el, el.getBoundingClientRect().top]).sort((a, b) => a[1] - b[1]).forEach(([el], i) => land(el, 90 + Math.min(i, 9) * 45));

/** Takes away the marker that slides from one choice to the next. */
function endSlide(box) {
  box.classList.remove('sliding', 'steady');
  box.querySelector('.choice-marker')?.remove();
}

/** Makes the blue of a card you choose spread from the place you pressed, or from its middle. */
function spread(card, press) {
  const face = card.querySelector('input + span');
  endSlide(card.parentElement); // this is the first choice, so there is none to slide from
  const r = card.getBoundingClientRect();
  const [x, y] = press ? [press[0] - r.x, press[1] - r.y] : [r.width / 2, r.height / 2];
  const far = Math.hypot(Math.max(x, r.width - x), Math.max(y, r.height - y)) + 8; // past the corners, and the focus ring too
  const a = play(face, [{ clipPath: `circle(0px at ${x}px ${y}px)` }, { clipPath: `circle(${far}px at ${x}px ${y}px)` }], { ms: 480, ease: 'cubic-bezier(.35, .1, .25, 1)' });
  if (!a) return;
  const before = h('span', { class: 'goal-before', 'aria-hidden': 'true' }, ...face.cloneNode(true).childNodes);
  card.prepend(before);
  after(a, () => before.remove());
}

/** A goal is worth a moment: chalk flies off the button and the person in the logo does pull-ups. */
function celebrate(button) {
  const r = button.getBoundingClientRect();
  thud(button, 5);
  for (const [x, count, reach] of [[0.08, 16, 80], [0.5, 26, 130], [0.92, 16, 80]]) chalk(r.x + r.width * x, r.y + 6, { count, reach, color: '#F5317F' });
  pullUps(document.querySelector('.brand .logo'), 3);
}

/* ---- fields ---- */

/** Remembers which field you were in and where the cursor was. Call the result with the new fields. */
function holdPlace(root) {
  const el = document.activeElement;
  if (!el?.name || !root?.contains(el)) return () => {};
  const { name, value, type, selectionStart: from, selectionEnd: to } = el;
  return (next) => {
    const same = [...next.querySelectorAll('input, textarea')].find((x) => x.name === name && (type !== 'radio' || x.value === value));
    same?.focus({ preventScroll: true });
    if (same && from != null) same.setSelectionRange(from, to);
  };
}

/** The form's fields, drawn from the draft. They redraw themselves when the goal or the units change. */
function draftFields(draft, { goal, about, name, changed = () => {} }) {
  const box = h('div', { class: 'goal-fields' });
  /** Takes the mark off a field once it is being fixed. */
  const unmark = (k) => {
    delete draft.problems[k];
    const f = box.querySelector(`[name=${k}]`).closest('.field');
    f.querySelector('.error')?.remove();
    f.querySelectorAll('[aria-invalid]').forEach((x) => x.removeAttribute('aria-invalid'));
  };
  const input = (k, label, { value, set, ...props } = {}) => {
    const f = field(label, { name: k, value: value ?? draft.text(k), oninput: (e) => { if (set) set(e.target.value); else draft.typed[k] = e.target.value; unmark(k); changed(); }, ...props });
    return problem(f, k);
  };
  const problem = (f, k) => {
    if (!draft.problems[k]) return f;
    const id = `goal-${k}-problem`;
    f.querySelectorAll('input').forEach((x) => { x.setAttribute('aria-invalid', 'true'); x.setAttribute('aria-describedby', `${(x.getAttribute('aria-describedby') ?? '').replace(id, '')} ${id}`.trim()); });
    f.append(h('p', { class: 'error small', id }, say(draft.problems[k])));
    return f;
  };
  const amount = (k, label, props) => input(k, label, { value: draft.kgShown(k), unit: 'kg', inputmode: 'decimal', ...props });
  const pick = (k, legend, options, then = changed) => choices(legend, k, options, draft.text(k), (v) => { draft.typed[k] = v; then(); });
  const units = (legend) => pick('units', legend, UNITS, () => { paint(); changed(); });

  /** Fills in your best from the log when you name a lift you have trained. */
  const fillBest = () => {
    if (draft.typed.lift_start_kg != null) return;
    const best = draft.kgShown('lift_start_kg');
    box.querySelector('[name=lift_start_kg]').value = best;
    if (best) unmark('lift_start_kg');
  };

  const goalPart = () => {
    const kind = draft.text('kind');
    const byWeight = kind === 'lose' || kind === 'gain';
    return h('section', { class: 'stack', 'aria-labelledby': 'goal-part' },
      h('div', { class: 'row between' }, h('h2', { id: 'goal-part' }, 'Your goal'), about && units(h('span', { class: 'sr' }, 'Units'))),
      kind === 'strength' && [
        input('lift_name', 'Lift', { list: 'goal-lifts', maxlength: 60, set: (v) => { draft.typed.lift_name = v; fillBest(); } }),
        h('datalist', { id: 'goal-lifts' }, [...new Set([...draft.known.lifts.map((l) => l.name), ...LIFTS])].map((n) => h('option', { value: n })))],
      h('div', { class: 'fields rows' },
        byWeight && [amount('current_kg', 'Current weight'), amount('target_kg', 'Target weight')],
        kind === 'strength' && [amount('lift_start_kg', 'Current best', { hint: 'The most you could lift once. A guess is fine.' }), amount('lift_target_kg', 'Target')],
        kind !== 'maintain' && input('target_date', 'Target date (optional)', { type: 'date', min: addDays(draft.known.today, 1) }),
        input('workouts_per_week', 'Workouts a week', { inputmode: 'numeric' })),
      input('why', 'Why does this matter to you? (optional)', { maxlength: 300, hint: 'The agent reads this too.' }));
  };
  const heightPart = () => {
    const shown = draft.heightShown;
    if (!draft.imperial) return input('height', 'Height', { value: shown[0], set: (v) => draft.setHeight(0, v), unit: 'cm', inputmode: 'decimal' });
    const part = (i, label, u) => h('div', { class: 'with-unit' }, h('input', { name: i ? 'height_in' : 'height', value: shown[i] ?? '', inputmode: 'numeric', autocomplete: 'off', 'aria-label': label, oninput: (e) => { draft.setHeight(i, e.target.value); unmark('height'); changed(); } }), h('span', { 'aria-hidden': 'true' }, u));
    return problem(h('div', { class: 'field', role: 'group', 'aria-label': 'Height' }, h('span', {}, 'Height'), h('div', { class: 'goal-feet' }, part(0, 'Height, feet', 'ft'), part(1, 'Height, inches', 'in'))), 'height');
  };
  const aboutPart = () => {
    const kind = draft.text('kind');
    return h('section', { class: 'stack', 'aria-labelledby': goal && 'about-part', 'aria-label': goal ? null : 'About you' },
      goal && h('div', {}, h('h2', { id: 'about-part' }, 'About you'), h('p', { class: 'muted' }, 'Used to work out your calories. You can also add this later.')),
      h('div', { class: 'fields rows' }, name && input('name', 'Name (optional)', { maxlength: 60 }), (kind === 'strength' || kind === 'maintain') && amount('current_kg', 'Current weight'), heightPart(), input('birth_year', 'Birth year', { inputmode: 'numeric', maxlength: 4, placeholder: 'Year' })),
      name && units('Units'),
      h('div', { class: 'stack-s' }, pick('sex', 'Sex', SEXES), h('p', { class: 'muted small under' }, 'Used only for calories.')),
      h('div', { class: 'goal-options' }, pick('activity', 'Daily activity, training included', ACTIVITY.map(explained))));
  };
  /** The fields and headings on the screen, by their part of the form and what they hold. */
  const pieces = () => new Map([...box.querySelectorAll('.goal-fields > .stack > :not(.fields, datalist), .fields > *')].map((el) => [`${el.closest('section').getAttribute('aria-labelledby')} ${el.querySelector('[name]')?.name ?? el.textContent}`, el]));
  /** What stays slides up or down to its new place. What is new lands, and so does what went to another column: it would cross the rest. */
  function paint() {
    const back = holdPlace(box);
    // Measured from the top of the form, because a dialog moves as a whole when it gets another height.
    const places = () => { const top = box.getBoundingClientRect(); return new Map([...pieces()].map(([k, el]) => { const r = el.getBoundingClientRect(); return [k, { el, x: r.x - top.x, y: r.y - top.y }]; })); };
    const was = box.offsetParent && !still() ? places() : null;
    box.replaceChildren(...[goal && goalPart(), about && aboutPart()].filter(Boolean));
    back(box);
    if (!was) return;
    for (const [k, { el, ...is }] of places()) {
      const old = was.get(k);
      if (!old || Math.abs(old.x - is.x) > 1) land(el, 60);
      else if (Math.abs(old.y - is.y) > 1) play(el, [{ transform: `translateY(${old.y - is.y}px)` }, { transform: 'none' }], { ms: 440, ease: EASE.land });
    }
  }
  paint();
  return {
    box, paint, pieces,
    /** Marks every problem and goes to the first one. True when there are none. */
    ok() {
      draft.problems = draft.check();
      const half = [...box.querySelectorAll('input[type=date]')].find((d) => d.validity.badInput);
      if (half) draft.problems.target_date = { wrong: 'Finish the date, or clear it.' };
      const good = !Object.keys(draft.problems).length;
      paint();
      if (half) {
        // A new date box would be empty, so the one with the half-typed date goes back in its place.
        const next = box.querySelector('[name=target_date]');
        for (const a of ['id', 'aria-invalid', 'aria-describedby']) half.setAttribute(a, next.getAttribute(a));
        next.replaceWith(half);
      }
      if (!good) box.querySelector('[aria-invalid]').focus();
      return good;
    },
  };
}

function kindChoices(draft, legend, picked) {
  let press = null; // where you pressed. With the keyboard there is no such place.
  const el = h('div', { class: 'goal-kinds' }, choices(legend, 'kind', KINDS.map(explained), draft.text('kind'), (v) => {
    const first = !draft.text('kind');
    draft.typed.kind = v;
    draft.problems = {};
    if (first) spread(el.querySelector(`[value=${v}]`).parentElement, press);
    picked();
  }));
  el.addEventListener('click', (e) => { press = e.detail ? [e.clientX, e.clientY] : null; }, true);
  return el;
}

/* ---- the daily food worked out while you type ---- */

function previewBox(draft, useDate) {
  const { today } = draft.known;
  const box = h('div', { class: 'stack', role: 'status' });
  const el = h('section', { class: 'goal-preview is-food', 'aria-labelledby': 'goal-preview' }, h('h2', { class: 'tag', id: 'goal-preview' }, 'Your food each day'), box);
  const missing = (names) => [h('p', { class: 'muted' }, `Add your ${listed(names)} and the numbers show up here.`)];

  function answer({ error, goal, suggested: s }) {
    if (error) return [h('p', { class: 'muted' }, error)];
    if (!s.ok) return missing(s.missing.map((m) => (m === 'weight' ? 'current weight' : m)));
    const less = s.maintenance - s.kcal;
    const moving = Boolean(s.rate && goal.target_kg);
    const pace = kgText(Math.abs(s.rate));
    const there = moving && kgText(goal.target_kg);
    const day = moving && !s.notes.length && dateShort(goal.target_date ?? addDays(today, Math.ceil(((goal.target_kg - goal.start_kg) / s.rate) * 7)), today);
    return [
      h('div', {}, h('span', { class: 'huge' }, number(s.kcal)), ' ', h('span', { class: 'unit' }, 'kcal')),
      h('dl', { class: 'goal-macros' }, MACROS.map(([k, name]) => h('div', {}, h('dt', {}, name), h('dd', {}, `${s[k]} g`)))),
      h('p', { class: 'muted' }, Math.abs(less) < 25 ? 'That’s about what you use in a day.' : `You use about ${number(s.maintenance)} kcal a day, so this is ${number(Math.abs(less))} ${less > 0 ? 'less' : 'more'}.`),
      day && h('p', {}, goal.target_date ? `About ${pace} a week gets you to ${there} by ${day}.` : `At about ${pace} a week you reach ${there} around ${day}.`),
      s.notes.map((n) => h('p', {}, n)),
      s.realisticDate && [h('p', {}, `At that pace you reach ${there} around ${dateShort(s.realisticDate, today)}.`), h('button', { type: 'button', class: 'btn', onclick: () => useDate(s.realisticDate) }, `Use ${dateShort(s.realisticDate, today)}`)],
    ];
  }
  /** The numbers roll from what they were to what they are, and the card goes along with its height. */
  const show = (content) => {
    const was = { tall: el.offsetHeight, kcal: box.querySelector('.huge')?.textContent, grams: [...box.querySelectorAll('dd')].map((d) => d.textContent) };
    box.replaceChildren(h('div', { class: 'stack' }, content));
    if (!was.tall || still()) return;
    if (was.kcal == null) box.querySelectorAll('.goal-macros > div, .goal-macros ~ *').forEach((x, i) => land(x, 60 + i * 50));
    roll(box.querySelector('.huge'), was.kcal);
    box.querySelectorAll('dd').forEach((d, i) => roll(d, was.grams[i], { delay: i * 60 }));
    el.getAnimations().forEach((a) => { if (a.id === 'tall') a.cancel(); });
    if (el.offsetHeight !== was.tall) play(el, [{ height: `${was.tall}px`, overflow: 'clip' }, { height: `${el.offsetHeight}px`, overflow: 'clip' }], { ms: 420, ease: EASE.land, id: 'tall' });
  };

  async function ask() {
    // Asking makes the app redraw, which would move someone typing a date back to its first part.
    if (document.activeElement.type === 'date' && document.activeElement.validity.badInput) { update(); return; }
    draft.asking = null;
    if (!draft.text('kind')) return;
    const problems = draft.check();
    delete problems.workouts_per_week; // changes nothing here
    const wrong = Object.values(problems).find((p) => p.wrong);
    if (wrong) { show([h('p', { class: 'muted' }, wrong.wrong)]); return; }
    if (Object.keys(problems).length) {
      const rest = [draft.text('kind') === 'strength' && draft.kg('current_kg') == null && 'current weight', draft.cm == null && 'height', !draft.text('birth_year') && 'birth year'];
      show(missing([...Object.values(problems).map((p) => p.missing), ...rest.filter(Boolean)]));
      return;
    }
    // Only what the calories depend on, so typing the rest asks nothing.
    const body = { goal: { ...draft.goal(), workouts_per_week: undefined, why: undefined }, profile: draft.profile() };
    const key = JSON.stringify([body, draft.known.current_kg]);
    if (draft.answer?.key !== key) {
      draft.asking = key;
      const r = await api('POST', '/api/goal/preview', body).catch((e) => ({ error: e.message }));
      if (draft.asking !== key) return; // something was typed since
      draft.answer = { key, ...r };
    }
    show(answer(draft.answer));
  }
  let timer = null;
  function update(wait = 350) { clearTimeout(timer); timer = setTimeout(ask, wait); }
  ask();
  return { el, update };
}

/** Goal choice, fields and preview together. `extra` goes under the fields. */
function goalForm(draft, { about, legend, extra }) {
  const preview = previewBox(draft, (date) => { draft.typed.target_date = date; delete draft.problems.target_date; fields.paint(); fields.box.querySelector('[name=target_date]').focus(); preview.update(0); });
  const fields = draftFields(draft, { goal: true, about, changed: () => preview.update() });
  const grid = h('div', { class: 'goal-grid', hidden: !draft.text('kind') }, fields.box, preview.el, extra);
  const el = h('div', { class: 'goal-form' }, kindChoices(draft, legend, () => {
    const dialog = el.closest('dialog');
    const tall = dialog?.offsetHeight;
    fields.paint();
    if (grid.hidden) {
      grid.hidden = false;
      landInSteps([...fields.pieces().values(), preview.el, ...(extra ? [extra] : [])]);
    }
    if (dialog && dialog.offsetHeight !== tall) play(dialog, [{ height: `${tall}px`, overflowY: 'hidden' }, { height: `${dialog.offsetHeight}px`, overflowY: 'hidden' }], { ms: 440, ease: EASE.land });
    preview.update(0);
  }), grid);
  return { el, ok: fields.ok };
}

/* ---- first run ---- */

const CHEER = 550; // how long a saved goal is celebrated before Today opens
// Kept here, not on the page, because the page redraws while you type.
let setup = null;

function setupPage(data, ctx) {
  const known = knownFrom(ctx.state, data);
  const key = JSON.stringify(known);
  setup ??= { draft: new Draft(known) };
  // Every preview makes the app redraw. When nothing new was saved the same fields go back, so a half-typed date survives.
  if (setup.key === key) {
    if (!setup.el.isConnected) setup.el.querySelectorAll('.choices').forEach(endSlide); // you left while it was sliding, and now you're back
    return setup.el;
  }

  const { draft } = setup;
  const back = holdPlace(setup.el);
  draft.known = known;
  const problem = h('p', { class: 'error', role: 'alert', hidden: !draft.failed }, draft.failed);
  const save = h('button', { class: 'btn main-action' }, 'Save goal');
  const form = goalForm(draft, { about: true, legend: h('span', { class: 'sr' }, 'Your goal'), extra: h('div', { class: 'goal-save' }, problem, save) });
  const el = h('form', { novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    draft.failed = '';
    problem.hidden = true;
    if (!form.ok()) return;
    save.disabled = true;
    hold(CHEER); // the screen stays until the pull-ups are under way
    try {
      await api('PUT', '/api/profile', draft.profile());
      const r = await draft.saveGoal();
      setup = null;
      toast('Goal saved', { change: r.change });
      save.classList.add('goal-saved');
      celebrate(save);
      await new Promise((done) => { setTimeout(done, holdLeft()); });
      if (!el.isConnected) return; // you went somewhere else meanwhile
      await ctx.go('/');
    } catch (err) {
      draft.failed = err.message;
      problem.textContent = err.message;
      problem.hidden = false;
      save.disabled = false;
    }
  } }, form.el);
  Object.assign(setup, { key, el });
  queueMicrotask(() => back(el));
  return el;
}

const lookAround = async (ctx, mode) => { await api('POST', '/api/mode', { mode }); ctx.go('/'); };

/* ---- dialogs ---- */

function newGoalDialog(data, ctx) {
  const draft = new Draft(knownFrom(ctx.state, data));
  const form = goalForm(draft, { legend: 'What do you want to change?' });
  formDialog('New goal', [h('p', { class: 'muted form-note' }, `Your goal now, “${goalTitle(ctx.state.goal).toLowerCase()}”, is kept in your past goals.`), form.el], {
    action: 'Start', wide: true,
    submit: async (v, all) => {
      if (!draft.text('kind')) throw new Error('Choose what you want to change.');
      if (!form.ok()) throw new Error('Something needs fixing. Look at the marked fields.');
      const r = await draft.saveGoal();
      celebrate(all.closest('dialog').querySelector('.dialog-head .main-action'));
      advice = null;
      toast('New goal started', { change: r.change });
    },
  });
}

// What the server said about the last change to the goal, shown until the goal or your weight changes again.
let advice = null;
const goalKey = (g, weights) => [g.id, g.target_kg, g.target_date, g.kcal, weights.at(-1)?.kg].join();

function changeGoalDialog(data, ctx) {
  const { goal: g, today } = ctx.state;
  const lift = g.kind === 'strength';
  const shown = g.kind === 'maintain' ? null : Number(weightNumber(lift ? g.lift_target_kg : g.target_kg));
  const [lo, hi] = lift ? [1, 600] : [25, 400];
  const own = h('div', { class: 'fields rows', hidden: !g.own_targets }, field('Calories', { name: 'kcal', type: 'number', unit: 'kcal', value: g.kcal }), MACROS.map(([k, name]) => field(name, { name: k, type: 'number', unit: 'g', value: g[k] })));
  formDialog('Edit goal', [
    h('div', { class: 'fields rows' },
      shown != null && [field(lift ? `Target for ${g.lift_name}` : 'Target weight', { name: 'target', type: 'number', unit: 'kg', value: shown }), field('Target date (optional)', { name: 'date', type: 'date', min: addDays(today, 1), value: g.target_date })],
      field('Workouts a week', { name: 'workouts', type: 'number', min: 1, max: 7, value: g.workouts_per_week })),
    field('Why does this matter to you? (optional)', { name: 'why', value: g.why, maxlength: 300 }),
    choices('Food targets for each day', 'targets', [['auto', 'Work them out for me'], ['own', 'I’ll set them']], g.own_targets ? 'own' : 'auto', (v) => { own.hidden = v !== 'own'; }), own], {
    submit: async (v, form) => {
      const body = { workouts_per_week: v.workouts, why: v.why };
      if (v.workouts == null) throw wrong('workouts', 'Add your workouts a week.');
      if (!Number.isInteger(v.workouts) || v.workouts < 1 || v.workouts > 7) throw wrong('workouts', 'Type a whole number from 1 to 7 for workouts a week.');
      if (shown != null) {
        if (v.target == null) throw wrong('target', lift ? 'Add your target lift.' : 'Add your target weight.');
        if (v.target < lo || v.target > hi) throw wrong('target', `The target needs to be between ${lo} and ${hi} kg.`);
        if (v.target !== shown) body[lift ? 'lift_target_kg' : 'target_kg'] = v.target;
        if (form.elements.date.validity.badInput) throw wrong('date', 'Finish the date, or clear it.');
        body.target_date = v.date || null;
      }
      if (v.targets === 'own') {
        if (v.kcal == null) throw wrong('kcal', 'Add the calories, or choose “Work them out for me”.');
        body.kcal = v.kcal;
        // With only new calories, the grams are worked out to fit them. Otherwise they are what was typed.
        if (v.kcal === g.kcal || MACROS.some(([k]) => v[k] !== g[k])) for (const [k] of MACROS) body[k] = v[k];
      } else if (g.own_targets) body.recalculate = true;
      toast('Goal saved', { change: await patchGoal(body, data.weights) });
    },
  });
}

/** Saves a change to the goal, keeps the notes that come back, and gives the change to undo. */
async function patchGoal(body, weights) {
  const { goal, notes, realisticDate, change } = await api('PATCH', '/api/goal', body);
  advice = { key: goalKey(goal, weights), notes, realisticDate };
  return change;
}

function detailsDialog(ctx) {
  const draft = new Draft({ ...ctx.state.profile, today: ctx.state.today, lifts: [] });
  const fields = draftFields(draft, { about: true, name: true });
  formDialog('Your details', h('div', { class: 'goal-form' }, fields.box), {
    submit: async () => {
      if (!fields.ok()) throw new Error('Something needs fixing. Look at the marked fields.');
      const r = await api('PUT', '/api/profile', { ...draft.profile(), name: draft.text('name') });
      toast('Details saved', { change: r.change });
    },
  });
}

function factDialog(fact) {
  formDialog(fact ? 'Edit what it knows' : 'Something about you', [
    field(fact ? 'About you' : 'What should the agent know?', { name: 'text', multiline: true, rows: 3, maxlength: 300, value: fact?.text, placeholder: 'My left knee hurts on stairs' }),
    choices('What is it about?', 'topic', TOPICS, fact?.topic ?? 'health')], {
    submit: async (v) => {
      if (!v.text) throw wrong('text', 'Type something first.');
      const r = await (fact ? api('PATCH', `/api/facts/${fact.id}`, v) : api('POST', '/api/facts', v));
      toast(r.already ? 'The agent already knows that' : 'Saved', { change: r.change });
    },
    remove: fact && (async () => { const r = await api('DELETE', `/api/facts/${fact.id}`); return { label: `Deleted: ${fact.text}`, change: r.change }; }),
  });
}

/* ---- parts of the page ---- */

function goalCard(data, ctx) {
  const { goal: g, status, today, profile } = ctx.state;
  const words = goalWords(g, status, today);
  const ends = goalEnds(g, status, today);
  const habit = g.kind === 'maintain';
  const target = habit ? g.workouts_per_week : weightNumber(g.kind === 'strength' ? g.lift_target_kg : g.target_kg);
  const tell = advice?.key === goalKey(g, data.weights) && advice.notes.length ? advice : null;
  const missing = [!data.weights.length && 'weight', !profile.height_cm && 'height', !profile.birth_year && 'birth year'].filter(Boolean);
  const useDate = async (target_date) => { try { toast('Date changed', { change: await patchGoal({ target_date }, data.weights) }); ctx.refresh(); } catch (e) { toast(e.message); } };
  return h('section', { class: 'card goal-card', 'aria-labelledby': 'goal-title' },
    h('div', { class: 'goal-now' },
      h('div', {}, h('h2', { id: 'goal-title', class: 'tag is-me' }, g.kind === 'strength' ? `Get stronger: ${g.lift_name}` : goalTitle(g)), h('div', {}, h('span', { class: 'huge' }, target), ' ', h('span', { class: 'unit' }, habit ? `${target === 1 ? 'workout' : 'workouts'} a week` : 'kg'))),
      h('p', { class: 'prose' }, h('strong', {}, words.lead), ' ', words.rest)),
    h('div', { class: 'stack' }, barbell(status, `${status.plates} of 10 plates loaded. ${words.lead}`), h('div', { class: 'ends' }, h('span', {}, ends[0]), h('span', {}, ends[1]))),
    tell && h('div', { class: 'goal-note', role: 'status' }, tell.notes.map((n) => h('p', { class: 'prose' }, n)),
      tell.realisticDate && h('button', { class: 'btn', onclick: () => useDate(tell.realisticDate) }, `Use ${dateShort(tell.realisticDate, today)}`)),
    h('div', { class: 'goal-daily' },
      h('div', { class: 'stack is-food' }, h('h3', { class: 'tag' }, 'Food each day'),
        g.kcal == null
          ? [h('p', { class: 'empty' }, missing.length ? `Add your ${listed(missing)} to get your calories worked out.` : 'No food targets yet. Choose “Edit goal” to set them.'),
            h('div', { class: 'row' }, !data.weights.length && h('button', { class: 'btn', onclick: () => weightDialog({ today }) }, 'Add weight'), !(profile.height_cm && profile.birth_year) && h('button', { class: 'btn', onclick: () => detailsDialog(ctx) }, 'Add details'))]
          : [h('dl', { class: 'goal-numbers' }, [['kcal', 'Calories', 'kcal'], ...MACROS.map(([k, n]) => [k, n, 'g'])].map(([k, name, u]) => h('div', {}, h('dt', { class: 'muted' }, name), h('dd', {}, h('span', { class: 'big' }, g[k] == null ? '–' : number(g[k])), ` ${u}`)))),
            h('p', { class: 'muted' }, g.own_targets ? 'Set by you.' : 'Worked out for you from your weight, details and goal.')]),
      !habit && h('div', { class: 'stack is-training' }, h('h3', { class: 'tag' }, 'Training'), h('div', {}, h('div', { class: 'muted' }, 'Each week'), h('span', { class: 'big' }, g.workouts_per_week), g.workouts_per_week === 1 ? ' workout' : ' workouts'))),
    h('div', { class: 'goal-why' }, g.why && h('p', { class: 'prose' }, h('strong', {}, 'Why: '), g.why), h('p', { class: 'muted' }, `Started ${dateFull(g.start_date)}`)));
}

function aboutCard(ctx) {
  const { profile: p } = ctx.state;
  const named = (list, v) => list.find((x) => x[0] === v)?.[1];
  const rows = [p.name && ['Name', p.name], ['Birth year', p.birth_year], ['Height', p.height_cm && heightText(p.height_cm, p.units === 'imperial')], ['Sex', named(SEXES, p.sex)], ['Daily activity', named(ACTIVITY, p.activity)], ['Units', named(UNITS, p.units)]].filter(Boolean);
  return h('section', { class: 'card', 'aria-labelledby': 'me-title' }, cardHead('About you', { id: 'me-title', picture: 'figure', action: roundButton('edit', 'Edit your details', () => detailsDialog(ctx)) }),
    h('dl', { class: 'goal-me' }, rows.map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', { class: !v && 'muted' }, v || 'Not added')))));
}

/** Something that is gone: it slides out, and what is below it closes the gap. `gap` is the space above it in its parent. */
const closeUp = (el, gap = 0) => queueMicrotask(() => {
  const a = play(el, [{ height: `${el.offsetHeight}px`, minHeight: '0px', marginTop: '0px', overflow: 'clip', transform: 'none', opacity: 1 }, { transform: 'translateX(28px)', opacity: 0, height: `${el.offsetHeight}px`, marginTop: '0px', offset: 0.45 }, { height: '0px', minHeight: '0px', padding: '0px', marginTop: `${-gap}px`, overflow: 'clip', transform: 'translateX(28px)', opacity: 0 }], { ms: 400, ease: 'ease-in-out', fill: 'both' });
  after(a, () => el.remove());
});
/** What was in the list at the last draw. What is gone since then is drawn once more, and closes up. */
let knew = [];
/** `none` is when nobody answers, so there is no agent to speak of. */
function factsCard(facts, none) {
  const left = moment() === 'change' ? knew.filter((f) => !facts.some((x) => x.id === f.id)) : [];
  // In the order they had, so each one closes where it was.
  const all = left.length ? [...knew.filter((f) => left.includes(f) || facts.some((x) => x.id === f.id)).map((f) => facts.find((x) => x.id === f.id) ?? f), ...facts.filter((f) => !knew.some((x) => x.id === f.id))] : facts;
  knew = facts;
  const row = (f) => (left.includes(f)
    ? h('li', { class: 'opens', 'aria-hidden': 'true' }, h('span', {}, f.text), h('span', { class: 'chev' }))
    : h('li', { 'data-id': f.id, class: 'opens', onclick: () => factDialog(f) }, h('span', {}, f.text), h('button', { type: 'button', class: 'chev', 'aria-label': `Edit: ${f.text}` })));
  // The groups have an id too, so they move along with the rows.
  const group = (topic, name, list) => {
    const gone = list.every((f) => left.includes(f));
    const el = h('div', { 'data-id': topic, 'aria-hidden': gone && 'true' }, h('h3', {}, name), h('ul', { class: 'list' }, list.map(row)));
    if (gone) closeUp(el, 18); else el.querySelectorAll('li[aria-hidden]').forEach((li) => closeUp(li));
    return el;
  };
  return h('section', { class: 'card goal-facts', 'aria-labelledby': 'facts-title' },
    h('div', {}, cardHead(none ? 'About you' : 'What the agent knows', { id: 'facts-title', picture: 'sparkle', action: roundButton('plus', 'Add something about you', () => factDialog()) }), !none && h('p', { class: 'muted small' }, 'It reads this every time you write to it.')),
    TOPICS.map(([topic, name]) => [topic, name, all.filter((f) => f.topic === topic)]).filter(([, , list]) => list.length).map((g) => group(...g)),
    !facts.length && h('p', { class: 'empty' }, `Nothing yet. Add an injury, food you avoid or when you train${none ? '' : ', or just tell the agent'}.`));
}

function passwordDialog({ email }) {
  const secret = (label, name, more) => field(label, { type: 'password', name, required: true, ...more });
  formDialog('Change password', [
    h('input', { type: 'text', name: 'username', autocomplete: 'username', value: email, hidden: true }), // tells a password manager which account it is
    h('div', { class: 'fields rows' }, secret('Password you use now', 'current', { autocomplete: 'current-password', placeholder: 'Required' }),
      secret('New password', 'password', { autocomplete: 'new-password', placeholder: 'Required', hint: 'At least 8 characters.' }))], {
    action: 'Save',
    submit: async (v, form) => {
      // Not from `v`: a space at either end is part of a password.
      await api('POST', '/api/password', { current: form.elements.current.value, password: form.elements.password.value });
      return { label: 'Password changed. You’re logged out everywhere else.' };
    },
  });
}

function deleteDialog({ email }) {
  formDialog('Delete my account', [
    h('p', {}, 'This deletes your log, your photos and your login for good, and nobody can bring them back. If you want to keep your log, download it first.'),
    h('input', { type: 'text', name: 'username', autocomplete: 'username', value: email, hidden: true }),
    h('div', { class: 'fields rows' }, field('Your password', { type: 'password', name: 'password', required: true, autocomplete: 'current-password', placeholder: 'Required' }))], {
    action: 'Delete',
    danger: true,
    submit: async (v, form) => {
      await api('DELETE', '/api/account', { password: form.elements.password.value });
      document.body.hidden = true;
      location.replace('/login');
      return new Promise(() => {}); // nothing of it is shown again
    },
  });
}

function settings(ctx) {
  const { account, agent, dataFolder, mode } = ctx.state;
  /** Rows in one white block, with its name above and what there is to say about it below, as in Settings on an iPhone. */
  const group = (title, rows, ...notes) => h('div', { class: 'set' }, h('h3', {}, title), h('div', { class: 'set-list' }, rows), notes.filter(Boolean).map((n) => h('p', { class: 'muted small' }, n)));
  const fact = (name, value) => h('div', { class: 'set-row' }, h('span', {}, name), h('span', { class: 'muted' }, value));
  const press = (name, onclick, kind = '') => h('button', { type: 'button', class: `set-row ${kind}`, onclick }, name);
  const setModel = async (model) => { try { await api('PUT', '/api/model', { model }); toast(`The agent now uses ${MODELS[model]?.[0] ?? model}`); } catch (e) { toast(e.message); ctx.refresh(); } };
  const sent = `When you write to the agent, your message, any photo you attach and the parts of your log it needs go to Claude${online ? `${agent.mac ? ', through your Mac' : ', made by Anthropic'}, to be answered. Nothing else is sent there.` : ' to be answered. Everything else stays on this Mac.'}`;
  return h('section', { class: 'goal-settings', 'aria-labelledby': 'settings-title' }, h('h2', { id: 'settings-title', class: 'over' }, 'Settings'),
    h('div', { class: 'set-columns' },
      h('div', { class: 'set-column' },
        group('Account', [fact('Email', account.email), press('Change password', () => passwordDialog(account), 'chev'), press('Log out', () => logOut().catch((e) => toast(e.message)), 'bad')],
          'Other people who log in here see only their own log.'),
        group('Your data', [!online && fact('Saved in', h('code', {}, dataFolder)), h('a', { class: 'set-row act', href: '/api/export', download: true }, 'Download my data'), online && press('Delete my account', () => deleteDialog(account), 'bad')],
          online && 'Your log is in this site’s online database and your photos are in its private photo storage. Whoever runs the site looks after both.',
          'The download is one file with everything except the photo files.'),
        group('Example data', press(mode === 'example' ? 'Go to my own log' : 'Look around with example data', () => lookAround(ctx, mode === 'example' ? 'mine' : 'example').catch((e) => toast(e.message)), 'act'),
          mode === 'example' ? 'You’re looking at a made-up person’s log. Yours is kept apart from it.' : 'Twelve weeks from a made-up person, so you can see what each screen looks like. Your own log stays as it is.')),
      online && !agent.mac ? group('Agent', [fact('Answers with', agent.name), fact('Messages', agent.daily ? `Up to ${agent.daily} a day` : 'Switched off here')], sent) : agent.available
        ? group('Agent', h('div', { class: 'goal-options' }, choices(h('span', { class: 'sr' }, 'Which Claude model answers'), 'model', agent.models.map((m) => (MODELS[m] ? explained([m, ...MODELS[m]]) : [m, m])), agent.model, setModel)),
          online ? 'The Claude model that answers you. It runs on your Mac, with the Claude account you’re signed in to there, so your Mac has to be on, awake and online. A new password for Fytmi disconnects it.'
            : 'The Claude model that answers you. It runs on Claude Code on this Mac, with the account you’re signed in to there.', sent)
        : online ? group('Agent', h('div', { class: 'set-off' }, h('p', {}, 'The agent answers from your own Mac, with the Claude you’re signed in to there, and no Mac is connected yet. Everything else works without it. To connect yours:'),
          h('ol', { class: 'goal-steps' }, h('li', {}, 'Install Claude Code from ', h('a', { href: 'https://claude.com/claude-code', target: '_blank', rel: 'noreferrer' }, 'claude.com/claude-code'), ', type ', h('code', {}, 'claude'), ' in Terminal and sign in.'), h('li', {}, 'On that Mac you also need the Fytmi folder (ask whoever runs this site) and Node.js 22.13 or newer, from ', h('a', { href: 'https://nodejs.org', target: '_blank', rel: 'noreferrer' }, 'nodejs.org'), '.'), h('li', {}, 'In Terminal, type ', h('code', {}, 'cd'), ' and a space, drag the Fytmi folder into the window and press Return. Then run ', h('code', {}, h('span', { class: 'whole' }, './fit --online --agent'), ` ${location.origin}`), '.'), h('li', {}, 'Come back to this page.'))), sent)
        : group('Agent', h('div', { class: 'set-off' }, h('p', {}, 'The agent can’t answer yet, because Claude Code isn’t on this Mac. Everything else works without it. To turn it on:'),
          h('ol', { class: 'goal-steps' }, h('li', {}, 'Install Claude Code from ', h('a', { href: 'https://claude.com/claude-code', target: '_blank', rel: 'noreferrer' }, 'claude.com/claude-code'), '.'), h('li', {}, 'Open Terminal, type ', h('code', {}, 'claude'), ' and sign in.'), h('li', {}, 'Reload this page.'))), sent)));
}

export default {
  title: 'Goal and me',
  async load() {
    const [facts, progress] = await Promise.all([api('GET', '/api/facts'), api('GET', '/api/progress')]);
    return { facts, weights: progress.weights, lifts: progress.lifts };
  },
  render(data, ctx) {
    const { goal, agent } = ctx.state;
    if (!goal) {
      const more = location.pathname === '/goal';
      return h('div', { class: 'view' },
        h('div', { class: 'stack-s goal-ask' }, h('h1', {}, 'What do you want to change?'), h('p', { class: 'muted' }, 'Pick a goal. Fytmi works out your food for each day and shows how far you’ve come.')),
        setupPage(data, ctx),
        (!more || agent.available) && h('div', { class: 'row goal-instead' }, !more && h('button', { type: 'button', class: 'btn quiet', onclick: () => lookAround(ctx, 'example').catch((e) => toast(e.message)) }, 'Look around with example data'),
          agent.available && h('button', { type: 'button', class: 'btn quiet', onclick: () => ctx.ask('I want to ') }, 'Tell the agent instead')),
        more && [factsCard(data.facts, online && !agent.available), settings(ctx)]);
    }
    return h('div', { class: 'view' },
      h('div', { class: 'page-head' }, h('h1', {}, 'Goal and me'), h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => newGoalDialog(data, ctx) }, labelled('plus', 'New goal')), h('button', { class: 'btn main-action', onclick: () => changeGoalDialog(data, ctx) }, labelled('edit', 'Edit goal')))),
      goalCard(data, ctx),
      h('div', { class: 'goal-you' }, aboutCard(ctx), factsCard(data.facts, online && !agent.available)),
      settings(ctx));
  },
};
