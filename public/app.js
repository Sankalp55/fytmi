// Frame, navigation and live updates. Each screen is a file in views/ with title, load(ctx) and render(data, ctx).
import { h, api, icon, logo, logOut, online, setAccount, setUnits, setLog, tellZone, toast, youSaved } from './lib/ui.js';
import { createAgent } from './agent.js';
import { snapshot, setMoment, enter, settle, hold, holdLeft, moveMarker } from './lib/motion.js';
import { pullUps } from './lib/lifter.js';
import { startEffects } from './lib/effects.js';
import { lens } from './lib/glass.js';
import today from './views/today.js';
import workouts from './views/workouts.js';
import food from './views/food.js';
import body from './views/body.js';
import photos from './views/photos.js';
import progress from './views/progress.js';
import goal from './views/goal.js';

const VIEWS = { '/': today, '/workouts': workouts, '/food': food, '/body': body, '/photos': photos, '/progress': progress, '/goal': goal };
const NAV = [['/', 'Today', 'today'], ['/workouts', 'Workouts', 'workouts'], ['/food', 'Food', 'food'], ['/body', 'Body', 'body'], ['/photos', 'Photos', 'photos'], ['/progress', 'Progress', 'progress'], ['/goal', 'Goal and me', 'me']];
/** The bar on a phone has room for five. Photos is one step past Body there, and Goal and me is behind your initials at the top right. */
const WIDE = { '/photos': '/body', '/goal': null };

const main = h('main', { id: 'main', class: 'main', tabindex: -1 });
const banner = h('div', { class: 'banner-slot' });
const links = NAV.map(([href, name, picture]) => h('li', { class: href in WIDE && 'only-wide' }, h('a', { href }, icon(picture), h('span', {}, name))));
const marker = h('li', { class: 'nav-marker', role: 'presentation' });
const who = h('span', { class: 'nav-who' });
const faces = [0, 1].map(() => h('span', { class: 'avatar', 'aria-hidden': 'true' }));
const me = h('a', { class: 'me', href: '/goal', 'aria-label': 'Goal and me' }, faces[1]);
let cameFrom = '/'; // where the round button at the top right goes back to from Goal and me
const agent = createAgent({ changed: () => refresh({ ifNew: true }) });
lens(agent.opener);
let state = null;
let job = 0;
let drawn = ''; // what the screen shows now
let seen = null; // which version of the log that was
let place = null; // which menu item it is
let shown = null; // and which screen

/** Online the agent answers from somebody's own Mac. Whoever hasn't connected one doesn't get a chat that can't answer. */
const alone = () => { document.body.toggleAttribute('data-alone', Boolean(online && !state.agent.available)); };
const ctx = (fresh) => ({ state, fresh, params: new URLSearchParams(location.search), go, refresh, ask: agent.ask, tell: state.agent.available ? agent.tell : null });

function go(to, { replace } = {}) {
  history[replace ? 'replaceState' : 'pushState']({ from: cameFrom }, '', to);
  const spot = NAV.findIndex(([href]) => href === location.pathname);
  if (online && spot >= 0) dress(() => light(spot)); // the screen itself can take a moment, and a tap that shows nothing seems missed
  return show({ fresh: true, move: !replace });
}

/** "Mira Shah" is MS. */
const initials = (name) => name.trim().split(/\s+/).slice(0, 2).map((w) => [...w][0]).join('').toUpperCase();

/** The menu item to light up: on a phone the bar doesn't have all of them. */
function light(spot) {
  let at = spot;
  if (!links[at].offsetWidth) at = NAV.findIndex(([href]) => href === WIDE[NAV[spot][0]]);
  links.forEach((li, i) => {
    const a = li.firstChild;
    a.classList.toggle('on', i === at);
    if (i === at) a.setAttribute('aria-current', at === spot ? 'page' : 'true'); else a.removeAttribute('aria-current');
  });
  marker.hidden = at < 0;
  if (at >= 0) moveMarker(marker, links[at].firstChild);
}

const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex="0"], summary';
/** What Tab can reach, leaving out charts: they draw a moment later than the rest. */
const stops = () => [...main.querySelectorAll(FOCUSABLE)].filter((el) => !el.closest('.chart'));
const nameOf = (el) => el?.getAttribute('aria-label') || el?.textContent;
/** The controls of one entry (a meal, a workout, a weigh-in), or without an id those outside any entry. */
const entryOf = (el) => el.closest('[data-id]')?.dataset.id;
const inEntry = (id) => stops().filter((el) => entryOf(el) === id);
/** Movement is only decoration: when it fails, the screen is still right. */
const dress = (move) => { try { return move(); } catch (e) { console.error(e); return null; } };
/** Draws the current screen. A quiet redraw keeps your place: scroll, focus and open tables. */
async function show({ fresh = false, move = false, ifNew = false } = {}) {
  const mine = ++job;
  const path = VIEWS[location.pathname] ? location.pathname : '/';
  try {
    const next = await api('GET', '/api/state');
    if (mine !== job) return;
    if (state && state.mode !== next.mode) {
      // The other log is open now. An Undo or a form left over from the last one would change the wrong entries.
      document.getElementById('toasts').replaceChildren();
      document.querySelectorAll('dialog').forEach((d) => d.close());
      agent.load({ again: true }).catch(() => {}); // each Undo belongs to the log it was drawn for
    }
    state = next;
    alone();
    seen = next.version;
    setAccount(state.account.id);
    who.textContent = state.account.name || state.account.email;
    who.title = state.account.email;
    for (const f of faces) f.textContent = initials(state.account.name || state.account.email);
    setLog(state.mode);
    setUnits(state.profile.units);
    // Until there is a goal, Today is the setup screen.
    const view = path === '/' && !state.ready ? goal : VIEWS[path];
    const c = ctx(fresh);
    const data = await view.load(c);
    if (mine !== job) return;
    const now = JSON.stringify([{ ...next, version: null, agent: { ...next.agent, busy: null } }, data]); // the agent being done changes nothing on the screen
    if (ifNew && now === drawn) return;
    drawn = now;
    const held = !fresh && stops().find((el) => el === document.activeElement);
    const was = held && { entry: entryOf(held), at: inEntry(entryOf(held)).indexOf(held), name: nameOf(held) };
    const openTables = fresh ? [] : [...main.querySelectorAll('details')].map((d) => d.open && !d.hasAttribute('data-closing'));
    const keepHeight = fresh ? '' : `${main.offsetHeight}px`;
    main.style.minHeight = keepHeight;
    // Another day of the same screen is a change to it, not a new screen.
    const spot = NAV.findIndex(([href]) => href === path);
    const opened = fresh && view !== shown; // the first goal and Today share an address
    shown = view;
    const before = opened ? null : dress(() => snapshot(main));
    setMoment(opened ? 'enter' : 'change');
    main.replaceChildren(view.render(data, c));
    main.querySelectorAll('details').forEach((d, i) => { if (openTables[i]) d.open = true; });
    // When the entry is gone, not the next one: Space would press its Delete.
    if (was) { const all = inEntry(was.entry); (was.name && nameOf(all[was.at]) !== was.name && all.find((el) => nameOf(el) === was.name) || all[was.at] || main).focus({ preventScroll: true }); }
    requestAnimationFrame(() => { main.style.minHeight = ''; });
    document.title = `${view.title}, Fytmi`;
    const inside = path === '/goal';
    cameFrom = inside ? history.state?.from ?? cameFrom : path + location.search; // kept with the page, so it is still there after a reload
    me.href = inside ? cameFrom : '/goal';
    me.setAttribute('aria-label', inside ? 'Close' : 'Goal and me');
    me.replaceChildren(inside ? icon('close') : faces[1]);
    banner.replaceChildren(...(state.mode === 'example' ? [h('div', { class: 'banner' }, h('span', {}, 'Example data for a made-up person.'), h('button', { type: 'button', class: 'btn', onclick: async () => { try { await api('POST', '/api/mode', { mode: 'mine' }); go('/'); } catch (e) { toast(e.message); } } }, 'Go to my own log'))] : []));
    if (move) { main.focus({ preventScroll: true }); scrollTo(0, 0); }
    dress(() => {
      light(spot);
      if (opened) enter(main, { way: spot < (place ?? -1) ? -1 : 1 }); else settle(main, before, { news: !fresh });
    });
    hold(opened ? 900 : 700, 'agent'); // what the agent does next waits until this has played
    place = spot;
    document.body.style.setProperty('--screen', spot); // the wall behind the glass moves on a little
  } catch (e) {
    if (mine !== job) return;
    seen = ''; // so it is drawn as soon as there is an answer again
    if (e.out) { drawn = ''; return; } // it says so itself, and what you typed stays
    if (fresh || !main.children.length) { drawn = ''; main.replaceChildren(h('div', { class: 'view' }, h('h1', {}, 'This page didn’t load'), h('p', {}, e.message), h('div', {}, h('button', { class: 'btn', onclick: () => show({ fresh: true }) }, 'Try again')))); }
    else toast(e.message);
  }
}

let waiting = null;
let must = false;
let yours = false; // it shows something you did yourself
function refresh({ ifNew = false } = {}) {
  if (agent.hides()) return;
  must ||= !ifNew;
  yours ||= youSaved();
  clearTimeout(waiting);
  waiting = setTimeout(() => { show({ ifNew: !must }); must = yours = false; }, Math.max(60, holdLeft({ yours })));
}

document.getElementById('app').append(
  lens(h('nav', { class: 'nav', 'aria-label': 'Main' }, h('a', { class: 'brand', href: '/', 'aria-label': 'Fytmi' }, logo()), h('ul', { class: 'marked' }, marker, links),
    h('div', { class: 'nav-account' }, faces[0], who, h('button', { type: 'button', onclick: () => logOut().catch((e) => toast(e.message)) }, 'Log out')))),
  h('div', { class: 'page' }, main, me), agent.panel, agent.opener);
main.before(banner);

// The menu changes shape with the window, and the marker goes with it.
new ResizeObserver(() => { if (place != null) { delete marker.dataset.set; light(place); } }).observe(marker.parentElement);
const brand = document.querySelector('.brand .logo');
setTimeout(() => pullUps(brand, 2), 250);
brand.parentElement.addEventListener('pointerenter', () => pullUps(brand));

document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href^="/"]');
  if (!a || a.target || e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || a.hasAttribute('download')) return;
  e.preventDefault();
  go(a.getAttribute('href'));
});
addEventListener('scroll', () => main.classList.toggle('scrolled', scrollY > 10), { passive: true }); // the bar at the top covers what goes by under it
addEventListener('popstate', () => show({ fresh: true }));
addEventListener('pageshow', (e) => { if (e.persisted) show({ ifNew: true }); }); // back to a page the browser kept, maybe from before you logged out

/* Live updates. Only the tab you are looking at listens: a browser allows six open connections, so six listening tabs would block all of them. */
let events = null;
let dropped = false;
const update = (how) => { refresh(how); agent.load().catch(() => {}); };
function listen() {
  events?.close();
  events = null;
  if (document.hidden) { dropped = true; return; }
  const stream = events = new EventSource('/api/events');
  events.onmessage = () => update({ ifNew: true }); // often it's what this page saved itself, and drawing that again would cut off the numbers that are rolling
  // Closed for good means it was refused: you logged out somewhere else. Asking for the screen again finds out.
  events.onerror = () => { dropped = true; if (stream.readyState === EventSource.CLOSED && stream === events) show({ ifNew: true }); };
  events.onopen = () => { if (dropped) { dropped = false; update({ ifNew: true }); } };
}

/* Online, a connection that stays open would use up the site's allowance. The page asks now and then instead, only while you are looking,
   and it stops when you haven't touched it for a while, so the database can go to sleep. */
const EVERY = 30000;
const IDLE = 5 * 60000;
let timer = null;
let asking = false;
let touched = Date.now();
async function look() {
  clearTimeout(timer);
  if (document.hidden || asking || Date.now() - touched > IDLE) return;
  asking = true;
  try {
    const { version } = await api('GET', '/api/version'); // a login that ended is dealt with in there
    if (seen !== null && version !== seen) { seen = version; update({ ifNew: true }); }
  } catch { /* no connection: next time */ } finally { asking = false; }
  timer = setTimeout(look, EVERY);
}
if (online) {
  tellZone();
  const back = () => { if (document.hidden) return; tellZone(); touched = Date.now(); look(); };
  document.addEventListener('visibilitychange', back);
  for (const type of ['focus', 'online']) addEventListener(type, back);
  for (const type of ['pointerdown', 'keydown', 'scroll']) addEventListener(type, () => { const slept = Date.now() - touched > IDLE; touched = Date.now(); if (slept) look(); }, { passive: true, capture: true });
  addEventListener('saved', () => update({ ifNew: true }));
  addEventListener('logged-in', () => { look(); refresh(); });
  timer = setTimeout(look, EVERY);
} else {
  document.addEventListener('visibilitychange', listen);
  addEventListener('logged-in', () => { listen(); refresh(); }); // again, after being logged out in the middle of typing
  listen();
}

startEffects();
show({ fresh: true });
agent.load().catch(() => {});
