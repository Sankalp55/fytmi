// How the controls move: dialogs, messages, choices and parts of a form. At the end, what follows the pointer on every screen.
import { play, still, thud, EASE, after } from './motion.js';

const make = (tag, cls) => { const el = document.createElement(tag); el.className = cls; el.setAttribute('aria-hidden', 'true'); return el; };
const between = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
/** Runs once when an animation is over, however it ends. Runs at once when nothing moves. */
/** Something on its way out is only a picture: it can't be reached, and it lends its names to nobody. */
function husk(el) {
  el.inert = true;
  el.setAttribute('aria-hidden', 'true');
  for (const x of el.querySelectorAll('[id], [name]')) { x.removeAttribute('id'); x.removeAttribute('name'); }
}

/* ---- dialogs ---- */
let pressed = null; // the last thing you pressed. Safari doesn't give a pressed button the focus, so the focus can't tell.
addEventListener('pointerdown', (e) => { const el = e.target.closest?.('button, a, label'); pressed = el && { el, x: e.clientX, y: e.clientY }; }, true);
addEventListener('keydown', () => { pressed = null; }, true);

/** What a dialog that opens now comes out of: {el, box, x, y}, or null. */
export function origin() {
  const focus = document.activeElement;
  const from = pressed?.el.isConnected ? pressed : focus && focus !== document.body && focus.id !== 'main' ? { el: focus } : null;
  return from && { ...from, box: from.el.getBoundingClientRect() };
}

const sheet = matchMedia('(max-width: 760px)'); // as in styles.css, where a dialog sits on the bottom edge
const LANDED = 'perspective(1400px) translate(0px, 0px) rotateX(0deg) rotateY(0deg) scale(1)';
/** How the dialog looks while it is still in the button: small, in its place, and turned away on the side it hangs from. */
function inButton(box, from) {
  if (sheet.matches) return 'translateY(100%)';
  if (!from) return 'perspective(1400px) translate(0px, 48px) rotateX(-12deg) rotateY(0deg) scale(.86)';
  const now = from.el.isConnected && from.el.getBoundingClientRect();
  const b = now && now.width ? now : from.box; // the screen may have been redrawn since
  const row = b.width > 240 && from.x != null; // out of a whole row, it comes from where you pressed
  const dx = (row ? from.x : b.x + b.width / 2) - (box.x + box.width / 2);
  const dy = b.y + b.height / 2 - (box.y + box.height / 2);
  const turn = (d, far) => (between(d / far, -1, 1) * 18).toFixed(1);
  return `perspective(1400px) translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) rotateX(${turn(-dy, innerHeight / 2)}deg) rotateY(${turn(dx, innerWidth / 2)}deg) scale(${between(b.width / box.width, 0.16, 0.4).toFixed(3)})`;
}

/** Lets a dialog that was just opened grow out of what opened it. Its parts follow in three beats. */
export function growDialog(d, from) {
  if (still()) return;
  play(d, [{ transform: inButton(d.getBoundingClientRect(), from), opacity: sheet.matches ? 1 : 0 }, { opacity: 1, offset: 0.16 }, { transform: sheet.matches ? 'translateY(0)' : LANDED }], { ms: 480, ease: EASE.land });
  const body = d.querySelector('.dialog-body');
  const parts = [...(body.children.length === 1 ? body.firstElementChild : body).children];
  const last = parts.findLast((p) => p.matches('.actions'));
  const beat = (el, n) => play(el, [{ transform: `translateY(${14 + n * 8}px)`, opacity: 0 }, { opacity: 1, offset: 0.3 }, { transform: 'none' }], { ms: 380, delay: n * 65, ease: EASE.land });
  beat(d.querySelector('.dialog-head'), 0);
  for (const p of parts) beat(p, p === last ? 2 : 1);
}

const DIM = 260; // how long the page takes to go dark, as in controls.css
/**
 * Closes a dialog. For the app it is closed at once: the focus goes back, `close` is sent and the page can be used.
 * What you still see is the closed dialog on its way back to the button. `wait` keeps it in place that long first, for its tick.
 */
export function closeDialog(d, { from, opened, wait = 0 }) {
  const shut = () => HTMLDialogElement.prototype.close.call(d);
  if (still()) { shut(); return; }
  const { transform, opacity } = getComputedStyle(d);
  d.getAnimations().forEach((a) => a.cancel());
  const to = inButton(d.getBoundingClientRect(), from);
  // On top of another dialog it has to stay in the layer that dialogs are in.
  const open = [...document.querySelectorAll('dialog[open]')];
  const over = open.length > 1 && open.at(-1) === d;
  d.classList.add('leaving'); // before it closes, so it never blinks
  // The form is still read when `close` is sent, just after this, so its names stay until then.
  d.addEventListener('close', () => husk(d), { once: true });
  shut();
  d.inert = true;
  const dark = make('div', 'scrim');
  d.before(dark);
  if (over) for (const el of [dark, d]) { el.popover = 'manual'; el.showPopover(); }
  // The second click of a double-click on Save must not land on the page.
  dark.classList.toggle('catching', wait > 0);
  if (wait) setTimeout(() => dark.classList.remove('catching'), wait);
  const how = { ms: sheet.matches ? 240 : 210, delay: wait, ease: EASE.leave, fill: 'both' };
  play(dark, [{ opacity: Math.min(1, (performance.now() - opened) / DIM) }, { opacity: 0 }], { ...how, ease: 'ease-out' });
  after(play(d, [{ transform: transform === 'none' ? (sheet.matches ? 'translateY(0)' : LANDED) : transform, opacity }, { opacity: 1, offset: 0.75 }, { transform: to, opacity: sheet.matches ? 1 : 0 }], how), () => {
    d.remove();
    dark.remove();
    if (from?.el.isConnected && !sheet.matches) thud(from.el, 2);
  });
}

/** Shows that a button is busy. It keeps its width while a spinner stands in for its words. */
export function busy(button, on) {
  button.style.minWidth = on ? `${button.offsetWidth}px` : '';
  button.classList.toggle('busy', on);
  if (on && pressed?.el !== button) play(button, [{ scale: 1 }, { scale: 0.96 }, { scale: 1 }], { ms: 180 }); // Enter presses it too
}
export const TICK = 200;
/** Draws a tick in place of the button's words and gives how long that takes. */
export function drawTick(button) {
  if (still()) return 0;
  button.classList.add('done');
  return TICK;
}
/** On a narrow window a message comes up where the dialog still is, so it waits this long for it to go. */
export const goneIn = () => (sheet.matches ? 200 : 0);
/** The dialog says no, as a head does. A sheet stays put, because its sides are the sides of the window: what is on it moves. */
export function shake(d) {
  for (const el of sheet.matches ? d.children : [d]) {
    el.getAnimations().forEach((a) => { if (a.id === 'shake') a.cancel(); });
    play(el, [0, -9, 8, -6, 4, -2, 0].map((x) => ({ transform: `translateX(${x}px)` })), { ms: 380, ease: 'linear', composite: 'add', id: 'shake' });
  }
}

/* ---- messages at the bottom ---- */
export const springUp = (el, delay = 0) => play(el, [{ transform: 'translateY(72px) scale(.92)', opacity: 0 }, { opacity: 1, offset: 0.2 }, { transform: 'none' }], { ms: 560, delay, ease: EASE.hop });
export function dropDown(el) {
  if (el.inert) return; // already on its way
  husk(el);
  after(play(el, [{}, { opacity: 1, offset: 0.55 }, { transform: 'translateY(76px) scale(.96)', opacity: 0 }], { ms: 190, ease: EASE.leave, fill: 'both' }), () => el.remove());
}
/** The line under a message that shows how long Undo is still there. run() fills it up again and lets it run down for `ms`. */
export function countdown(el, ms) {
  const line = make('i', 'toast-line');
  let a = null;
  const run = () => {
    const left = a ? new DOMMatrix(getComputedStyle(line).transform).a : 1;
    a?.cancel();
    a = play(line, [{ transform: `scaleX(${left})` }, { transform: 'scaleX(1)', offset: left < 1 ? 160 / ms : 0 }, { transform: 'scaleX(0)' }], { ms, ease: 'linear', fill: 'both' });
    if (!a) line.remove(); else if (!line.isConnected) el.append(line);
  };
  return { run, stop: () => a?.pause() };
}

/* ---- one choice from a few: the marker slides ---- */
const slides = new Map(); // by the name of the choice, because a screen may be redrawn on the way
const SLIDE = 440;
const inside = (el, box) => { const [a, b] = [el.getBoundingClientRect(), box.getBoundingClientRect()]; return { x: a.x - b.x, y: a.y - b.y, w: a.width, h: a.height }; };

/** Moves the marker to choice number `to`, from number `from` or from where it is now. */
export function slideChoice(box, name, from, to) {
  if (still()) return;
  const way = box.querySelector('.choice-marker');
  const start = way ? inside(way, box) : box.children[from] && inside(box.children[from], box);
  slides.set(name, { start, to, began: performance.now() });
  runSlide(box, name);
}
/** The same choice, drawn again by a redraw: the marker goes on from where it was. */
export function resumeSlide(box, name, at) {
  const s = slides.get(name);
  if (s && s.to === at && performance.now() - s.began < SLIDE) queueMicrotask(() => { if (box.isConnected) runSlide(box, name); });
}
/**
 * The marker is a window onto the same row with every choice picked, so words change colour exactly where it passes over them.
 * It is there only while it moves.
 */
function runSlide(box, name) {
  const { start, to, began } = slides.get(name);
  const labels = [...box.children].filter((l) => l.matches('label'));
  const is = inside(labels[to], box);
  if (!is.w) return;
  const was = start ?? { x: is.x + is.w * 0.1, y: is.y + is.h * 0.1, w: is.w * 0.8, h: is.h * 0.8 };
  box.querySelector('.choice-marker')?.remove();
  box.classList.remove('sliding');
  box.classList.add('steady'); // no colour may be on its way to another one while it is read
  const on = getComputedStyle(labels[to].lastElementChild);
  const off = getComputedStyle(labels[to ? 0 : 1]?.lastElementChild ?? box);
  const marker = make('i', 'choice-marker');
  Object.assign(marker.style, { background: on.backgroundColor, borderColor: on.borderTopColor, color: on.color, borderRadius: on.borderRadius });
  const row = make('i', 'choice-row');
  for (const l of labels) {
    const at = inside(l, box);
    const copy = make('i', 'choice');
    Object.assign(copy.style, { left: `${at.x}px`, top: `${at.y}px`, width: `${at.w}px`, height: `${at.h}px` });
    copy.append(l.lastElementChild.cloneNode(true));
    row.append(copy);
  }
  marker.append(row);
  for (const [k, v] of [['--off', off.backgroundColor], ['--off-line', off.borderTopColor], ['--off-ink', off.color]]) box.style.setProperty(k, v);
  box.classList.add('sliding');
  box.append(marker);
  // On the way it gets longer, as anything elastic does when it's pulled.
  const more = (d) => Math.min(26, Math.abs(d) * 0.22);
  const [sx, sy] = [more(is.x - was.x), more(is.y - was.y)];
  const mid = { x: was.x + (is.x - was.x) * 0.62 - sx / 2, y: was.y + (is.y - was.y) * 0.62 - sy / 2, w: (was.w + is.w) / 2 + sx, h: (was.h + is.h) / 2 + sy };
  const go = (el, css) => {
    const a = play(el, [{ ...css(was), easing: 'cubic-bezier(.45, 0, .8, .7)' }, { ...css(mid), offset: 0.3, easing: EASE.land }, css(is)], { ms: SLIDE, ease: 'linear', fill: 'both' });
    if (a) a.currentTime = performance.now() - began;
    return a;
  };
  go(row, (b) => ({ left: `${-b.x}px`, top: `${-b.y}px` }));
  after(go(marker, (b) => ({ left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px` })), () => {
    if (!marker.isConnected) return; // another slide took over
    marker.remove();
    box.classList.remove('sliding', 'steady');
  });
}

/* ---- parts of a form that come and go ---- */
/** An element with no height, and the space between it and its neighbour closed too. */
function shutBox(el) {
  const gap = parseFloat(getComputedStyle(el.parentElement).rowGap) || 0;
  return { height: '0px', paddingTop: '0px', paddingBottom: '0px', borderTopWidth: '0px', borderBottomWidth: '0px', [el.previousElementSibling ? 'marginTop' : 'marginBottom']: `${-gap}px` };
}
const openBox = (el) => { const { height, paddingTop, paddingBottom, borderTopWidth, borderBottomWidth, marginTop, marginBottom } = getComputedStyle(el); return { height, paddingTop, paddingBottom, borderTopWidth, borderBottomWidth, marginTop, marginBottom }; };
/** Opens to its height and lands, from nothing or from the height `from`. What is under it is pushed down, and with `follow` a long form scrolls along. */
export function unfold(el, { delay = 0, from, follow = false } = {}) {
  if (still()) return;
  const open = openBox(el);
  el.classList.add('folding');
  const a = play(el, [from ? { ...open, height: from } : { ...shutBox(el), opacity: 0 }, { opacity: 1, offset: 0.5 }, { ...open }], { ms: 380, delay, ease: EASE.land });
  after(a, () => el.classList.remove('folding'));
  if (!follow) return;
  const step = () => { if (!el.isConnected || !el.classList.contains('folding')) return; el.scrollIntoView({ block: 'nearest' }); requestAnimationFrame(step); };
  step();
}
function fold(el) {
  husk(el);
  el.classList.add('folding');
  after(play(el, [{ ...openBox(el), opacity: 1 }, { opacity: 0, offset: 0.6 }, { ...shutBox(el), opacity: 0 }], { ms: 200, ease: 'cubic-bezier(.4, 0, .3, 1)', fill: 'both' }), () => el.remove());
}
/** One part takes the place of another: the old one slides out, and the height goes from the one to the other. */
function trade(el, old, tall) {
  const parts = [...el.children];
  husk(old);
  old.classList.add('traded');
  el.classList.add('folding');
  const { height } = getComputedStyle(el);
  el.append(old);
  after(play(old, [{}, { transform: 'translateX(-36px)', opacity: 0 }], { ms: 140, ease: EASE.leave, fill: 'both' }), () => old.remove());
  for (const p of parts) play(p, [{ transform: 'translateX(28px)', opacity: 0 }, { opacity: 1, offset: 0.4 }, { transform: 'none' }], { ms: 380, delay: 120, ease: EASE.land });
  after(play(el, [{ height: tall }, { height }], { ms: 340, ease: EASE.land }), () => el.classList.remove('folding'));
}

/** Boxes that hold something else now come in from the side of the choice that did it: 1 is right, -1 left. */
export const slideIn = (els, way) => els.forEach((el) => play(el, [{ transform: `translateX(${way * 22}px)`, opacity: 0.2 }, { transform: 'none', opacity: 1 }], { ms: 340, ease: EASE.land }));

/** What a list of parts looks like now, by key. Take it before you draw the list again, and give it to moveParts(). */
export const measureParts = (parts) => (still() ? null : [...parts].filter(([, el]) => el.isConnected).map(([key, el]) => ({ key, el, tall: `${el.offsetHeight}px` })));
/** After the list is drawn again: new parts open, parts that are gone close where they were. `kind` tells if a part became something else. */
export function moveParts(before, parts, { kind = () => '', follow } = {}) {
  if (!before?.length) return;
  const old = new Map(before.map((b) => [b.key, b]));
  // Nothing in common: the same places hold other things now, so go by place.
  const byPlace = ![...parts.keys()].some((k) => old.has(k));
  let fresh = 0;
  [...parts].forEach(([key, el], i) => {
    const was = byPlace ? before[i] : old.get(key);
    if (!was) unfold(el, { delay: fresh++ * 45, follow });
    else if (kind(was.el) !== kind(el)) trade(el, was.el, was.tall);
    else if (was.el.classList.contains('folding')) unfold(el, { from: was.tall, follow }); // drawn again while it was opening
  });
  const now = [...parts.values()];
  before.forEach((b, i) => {
    if (byPlace ? i < parts.size : parts.has(b.key)) return;
    const above = byPlace ? now.at(-1) : before.slice(0, i).map((x) => parts.get(x.key)).findLast(Boolean);
    if (above) above.after(b.el); else if (now[0]) now[0].before(b.el); else return;
    fold(b.el);
  });
}

/* ---- what follows the pointer ---- */
const REACH = { button: 46, card: 110 }; // how near is near, in pixels
const ROWS = '.main :is(li[data-id], .list > li, .food-group-head, tbody tr)';

/** Main buttons lean a little towards the pointer. The way back is a spring in controls.css. */
const leaning = new Set();
function lean(at) {
  const scope = [...document.querySelectorAll('dialog[open]')].at(-1) ?? document;
  const near = new Set();
  if (at && !still()) for (const b of scope.querySelectorAll('.btn.main-action:enabled')) {
    const r = b.getBoundingClientRect();
    const [dx, dy] = [at.x - r.x - r.width / 2, at.y - r.y - r.height / 2];
    const gap = Math.hypot(Math.max(0, Math.abs(dx) - r.width / 2), Math.max(0, Math.abs(dy) - r.height / 2));
    if (gap > REACH.button || !r.width) continue;
    const pull = 4 * (1 - gap / REACH.button);
    const [x, y] = [between(dx / (r.width / 2), -1, 1), between(dy / (r.height / 2), -1, 1)];
    const far = Math.max(1, Math.hypot(x, y));
    near.add(b);
    b.classList.add('leaning');
    b.style.translate = `${(pull * x / far).toFixed(2)}px ${(pull * y / far).toFixed(2)}px`;
  }
  for (const b of leaning) if (!near.has(b)) { b.classList.remove('leaning'); b.style.translate = ''; }
  leaning.clear();
  near.forEach((b) => leaning.add(b));
}

/** The edge of a card lights up on the side the pointer is on. `drawn` is true when the screen was only drawn again. */
const lit = new Set();
function light(at, main, drawn) {
  const near = new Set();
  if (at && !still()) for (const c of main.querySelectorAll('.card')) {
    const r = c.getBoundingClientRect();
    if (Math.hypot(Math.max(r.left - at.x, 0, at.x - r.right), Math.max(r.top - at.y, 0, at.y - r.bottom)) < REACH.card) near.add([c, at.x - r.x, at.y - r.y]);
  }
  for (const c of lit) c.classList.remove('near', 'at-once');
  lit.clear();
  for (const [c, x, y] of near) {
    c.style.setProperty('--px', `${Math.round(x)}px`);
    c.style.setProperty('--py', `${Math.round(y)}px`);
    c.classList.add('near');
    c.classList.toggle('at-once', drawn);
    lit.add(c);
  }
}

/** One soft highlight for all the rows of a card. It slides to the row under the pointer. */
let glide = null; // {el, home}
function follow(at, drawn) {
  const row = at && document.elementFromPoint(at.x, at.y)?.closest(ROWS);
  if (!row && glide && at) { // in the gap between two rows it waits for the next one
    const r = glide.el.getBoundingClientRect();
    if (at.x > r.left && at.x < r.right && at.y > r.top - 20 && at.y < r.bottom + 20) return;
  }
  const home = row && !row.closest('.photos-grid') && row.closest('.card, .prog-sheet, section');
  if (glide && glide.home !== home) {
    const { el } = glide;
    glide = null;
    after(play(el, [{}, { opacity: 0 }], { ms: 140, fill: 'both' }), () => el.remove());
  }
  if (!home) return;
  // Its place without any movement that is still going on, so the highlight is right when that ends.
  const box = { x: 0, y: 0, w: row.offsetWidth, h: row.offsetHeight };
  for (let n = row; n && n !== home; n = n.offsetParent) { box.x += n.offsetLeft; box.y += n.offsetTop; }
  const wrap = row.closest('.table-wrap');
  if (wrap) { box.x = Math.max(box.x, wrap.offsetLeft); box.y -= wrap.scrollTop; box.w = Math.min(box.w, wrap.clientWidth); }
  const fresh = !glide;
  glide ??= { el: make('i', 'row-glide'), home };
  Object.assign(glide.el.style, { translate: `${box.x - 10}px ${box.y}px`, width: `${box.w + 20}px`, height: `${box.h}px` });
  if (!fresh) return;
  home.append(glide.el);
  if (!drawn) play(glide.el, [{ opacity: 0, transform: 'scale(.985, .6)' }, { opacity: 1, transform: 'none' }], { ms: 200 });
}

/** One set of listeners on the page, none per element, and nothing runs while the pointer is still or away. */
export function startEffects() {
  const mouse = matchMedia('(hover: hover) and (pointer: fine)');
  const main = document.getElementById('main');
  let at = null;
  let asked = 0;
  const look = (drawn = false) => {
    const free = at && !document.querySelector('dialog[open], .scrim.catching') ? at : null;
    lean(at);
    light(free, main, drawn);
    follow(free, drawn);
  };
  const ask = () => { asked ||= requestAnimationFrame(() => { asked = 0; look(); }); };
  const away = () => { if (at) { at = null; ask(); } };
  addEventListener('pointermove', (e) => { if (mouse.matches && e.pointerType === 'mouse') { at = { x: e.clientX, y: e.clientY }; ask(); } }, { passive: true });
  document.documentElement.addEventListener('pointerleave', away);
  addEventListener('blur', away);
  addEventListener('scroll', () => { if (at) ask(); }, { passive: true, capture: true });
  // After a redraw the light and the highlight are back in place at once, and once more when everything has settled.
  new MutationObserver(() => { if (at) { look(true); setTimeout(() => { if (at) ask(); }, 550); } }).observe(main, { childList: true });
}
