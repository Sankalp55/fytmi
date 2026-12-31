// The way in. /login and /signup are one page that swaps its form, so your email stays when you change your mind.
import { h, logo, field, dateFull, online, tellZone, unreachable } from './lib/ui.js';
import { busy, drawTick, shake, unfold } from './lib/effects.js';
import { EASE, after, chalk, play, still, thud } from './lib/motion.js';
import { pullUps } from './lib/lifter.js';

const EMAIL = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;
const PAGES = ['/', '/workouts', '/food', '/body', '/photos', '/progress', '/goal'];
/** Where you wanted to go. Only ever a screen of this app, whatever the address says. */
function next() {
  try {
    const to = new URL(new URLSearchParams(location.search).get('next') ?? '/', location.origin);
    return to.origin === location.origin && PAGES.includes(to.pathname) ? to.pathname + to.search : '/';
  } catch { return '/'; }
}
async function post(path, body) {
  let res;
  try {
    res = await fetch(path, { method: 'POST', headers: { 'x-repbook': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });
  } catch { throw new Error(unreachable('press the button once more')); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Something went wrong. Try again.'), { field: data.field });
}

/* ---- the name, and the barbell that runs behind the form ---- */
const name = logo();
/** Three pairs of plates, the largest nearest to the form. Each is [right, left]. */
const plates = [0, 1, 2].map((n) => ['right', 'left'].map((side) => h('span', { class: `door-plate ${side}`, style: { '--n': n } }, h('i'))));
const bar = h('div', { class: 'door-bar', 'aria-hidden': 'true' }, plates.flat());
const wall = h('div', { class: 'door-wall' }, h('span', { class: 'sr' }, 'Fytmi'), name, bar);

let loaded = 0;
/** Puts `count` pairs of plates on the bar. They slide on from its ends and knock the ones before them, and slide off the same way. */
function load(count, { puff = false } = {}) {
  const had = loaded;
  loaded = count;
  const ends = bar.getBoundingClientRect();
  plates.forEach((pair, i) => pair.forEach((p, side) => {
    const on = i < count;
    if (on === i < had) return;
    const disc = p.firstChild;
    const r = p.getBoundingClientRect();
    const out = side ? -1 : 1;
    const far = out * ((side ? r.left - ends.left : ends.right - r.right) + 60);
    const delay = Math.max(0, i - had) * 110;
    disc.getAnimations().forEach((a) => a.cancel());
    if (on) {
      p.classList.add('on');
      const a = play(disc, [{ transform: `translateX(${far}px)`, opacity: 0 }, { opacity: 1, offset: 0.2 }, { transform: 'none' }], { ms: 340, delay, ease: 'cubic-bezier(.3, .1, .25, 1)' });
      plates.slice(0, i).forEach((q, n) => play(q[side].firstChild, [{ transform: 'none' }, { transform: `translateX(${out * (-4 + (i - n - 1))}px)`, offset: 0.25 }, { transform: 'none' }], { ms: 240, delay: delay + 215, ease: 'ease-out', composite: 'add', fill: 'none' }));
      if (!side) play(bar, [{ transform: 'none' }, { transform: 'translateY(3px)', offset: 0.3 }, { transform: 'none' }], { ms: 280, delay: delay + 215, composite: 'add', fill: 'none' });
      if (puff && a && i === count - 1) a.finished.then(() => { const b = p.getBoundingClientRect(); chalk(b.x + b.width / 2, b.top + 2, { count: 16, reach: 60, color: '#F5317F' }); }, () => {});
    } else after(play(disc, [{ transform: 'none' }, { transform: `translateX(${far}px)`, opacity: 0 }], { ms: 240, ease: EASE.leave, fill: 'both' }), () => { if (i < loaded) return; p.classList.remove('on'); disc.getAnimations().forEach((a) => a.cancel()); });
  }));
}

/* ---- the form ---- */
const main = h('main', { id: 'main', class: 'door-main', tabindex: -1 });
const kept = { invite: new URLSearchParams(location.hash.slice(1)).get('invite') ?? '', name: '', email: '', keep: true }; // goes along when you switch between the two forms
let waiting = null; // the log this Mac already has, if nobody has it yet
let others = false; // someone has an account already, so that log may not be yours

/** A labelled box with room under it for what is wrong with it. */
function box(label, props) {
  const el = field(label, props);
  const input = el.querySelector('input');
  const wrong = h('span', { class: 'error', id: `${input.id}e`, hidden: true });
  el.append(wrong);
  const about = input.getAttribute('aria-describedby') ?? '';
  /** `aloud`: a screen reader reads it out. Only for one box at a time. */
  const say = (text, aloud = false) => {
    const had = !wrong.hidden;
    if (aloud) wrong.setAttribute('role', 'alert'); else wrong.removeAttribute('role');
    wrong.textContent = text ?? '';
    wrong.hidden = !text;
    el.toggleAttribute('data-wrong', Boolean(text));
    if (text) { input.setAttribute('aria-invalid', 'true'); if (!had) unfold(wrong); } else input.removeAttribute('aria-invalid');
    const ids = [text && wrong.id, about].filter(Boolean).join(' ');
    if (ids) input.setAttribute('aria-describedby', ids); else input.removeAttribute('aria-describedby');
  };
  return { el, input, say };
}
function secret(label, props) {
  const b = box(label, { type: 'password', name: 'password', required: true, autocapitalize: 'none', spellcheck: 'false', ...props });
  const show = h('button', { type: 'button', 'aria-label': 'Show password', onclick: () => {
    const open = b.input.type === 'password';
    b.input.type = open ? 'text' : 'password';
    show.textContent = open ? 'Hide' : 'Show';
    show.setAttribute('aria-label', open ? 'Hide password' : 'Show password');
  } }, 'Show');
  const holder = h('div', { class: 'door-secret' });
  b.input.replaceWith(holder);
  holder.append(b.input, show);
  b.hide = () => { if (b.input.type === 'text') show.click(); };
  return b;
}

/** Now, or when the mouse button is up again: a message that unfolds would move what you're clicking on from under the pointer. */
let pressed = false;
for (const [type, on] of [['pointerdown', true], ['pointerup', false], ['pointercancel', false]]) addEventListener(type, () => { pressed = on; }, true);
function released(then) { if (pressed) addEventListener('pointerup', () => setTimeout(then), { once: true, capture: true }); else then(); }

function form(joining) {
  const email = box('Email', { type: 'email', name: 'email', value: kept.email, required: true, autocomplete: joining ? 'email' : 'username', autocapitalize: 'none', spellcheck: 'false', inputmode: 'email' });
  const invite = joining && online && box('Invite code', { name: 'invite', value: kept.invite, required: true, maxlength: 100, autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', hint: 'You get it from whoever told you about Fytmi.' });
  const first = joining && box('Name', { name: 'name', value: kept.name, required: true, maxlength: 60, autocomplete: 'given-name' });
  const password = secret('Password', joining ? { autocomplete: 'new-password', hint: 'At least 8 characters.' } : { autocomplete: 'current-password' });
  const keep = joining && waiting && h('input', { type: 'checkbox', name: 'keep', checked: kept.keep, onchange: () => { kept.keep = keep.checked; } });
  const problem = h('p', { class: 'error', role: 'alert', hidden: true });
  const button = h('button', { class: 'btn main-action' }, joining ? 'Create account' : 'Log in');
  /** What each box needs, in the order you see them. */
  const needs = [
    invite && [invite, 'invite', (v) => (v.trim() ? null : 'Add the invite code.')],
    first && [first, 'name', (v) => (v.trim() ? null : 'Add your name.')],
    [email, 'email', (v) => (!v.trim() ? 'Add your email.' : EMAIL.test(v.trim()) ? null : 'That email doesn’t look right. It should be like name@example.com.')],
    [password, 'password', (v) => (!v ? (joining ? 'Choose a password.' : 'Add your password.') : joining && [...v].length < 8 ? 'Use at least 8 characters.' : null)],
  ].filter(Boolean);
  const count = () => needs.filter(([b, , check]) => !check(b.input.value)).length;
  for (const [b, key, check] of needs) {
    b.input.addEventListener('input', () => { if (key in kept) kept[key] = b.input.value; problem.hidden = true; if (!check(b.input.value)) b.say(null); load(count()); });
    // Leaving a box empty is fine until you press the button. A half-typed one is worth a word now.
    b.input.addEventListener('change', () => { if (b.input.value) released(() => { if (b.el.isConnected) b.say(check(b.input.value)); }); });
  }
  let sending = false;
  const send = async (e) => {
    e.preventDefault();
    if (sending) return;
    problem.hidden = true;
    const wrong = needs.map(([b, , check]) => [b, check(b.input.value)]);
    const bad = wrong.find(([, text]) => text);
    wrong.forEach(([b, text]) => b.say(text, b === bad?.[0]));
    if (bad) { bad[0].input.focus(); shake(el); return; }
    sending = true;
    button.disabled = true;
    busy(button, true);
    try {
      await post(joining ? '/api/signup' : '/api/login', { ...(invite && { invite: invite.input.value }), ...(first && { name: first.input.value.trim() }), email: email.input.value.trim(), password: password.input.value, ...(keep && { keep: keep.checked }) });
      password.hide(); // a password that can be read isn't offered to be saved
      drawTick(button);
      load(3, { puff: true });
      pullUps(name, 1, 760);
      setTimeout(() => location.replace(next()), still() ? 0 : 640);
    } catch (x) {
      sending = false;
      button.disabled = false;
      busy(button, false);
      const at = needs.find(([, key]) => key === x.field)?.[0];
      if (at) { at.say(x.message, true); at.input.focus(); at.input.select(); } else { problem.textContent = x.message; problem.hidden = false; unfold(problem); button.focus(); }
      load(Math.min(plates.length, needs.length) - 1);
      shake(el);
    }
  };
  const swap = (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); history.pushState(null, '', e.currentTarget.getAttribute('href')); show({ swapped: true }); };
  const to = (path) => `${path}${location.search}`;
  const el = h('form', { class: 'door-form glass', novalidate: true, method: 'post', onsubmit: send },
    h('h1', {}, joining ? 'Create your account' : 'Log in'),
    !joining && new URLSearchParams(location.search).has('out') && h('p', { class: 'muted' }, 'You were logged out. Log in to go on where you were.'),
    joining && h('p', { class: 'muted' }, 'Everyone gets their own log. Nobody else who signs up can see yours.'),
    needs.map(([b]) => b.el),
    keep && h('label', { class: 'door-keep' }, h('b', {}, 'Use the log already on this Mac'), keep, h('small', {}, others ? `It was started on ${dateFull(waiting.since)}, before anyone had an account. Turn this on only if it’s yours.`
      : `It was started on ${dateFull(waiting.since)}. Turn this off to begin with an empty one. Then the next person who signs up can choose it.`)),
    problem, button,
    !joining && h('details', { class: 'data' }, h('summary', {}, 'Forgot your password?'), online ? h('p', { class: 'muted small' }, 'Ask whoever runs this Fytmi. They can set a new one for you.')
      : h('p', { class: 'muted small' }, 'You can choose a new one on the Mac that Fytmi runs on. Open Terminal in the Fytmi folder and type:', h('code', {}, './fit --password you@example.com'))),
    h('p', { class: 'door-other' }, joining ? 'Already have an account? ' : 'New here? ', h('a', { href: to(joining ? '/login' : '/signup'), onclick: swap }, joining ? 'Log in' : 'Create an account')));
  return { el, start: ((kept.invite && first) || invite || first || email).input, email: email.input, password: password.input, count };
}

const land = (el, delay) => play(el, [{ transform: 'translateY(22px)', opacity: 0 }, { opacity: 1, offset: 0.4 }, { transform: 'none' }], { ms: 460, delay, ease: EASE.land });
function show({ swapped = false } = {}) {
  const joining = location.pathname === '/signup';
  const f = form(joining);
  main.replaceChildren(f.el);
  document.title = `${joining ? 'Create your account' : 'Log in'}, Fytmi`;
  document.body.style.setProperty('--screen', joining ? 0 : 3); // the wall behind the glass moves on a little
  [...f.el.children].forEach((c, i) => land(c, (swapped ? 0 : 120) + i * 45));
  load(f.count());
  (kept.email && swapped ? (joining ? f.start : f.password) : f.start).focus({ preventScroll: true });
}

document.getElementById('app').append(wall, main);
addEventListener('popstate', () => show({ swapped: true }));
// Back to this page after logging in: the server knows who is logged in and sends you on.
addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });
name.addEventListener('pointerenter', () => pullUps(name));
tellZone();
const welcome = await fetch('/api/welcome').then((r) => r.json()).catch(() => ({}));
waiting = welcome.waiting ?? null;
others = Boolean(welcome.accounts);
kept.keep = !others;
show();
play(name, [{ transform: 'translateY(-34px)', opacity: 0 }, { opacity: 1, offset: 0.3 }, { transform: 'none' }], { ms: 620, ease: EASE.land });
play(bar, [{ transform: 'scaleX(.6)', opacity: 0 }, { opacity: 1, offset: 0.4 }, { transform: 'none' }], { ms: 700, delay: 80, ease: EASE.land });
setTimeout(() => { pullUps(name, 2); thud(bar, 3); }, 520);
