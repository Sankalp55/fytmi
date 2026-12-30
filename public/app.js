// Frame, navigation and live updates. Each screen is a file in views/ with title, load(ctx) and render(data, ctx).
import { h, api, logo, setUnits, setLog, toast, youSaved } from './lib/ui.js';
import { createAgent } from './agent.js';
import { snapshot, setMoment, enter, settle, hold, holdLeft, moveMarker } from './lib/motion.js';
import { pullUps } from './lib/lifter.js';
import { startEffects } from './lib/effects.js';
import today from './views/today.js';
import workouts from './views/workouts.js';
import food from './views/food.js';
import body from './views/body.js';
import photos from './views/photos.js';
import progress from './views/progress.js';
import goal from './views/goal.js';

const VIEWS = { '/': today, '/workouts': workouts, '/food': food, '/body': body, '/photos': photos, '/progress': progress, '/goal': goal };
const NAV = [['/', 'Today'], ['/workouts', 'Workouts'], ['/food', 'Food'], ['/body', 'Body'], ['/photos', 'Photos'], ['/progress', 'Progress'], ['/goal', 'Goal and me']];

const main = h('main', { id: 'main', class: 'main', tabindex: -1 });
const banner = h('div', { class: 'banner-slot' });
const links = NAV.map(([href, name]) => h('li', {}, h('a', { href }, name)));
const marker = h('li', { class: 'nav-marker', role: 'presentation' });
const agent = createAgent({ changed: () => refresh({ ifNew: true }) });
let state = null;
let job = 0;
let drawn = ''; // what the screen shows now
let place = null; // which menu item it is
let shown = null; // and which screen

const ctx = (fresh) => ({ state, fresh, params: new URLSearchParams(location.search), go, refresh, ask: agent.ask, tell: state.agent.available ? agent.tell : null });

function go(to, { replace } = {}) {
  history[replace ? 'replaceState' : 'pushState'](null, '', to);
  return show({ fresh: true, move: !replace });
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
    setLog(state.mode);
    setUnits(state.profile.units);
    // Until there is a goal, Today is the setup screen.
    const view = path === '/' && !state.ready ? goal : VIEWS[path];
    const c = ctx(fresh);
    const data = await view.load(c);
    if (mine !== job) return;
    const now = JSON.stringify([{ ...next, agent: { ...next.agent, busy: null } }, data]); // the agent being done changes nothing on the screen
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
    links.forEach((li, i) => { const a = li.firstChild; if (NAV[i][0] === path) { a.setAttribute('aria-current', 'page'); if (fresh) a.scrollIntoView({ block: 'nearest', inline: 'center' }); } else a.removeAttribute('aria-current'); });
    banner.replaceChildren(...(state.mode === 'example' ? [h('div', { class: 'banner' }, h('span', {}, 'You’re looking at example data for a made-up person.'), h('button', { class: 'btn main-action', onclick: async () => { try { await api('POST', '/api/mode', { mode: 'mine' }); go('/'); } catch (e) { toast(e.message); } } }, 'Go to my own log'))] : []));
    if (move) { main.focus({ preventScroll: true }); scrollTo(0, 0); }
    dress(() => {
      moveMarker(marker, links[spot].firstChild);
      if (opened) enter(main, { way: spot < (place ?? -1) ? -1 : 1 }); else settle(main, before, { news: !fresh });
    });
    hold(opened ? 900 : 700, 'agent'); // what the agent does next waits until this has played
    place = spot;
  } catch (e) {
    if (mine !== job) return;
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
  h('nav', { class: 'nav', 'aria-label': 'Main' }, h('a', { class: 'brand', href: '/', 'aria-label': 'Fytmi' }, logo()), h('ul', { class: 'marked' }, marker, links)),
  h('div', { style: { 'min-width': 0 } }, main), agent.panel, agent.opener);
main.before(banner);

// The menu changes shape with the window, and the marker goes with it.
new ResizeObserver(() => { const a = links[place]?.firstChild; if (a) { delete marker.dataset.set; moveMarker(marker, a); } }).observe(marker.parentElement);
const brand = document.querySelector('.brand .logo');
setTimeout(() => pullUps(brand, 2), 250);
brand.parentElement.addEventListener('pointerenter', () => pullUps(brand));

document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href^="/"]');
  if (!a || e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || a.hasAttribute('download')) return;
  e.preventDefault();
  go(a.getAttribute('href'));
});
addEventListener('popstate', () => show({ fresh: true }));

/* Live updates. Only the tab you are looking at listens: a browser allows six open connections, so six listening tabs would block all of them. */
let events = null;
let dropped = false;
const update = (how) => { refresh(how); agent.load().catch(() => {}); };
function listen() {
  events?.close();
  events = null;
  if (document.hidden) { dropped = true; return; }
  events = new EventSource('/api/events');
  events.onmessage = () => update({ ifNew: true }); // often it's what this page saved itself, and drawing that again would cut off the numbers that are rolling
  events.onerror = () => { dropped = true; };
  events.onopen = () => { if (dropped) { dropped = false; update({ ifNew: true }); } };
}
document.addEventListener('visibilitychange', listen);
listen();

startEffects();
show({ fresh: true });
agent.load().catch(() => {});
