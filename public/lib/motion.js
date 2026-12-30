// Motion for the whole app. One idea: things have weight. They travel, land and settle.
// Two moments only: enter() when you open a screen, settle() after something changed. A redraw that changes nothing moves nothing.
// Nothing here changes what the page says: the text is right from the first frame, and with less motion asked for, nothing moves at all.

const calm = matchMedia('(prefers-reduced-motion: reduce)');
/** True when nothing should move: the Mac asks for less motion, or this tab isn't on the screen. */
export const still = () => calm.matches || document.hidden;

/** Where a spring is at `t`, from 0 to 1. `bounce` is how often it swings past, `grip` how fast that dies down. */
const spring = (grip, bounce) => { const w = bounce * 2 * Math.PI; return (t) => (t >= 1 ? 1 : 1 - Math.exp(-grip * t) * (Math.cos(w * t) + (grip / w) * Math.sin(w * t))); };
export const SPRING = { land: spring(6.5, 1), hop: spring(5, 1.6) };
/** The same as a CSS easing. An older browser that has no linear() gets a curve that comes close. */
const css = (at, close) => (globalThis.CSS?.supports('transition-timing-function', 'linear(0, 1)') ? `linear(${Array.from({ length: 41 }, (_, i) => at(i / 40).toFixed(4)).join(',')})` : close);
/** out: slows to a stop. land: heavy, passes its place by a hair. hop: light and springy. leave: speeds up, for things going away. */
export const EASE = { out: 'cubic-bezier(.2, .8, .2, 1)', land: css(SPRING.land, 'cubic-bezier(.3, 1.2, .5, 1)'), hop: css(SPRING.hop, 'cubic-bezier(.3, 1.5, .5, 1)'), leave: 'cubic-bezier(.5, 0, .9, .4)' };

/** el.animate() with the app's defaults. Gives null when nothing should move, so use play(...)?.finished. */
export function play(el, frames, { ms = 320, delay = 0, ease = EASE.out, ...more } = {}) {
  if (!el || still()) return null;
  return el.animate(frames, { duration: ms, delay, easing: ease, fill: 'backwards', ...more });
}

/** Runs `then` when an animation is over, however it ends, or at once when there is none. */
export const after = (a, then) => { if (a) a.onfinish = a.oncancel = then; else then(); };

/* ---- which moment this is. Charts ask when they are made, because they draw a little later ---- */
let now = 'still';
/** 'enter' for a screen you just opened, 'change' for a redraw, 'still' for no motion. */
export const moment = () => (still() ? 'still' : now);
export const setMoment = (m) => { now = m; for (const el of waiting.keys()) if (!el.isConnected) { seen.unobserve(el); waiting.delete(el); } }; // what left the page before it was seen

/** Holds animations at their first frame until the element can be seen, then runs them. Leave out what is null. */
const waiting = new Map();
const seen = new IntersectionObserver((list) => { for (const e of list) if (e.isIntersecting) release(e.target); }, { rootMargin: '0px' });
function release(el) { seen.unobserve(el); waiting.get(el)?.forEach((a) => { if (a.playState === 'paused') a.play(); }); waiting.delete(el); }
export function whenSeen(el, animations) {
  const list = [animations].flat(Infinity).filter(Boolean);
  if (!list.length) return;
  list.forEach((a) => a.pause());
  waiting.set(el, [...(waiting.get(el) ?? []), ...list]);
  seen.observe(el);
}
addEventListener('beforeprint', () => [...waiting.keys()].forEach((el) => { waiting.get(el).forEach((a) => a.finish()); waiting.delete(el); }));

/* ---- a layer over the page for things in flight ---- */
function layer() {
  let el = document.querySelector('.fx');
  if (!el) { el = document.createElement('div'); el.className = 'fx'; el.setAttribute('aria-hidden', 'true'); document.body.append(el); }
  return el;
}
const middle = (el) => { const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; };

/** A puff of chalk at a point on the screen, as when a weight lands. */
export function chalk(x, y, { color = '#AEB6BB', count = 14, reach = 46 } = {}) {
  if (still()) return;
  const box = layer();
  for (let i = 0; i < count; i++) {
    const p = document.createElement('i');
    p.className = 'fx-chalk';
    const size = 3 + Math.random() * 6;
    const angle = Math.PI * (1.05 + (i + Math.random()) / count * 0.9); // a low fan, up and to both sides
    const far = reach * (0.45 + Math.random() * 0.75);
    Object.assign(p.style, { left: `${x}px`, top: `${y}px`, width: `${size}px`, height: `${size}px`, background: color });
    box.append(p);
    const dx = Math.cos(angle) * far * 1.3;
    const dy = Math.sin(angle) * far;
    const a = play(p, [{ transform: 'translate(-50%,-50%) scale(.4)', opacity: 0.9 }, { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) scale(1)`, opacity: 0.55, offset: 0.45 }, { transform: `translate(calc(-50% + ${dx * 1.25}px), calc(-50% + ${dy + 16}px)) scale(1.5)`, opacity: 0 }], { ms: 520 + Math.random() * 380 });
    after(a, () => p.remove());
  }
}

/** Throws a small coloured peg from one element to another, in an arc. Resolves when it lands, at once when nothing moves. */
export function fly(from, to, { color = '#14181B', ms = 460 } = {}) {
  if (still() || !from || !to) return Promise.resolve();
  const [x0, y0] = middle(from);
  const [x1, y1] = middle(to);
  const peg = document.createElement('i');
  peg.className = 'fx-peg';
  peg.style.background = color;
  layer().append(peg);
  const top = Math.min(y0, y1) - Math.min(120, 30 + Math.abs(x1 - x0) * 0.12);
  const frames = Array.from({ length: 21 }, (_, i) => {
    const t = i / 20;
    const u = 1 - t;
    const x = x0 * u + x1 * t;
    const y = y0 * u * u + 2 * top * u * t + y1 * t * t;
    return { transform: `translate(${x}px, ${y}px) translate(-50%, -50%) rotate(${(x1 < x0 ? -1 : 1) * 360 * t}deg) scale(${1 + Math.sin(Math.PI * t) * 0.5})` };
  });
  const a = play(peg, frames, { ms, ease: 'cubic-bezier(.35, .1, .5, 1)', fill: 'both' });
  return new Promise((done) => { after(a, () => { peg.remove(); done(); }); });
}

/* ---- waiting for something in flight before the screen redraws ---- */
const until = { you: 0, agent: 0 };
/** Asks the next redraw to wait this long, so that what lands and what changes are one event. What the agent does never holds up what you do. */
export const hold = (ms, by = 'you') => { if (!still()) until[by] = Math.max(until[by], performance.now() + ms); };
export const holdLeft = ({ yours = false } = {}) => Math.max(0, (yours ? until.you : Math.max(until.you, until.agent)) - performance.now());

/* ---- numbers ---- */
const DIGITS = /\d[\d,]*(?:\.\d+)?/g;
/** For each character of `text`, the digit it had before, counted from the decimal point. A place it did not have is -1, and rolls in from blank. */
function digitsBefore(text, old) {
  const olds = [...(old ?? '').matchAll(DIGITS)].map((m) => m[0].replaceAll(',', ''));
  const out = Array(text.length).fill(null);
  let k = 0;
  for (const m of text.matchAll(DIGITS)) {
    const [whole, part = ''] = (olds[k++] ?? '').split('.');
    const dot = m[0].indexOf('.') < 0 ? m[0].length : m[0].indexOf('.');
    const shorter = m[0].slice(0, dot).replaceAll(',', '').length < whole.length; // 137 without its 1 would read as 37, so all of it starts blank
    let place = 0;
    for (let i = dot - 1; i >= 0; i--) if (m[0][i] !== ',') out[m.index + i] = shorter ? -1 : Number(whole[whole.length - 1 - place++] ?? -1);
    for (let i = dot + 1; i < m[0].length; i++) out[m.index + i] = shorter ? -1 : Number(part[i - dot - 1] ?? -1);
  }
  return out;
}
const firstNumber = (t) => Number((t ?? '').match(DIGITS)?.[0].replaceAll(',', '') ?? NaN);
/**
 * Rolls the digits in an element into place like the dials of a scale. `old` is the text it had before; without it the dials spin up.
 * The real text stays in the page the whole time (see-through), so its width, screen readers and copying are not affected.
 * Gives the animations, so they can wait for whenSeen.
 */
export function roll(el, old, { ms = 620, delay = 0 } = {}) {
  if (!el || still()) return [];
  const node = [...el.childNodes].find((n) => n.nodeType === 3 && /\d/.test(n.data));
  if (!node || el.querySelector(':scope > .roll') || (old != null && old === el.textContent)) return [];
  const text = node.data;
  const before = digitsBefore(text, old);
  const down = old != null && firstNumber(text) < firstNumber(old);
  const box = el.getBoundingClientRect();
  if (!box.width) return [];
  const range = document.createRange();
  const over = document.createElement('span');
  over.className = 'roll';
  over.setAttribute('aria-hidden', 'true');
  const moves = [];
  let order = 0;
  [...text].forEach((c, i) => {
    if (c === ' ' || c === '\u00a0') return;
    range.setStart(node, i); range.setEnd(node, i + 1);
    const r = range.getBoundingClientRect();
    const cell = document.createElement('i');
    Object.assign(cell.style, { left: `${r.x - box.x}px`, top: `${r.y - box.y}px`, width: `${r.width}px`, height: `${r.height}px`, 'line-height': `${r.height}px` });
    over.append(cell);
    if (!/\d/.test(c)) { cell.dataset.c = c; return; }
    cell.className = 'dial';
    const to = Number(c);
    const from = old == null ? (to + 7 - Math.min(order, 2) * 2 + 10) % 10 : before[i];
    const steps = from < 0 ? 1 : down ? (from - to + 10) % 10 : (to - from + 10) % 10;
    const strip = from < 0 ? ['', to] : Array.from({ length: steps + 1 }, (_, s) => (down ? from - s + 10 : from + s) % 10);
    cell.dataset.c = strip.join('\n');
    order += 1;
    if (steps) moves.push([cell, steps, r.height, order]);
  });
  if (!moves.length) return [];
  el.classList.add('rolling');
  el.append(over);
  // It goes past its place by the same hair however far it came, or the top of the digit would be cut off.
  const list = moves.map(([cell, steps, tall, n]) => play(cell, [{ '--roll': '0px', easing: 'cubic-bezier(.25, .6, .3, 1)' }, { '--roll': `${-(steps + 0.05) * tall}px`, offset: 0.78, easing: 'ease-in-out' }, { '--roll': `${-steps * tall}px` }], { ms: ms + n * 70, delay, ease: 'linear', fill: 'both' }));
  let left = list.length;
  const over1 = () => { if (--left === 0) { over.remove(); el.classList.remove('rolling'); } };
  list.forEach((a) => after(a, over1));
  return list;
}

/* ---- what the screen shows, so a redraw can start from it ---- */
const NUMBERS = '.huge, .big, .num, .food-left strong, .body-measures strong, .photos-weight';
const BLOCKS = '.view > *, .view > * > .card, [data-id]';
const nameOf = (b) => b.dataset.id ?? b.getAttribute('aria-label') ?? b.querySelector('h1, h2, h3')?.textContent ?? '';
/** Elements by a name that survives a redraw: the entry or section they are in, and their place in it. */
function named(root, selector) {
  const count = new Map();
  return new Map([...root.querySelectorAll(selector)].map((el) => {
    const home = (selector === BLOCKS ? el.parentElement : el).closest('[data-id], section, .card, .view');
    const base = `${home && !home.matches('.view') ? nameOf(home) : ''}|${el.dataset.id ?? el.getAttribute('aria-label') ?? el.classList[0] ?? el.tagName}`;
    const n = count.get(base) ?? 0;
    count.set(base, n + 1);
    return [`${base}|${n}`, el];
  }));
}
const fills = (root) => new Map([...named(root, '.meter[aria-label], .food-bar')].map(([k, el]) => [k, el.firstElementChild]));
const share = (i) => { const r = i.getBoundingClientRect().width / (i.parentElement.getBoundingClientRect().width || 1); return `${(r * 100).toFixed(2)}%`; };

/** What the screen shows now. Take it just before a redraw and give it to settle(). */
export function snapshot(root) {
  if (still() || !root.firstChild) return null;
  return {
    numbers: new Map([...named(root, NUMBERS)].map(([k, el]) => [k, el.textContent])),
    fills: new Map([...fills(root)].map(([k, i]) => [k, share(i)])),
    blocks: new Map([...named(root, BLOCKS)].map(([k, el]) => [k, el.getBoundingClientRect().top])),
    plates: [...root.querySelectorAll('.plate')].map((p) => ({ loaded: p.classList.contains('loaded'), fill: p.firstElementChild ? p.firstElementChild.style.getPropertyValue('--fill') : 0 })),
    pegs: new Map([...root.querySelectorAll('.week-day')].map((d, i) => [i, new Set([...d.querySelectorAll('.week-bar i')].map((p) => p.className))])),
  };
}

/** A small dip, as when something heavy is put down on it. */
export const thud = (el, far = 4) => play(el, [{ transform: 'none' }, { transform: `translateY(${far}px)`, offset: 0.22, easing: EASE.hop }, { transform: 'none' }], { ms: 520, ease: 'ease-out', composite: 'add', fill: 'none' });

/** After a redraw: moves what is somewhere else, rolls what has another number, and lets new entries land. Without `news` what comes into view isn't new, such as older weigh-ins. */
export function settle(root, before, { news = true } = {}) {
  if (!before || still()) return;
  const rows = named(root, BLOCKS);
  const shift = new Map();
  for (const [k, el] of rows) if (before.blocks.has(k)) shift.set(el, before.blocks.get(k) - el.getBoundingClientRect().top);
  for (const [k, el] of rows) {
    if (!before.blocks.has(k)) { if (news && el.dataset.id) arrive(el); continue; }
    const holder = el.parentElement.closest(BLOCKS);
    const by = shift.get(el) - (shift.get(holder) ?? 0);
    if (Math.abs(by) > 1 && Math.abs(by) < 900) play(el, [{ transform: `translateY(${by}px)` }, { transform: 'none' }], { ms: 420, ease: EASE.land });
  }
  const hit = new Set();
  for (const [k, el] of named(root, NUMBERS)) {
    const old = before.numbers.get(k);
    if (old == null || old === el.textContent) continue;
    roll(el, old);
    const card = el.matches('.huge, .big') && el.closest('.card');
    if (card && !hit.has(card)) { hit.add(card); thud(card); }
  }
  for (const [k, i] of fills(root)) { const old = before.fills.get(k); const to = share(i); if (old != null && old !== to) play(i, [{ width: old }, { width: to }], { ms: 700, ease: EASE.land }); }
  const plates = [...root.querySelectorAll('.plate')];
  let more = 0;
  if (plates.length === before.plates.length) plates.forEach((p, n) => {
    const was = before.plates[n];
    const is = p.classList.contains('loaded');
    if (is && !was.loaded) loadPlate(p, 120 + 110 * more++, { puff: true });
    else if (!is && was.loaded) play(p, [{ transform: 'none', background: '#F5317F' }, { transform: 'translateX(40px)', background: '#F5317F', opacity: 0, offset: 0.7 }, { transform: 'none', opacity: 0, offset: 0.71 }, {}], { ms: 520 });
    const i = p.firstElementChild;
    if (i && !was.loaded) play(i, [{ width: `calc(100% * ${was.fill || 0})` }, {}], { ms: 700, ease: EASE.land });
  });
  [...root.querySelectorAll('.week-day')].forEach((d, n) => d.querySelectorAll('.week-bar i').forEach((peg) => { if (before.pegs.get(n) && !before.pegs.get(n).has(peg.className)) dropPeg(peg, 80); }));
}

/** A new entry: the rows below make room, then it slides in and lands. */
export function arrive(el, { delay = 90 } = {}) {
  play(el, [{ transform: 'translateX(36px)', opacity: 0 }, { transform: 'none', opacity: 1 }], { ms: 520, delay, ease: EASE.land });
  play(el, [{ backgroundColor: 'var(--arrive, rgb(0 113 227 / .1))' }, { backgroundColor: 'var(--arrive, rgb(0 113 227 / .1))', offset: 0.4 }, {}], { ms: 1500, delay, ease: 'ease-out' });
}
const dropPeg = (peg, delay) => play(peg, [{ transform: 'translateY(-26px)', opacity: 0 }, { opacity: 1, offset: 0.25 }, { transform: 'none' }], { ms: 460, delay, ease: EASE.land });

/** One plate slides along the bar from its right end and hits the ones already there. */
function loadPlate(plate, delay, { puff = false } = {}) {
  const bar = plate.parentElement;
  const travel = bar.getBoundingClientRect().right - plate.getBoundingClientRect().right + 24;
  const ms = 300 + Math.min(200, travel * 0.22);
  const a = play(plate, [{ transform: `translateX(${travel}px)`, opacity: 0, zIndex: 2 }, { opacity: 1, offset: 0.18 }, { transform: 'none', opacity: 1, zIndex: 2 }], { ms, delay, ease: 'cubic-bezier(.3, .1, .25, 1)' });
  const knock = [...bar.children].slice(0, [...bar.children].indexOf(plate)).filter((p) => p.classList.contains('loaded')).slice(-3).reverse()
    .map((p, i) => play(p, [{ transform: 'none' }, { transform: `translateX(${-4 + i}px)`, offset: 0.25 }, { transform: 'none' }], { ms: 240, delay: delay + ms * 0.62 + i * 16, ease: 'ease-out', composite: 'add', fill: 'none' }));
  const dip = play(bar, [{ transform: 'none' }, { transform: 'translateY(2.5px)', offset: 0.3 }, { transform: 'none' }], { ms: 260, delay: delay + ms * 0.62, composite: 'add', fill: 'none' });
  if (puff && a) a.finished.then(() => { if (!plate.isConnected) return; const r = plate.getBoundingClientRect(); chalk(r.x + r.width / 2, r.top + 2, { count: 10, reach: 44 }); }, () => {});
  return { end: delay + ms, moves: [a, ...knock, dip] };
}

/** Loads the whole barbell, one plate after another, and then the part of the next one. */
function loadBar(bar) {
  const plates = [...bar.querySelectorAll('.plate')];
  const loaded = plates.filter((p) => p.classList.contains('loaded'));
  const gap = Math.min(110, 700 / Math.max(1, loaded.length));
  const moves = [];
  let end = 60;
  loaded.forEach((p, i) => { const r = loadPlate(p, 60 + i * gap, { puff: i === loaded.length - 1 }); moves.push(r.moves); end = r.end; });
  plates.forEach((p) => { const i = p.firstElementChild; if (i) moves.push(play(i, [{ width: '0px' }, {}], { ms: 620, delay: end - 80, ease: EASE.land })); });
  whenSeen(bar, moves);
  return end;
}

const GLASS = '.card, .prog-sheet, .goal-settings, .goal-preview';
/** Fades something in. A see-through box cuts the glass in it off from the wall behind, so the pieces of glass fade by themselves. */
function fade(el, how) {
  if (!el.matches(GLASS) && el.querySelector(GLASS)) for (const c of el.children) fade(c, how);
  else play(el, [{ opacity: 0 }, { opacity: 1 }], { ease: 'linear', ...how });
}

/**
 * A screen you just opened. The screens lie under each other in the order of the menu, so a screen further down comes in from below,
 * and `way` is 1, -1 or 0. What is lower on the page travels a bit further, which makes the whole thing feel heavy.
 */
export function enter(root, { way = 1 } = {}) {
  const view = root.querySelector('.view');
  if (!view || still()) return;
  [...view.children].slice(0, 7).forEach((el, i) => {
    if (!way) return;
    play(el, [{ transform: `translateY(${way * (22 + i * 16)}px)` }, { transform: 'none' }], { ms: 480, ease: EASE.out });
    fade(el, { ms: 168 });
  });
  const bar = view.querySelector('.barbell');
  const loaded = bar && loadBar(bar);
  view.querySelectorAll('.huge, .big').forEach((el) => whenSeen(el, roll(el, null, { ms: loaded && el.closest('.card')?.contains(bar) ? Math.max(500, loaded - 100) : 560, delay: 60 })));
  view.querySelectorAll('.meter[aria-label] > i, .food-bar > i').forEach((i) => { const n = [...i.closest('section, .card').querySelectorAll('.meter > i, .food-bar > i')].indexOf(i); whenSeen(i.parentElement, play(i, [{ width: '0%' }, {}], { ms: 760, delay: 120 + n * 80, ease: EASE.land })); });
  view.querySelectorAll('.week').forEach((w) => whenSeen(w, [...w.querySelectorAll('.week-bar i')].map((peg, n) => dropPeg(peg, 80 + n * 34))));
}

/* ---- the marker behind the menu item you are on ---- */
/** Puts the marker on `to`. On the way it gets a little longer, as anything elastic does when it's pulled. */
export function moveMarker(marker, to) {
  const was = marker.dataset.set && { x: marker.offsetLeft, y: marker.offsetTop, w: marker.offsetWidth, h: marker.offsetHeight };
  const is = { x: to.offsetLeft, y: to.offsetTop, w: to.offsetWidth, h: to.offsetHeight };
  if (!is.w) return;
  const css = (b) => ({ left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px` });
  Object.assign(marker.style, css(is));
  marker.dataset.set = '1';
  if (!was || (was.x === is.x && was.y === is.y)) return;
  const more = (d) => Math.min(18, Math.abs(d) * 0.2);
  const [sx, sy] = [more(is.x - was.x), more(is.y - was.y)];
  const between = { x: was.x + (is.x - was.x) * 0.62 - sx / 2, y: was.y + (is.y - was.y) * 0.62 - sy / 2, w: (was.w + is.w) / 2 + sx, h: (was.h + is.h) / 2 + sy };
  play(marker, [{ ...css(was), easing: 'cubic-bezier(.45, 0, .8, .7)' }, { ...css(between), offset: 0.3, easing: EASE.land }, css(is)], { ms: 440, ease: 'linear' });
}
