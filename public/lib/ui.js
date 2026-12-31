// Small shared toolkit for every screen. Text always goes in as text, never as HTML.
import { hold } from './motion.js';
import { lens } from './glass.js';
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
/** True on the web, false on your own Mac. The server says so in the page itself. */
export const online = document.documentElement.hasAttribute('data-online');
export const unreachable = (then) => (online ? `Can’t reach Fytmi. Check your internet, then ${then}.` : `Fytmi isn’t running. Start it again, then ${then}.`);
/** Which day it is depends on where you are, and an online server can't see that. */
export function tellZone() {
  const zone = online && Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (zone) document.cookie = `fytmi_zone=${encodeURIComponent(zone)}; Path=/; Max-Age=31536000; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}`;
}
/** On a Mac the server tells the page that something changed. Online nobody does, so a save says it itself, after what was waiting for it has gone on. */
export const told = () => { if (online) setTimeout(() => dispatchEvent(new Event('saved'))); };
let log = null; // 'mine' or 'example': the log this page is showing
export const setLog = (name) => { log = name; };
export const logName = () => log;
let account = null; // whose page this is
export const setAccount = (id) => { account = id; };
/** Says whose page this is and which log it shows, so the server can refuse a change meant for another one. */
export const headers = () => ({ 'x-repbook': '1', ...(account && { 'x-repbook-account': account }), ...(log && { 'x-repbook-log': log }) });
/** Something you typed that isn't saved yet: a form in a dialog, your first goal, or a message to the agent. */
const typing = () => document.querySelector('dialog[open] form, .main form[data-typed]') || [...document.querySelectorAll('.agent-form textarea')].some((t) => t.value.trim());
document.addEventListener('input', (e) => { e.target.closest?.('form')?.setAttribute('data-typed', ''); });
/** The login ended in the middle of typing, because it ran out or the password was changed elsewhere: the log goes out of sight, what you typed stays, and it can still be saved after logging in in another tab. */
function loggedOut() {
  if (document.body.hasAttribute('data-out')) return;
  document.body.setAttribute('data-out', '');
  const note = () => h('p', { class: 'logged-out', role: 'alert' }, 'You were logged out. What you typed is still here. ', h('a', { href: '/login', target: '_blank' }, 'Log in in a new tab'), ', then come back.');
  for (const place of document.querySelectorAll('.main, dialog[open] .dialog-body')) place.prepend(note());
  document.querySelector('.agent-form')?.before(note()); // seen only where the agent covers the page
}
function loggedIn() {
  if (!document.body.hasAttribute('data-out')) return;
  document.body.removeAttribute('data-out');
  document.querySelectorAll('.logged-out').forEach((p) => p.remove());
  dispatchEvent(new Event('logged-in'));
}
/** You logged out in another tab, or someone else logged in there. This page isn't yours any more, so it goes with everything on it, and what was waiting for an answer never gets one. */
export async function stillYours(res, data) {
  if (res.status !== 401 && !data?.reload) { loggedIn(); return; }
  if (res.status === 401 && data?.ended && typing()) { loggedOut(); throw Object.assign(new Error('You were logged out, so this wasn’t saved. Log in in a new tab, then try again here.'), { out: true }); }
  document.body.hidden = true;
  const at = location.pathname + location.search;
  location.replace(res.status === 401 ? `/login?${at === '/' ? '' : `next=${encodeURIComponent(at)}&`}out=1` : '/');
  await new Promise(() => {});
}
export async function logOut() {
  await api('POST', '/api/logout');
  document.body.hidden = true;
  location.replace('/login');
}
let saved = false;
/** True once after you saved something yourself, so that the screen shows it at once. */
export const youSaved = () => { const was = saved; saved = false; return was; };
/* On a bad connection something can be saved without this page hearing of it. Sending it again must not save it twice, so everything new goes out with
   a number, and the same thing sent again gets the same one: as long as its form is still open, or for two minutes when it had none. */
const unsure = new Map(); // what was sent without an answer → {once, at, form}
function numberFor(what) {
  const was = unsure.get(what);
  return was && (was.form ? was.form.open : Date.now() - was.at < 120000) ? was.once : crypto.randomUUID();
}
export async function api(method, path, body) {
  let res;
  if (method !== 'GET' && !/preview|chat/.test(path)) saved = true;
  const what = online && method === 'POST' && !/preview|chat/.test(path) && `${log} ${path} ${JSON.stringify(body)}`;
  const once = what && numberFor(what);
  const began = Date.now();
  const doubt = () => { if (what) unsure.set(what, { once, at: Date.now(), form: document.querySelector('dialog[open]') }); };
  try {
    res = await fetch(path, { method, headers: { ...headers(), ...(once && { 'x-fytmi-once': once }), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  } catch { doubt(); throw Object.assign(new Error(unreachable(online ? 'try again' : 'reload this page')), { offline: true }); }
  let whole = true;
  const data = await res.json().catch(() => { whole = false; return {}; });
  // Any other no, such as being logged out in between, says nothing about whether it was saved the time before.
  if (what && whole && (res.ok || res.status === 400)) unsure.delete(what); else doubt();
  // The screen now shows whether it was saved, so pressing again means one more.
  if (path === '/api/state' && res.ok && whole) for (const [k, u] of unsure) if (!u.form && u.at < began) unsure.delete(k);
  await stillYours(res, data);
  if (res.ok && !whole) throw Object.assign(new Error(unreachable('try again')), { offline: true }); // it broke off half way
  if (!res.ok) throw wrong(data.field, data.error || 'Something went wrong. Try again.');
  if (method !== 'GET' && !/preview|chat|logout|password|mode|account/.test(path)) told();
  return data;
}

let saving = 0; // until when a dialog is showing its tick. A message that comes with it waits for that.
/* ---- messages at the bottom of the screen. `change` is one saved change or a list of them, and adds Undo ----
   After a delete with the keyboard, the focus goes to Undo: the thing it was on is gone. */
export function toast(text, { change, deleted, stay } = {}) {
  const box = document.getElementById('toasts');
  const byKeyboard = document.activeElement?.matches(':focus-visible');
  const from = log;
  const el = lens(h('div', { class: 'toast' }, h('span', {}, text), change && h('button', { type: 'button', onclick: async () => {
    if (el.contains(document.activeElement)) document.getElementById('main')?.focus({ preventScroll: true });
    dropDown(el);
    await undo(change, from);
  } }, 'Undo')));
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
    if (e.offline) toast(unreachable('press Undo'), { change: left, deleted: true, stay: true });
    else toast(e.message);
    return false;
  }
}

/* ---- units: weight is always in kg. Lengths and distances are stored in cm and km, and shown in yours ---- */
let imperial = false;
export const setUnits = (u) => { imperial = u === 'imperial'; };
const trim = (n, d) => { const r = Math.round(n * 10 ** d) / 10 ** d; return String(Object.is(r, -0) ? 0 : r); };
export const unit = { get length() { return imperial ? 'in' : 'cm'; }, get distance() { return imperial ? 'mi' : 'km'; }, get imperial() { return imperial; } };
export const toUser = { length: (cm) => (imperial ? cm / 2.54 : cm), distance: (km) => (imperial ? km / 1.609344 : km) };
export const fromUser = { length: (v) => (imperial ? v * 2.54 : v), distance: (v) => (imperial ? v * 1.609344 : v) };
/** "81.2" and "81.2 kg" */
export const weightNumber = (kg, d = 1) => trim(kg, d);
export const weight = (kg, d = 1) => (kg == null ? '–' : `${weightNumber(kg, d)} kg`);
export const length = (cm) => (cm == null ? '–' : `${trim(toUser.length(cm), 1)}\u00a0${unit.length}`);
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
  // A few short words share one groove. Anything longer stands on its own.
  const few = options.length < 5 && options.every(([, text]) => typeof text === 'string') && options.reduce((n, [, text]) => n + text.length, 0) < 40;
  const box = h('div', { class: `choices${few ? ' seg' : ''}` }, options.map(([v, text], i) => h('label', { class: 'choice' },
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
export function openDialog(title, content, { wide, alert, done } = {}) {
  const back = document.activeElement;
  const from = origin();
  const heading = `d${++ids}`;
  const close = !alert && h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', onclick: () => d.close() }, icon('close'));
  const d = h('dialog', { class: alert ? 'alert' : wide && 'wide', 'aria-labelledby': heading },
    h('div', { class: 'dialog-head' }, close, h('h2', { id: heading }, title), done),
    h('div', { class: 'dialog-body' }, content));
  // Focus goes back to where it was, unless something else (the agent box) has taken it on purpose.
  d.addEventListener('close', () => { const a = document.activeElement; const free = !a || a === document.body || d.contains(a); if (!d.classList.contains('leaving')) d.remove(); if (free && back?.isConnected) back.focus(); });
  const opened = performance.now();
  d.close = (wait) => { if (d.open) closeDialog(d, { from, opened, wait }); };
  // Escape closes it the same way. A file picker inside sends `cancel` too.
  d.addEventListener('cancel', (e) => { if (e.target === d) { e.preventDefault(); d.close(); } });
  d.addEventListener('scroll', () => d.classList.toggle('scrolled', d.scrollTop > 4), { passive: true }); // the bar covers what goes by under it
  document.body.append(d);
  d.showModal();
  d.querySelector('.dialog-body :is(input:not([type=radio],[type=file],[hidden]), select, textarea)')?.focus();
  growDialog(d, from);
  return d;
}
/** A problem with one box of a form, by the name of the box. The form goes to it. */
export const wrong = (box, text) => Object.assign(new Error(text), { box });
const shield = () => { const el = h('div', { class: 'shield' }); document.body.append(el); setTimeout(() => el.remove(), 400); };
/**
 * A form in a dialog, with its button at the top right, where it is always in reach. `submit` gets the values and does the saving;
 * the dialog closes when it succeeds and shows the problem when it doesn't. Returning {label, change} shows a message with Undo.
 * With `alert` it is a question instead, with its two answers under it. `danger` makes the button red.
 */
export function formDialog(title, content, { action = 'Save', submit, remove, wide, alert, danger = alert }) {
  const problem = h('p', { class: 'error', role: 'alert', hidden: true });
  const id = `d${++ids}form`;
  const button = h('button', { class: `btn main-action${danger ? ' danger' : ''}`, form: id }, action);
  const drop = remove && h('button', { type: 'button', class: 'btn danger', onclick: () => work(remove) }, 'Delete');
  const work = async (fn, saved) => {
    const had = !problem.hidden;
    const used = saved ? button : drop;
    if (used.classList.contains('busy')) return; // pressed twice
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
      if (saved) hold(wait + 180); // counted again from here: online the answer can take longer than that
      saving = performance.now() + wait + goneIn();
      d.close(wait);
      if (!saved) shield();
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
      const box = e.box && form.elements[e.box];
      if (box?.focus) box.focus(); else if (!d.contains(document.activeElement)) button.focus(); // a button that is switched off loses the focus
    }
  };
  const read = () => {
    const v = values(form);
    const odd = [...form.elements].find((el) => Number.isNaN(v[el.name]) && !el.closest('[hidden]'));
    if (!odd) return v;
    odd.focus();
    throw new Error(`${odd.labels[0].textContent} needs to be a number.`);
  };
  const form = h('form', { class: 'stack', id, novalidate: true, onsubmit: (e) => { e.preventDefault(); work(() => submit(read(), form), true); }, onkeydown: (e) => { if (!alert && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); button.click(); } } }, alert ? [content, problem] : [problem, content],
    h('div', { class: 'actions' }, alert ? [h('button', { type: 'button', class: 'btn', onclick: () => d.close() }, 'Cancel'), button] : drop));
  const d = openDialog(title, form, { wide, alert, done: !alert && button });
  return d;
}
/** Asks before something that can't be undone. */
export function confirmDialog(title, text, action, run) {
  return formDialog(title, h('p', { class: 'prose' }, text), { action, submit: run, alert: true });
}

/** Small line pictures on a grid of 24, with round ends, as heavy as the words beside them. */
const PATHS = {
  today: 'M12 20.200C6.500 16.500 3 13.200 3 9.200A4.900 4.900 0 0 1 7.900 4.300c1.700 0 3.200.9 4.100 2.300.9-1.400 2.400-2.300 4.100-2.300A4.900 4.900 0 0 1 21 9.200c0 4-3.500 7.300-9 11z',
  workouts: 'M7 6.500v11M17 6.500v11M3.500 9.500v5M20.500 9.500v5M7 12h10',
  food: 'M5.500 3v4.500a3 3 0 0 0 6 0V3M8.500 3v18M18 21v-7.500M18 13.500c-2 0-3.200-1-3.200-4.200S16 3 18 3z',
  body: 'M12 6.300a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM4.500 8.800c5 1.600 10 1.600 15 0M9.500 9.800v5L8 21.500M14.500 9.800v5l1.500 6.700M9.500 15h5',
  photos: 'M6 4.500h12A2.500 2.500 0 0 1 20.500 7v10a2.500 2.500 0 0 1-2.500 2.500H6A2.500 2.500 0 0 1 3.500 17V7A2.500 2.500 0 0 1 6 4.500zM3.500 16l4-3.800a1.500 1.500 0 0 1 2 0l4 3.800 1.700-1.500a1.500 1.500 0 0 1 2 0l3.300 2.800M15.500 9h.01',
  progress: 'M3.500 4v13A3.500 3.500 0 0 0 7 20.500h13.500M7.500 14.500l3.700-4.200 3.200 2.700L20 6.500M15.800 6.500H20v4.200',
  me: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM6.300 18.500c1-2.400 3.200-3.700 5.700-3.700s4.700 1.300 5.700 3.700M12 12.200a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  close: 'M6.500 6.500l11 11M17.500 6.500l-11 11', left: 'M14.500 5l-7 7 7 7', right: 'M9.500 5l7 7-7 7', plus: 'M12 5v14M5 12h14', minus: 'M5 12h14', up: 'M12 19.500v-14M5.800 11.500L12 5.300l6.200 6.200',
  edit: 'M14.500 6l3.500 3.500M4.500 19.500l1-4.200L16.300 4.500a1.900 1.900 0 0 1 2.700 0l.5.500a1.900 1.900 0 0 1 0 2.700L8.700 18.500z',
  trash: 'M4.500 6.500h15M9.500 6.500V5A1.500 1.500 0 0 1 11 3.500h2A1.500 1.500 0 0 1 14.500 5v1.500M6.500 6.500l.8 11.700a2.300 2.300 0 0 0 2.300 2.300h4.800a2.300 2.300 0 0 0 2.300-2.300l.8-11.700M10.300 10.500l.2 6M13.700 10.500l-.2 6',
  photo: 'M5.500 7.500h1.700c.6 0 1-.3 1.300-.8l.6-1C9.400 5.200 9.900 5 10.400 5h3.200c.5 0 1 .2 1.300.7l.6 1c.3.500.7.800 1.300.800h1.700A2.500 2.500 0 0 1 21 10v7a2.500 2.500 0 0 1-2.500 2.500h-13A2.500 2.500 0 0 1 3 17v-7a2.500 2.500 0 0 1 2.500-2.500zM12 16.500a3.300 3.300 0 1 0 0-6.600 3.300 3.300 0 0 0 0 6.600z',
  ruler: 'M15.500 3.500l5 5-12 12-5-5zM12.500 6.500l2 2M9.500 9.500l2 2M6.500 12.500l2 2',
  sparkle: 'M10.500 4c.6 4.300 2.200 5.900 6.500 6.500-4.300.6-5.900 2.200-6.500 6.500-.6-4.300-2.200-5.900-6.500-6.500 4.300-.6 5.900-2.200 6.500-6.500zM18.500 15c.3 2 1 2.700 3 3-2 .3-2.700 1-3 3-.3-2-1-2.700-3-3 2-.3 2.700-1 3-3z',
  chat: 'M12 20c5 0 9-3.400 9-7.700s-4-7.800-9-7.800-9 3.500-9 7.800c0 2.200 1 4.100 2.700 5.500-.1 1-.6 2-1.500 2.800 1.600 0 3.100-.5 4.200-1.300.8.300 1.700.7 2.600.7z',
  stop: 'M7 7h10v10H7z', more: 'M6 12h.01M12 12h.01M18 12h.01',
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

export const icon = (name) => h('svg', { class: 'icon', viewBox: '0 0 24 24', width: 20, height: 20, fill: 'none', stroke: 'currentColor', 'stroke-width': name === 'more' ? 3 : 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, h('path', { d: PATHS[name] }));
export const iconButton = (name, label, onclick) => h('button', { type: 'button', class: 'icon-btn', 'aria-label': label, title: label, onclick }, icon(name));
/** A small round button at the end of the top line of a card. */
export const roundButton = (name, label, onclick) => h('button', { type: 'button', class: 'round', 'aria-label': label, title: label, onclick }, icon(name));
/** What goes in a button of the bar at the top: a picture and words. On a phone only the picture shows, and the words are read out. */
export const labelled = (name, text) => [icon(name), h('span', {}, text)];
/** The top line of a card: its name with a small picture, a way to the screen it is about, and a button. `picture` is one of the --i-… in the styles. */
export const cardHead = (title, { href, picture, action, id, home } = {}) => h('div', { class: 'card-head' },
  h('h2', { class: 'tag', id, 'data-home': home, style: picture && { '--icon': `var(--i-${picture})` } }, href ? h('a', { href }, title) : title), action);
