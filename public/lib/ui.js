// Small shared toolkit for every screen. Text always goes in as text, never as HTML.
import { hold } from './motion.js';
import { origin, growDialog, closeDialog, busy, drawTick, shake, TICK, goneIn, springUp, dropDown, countdown, slideChoice, resumeSlide, unfold } from './effects.js';

const SVG = new Set(['svg', 'path', 'line', 'polyline', 'circle', 'rect', 'g', 'text', 'title']);

/** h('p', {class: 'muted', onclick}, 'text', child) makes an element. */
export function h(tag, props, ...children) {
  const el = SVG.has(tag) ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style' && typeof v === 'object') for (const [p, x] of Object.entries(v)) el.style.setProperty(p, x);
    else if (k === 'value' && 'value' in el && tag !== 'li') el.value = v;
    else if (k === 'checked') el.checked = true;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat(Infinity).filter((c) => c != null && c !== false && c !== ''));
  return el;
}

/* ---- talking to the server ---- */
let log = null; // 'mine' or 'example': the log this page is showing
export const setLog = (name) => { log = name; };
export const logName = () => log;
/** Says which log the page is showing, so the server can refuse a change meant for the other one. */
export const headers = () => ({ 'x-repbook': '1', ...(log && { 'x-repbook-log': log }) });
let saved = false;
/** True once after you saved something yourself, so that the screen shows it at once. */
export const youSaved = () => { const was = saved; saved = false; return was; };
export async function api(method, path, body) {
  let res;
  if (method !== 'GET' && !/preview|chat/.test(path)) saved = true;
  try {
    res = await fetch(path, { method, headers: { ...headers(), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  } catch { throw Object.assign(new Error('Fytmi isn’t running. Start it again, then reload this page.'), { offline: true }); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Something went wrong. Try again.');
  return data;
}

let saving = 0; // until when a dialog is showing its tick. A message that comes with it waits for that.
/* ---- messages at the bottom of the screen. `change` is one saved change or a list of them, and adds Undo ----
   After a delete with the keyboard, the focus goes to Undo: the thing it was on is gone. */
export function toast(text, { change, deleted, stay } = {}) {
  const box = document.getElementById('toasts');
  const byKeyboard = document.activeElement?.matches(':focus-visible');
  const from = log;
  const el = h('div', { class: 'toast' }, h('span', {}, text), change && h('button', { type: 'button', onclick: async () => {
    if (el.contains(document.activeElement)) document.getElementById('main')?.focus({ preventScroll: true });
    dropDown(el);
    await undo(change, from);
  } }, 'Undo'));
  // It stays while you point at it or have the focus on it.
  let timer = null;
  const held = { pointer: false, focus: false };
  const ms = change ? 8000 : 5000;
  const line = change && !stay && countdown(el, ms);
  const wait = (by, on) => {
    if (by) held[by] = on;
    clearTimeout(timer);
    if (el.inert || stay) return;
    if (held.pointer || held.focus) { line && line.stop(); return; }
    timer = setTimeout(() => dropDown(el), ms);
    line && line.run();
  };
  el.addEventListener('pointerenter', () => wait('pointer', true));
  el.addEventListener('pointerleave', () => wait('pointer', false));
  el.addEventListener('focusin', () => wait('focus', true));
  el.addEventListener('focusout', () => wait('focus', false));
  [...box.children].forEach(dropDown);
  box.append(el);
  springUp(el, Math.max(0, saving - performance.now()));
  wait();
  if (deleted && change && byKeyboard) el.querySelector('button').focus();
}
/** `from` is the log the change is in. Change 5 in the example isn't change 5 in your own. */
export async function undo(change, from = log) {
  if (from && from !== log) return false;
  const list = [change].flat();
  const left = [...list];
  try {
    let last;
    while (left.length) { last = await api('POST', `/api/undo/${left.at(-1)}`); left.pop(); }
    const gone = /^Deleted:? /;
    toast(list.length > 1 ? `Undone: ${list.length} changes` : gone.test(last.label) ? `Brought back: ${last.label.replace(gone, '')}` : `Undone: ${last.label}`);
    return true;
  } catch (e) {
    if (e.offline) toast('Fytmi isn’t running. Start it again, then press Undo.', { change: left, deleted: true, stay: true });
    else toast(e.message);
    return false;
  }
}

/* ---- units: stored in kg and cm, shown in yours ---- */
let imperial = false;
export const setUnits = (u) => { imperial = u === 'imperial'; };
const LB = 0.45359237;
const trim = (n, d) => { const r = Math.round(n * 10 ** d) / 10 ** d; return String(Object.is(r, -0) ? 0 : r); };
export const unit = { get weight() { return imperial ? 'lb' : 'kg'; }, get length() { return imperial ? 'in' : 'cm'; }, get distance() { return imperial ? 'mi' : 'km'; }, get imperial() { return imperial; } };
export const toUser = { weight: (kg) => (imperial ? kg / LB : kg), length: (cm) => (imperial ? cm / 2.54 : cm), distance: (km) => (imperial ? km / 1.609344 : km) };
export const fromUser = { weight: (v) => (imperial ? v * LB : v), length: (v) => (imperial ? v * 2.54 : v), distance: (v) => (imperial ? v * 1.609344 : v) };
/** "81.2" and "81.2 kg" */
export const weightNumber = (kg, d = 1) => trim(toUser.weight(kg), d);
export const weight = (kg, d = 1) => (kg == null ? '–' : `${weightNumber(kg, d)} ${unit.weight}`);
export const length = (cm) => (cm == null ? '–' : `${trim(toUser.length(cm), 1)} ${unit.length}`);
export const distance = (km) => (km == null ? '–' : `${trim(toUser.distance(km), 2)} ${unit.distance}`);
export const number = (n, d = 0) => (n == null ? '–' : Number(trim(n, d)).toLocaleString('en-GB'));

/* ---- dates: plain days, "2026-12-29" ---- */
const at = (d) => new Date(`${d}T12:00:00`);
export const dateLong = (d) => at(d).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }).replace(',', '');
export const dateShort = (d, today) => at(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(today && d.slice(0, 4) !== today.slice(0, 4) ? { year: 'numeric' } : {}) });
export const dateFull = (d) => at(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
export const weekdayShort = (d) => at(d).toLocaleDateString('en-GB', { weekday: 'short' });
export const addDays = (d, n) => { const x = at(d); x.setDate(x.getDate() + n); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
export const daysBetween = (a, b) => Math.round((at(b) - at(a)) / 86400000);
export const dayName = (d, today) => (d === today ? 'Today' : d === addDays(today, -1) ? 'Yesterday' : dateLong(d));

/* ---- form pieces ---- */
let ids = 0;
/** What was typed in a number box: null when blank, NaN when it isn't a number. "12,5" is twelve and a half, "1,500" is fifteen hundred. */
export function readNumber(text) {
  const t = String(text ?? '').trim();
  if (!t) return null;
  return Number(/^[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(t) ? t.replaceAll(',', '') : t.replace(',', '.'));
}
/** Labelled input. Options: name, value, type, unit, hint, required, min, max, step, placeholder, options (makes a select). */
export function field(label, { unit: suffix, hint, options, multiline, ...props }) {
  const id = `f${++ids}`;
  const about = [suffix && `${id}u`, hint && `${id}h`].filter(Boolean).join(' ');
  const common = { id, 'aria-describedby': about || null, ...props };
  let control;
  if (options) {
    control = h('select', { ...common, value: undefined }, options.map(([v, text]) => h('option', { value: v }, text)));
    control.value = props.value ?? options[0][0];
  } else if (multiline) control = h('textarea', common);
  // A number box is a text box underneath: browsers drop a decimal comma from the other kind without a word.
  else control = h('input', { autocomplete: 'off', ...common, ...(props.type === 'number' && { type: 'text', inputmode: 'decimal', 'data-number': true }) });
  return h('div', { class: 'field' }, h('label', { for: id }, label), suffix ? h('div', { class: 'with-unit' }, control, h('span', { id: `${id}u` }, suffix)) : control, hint && h('small', { id: `${id}h` }, hint));
}
/** One choice from a few, as buttons. options: [[value, label]] */
export function choices(legend, name, options, value, onchange) {
  return h('fieldset', { class: 'stack-s' }, h('legend', {}, legend), choiceRow(name, options, value, onchange));
}
/** Only the buttons. The marker slides from the old choice to the new one, also when onchange draws them all again. */
export function choiceRow(name, options, value, onchange) {
  let now = options.findIndex(([v]) => v === value);
  const box = h('div', { class: 'choices' }, options.map(([v, text], i) => h('label', { class: 'choice' },
    h('input', { type: 'radio', name, value: v, checked: v === value, onchange: () => { slideChoice(box, name, now, i); now = i; onchange?.(v); } }), h('span', {}, text))));
  resumeSlide(box, name, now);
  return box;
}
/** Reads a form into an object. Number boxes become numbers, blank ones become null. */
export function values(form) {
  const out = {};
  for (const el of form.elements) {
    if (!el.name || (el.type === 'radio' && !el.checked)) continue;
    out[el.name] = el.type === 'checkbox' ? el.checked : 'number' in el.dataset ? readNumber(el.value) : el.value.trim();
  }
  return out;
}

/* ---- dialogs ---- */
/**
 * Opens a dialog and returns it. Call dialog.close() to finish. Forms belong here, because screens redraw when data changes.
 * close(wait) closes it at once too, but leaves its picture in place that many ms before it goes.
 */
export function openDialog(title, content, { wide } = {}) {
  const back = document.activeElement;
  const from = origin();
  const heading = `d${++ids}`;
  const d = h('dialog', { class: wide && 'wide', 'aria-labelledby': heading },
    h('div', { class: 'dialog-head' }, h('h2', { id: heading }, title), h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', onclick: () => d.close() }, icon('close'))),
    h('div', { class: 'dialog-body' }, content));
  // Focus goes back to where it was, unless something else (the agent box) has taken it on purpose.
  d.addEventListener('close', () => { const a = document.activeElement; const free = !a || a === document.body || d.contains(a); if (!d.classList.contains('leaving')) d.remove(); if (free && back?.isConnected) back.focus(); });
  const opened = performance.now();
  d.close = (wait) => { if (d.open) closeDialog(d, { from, opened, wait }); };
  // Escape closes it the same way. A file picker inside sends `cancel` too.
  d.addEventListener('cancel', (e) => { if (e.target === d) { e.preventDefault(); d.close(); } });
  document.body.append(d);
  d.showModal();
  d.querySelector('.dialog-body :is(input:not([type=radio],[type=file]), select, textarea)')?.focus();
  growDialog(d, from);
  return d;
}
/**
 * A form in a dialog. `submit` gets the values and does the saving; the dialog closes when it succeeds
 * and shows the problem when it doesn't. Returning {label, change} shows a message with Undo.
 */
export function formDialog(title, content, { action = 'Save', submit, remove, wide }) {
  const problem = h('p', { class: 'error', role: 'alert', hidden: true });
  const button = h('button', { class: 'btn main-action' }, action);
  const drop = remove && h('button', { type: 'button', class: 'btn danger', style: { 'margin-right': 'auto' }, onclick: () => work(remove) }, 'Delete');
  const work = async (fn, saved) => {
    const had = !problem.hidden;
    const used = saved ? button : drop;
    button.disabled = true;
    problem.style.visibility = 'hidden'; // it keeps its place, or the button would move while you press it
    busy(used, true);
    if (saved) {
      hold(TICK + 180); // the screen changes when the dialog is out of the way, not under it
      saving = performance.now() + TICK + goneIn();
    }
    try {
      const r = await fn();
      // A tick when something was saved. Nothing changed gives null, and a delete has nothing left to tick.
      const wait = saved && r !== null && d.open ? drawTick(button) : 0;
      saving = performance.now() + wait + goneIn();
      d.close(wait);
      if (r?.label) toast(saved && r.change ? `Saved: ${r.label.replace(/^Changed /, '')}` : r.label, { change: r.change, deleted: !saved });
    } catch (e) {
      saving = 0;
      busy(used, false);
      problem.textContent = e.message;
      problem.hidden = false;
      problem.style.visibility = '';
      if (!had) unfold(problem);
      shake(d);
      button.disabled = false;
      if (!d.contains(document.activeElement)) button.focus(); // a button that is switched off loses the focus
    }
  };
  const read = () => {
    const v = values(form);
    const odd = [...form.elements].find((el) => Number.isNaN(v[el.name]) && !el.closest('[hidden]'));
    if (!odd) return v;
    odd.focus();
    throw new Error(`${odd.labels[0].textContent} needs to be a number.`);
  };
  const form = h('form', { class: 'stack', novalidate: true, onsubmit: (e) => { e.preventDefault(); work(() => submit(read(), form), true); } }, content, problem,
    h('div', { class: 'actions' }, drop, h('button', { type: 'button', class: 'btn quiet', onclick: () => d.close() }, 'Cancel'), button));
  const d = openDialog(title, form, { wide });
  return d;
}
/** Asks before something that can't be undone. */
export function confirmDialog(title, text, action, run) {
  return formDialog(title, h('p', { class: 'prose' }, text), { action, submit: run });
}

const PATHS = {
  close: 'M6 6l12 12M18 6L6 18', left: 'M15 5l-7 7 7 7', right: 'M9 5l7 7-7 7', edit: 'M4 20h4L19 9l-4-4L4 16v4z', plus: 'M12 5v14M5 12h14', trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13',
  photo: 'M4 7h4l2-2h4l2 2h4v12H4zM12 16a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z', stop: 'M7 7h10v10H7z', more: 'M6 12h.01M12 12h.01M18 12h.01',
};
/** The Fytmi name as drawn letters. The pink y is a person holding on to the letters beside it. */
export const logo = () => h('svg', { class: 'logo', viewBox: '0 0 742 260', 'aria-hidden': 'true' },
  h('g', { fill: 'currentColor' },
    h('path', { d: 'M 0 70H 30V 60A 60 60 0 0 1 90 0H 110V 36H 94A 14 14 0 0 0 80 50V 200H 30V 106H 0Z' }),
    h('path', { d: 'M 320 30H 370V 70H 400V 106H 370V 150A 14 14 0 0 0 384 164H 400V 200H 380A 60 60 0 0 1 320 140Z' }),
    h('path', { d: 'M 426 70H 604A 60 60 0 0 1 664 130V 200H 614V 128A 22 22 0 0 0 570 128V 200H 520V 128A 22 22 0 0 0 476 128V 200H 426Z' }),
    h('path', { d: 'M 690 70H 740V 200H 690Z' }),
    h('circle', { cx: 715, cy: 27, r: 27 })),
  h('g', { class: 'logo-y' },
    h('path', { d: 'M 80 70H 120Q 144 70 157.31 89.97L 200 154L 242.69 89.97Q 256 70 280 70H 320V 106H 308Q 290 106 280.02 120.98L 187.33 260H 129.33L 171 197.5L 119.98 120.98Q 110 106 92 106H 80Z' }),
    h('circle', { cx: 200, cy: 64, r: 27 })));

export const icon = (name) => h('svg', { viewBox: '0 0 24 24', width: 20, height: 20, fill: 'none', stroke: 'currentColor', 'stroke-width': name === 'more' ? 3 : 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, h('path', { d: PATHS[name] }));
export const iconButton = (name, label, onclick) => h('button', { type: 'button', class: 'icon-btn', 'aria-label': label, title: label, onclick }, icon(name));
