// The agent panel: write anything, watch it get saved, undo it if it's wrong.
import { h, api, headers, stillYours, logName, icon, iconButton, undo, toast, confirmDialog, online, unreachable } from './lib/ui.js';
import { preparePhoto, savePhoto } from './lib/photo.js';
import { play, after, still, EASE, fly, chalk, hold, thud } from './lib/motion.js';
import { lifter } from './lib/lifter.js';

const HELLO = 'Tell it anything';
const EXAMPLES = ['had 3 eggs and 2 slices of toast for breakfast', 'bench 3x8 at 70 kg, then a 20 minute run', 'I want to lose 5 kg by June, what should I eat?'];

/** Plain text with "- " lists. Nothing is treated as HTML. */
function prose(text) {
  const out = [];
  for (const block of text.split(/\n{2,}/)) {
    let list = null;
    let lines = [];
    const flush = () => { if (lines.length) out.push(h('p', {}, lines.join('\n'))); lines = []; };
    for (const raw of block.split('\n')) {
      const line = raw.replace(/\*\*(.+?)\*\*/g, '$1').replace(/^#+\s*/, '');
      const item = /^\s*(?:[-•*]|\d+[.)])\s+(.*)/.exec(line);
      if (item) { flush(); if (!list) { list = h('ul', {}); out.push(list); } list.append(h('li', {}, item[1])); } else if (line.trim()) { list = null; lines.push(line); }
    }
    flush();
  }
  return out;
}

/** The answer so far, without a mark at its end that may still become something else, such as the "-" of a list or half a "**". */
function soFar(text) {
  const t = text.replace(/(^|\n)[ \t]*(?:[-•#]+|\d+[.)]?)[ \t]*$/, '$1').replace(/\*+$/, '');
  return t.split('**').length % 2 ? t : t.replace(/\*\*(?![\s\S]*\*\*)/, '');
}

/**
 * Writes an answer that is still coming in. Only what is new is added to the page, one word after another, so a word
 * that is there never moves or animates again. `place` puts a new paragraph or list in the page.
 */
function writer(place) {
  const blocks = [];
  let next = 0; // when the next word may come in
  let last = null;
  function add(el, text) {
    for (const bit of text.match(/\s+|\S+/g) ?? []) {
      if (still() || !bit.trim()) { el.append(bit); continue; }
      const now = performance.now();
      next = Math.max(now, next + (next - now > 200 ? 12 : 34)); // a long piece at once must not fall behind
      if (el.tagName === 'LI' && !el.firstChild) play(el, [{ opacity: 0 }, { opacity: 1 }], { ms: 160, delay: next - now }); // the dot comes with its first word
      const word = h('span', { class: 'word' }, bit);
      el.append(word);
      last = play(word, [{ opacity: 0, filter: 'blur(6px)' }, { opacity: 1, filter: 'blur(0)' }], { ms: 300, delay: next - now });
    }
  }
  function extend(el, text) {
    const had = el.textContent;
    if (text.trimEnd() === had.trimEnd()) return;
    if (text.startsWith(had)) add(el, text.slice(had.length)); else el.textContent = text;
  }
  /** Back to plain text, as in every older answer. */
  const plain = () => blocks.forEach((b) => { b.querySelectorAll('.word').forEach((w) => w.replaceWith(...w.childNodes)); b.normalize(); });
  return {
    write(text) {
      const all = prose(text);
      all.forEach((want, i) => {
        if (blocks[i]?.tagName !== want.tagName) { const el = h(want.tagName); if (blocks[i]) blocks[i].replaceWith(el); else place(el); blocks[i] = el; }
        const el = blocks[i];
        if (want.tagName !== 'UL') { extend(el, want.textContent); return; }
        [...want.children].forEach((li, n) => { if (!el.children[n]) el.append(h('li')); extend(el.children[n], li.textContent); });
      });
      blocks.splice(all.length).forEach((b) => b.remove());
    },
    end() { if (last) last.finished.then(plain, plain); else plain(); },
  };
}

/** What it is doing now: the person from the logo does pull-ups, and a step gets its tick when the next one starts. */
function worker() {
  const list = h('div', { class: 'steps' });
  const person = lifter();
  const tick = () => {
    const one = list.lastElementChild;
    if (!one || one.querySelector('svg')) return;
    const line = h('path', { d: 'M2 7.5l3.4 3.5L12 3.5', pathLength: 1 });
    one.append(h('svg', { viewBox: '0 0 14 14', 'aria-hidden': 'true' }, line));
    play(line, [{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], { ms: 220, ease: 'ease-out' });
  };
  return {
    el: h('div', { class: 'working' }, person, list),
    person,
    tick,
    /** Adds a step under the others and gives it, with the ones that have to move up for it because only three fit. */
    add(label) {
      tick();
      const step = h('div', { class: 'step' }, label);
      list.append(step);
      if (list.querySelectorAll('.step:not(.past)').length < 4) return { step, up: [] };
      const past = list.querySelector('.step:not(.past)');
      const up = [...list.children].filter((s) => s !== step);
      past.classList.add('past');
      const a = play(past, [{ opacity: 1 }, { opacity: 0 }], { ms: 180, fill: 'both' });
      after(a, () => past.remove());
      return { step, up };
    },
  };
}

/* ---- where a saved entry belongs on the screen ---- */
const MENU = { body: '/body', food: '/food', training: '/workouts', me: '/goal' };
const inView = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.top >= 0 && r.bottom <= innerHeight; };
/** The heading of the card it goes in, or the menu item when no such card is in view. Water has a card of its own. */
const homeOf = ({ colour, label }) => {
  if (colour === 'me') return document.querySelector(`.nav a[href="${MENU.me}"]`);
  const seen = (cards) => [...document.querySelectorAll(cards)].find(inView);
  return (/^Water, /.test(label) && seen('.main [data-home=water]')) || seen(`.main .is-${colour} .tag:not([data-home=water]), .main [data-home=${colour}]`) || document.querySelector(`.nav a[href="${MENU[colour]}"]`);
};
/** The coloured mark of a heading or a receipt, or the free end of a menu item, as something fly() can aim at. */
function spot(el) {
  const r = el.getBoundingClientRect();
  const x = el.matches('.receipt') ? r.x + 23 : el.matches('.tag') ? r.x + 9 : r.right - 18;
  return { x, y: r.y + r.height / 2, getBoundingClientRect: () => new DOMRect(x, r.y, 0, r.height) };
}

export function createAgent({ changed }) {
  let messages = [];
  let busy = false;
  let photo = null;
  let live = null;
  let given = ''; // text a button put in the box, which the next button may replace

  // The conversation is `lines`. It moves inside `sheet`, which cuts off what sticks out, so moving never makes the log scroll.
  const lines = h('div', { class: 'agent-lines' });
  const sheet = h('div', { class: 'agent-sheet' }, lines);
  const log = h('div', { class: 'agent-log', tabindex: 0, role: 'log', 'aria-label': 'Conversation with the agent' }, sheet);
  const input = h('textarea', { rows: 1, placeholder: HELLO, 'aria-label': 'Tell the agent anything', maxlength: 4000 });
  const attached = h('div', { class: 'attached', hidden: true });
  const file = h('input', { type: 'file', accept: 'image/*,.heic,.heif', hidden: true });
  const attach = iconButton('photo', 'Attach a photo', () => file.click());
  const send = h('button', { class: 'send', 'aria-label': 'Send', title: 'Send' }, icon('up'));
  const ghost = h('div', { class: 'agent-ghost', 'aria-hidden': 'true' });
  const form = h('form', { class: 'agent-form' }, attach, file, h('div', { class: 'agent-field' }, h('i', { class: 'agent-glow', 'aria-hidden': 'true' }), attached, h('div', { class: 'agent-box' }, input, ghost), send));
  const clear = iconButton('trash', 'Clear conversation', () => confirmDialog('Clear this conversation?', 'The messages and any photos you attached here are deleted for good. Your log and what the agent remembers about you stay.', 'Clear conversation', async () => { await api('DELETE', '/api/messages'); await load(); }));
  const air = h('div', { class: 'agent-air', 'aria-hidden': 'true' }); // for what is on its way from the box to the conversation
  const panel = h('aside', { class: 'agent', id: 'agent', 'aria-label': 'Agent' },
    h('div', { class: 'agent-head' }, h('button', { type: 'button', class: 'icon-btn close', 'aria-label': 'Close agent', onclick: () => close() }, icon('close')),
      h('div', { class: 'agent-name' }, h('img', { src: '/fytmi-icon.svg', alt: '' }), h('h2', {}, 'Agent')), clear), log, form, air);
  const opener = h('button', { type: 'button', class: 'agent-open', 'aria-controls': 'agent', 'aria-expanded': 'false', onclick: () => open() }, icon('chat'), HELLO);

  // On a phone the panel covers the page, so the page behind it is out of reach until it closes.
  const small = matchMedia('(max-width: 760px)');
  const cover = () => { const on = small.matches && panel.classList.contains('open'); for (const el of [document.querySelector('.skip'), ...panel.parentElement.children]) if (el !== panel) el.inert = on; };
  small.addEventListener('change', () => { cover(); if (missed) { missed = false; changed(); } });
  function open(focus = input) { if (!panel.classList.contains('open')) grow(true); panel.classList.add('open'); cover(); opener.setAttribute('aria-expanded', 'true'); setTimeout(() => focus.focus({ preventScroll: true }), 60); bottom(); greet(); }
  function close() {
    if (!panel.classList.contains('open')) return;
    grow(false);
    panel.classList.remove('open');
    cover();
    opener.setAttribute('aria-expanded', 'false');
    opener.focus();
    if (missed) { missed = false; hold(200); changed(); } // so you see the numbers move, and not only that they have
  }
  let missed = false;
  /** On a phone the panel hides the page. Then a redraw waits until it closes, and this says so. */
  function hides() { if (!small.matches || !panel.classList.contains('open')) return false; missed = true; return true; }
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.isComposing && !document.querySelector('dialog[open]')) close(); });

  /* ---- narrower windows: the button grows into the panel, and the panel shrinks back into the button ---- */
  const narrow = matchMedia('(max-width: 1240px)');
  const shown = () => !narrow.matches || panel.classList.contains('open');
  let shape = null;
  function grow(opening) {
    if (!narrow.matches || still()) return;
    const [p, b] = [panel.getBoundingClientRect(), opener.getBoundingClientRect()];
    const button = `inset(${b.top - p.top}px ${p.right - b.right}px ${p.bottom - b.bottom}px ${b.left - p.left}px round 25px)`;
    const whole = 'inset(0px 0px 0px 0px round 0px)';
    const from = shape?.playState === 'running' ? getComputedStyle(panel).clipPath : opening ? button : whole; // turned round halfway
    shape?.cancel();
    const ms = opening ? 360 : 240;
    shape = play(panel, [{ clipPath: from, visibility: 'visible' }, { clipPath: opening ? whole : button, visibility: 'visible' }], { ms, ease: opening ? 'cubic-bezier(.3, .1, .1, 1)' : 'cubic-bezier(.4, 0, .3, 1)' });
    for (const el of [panel.querySelector('.agent-head'), log, form]) play(el, opening ? [{ opacity: 0, transform: 'translateY(18px)' }, { opacity: 0, offset: 0.2 }, { opacity: 1, transform: 'none' }] : [{ opacity: 1 }, { opacity: 0, offset: 0.5 }, { opacity: 0 }], { ms });
    play(opener, opening ? [{ zIndex: 31, opacity: 1 }, { zIndex: 31, opacity: 0 }] : [{ zIndex: 31, opacity: 0 }, { zIndex: 31, opacity: 0, offset: 0.5 }, { zIndex: 31, opacity: 1 }], { ms: opening ? 140 : ms });
    // The cut also takes off the panel's shadow, so that comes after.
    shape.finished.then(() => (opening ? play(panel, [{ boxShadow: 'none' }, {}], { ms: 200 }) : thud(opener, 3)), () => {});
  }

  /* ---- the conversation: what is new pushes up what was there ---- */
  // Measured without what is moving, so a change halfway a movement still ends in the right place.
  const end = () => sheet.offsetTop + sheet.offsetHeight - log.clientHeight;
  const bottom = () => { log.scrollTop = end(); };
  const nearBottom = () => end() - log.scrollTop < 90;
  const place = () => sheet.offsetTop - log.scrollTop;
  const slide = (el, by) => by && play(el, [{ transform: `translateY(${by}px)` }, { transform: 'none' }], { ms: 420, ease: EASE.land, composite: 'add', fill: 'none' });
  /** Changes the conversation and slides it to its new place. Gives how far it still has to go up. */
  function push(change, follow = nearBottom()) {
    const was = place();
    change();
    if (follow) bottom();
    const by = was - place();
    if (!by || by < -100 || by > log.clientHeight) return 0;
    slide(lines, by);
    return by;
  }
  /** What is new makes room for itself upwards, so this and everything under it stays where it is. */
  const stay = (el, by) => { for (let one = el; one; one = one.nextElementSibling) slide(one, -by); };

  const seen = new Map(); // the last receipt drawn for each change, to strike it through once
  function receipt(c, from = logName()) {
    const key = `${from} ${c.change}`;
    const old = seen.get(key);
    const strike = c.undone && old && !old.matches('.undone') && !still();
    const text = c.undone ? `${c.label} (undone)` : c.label;
    const label = h('span', {}, strike ? h('i', {}, text) : text);
    const el = h('div', { class: `receipt is-${c.colour}${c.undone ? ' undone' : ''}` }, label,
      !c.undone && h('button', { type: 'button', class: 'btn quiet', 'aria-label': `Undo: ${c.label}`, onclick: async (e) => {
        const byKeyboard = e.currentTarget.matches(':focus-visible');
        if (await undo(c.change, from)) { await load(); changed(); if (byKeyboard) input.focus(); }
      } }, 'Undo'));
    seen.set(key, el);
    if (strike) {
      el.classList.add('striking');
      play(el, [{ minHeight: `${old.offsetHeight}px` }, { minHeight: 0 }], { ms: 460 }); // without its button it can be less tall
      const a = play(label.firstChild, [{ backgroundSize: '0% 1px', color: 'var(--ink)' }, { backgroundSize: '100% 1px', color: 'var(--ink-2)' }], { ms: 460, ease: 'cubic-bezier(.5, 0, .3, 1)' });
      after(a, () => { el.classList.remove('striking'); label.textContent = text; });
    }
    return el;
  }
  const bubble = (m) => (m.role === 'user'
    ? h('div', { class: 'said' }, h('div', {}, m.photo_id && h('img', { src: m.preview ?? `/photos/${m.photo_id}-small.jpg`, alt: 'Photo you attached', style: m.shape && { 'aspect-ratio': m.shape } }), m.text,
      // Saved before Fytmi was closed, with no answer to show it under.
      m.changes?.length > 0 && h('div', { class: 'reply' }, m.changes.map((c) => receipt(c)))))
    : h('div', { class: `reply${m.failed ? ' failed' : ''}` }, (m.changes ?? []).map((c) => receipt(c)), prose(m.text)));

  const hint = () => h('div', { class: 'agent-hint' }, h('p', {}, 'Tell me what you ate, how you trained, what you weigh or what you’re aiming for. I save it in the right place and remember what matters.'), ...EXAMPLES.map((t) => h('button', { type: 'button', onclick: () => ask(t) }, t)));

  /** Everything a message shows. A message that looks the same keeps its element, so a redraw never replays, or cuts off, a movement. */
  const lookOf = (m) => JSON.stringify([logName(), m.role, m.text, m.photo_id, Boolean(m.failed), (m.changes ?? []).map((c) => [c.change, c.label, c.colour, Boolean(c.undone)])]);
  const looks = new WeakMap();
  function draw() {
    const old = [...lines.children];
    const next = messages.map((m) => {
      const look = lookOf(m);
      const at = old.findIndex((el) => looks.get(el) === look);
      const el = at < 0 ? bubble(m) : old.splice(at, 1)[0];
      looks.set(el, look);
      return el;
    });
    if (live) next.push(live);
    if (!next.length) next.push(hint());
    const stick = nearBottom();
    for (const el of [...lines.children]) if (!next.includes(el)) el.remove();
    next.forEach((el, i) => { if (lines.children[i] !== el) lines.insertBefore(el, lines.children[i] ?? null); });
    if (stick) bottom();
    clear.hidden = !messages.length;
    greet();
  }
  let greeted = false;
  /** The first time you see the examples, they slide on one after another, like plates. */
  function greet() {
    const all = [...lines.querySelectorAll('.agent-hint button')];
    if (greeted || !all.length || !shown()) return;
    greeted = true;
    all.forEach((b, i) => play(b, [{ transform: 'translateX(120px)', opacity: 0 }, { opacity: 1, offset: 0.25 }, { transform: 'none' }], { ms: 520, delay: 160 + i * 120, ease: EASE.land }));
  }
  let back = null; // what went back into the box because its answer never came: {text, photo, once}
  async function load({ again = false } = {}) {
    if (busy) return;
    const next = await api('GET', '/api/messages');
    // It had arrived after all, so it is in the conversation and needn't be sent again.
    if (back && next.some((m) => m.turn === back.once)) {
      if (input.value.trim() === back.text) { input.value = ''; fit(); if (photo === back.photo) setPhoto(null); }
      back = null;
    }
    if (!again && lines.firstChild && JSON.stringify(next) === JSON.stringify(messages)) return; // a redraw would lose the focus and any text you selected
    messages = next;
    draw();
  }

  function setPhoto(p) {
    if (photo && photo !== p) URL.revokeObjectURL(photo.url);
    photo = p;
    attached.hidden = !p;
    attached.replaceChildren(...(p ? [h('img', { src: p.url, alt: '' }), h('span', {}, 'Photo attached'), iconButton('close', 'Remove photo', () => setPhoto(null))] : []));
  }
  let picking = null; // a photo that is still being made smaller
  file.addEventListener('change', async () => {
    const f = file.files[0];
    file.value = '';
    if (!f) return;
    const job = preparePhoto(f);
    picking = job;
    attached.hidden = false;
    attached.replaceChildren(h('span', {}, 'Getting your photo ready…'));
    try {
      const p = await job;
      if (picking !== job) return; // you chose another one meanwhile
      picking = null;
      setPhoto(p);
      input.focus();
    } catch (e) {
      if (picking === job) { picking = null; setPhoto(photo); }
      toast(e.message);
    }
  });

  function fit() { input.style.height = 'auto'; input.style.height = `${Math.min(180, input.scrollHeight)}px`; }
  input.addEventListener('input', () => { back = null; fit(); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!busy) form.requestSubmit(); } });

  /* ---- while the box is empty, what you could say slides by in it, once. It is a picture: the real placeholder stays ---- */
  const WISHES = [HELLO, 'had 3 eggs and 2 slices of toast', 'bench 3x8 at 70 kg, then a run', 'I want to lose 5 kg by June'];
  let wish = 0;
  function rest() {
    wish = 0;
    form.classList.remove('wishing');
    ghost.replaceChildren();
  }
  function nextWish() {
    if (document.querySelector('dialog[open]')) return;
    if (still() || busy || input.value || document.activeElement === input || !shown()) { rest(); return; }
    const old = ghost.lastElementChild ?? ghost.appendChild(h('div', {}, WISHES[wish]));
    form.classList.add('wishing');
    wish = (wish + 1) % WISHES.length;
    const gone = play(old, [{ transform: 'none', opacity: 1 }, { transform: 'translateY(-24px)', opacity: 0 }], { ms: 260, ease: EASE.leave, fill: 'both' });
    after(gone, () => old.remove());
    const one = h('div', {}, WISHES[wish]);
    ghost.append(one);
    play(one, [{ transform: 'translateY(26px)', opacity: 0 }, { opacity: 1, offset: 0.4 }, { transform: 'none' }], { ms: 520, delay: 140, ease: EASE.land });
    if (!wish) { clearInterval(wishes); setTimeout(rest, 800); } // each one once, then it rests
  }
  const wishes = setInterval(nextWish, 3200);
  for (const type of ['focus', 'input']) input.addEventListener(type, rest);

  function setBusy(on) {
    busy = on;
    panel.classList.toggle('busy', on);
    attach.disabled = on;
    const name = on ? 'Stop' : 'Send';
    send.setAttribute('aria-label', name);
    send.title = name;
    send.replaceChildren(icon(on ? 'stop' : 'up'));
    play(send.firstChild, [{ transform: 'scale(.4)', opacity: 0 }, { transform: 'none', opacity: 1 }], { ms: 360, ease: EASE.hop });
  }

  /* ---- what you sent travels from the box to its place, and what was saved to the place it belongs ---- */
  /** A copy makes the journey, because the conversation ends above the box. `up` is how far the conversation still has to go. */
  function carry(said, from, up) {
    const [to, on] = [said.getBoundingClientRect(), panel.getBoundingClientRect()];
    if (still() || to.height > log.clientHeight) return;
    const text = said.lastElementChild.getBoundingClientRect();
    const copy = said.cloneNode(true);
    Object.assign(copy.style, { left: `${to.x - on.x}px`, top: `${to.y - up - on.y}px`, width: `${to.width}px` });
    air.append(copy);
    const lift = (shade) => ({ filter: `drop-shadow(0 14px 18px rgb(10 50 140 / ${shade}))` });
    const flight = play(copy, [
      { transform: `translate(${from.x - text.x}px, ${from.y - text.y + up}px)`, opacity: 0, ...lift(0) },
      { opacity: 1, ...lift(0.42), offset: 0.25 },
      { ...lift(0.2), offset: 0.7 },
      { transform: 'none', opacity: 1, ...lift(0) }], { ms: 520, ease: EASE.land, fill: 'both' });
    play(said, [{ opacity: 0 }, { opacity: 0 }], { ms: 520 });
    after(flight, () => copy.remove());
  }

  /** The examples make way for the first message. */
  function leave(el) {
    if (still()) return;
    const [r, on] = [el.getBoundingClientRect(), panel.getBoundingClientRect()];
    Object.assign(el.style, { left: `${r.x - on.x}px`, top: `${r.y - on.y}px`, width: `${r.width}px` });
    air.append(el);
    const a = play(el, [{ transform: 'none', opacity: 1 }, { transform: 'translateY(-26px)', opacity: 0 }], { ms: 200, ease: EASE.leave, fill: 'both' });
    after(a, () => el.remove());
  }

  let nextReceipt = 0;
  let pegs = 0;
  /** The receipt slides in like a plate, its mark is stamped on, and a peg goes to where the entry belongs. The screen changes as it lands. */
  async function deliver(c, el) {
    const delay = Math.max(90, nextReceipt - performance.now()); // what was there makes room first
    nextReceipt = performance.now() + delay + 110;
    play(el, [{ translate: '80px 0', opacity: 0 }, { opacity: 1, offset: 0.25 }, { translate: 'none' }], { ms: 420, delay, ease: EASE.land });
    play(el, [{ transform: 'scale(3)', opacity: 0 }, { transform: 'scale(.8)', opacity: 1, offset: 0.4, easing: EASE.hop }, { transform: 'none' }], { ms: 420, delay: delay + 100, ease: 'ease-in', pseudoElement: '::before' });
    if (still() || narrow.matches) { changed(); return; }
    const [wait, flight] = [delay + 210, 430];
    // The first peg in the air decides when the screen redraws. That needs a moment, so it starts just before the landing.
    const first = !pegs;
    pegs += 1;
    if (first) { hold(wait + flight - 80, 'agent'); changed(); }
    await new Promise((done) => { setTimeout(done, wait); });
    const to = homeOf(c);
    if (el.isConnected && to) { await fly(spot(el), spot(to), { color: `var(--${c.colour})`, ms: flight }); landed(c); }
    pegs -= 1;
    hold(700, 'agent'); // another redraw now would cut off the numbers that are rolling
    if (!first) changed();
  }
  function landed(c) {
    const el = homeOf(c); // looked up again: the screen has been redrawn
    if (!el) return;
    const at = spot(el);
    chalk(at.x, at.y + 6, { color: `var(--${c.colour})`, count: 9, reach: 30 });
    thud(el, el.matches('.tag') ? 3 : 5);
    if (el.matches('.tag')) play(el, [{ transform: 'scale(1.9, .7)' }, { transform: 'none' }], { ms: 480, ease: EASE.hop, pseudoElement: '::before' });
  }

  /** The reply that is coming in: what it is doing, what it saved and what it says. In the end it looks like any older one, and stays. */
  function newReply() {
    const el = h('div', { class: 'reply' });
    const answer = writer((block) => el.insertBefore(block, el.querySelector(':scope > .working')));
    const receipts = new Map();
    let doing = worker();
    let words = '';
    let folding = false;
    let over = false;
    doing.add('Thinking');
    el.append(doing.el);

    const write = (change = () => {}) => {
      if (folding) return;
      push(() => { change(); answer.write(words); });
      if (over) answer.end();
    };
    /** The steps fold away to the height of one line, and the answer starts there. The last one only gets a tick if it came to something. */
    function fold(worked) {
      if (!doing) return;
      const old = doing.el;
      if (worked) doing.tick();
      doing = null;
      old.classList.add('folding');
      const a = play(old, [{ height: `${old.offsetHeight}px`, opacity: 1 }, { opacity: 0, offset: 0.7 }, { height: '22px', opacity: 0 }], { ms: 200, delay: worked ? 80 : 0, fill: 'both' });
      if (!a) { old.remove(); return; }
      folding = true;
      a.onfinish = a.oncancel = () => { folding = false; write(() => old.remove()); };
    }
    function save(c) {
      const r = receipt(c);
      receipts.set(c.change, r);
      stay(r, push(() => el.insertBefore(r, el.querySelector(':scope > :not(.receipt)'))));
      if (!over) deliver(c, r);
    }
    return {
      el,
      save,
      step(label) {
        const more = Boolean(doing);
        doing ??= worker();
        let made;
        const up = push(() => { made = doing.add(label); if (!more) el.append(doing.el); });
        if (!more) return;
        slide(doing.person, -up);
        if (made.up.length) for (const one of [...made.up, made.step]) slide(one, 24);
        play(made.step, [{ opacity: 0 }, { opacity: 1 }], { ms: 240 });
      },
      say(text) {
        words = soFar(text);
        if (!words.trim()) return;
        fold(true);
        write();
      },
      finish(m) {
        over = true;
        words = m.text;
        fold(!m.failed);
        el.classList.toggle('failed', Boolean(m.failed));
        for (const c of m.changes ?? []) { if (!receipts.has(c.change)) save(c); else if (c.undone) receipts.get(c.change).replaceWith(receipt(c)); }
        write();
      },
    };
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) { api('POST', '/api/chat/stop').catch(() => {}); return; }
    while (picking) if (!await picking.then(() => true, () => false)) return; // a message doesn't leave without its photo
    if (busy) return; // sent twice while it waited
    const text = input.value.trim();
    if (!text && !photo) { input.focus(); return; }
    say(text, { typed: true });
  });
  /** One message and its answer. `typed` is what was in the box; otherwise the box and its photo are left alone. */
  async function say(text, { typed = false } = {}) {
    setBusy(true);
    const sent = typed ? photo : null;
    const once = back?.text === text && back.photo === sent ? back.once : crypto.randomUUID(); // the same message sent again has the same number
    let photoId = null;
    try { if (sent) photoId = (await savePhoto(sent, { kind: 'chat' })).id; } catch (err) { setBusy(false); toast(err.message); return; }
    back = null;
    const box = input.getBoundingClientRect();
    const from = { x: box.x + 14, y: box.y + 13 - input.scrollTop };
    if (typed && !still()) { form.classList.add('wishing'); setTimeout(rest, 200); } // the placeholder waits until the words have left
    const kept = [];
    const examples = lines.querySelector('.agent-hint');
    if (examples) leave(examples);
    const reply = newReply();
    live = reply.el;
    const up = push(() => {
      if (typed) {
        input.value = '';
        fit();
        photo = null;
        setPhoto(null);
      }
      messages.push({ role: 'user', text: text || 'Sent a photo', photo_id: photoId, preview: sent?.url, shape: sent && `${sent.w} / ${sent.h}` });
      draw();
      // A box of several lines gets lower bit by bit, and the conversation comes down with it.
      if (typed) play(input, [{ height: `${box.height}px` }, {}], { ms: 260 });
    }, true);
    const said = live.previousElementSibling;
    if (typed) carry(said, from, up - (box.height - parseFloat(input.style.height)));
    else play(said, [{ transform: 'translateX(-90px)', opacity: 0 }, { opacity: 1, offset: 0.4 }, { transform: 'none' }], { ms: 480, delay: 160, ease: EASE.land }); // from the form you typed it in
    let words = '';
    let finished = null;
    let accepted = false; // the server has the message and is answering
    let heard = false; // it said so, whatever came after
    const onEvent = (ev) => {
      if (ev.type === 'text') reply.say(words += ev.text);
      if (ev.type === 'working') { reply.step(ev.label); if (!pegs) hold(900, 'agent'); } // what it saves can reach the screen before its receipt gets here
      if (ev.type === 'saved') { kept.push(ev.change); reply.save(ev.change); }
      if (ev.type === 'done') finished = ev.message;
      if (ev.type === 'error') { accepted = false; throw new Error(ev.error); }
    };
    const finish = (m) => { reply.finish(m); messages.push(m); looks.set(reply.el, lookOf(m)); };
    /** Puts the message back when it got no answer, unless you are already writing the next one. */
    const giveBack = () => { if (input.value.trim()) return; input.value = text; fit(); if (sent && !photo) setPhoto(sent); };
    try {
      const res = await fetch('/api/chat', { method: 'POST', headers: { ...headers(), ...(online && { 'x-fytmi-once': once }), 'content-type': 'application/json' }, body: JSON.stringify({ text, photo: photoId }) });
      if (!res.ok) { const data = await res.json().catch(() => ({})); if (data.ended) giveBack(); await stillYours(res, data); throw new Error(data.error || 'Something went wrong. Try again.'); }
      accepted = heard = true;
      await stillYours(res); // logged in again in another tab: the note about it goes
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += value;
        const lines = buffer.split('\n');
        buffer = lines.pop();
        for (const l of lines) if (l) onEvent(JSON.parse(l));
      }
      if (!finished) throw new Error('The answer was cut off. Anything shown as saved is saved.');
      finish(finished);
      if (finished.failed && !finished.changes?.length) giveBack();
    } catch (err) {
      const lost = err instanceof TypeError; // the browser's own word for a connection that broke
      // Online it goes on without this page, for example when a phone locks. Sending the message again could then save it twice.
      const goesOn = online && accepted;
      finish({ role: 'agent', text: !lost ? err.message : goesOn ? 'The connection dropped. The agent may still be answering: what it saves shows up here in a moment.' : unreachable(online ? 'try again' : 'reload this page'), failed: 1, changes: kept });
      if (!kept.length && !goesOn) giveBack();
      // It may have arrived all the same, now or the time before. Then its number brings back the answer, instead of doing it again.
      if (online && !heard && input.value.trim() === text) back = { text, photo: sent, once };
      if (goesOn || back || (online && lost)) for (const s of [6, 20, 60]) setTimeout(() => { load().catch(() => {}); changed(); }, s * 1000);
    } finally {
      live = null;
      setBusy(false);
      draw();
      changed();
    }
  }
  /** Sends something a form has asked you for, such as what you ate. */
  function tell(text) {
    if (busy) throw new Error('The agent is still answering. Try again in a moment.');
    if (getComputedStyle(opener).display !== 'none') open(log);
    say(text);
  }

  /** Puts text in the box for you to finish or send. What you were writing stays. */
  function ask(text) {
    open();
    const typed = input.value === given ? '' : input.value.trim();
    if (!typed) { input.value = text; given = text; } else if (!typed.endsWith(text.trim())) input.value = `${typed}\n${text}`;
    fit();
    input.focus();
  }
  return { panel, opener, load, open, ask, tell, hides };
}
