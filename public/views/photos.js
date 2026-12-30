import { h, api, field, choices, formDialog, confirmDialog, iconButton, weight, weightNumber, unit, dateShort, dateFull, daysBetween } from '../lib/ui.js';
import { preparePhoto, savePhoto } from '../lib/photo.js';
import { EASE, moment, play, still, whenSeen, after } from '../lib/motion.js';

const POSES = [['front', 'Front'], ['side', 'Side'], ['back', 'Back'], ['other', 'Other']];
const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
/** "Front photo, 3 November 2026" */
const called = (p) => `${p.pose === 'other' ? 'Photo' : `${POSES.find(([v]) => v === p.pose)?.[1] ?? 'Front'} photo`}, ${dateFull(p.date)}`;
const large = (p) => `/photos/${p.id}.jpg`;
const thumb = (p) => `/photos/${p.id}-small.jpg`;

/** Where the line stands in the overlay, in percent. Kept here so a redraw doesn't move it. */
let line = 50;
/** Where the two photos were when you switched between side by side and overlay. The new ones start there. Empty again once they are drawn, so a redraw moves nothing. */
let left = null;
/** Small pictures already on the screen, by photo. Reused so they don't blink each time the screen redraws. */
const pictures = new Map();
function smallPicture(p) {
  if (!pictures.has(p.id)) pictures.set(p.id, h('img', { src: thumb(p), loading: 'lazy' }));
  const img = pictures.get(p.id);
  img.alt = called(p);
  return img;
}

/* ---- things that follow the pointer ---- */
const mouse = matchMedia('(hover: hover) and (pointer: fine)');
/** Calls `tell` with the last move of the mouse, at most once a frame, and `gone` when it leaves. A finger does nothing. */
function pointing(el, tell, gone) {
  let frame = 0;
  let last = null;
  el.addEventListener('pointermove', (e) => {
    if (!mouse.matches || e.pointerType === 'touch' || still()) return;
    last = e;
    frame ||= requestAnimationFrame(() => { frame = 0; tell(last); });
  });
  el.addEventListener('pointerleave', () => { cancelAnimationFrame(frame); frame = 0; gone?.(); });
}
/** Tells the card under the pointer where it is being pointed at: --lean-x and --lean-y, from -1 to 1. The styles do the leaning. */
export const lean = (root, card) => pointing(root, (e) => {
  const el = e.target.closest?.(card);
  if (!el) return;
  const r = el.getBoundingClientRect();
  el.style.setProperty('--lean-x', (2 * (e.clientX - r.x) / r.width - 1).toFixed(3));
  el.style.setProperty('--lean-y', (2 * (e.clientY - r.y) / r.height - 1).toFixed(3));
});

export default {
  title: 'Photos',
  load: () => api('GET', '/api/photos'),
  render(photos, ctx) {
    const add = () => h('button', { type: 'button', class: 'btn main-action', onclick: () => addDialog(ctx.state.today) }, 'Add photos');
    const title = h('div', { class: 'stack-s' }, h('h1', {}, 'Photos'), h('p', { class: 'muted prose' }, 'Your photos stay on this Mac unless you ask the agent to look at one.'));
    if (!photos.length) {
      return h('div', { class: 'view photos' }, title,
        h('section', { class: 'card photos-empty', 'aria-label': 'Your first photo' },
          h('div', { class: 'stack' }, h('h2', {}, 'No photos yet'),
            h('p', { class: 'prose' }, 'Add a photo now and another in a few weeks, in the same pose. This page puts the two next to each other, with your weight around each day.'),
            h('div', {}, add())),
          h('div', { class: 'photos-pair', 'aria-hidden': 'true' }, vacant('Now'), vacant('In a few weeks'))));
    }
    return h('div', { class: 'view photos' },
      h('div', { class: 'page-head' }, title, add()),
      compare(photos, ctx),
      timeline(photos, ctx));
  },
};

/* ---- comparing two photos ---- */
const vacant = (text) => h('div', { class: 'photos-frame photos-vacant' }, h('span', {}, text));
const frame = (p) => h('div', { class: 'photos-frame' }, h('img', { src: large(p), alt: called(p) }));
const caption = (p) => h('div', { class: 'photos-caption' },
  p.kg == null ? h('span', { class: 'muted' }, 'No weigh-in near this day') : h('span', { class: 'photos-weight num' }, weight(p.kg)),
  h('span', { class: 'muted' }, dateFull(p.date)));

function apart(days) {
  if (days < 14) return count(days, 'day');
  if (days < 63) return count(Math.round(days / 7), 'week');
  if (days < 700) return count(Math.round(days / 30.44), 'month');
  return `${Math.round(days / 36.525) / 10} years`;
}
/** What changed between two photos, in words: {big, rest}. Uses the numbers as shown, so the sum is always right. */
function change(a, b) {
  const days = daysBetween(a.date, b.date);
  if (!days) return { big: 'Same day', rest: 'Pick another date to see a change.' };
  if (a.kg == null || b.kg == null) return { big: `${apart(days)} apart`, rest: '' };
  if (a.kg_date === b.kg_date) return { big: `${apart(days)} apart`, rest: '' }; // one weigh-in can't show a change
  const diff = Math.round((Number(weightNumber(b.kg)) - Number(weightNumber(a.kg))) * 10) / 10;
  if (!diff) return { big: 'Same weight', rest: `after ${apart(days)}` };
  return { big: `${Math.abs(diff)} ${unit.weight} ${diff < 0 ? 'down' : 'up'}`, rest: `in ${apart(days)}` };
}

function compare(photos, ctx) {
  const inPose = (v) => photos.filter((p) => p.pose === v);
  const poses = POSES.filter(([v]) => inPose(v).length);
  const [pose, poseName] = poses.find(([v]) => v === ctx.params.get('pose')) ?? poses.find(([v]) => inPose(v).length > 1) ?? poses[0];
  const list = inPose(pose);
  const overlay = ctx.params.get('view') === 'overlay' && list.length > 1;

  // Choices live in the address. Changing one redraws the screen, so put the keyboard back where it was.
  const set = async (name, changes) => {
    const q = new URLSearchParams(location.search);
    for (const [k, v] of Object.entries(changes)) { if (v) q.set(k, v); else q.delete(k); }
    await ctx.go(`/photos?${q}`, { replace: true });
    document.querySelector(`.photos [name="${name}"]:is(select, :checked)`)?.focus({ preventScroll: true });
  };
  const posePicker = poses.length > 1 && field('Pose', { name: 'pose', options: poses, value: pose, onchange: (e) => set('pose', { pose: e.target.value, first: null, second: null }) });
  posePicker && posePicker.classList.add('photos-pose');
  const heading = h('h2', { class: 'tag is-body' }, 'Compare');

  if (list.length === 1) {
    const what = pose === 'other' ? 'photo' : `${poseName.toLowerCase()} photo`;
    return h('section', { class: 'card photos-compare' },
      h('div', { class: 'row photos-bar' }, heading, posePicker),
      h('p', {}, `Add a second ${what} to compare the two.`),
      h('div', { class: 'photos-pair' }, h('div', { class: 'photos-one' }, frame(list[0]), caption(list[0])), h('div', { class: 'photos-one', 'aria-hidden': 'true' }, vacant(`Your next ${what}`))));
  }

  let a = list.find((p) => p.id === ctx.params.get('first'));
  let b = list.find((p) => p.id === ctx.params.get('second') && p !== a);
  a ??= list.find((p) => p !== b);
  b ??= list.findLast((p) => p !== a);
  if (list.indexOf(a) > list.indexOf(b)) [a, b] = [b, a]; // always in time order
  const name = (p) => { const same = list.filter((x) => x.date === p.date); return `${dateShort(p.date, ctx.state.today)}${same.length > 1 ? `, photo ${same.indexOf(p) + 1}` : ''}`; };
  const pick = (key, label, mine, other) => field(label, {
    name: key, value: mine.id, options: list.filter((p) => p !== other).map((p) => [p.id, name(p)]),
    onchange: (e) => set(key, { pose, first: a.id, second: b.id, [key]: e.target.value }),
  });
  const words = change(a, b);
  const views = choices('How to show them', 'view', [['side', 'Side by side'], ['overlay', 'Overlay']], overlay ? 'overlay' : 'side', (v) => {
    const now = [...document.querySelectorAll('.photos-pair .photos-frame')].map(boxOf);
    left = [now[0], now.at(-1)];
    set('view', { view: v === 'overlay' && v });
  });
  views.classList.add('photos-view');

  const old = left;
  left = null;
  const pair = h('div', { class: `photos-pair${overlay ? ' photos-overlay' : ''}` },
    h('div', { class: 'photos-one' }, pick('first', 'Earlier photo', a, b), !overlay && frame(a), caption(a)),
    h('div', { class: 'photos-one' }, pick('second', 'Later photo', b, a), !overlay && frame(b), caption(b)),
    overlay && wipe(a, b, Boolean(old)));
  // Side by side, each photo goes to its own place. In the overlay only the later one does, and the line then brings in the other.
  if (old) queueMicrotask(() => [...pair.querySelectorAll('.photos-frame')].forEach((el, i) => glide(el, old[overlay ? 1 : i])));

  return h('section', { class: 'card photos-compare' },
    h('div', { class: 'row photos-bar' }, heading, posePicker, views),
    h('p', { class: 'photos-change' }, h('span', { class: 'big' }, words.big), ' ', words.rest),
    pair,
    (a.kg != null || b.kg != null) && h('p', { class: 'muted small' }, 'Weights come from the weigh-in closest to each photo.'));
}

const boxOf = (el) => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; };
/** Moves an element from where another one was to its own place. */
function glide(el, from) {
  const to = boxOf(el);
  play(el, [{ transformOrigin: '0 0', transform: `translate(${from[0] - to[0]}px, ${from[1] - to[1]}px) scale(${from[2] / to[2]})` }, { transformOrigin: '0 0', transform: 'none' }], { ms: 420 });
}

/** Both photos in one frame. Left of the line is the earlier one, right of it the later one. The line can `sweep` over them first. */
function wipe(a, b, sweep) {
  const move = (v) => {
    line = Math.max(0, Math.min(100, Math.round(v)));
    range.value = line;
    range.setAttribute('aria-valuetext', `${line}% ${dateFull(a.date)}, ${100 - line}% ${dateFull(b.date)}`);
  };
  const show = (v) => { at = v; stage.style.setProperty('--at', `${v}%`); };

  // What you see has some weight: it comes after `line`, the place you gave it, and passes it by a hair.
  let at = line;
  let speed = 0;
  let frame = 0;
  let last = 0;
  const step = (now) => {
    const time = Math.max(0, Math.min(0.03, (now - last) / 1000));
    last = now;
    speed += ((line - at) * 520 - speed * 33) * time;
    const next = at + speed * time;
    const there = still() || !stage.isConnected || (Math.abs(line - next) < 0.05 && Math.abs(speed) < 1);
    show(there ? line : next);
    frame = there ? 0 : requestAnimationFrame(step);
  };
  const drag = (v) => {
    if (passing) { show(Number.parseFloat(getComputedStyle(stage).getPropertyValue('--at'))); passing.cancel(); passing = null; }
    move(v);
    if (!frame) { last = performance.now(); speed = 0; frame = requestAnimationFrame(step); }
  };
  const follow = (e) => { const box = both.getBoundingClientRect(); drag(100 * (e.clientX - box.left) / box.width); };
  const range = h('input', { type: 'range', id: 'photos-line', min: 0, max: 100, step: 1, oninput: () => drag(range.valueAsNumber) });
  const layer = (p, cls) => h('div', { class: `photos-layer ${cls}` }, h('img', { src: large(p), alt: called(p), draggable: 'false' }));
  const both = h('div', {
    class: 'photos-frame photos-both',
    onpointerdown: (e) => { if (e.button) return; both.setPointerCapture(e.pointerId); follow(e); },
    onpointermove: (e) => { if (both.hasPointerCapture(e.pointerId)) follow(e); },
  }, layer(b, 'photos-under'), layer(a, 'photos-over'), h('i', { class: 'photos-line' }));
  // The handle you see is drawn here, so that it moves with the line. The slider's own handle is there too, unseen, and does the work.
  const stage = h('div', { class: 'photos-wipe' }, both, h('div', { class: 'photos-slide' }, range, h('i', { class: 'photos-knob', 'aria-hidden': 'true' })), h('label', { for: 'photos-line' }, 'Move the line to go from one photo to the other'));
  move(line);
  show(line);

  // Once, from one side to the other and back to its place, so you see that it can be moved.
  let passing = (sweep || moment() === 'enter') && play(stage, [{ '--at': '0%', easing: 'cubic-bezier(.45, 0, .3, 1)' }, { '--at': '100%', offset: 0.5, easing: EASE.land }, { '--at': `${line}%` }], { ms: 1150, delay: sweep ? 260 : 100, ease: 'linear' });
  if (passing) {
    passing.pause();
    passing.finished.then(() => { passing = null; }, () => {});
    Promise.allSettled([...both.querySelectorAll('img')].map((img) => img.decode())).then(() => passing && stage.isConnected && whenSeen(stage, passing));
  }
  return stage;
}

/* ---- every photo, newest first ---- */
function timeline(photos, ctx) {
  const months = new Map();
  for (const p of [...photos].reverse()) {
    const month = dateFull(p.date).replace(/^\d+ /, '');
    months.set(month, [...(months.get(month) ?? []), p]);
  }
  const all = h('section', { class: 'photos-all', 'aria-labelledby': 'photos-all' }, h('h2', { id: 'photos-all' }, 'All photos'),
    [...months].map(([month, list]) => h('div', { class: 'stack' }, h('h3', {}, month),
      h('ul', { class: 'photos-grid' }, list.map((p) => h('li', { 'data-id': p.id },
        h('button', { type: 'button', class: 'photos-thumb', onclick: () => photoDialog(p, ctx.state.today) },
          h('span', { class: 'photos-frame' }, smallPicture(p)),
          h('span', { class: 'photos-date', 'aria-hidden': 'true' }, dateShort(p.date)),
          h('span', { class: 'muted num' }, p.kg == null ? 'No weigh-in' : weight(p.kg)))))))));
  lean(all, '.photos-thumb');
  return all;
}

/* ---- the small photo grows into the large one, and goes back ---- */
/** Where the photo itself is drawn. The box of a large one can be wider than the photo. */
function drawn(img, p) {
  const [x, y, wide, tall] = boxOf(img);
  const k = Math.min(wide / p.w, tall / p.h);
  return [x + (wide - p.w * k) / 2, y + (tall - p.h * k) / 2, p.w * k, p.h * k];
}

/** The photo on its way now, if there is one: {box, end}. */
let flight = null;
/**
 * Flies a copy of a photo over everything, dialogs included. `to` is asked again each frame, because the place it goes to may still be moving
 * itself; without an answer the copy fades where it is. `landed` runs when it is there and `ready`, and only then the copy goes.
 */
function travel(src, from, to, { ms, ready, landed }) {
  flight?.end();
  const copy = h('div', { class: 'photos-copy', popover: 'manual', 'aria-hidden': 'true' }, h('img', { src, alt: '', decoding: 'sync' }));
  const lift = '0 30px 60px rgb(20 24 27 / .35)';
  const trip = play(copy, [{ boxShadow: '0 0 0 rgb(20 24 27 / 0)' }, { boxShadow: lift, offset: 0.3 }, { boxShadow: '0 0 0 rgb(20 24 27 / 0)' }], { ms, ease: EASE.land, fill: 'both' });
  let come = !ready;
  ready?.then(() => { come = true; });
  const mine = {
    box: from,
    end() { trip.cancel(); copy.remove(); if (flight === mine) flight = null; landed(); },
  };
  const step = () => {
    if (flight !== mine) return;
    const goal = to();
    const part = trip.effect.getComputedTiming().progress ?? 1;
    if (goal) mine.box = from.map((v, i) => v + (goal[i] - v) * part);
    const [x, y, wide, tall] = mine.box;
    Object.assign(copy.style, { transform: `translate(${x}px, ${y}px)`, width: `${wide}px`, height: `${tall}px` });
    if (goal && !(come && trip.playState === 'finished')) { requestAnimationFrame(step); return; }
    flight = null;
    landed();
    const fade = play(copy, [{ opacity: 1 }, { opacity: 0 }], { ms: 140, ease: 'linear', fill: 'both' });
    after(fade, () => copy.remove());
  };
  document.body.append(copy);
  copy.showPopover();
  flight = mine;
  step();
}

/** Makes the large photo in a dialog come out of its small one, and go back into it when the dialog closes. Gives what to call when there is no small one left. */
function growFrom(small, dialog, big, p) {
  let over = still() || !small?.isConnected || !('popover' in big);
  const start = !over && (flight?.photo === p.id ? flight.box : boxOf(small));
  const hide = (el, on) => { el.style.opacity = on ? '0' : ''; };
  if (!over) {
    travel(thumb(p), start, () => dialog.open && drawn(big, p), { ms: 520, ready: big.decode().catch(() => {}), landed: () => hide(big, false) });
    flight.photo = p.id;
    hide(big, true);
    hide(small, true);
  }
  // It leaves while the dialog is still there. After a save the dialog waits a moment for its tick, and so does the photo.
  const back = () => {
    const from = flight?.photo === p.id ? flight.box : drawn(big, p);
    if (still() || !from[2]) { flight?.end(); hide(small, false); return; }
    travel(large(p), from, () => small.isConnected && boxOf(small), { ms: 420, landed: () => hide(small, false) });
    flight.photo = p.id;
    hide(big, true);
  };
  const close = dialog.close.bind(dialog);
  const leave = (wait = 0) => {
    if (over) return;
    over = true;
    if (wait) setTimeout(back, wait); else back();
  };
  dialog.close = (wait) => { leave(wait); close(wait); };
  dialog.addEventListener('close', () => leave());
  return () => { over = true; };
}

/** A round glass over the large photo. It shows the place you point at twice as large. */
function lens(box, big, p) {
  const glass = h('i', { class: 'photos-lens', 'aria-hidden': 'true', style: { 'background-image': `url(${large(p)})` } });
  box.append(glass);
  const away = () => box.classList.remove('photos-looking');
  pointing(box, (e) => {
    const [x, y, wide, tall] = drawn(big, p);
    const [px, py] = [e.clientX - x, e.clientY - y];
    if (flight || px < 0 || py < 0 || px > wide || py > tall) { away(); return; }
    const [bx, by] = boxOf(box);
    const half = glass.offsetWidth / 2;
    Object.assign(glass.style, { translate: `${e.clientX - bx - half}px ${e.clientY - by - half}px`, backgroundSize: `${wide * 2}px ${tall * 2}px`, backgroundPosition: `${half - px * 2}px ${half - py * 2}px` });
    box.classList.add('photos-looking');
  }, away);
}

function photoDialog(p, today) {
  const remove = h('button', { type: 'button', class: 'btn danger photos-delete', onclick: () => confirmDialog('Delete this photo?', `${called(p)}. It will be removed from this Mac for good, and you can’t undo that.`, 'Delete photo', async () => {
    const r = await api('DELETE', `/api/photos/${p.id}`);
    stay(); // it's gone, so there is nothing to go back to
    d.close();
    return r;
  }) }, 'Delete photo');
  const d = formDialog(called(p), h('div', { class: 'photos-open' },
    h('div', { class: 'photos-large' }, h('img', { src: large(p), alt: called(p), width: p.w, height: p.h })),
    h('div', { class: 'stack' },
      p.kg != null && h('p', {}, `Your weight around this day was ${weight(p.kg)}.`),
      field('Date', { name: 'date', type: 'date', value: p.date, max: today }),
      choices('Pose', 'pose', POSES, p.pose),
      field('Note', { name: 'note', multiline: true, value: p.note, maxlength: 300 }))), {
    wide: true,
    submit: async (v) => {
      checkDate(v.date, today);
      const saved = await api('PATCH', `/api/photos/${p.id}`, v);
      return { label: called(saved), change: saved.change };
    },
  });
  d.querySelector('.actions').prepend(remove);
  // Opening a photo is mostly for looking, so don't jump down to the first field.
  d.querySelector('.icon-btn').focus();
  d.scrollTop = 0;
  d.classList.add('from-photo');
  const box = d.querySelector('.photos-large');
  const stay = growFrom(pictures.get(p.id), d, box.firstChild, p);
  lens(box, box.firstChild, p);
}

function checkDate(date, today) {
  if (!date) throw new Error('Pick the day the photo was taken.');
  if (date > today) throw new Error('That date is in the future. Pick today or an earlier day.');
}

/* ---- adding ---- */
const isPhoto = (f) => f.type.startsWith('image/') || /\.(heic|heif)$/i.test(f.name);
/** The browser's own network errors say "Failed to fetch"; ours already say what to do. */
const plain = (e) => (e instanceof TypeError ? 'Fytmi isn’t running. Start it again, then try once more.' : e.message || 'That didn’t work. Try again.');

function addDialog(today) {
  const items = new Set(); // {key, file, li, p?, problem?, state: 'waiting' | 'ready' | 'failed'}
  let made = 0;
  let queue = Promise.resolve();
  let batch = 0; // how many are in the row being prepared now
  let saving = false;
  let closed = false;

  const input = h('input', { type: 'file', multiple: true, accept: 'image/*,.heic,.heif', hidden: true, 'aria-label': 'Photos', onchange: () => { const files = [...input.files]; input.value = ''; take(files); } });
  const choose = h('button', { type: 'button', class: 'btn', onclick: () => input.click() }, 'Choose photos');
  const zone = h('div', { class: 'photos-drop' }, h('span', { class: 'photos-sheets', 'aria-hidden': 'true' }, h('i'), h('i')), h('p', {}, 'Drop photos here, or choose them. You can add several at once.'), choose, input);
  const status = h('p', { role: 'status' });
  const bar = h('div', { class: 'meter is-me photos-bar-moves', hidden: true }, h('i'));
  let leaving = 0; // the bar goes a moment after it is full
  const list = h('ul', { class: 'photos-list' });
  const by = (state) => [...items].filter((i) => i.state === state);

  function say(text, share) {
    status.textContent = text;
    clearTimeout(leaving);
    const full = share == null && !bar.hidden && !still();
    if (full) leaving = setTimeout(() => { bar.hidden = true; }, 420);
    else bar.hidden = share == null;
    bar.firstChild.style.setProperty('--v', share ?? (full ? 1 : 0));
  }
  const shut = { height: '0px', paddingTop: '0px', paddingBottom: '0px', borderTopWidth: '0px', overflow: 'clip' };
  const open = (li) => ({ height: `${li.offsetHeight}px`, overflow: 'clip' });
  /** Takes a row from the height it `was` to its own. What is below it slides along instead of jumping. */
  function settleRow(li, was, delay = 0) {
    li.getAnimations().forEach((a) => { if (a.id === 'tall') a.cancel(); });
    play(li, [was, open(li)], { ms: 380, delay, ease: EASE.land, id: 'tall' });
  }
  function redraw(li, ...content) {
    const was = open(li);
    li.replaceChildren(...content);
    settleRow(li, was);
  }
  function update() {
    const waiting = by('waiting').length;
    const ready = by('ready').length;
    const button = d.querySelector('.actions .main-action');
    button.disabled = waiting > 0 || saving;
    button.textContent = ready > 1 ? `Add ${ready} photos` : ready ? 'Add photo' : 'Add photos';
    if (!waiting) batch = 0;
    if (ready) d.querySelector('.error[role=alert]').hidden = true;
    if (saving) return;
    if (waiting) say(`Getting photos ready: ${batch - waiting} of ${batch} done`, (batch - waiting) / batch);
    else say('');
  }
  function drop(item) {
    items.delete(item);
    item.li.inert = true;
    const gone = play(item.li, [{ ...open(item.li), opacity: 1 }, { opacity: 0, offset: 0.6 }, { ...shut, opacity: 0 }], { ms: 220, ease: 'ease-in-out', fill: 'both' });
    after(gone, () => item.li.remove());
    if (item.p) URL.revokeObjectURL(item.p.url);
    if (item.state === 'waiting') batch -= 1;
  }
  const cross = (item) => iconButton('close', `Leave out ${item.file.name}`, () => { if (saving) return; drop(item); update(); choose.focus(); });

  function take(files) {
    if (saving) return;
    for (const [n, file] of files.entries()) {
      const item = { key: ++made, file, state: 'waiting' };
      item.li = h('li', { class: 'photos-item' }, h('div', { class: 'photos-frame' }), h('p', { class: 'muted photos-file' }, `Getting ${file.name} ready`), cross(item));
      items.add(item);
      batch += 1;
      list.append(item.li);
      const delay = Math.min(n, 8) * 80;
      settleRow(item.li, shut, delay);
      play(item.li, [{ transform: 'translateY(-46px) rotate(-1.5deg)', opacity: 0 }, { opacity: 1, offset: 0.3 }, { transform: 'none' }], { ms: 520, delay, ease: EASE.land });
      queue = queue.then(() => prepare(item)); // one at a time: photos are big
    }
    update();
  }
  async function prepare(item) {
    if (closed || !items.has(item)) return;
    try {
      if (!isPhoto(item.file)) throw new Error('That file isn’t a photo this app can open.');
      const p = await preparePhoto(item.file);
      if (closed || !items.has(item)) { URL.revokeObjectURL(p.url); return; }
      const known = p.taken && !Number.isNaN(Date.parse(p.taken)) && p.taken <= today && p.taken >= '1950-01-01';
      Object.assign(item, { p, state: 'ready', problem: h('p', { class: 'error', hidden: true }) });
      const img = h('img', { src: p.url, alt: item.file.name });
      redraw(item.li,
        h('div', { class: 'photos-frame' }, img),
        h('div', { class: 'stack', role: 'group', 'aria-label': item.file.name },
          field('Date', { name: `date${item.key}`, type: 'date', value: known ? p.taken : today, max: today, hint: !known && 'This file has no usable date, so check this one.' }),
          choices('Pose', `pose${item.key}`, POSES, 'front'), item.problem),
        cross(item));
      play(img, [{ transform: 'translateY(-100%)' }, { transform: 'none' }], { ms: 480, ease: EASE.land }); // the print slides into its frame
    } catch (e) {
      if (closed || !items.has(item)) return;
      item.state = 'failed';
      item.li.classList.add('photos-failed');
      redraw(item.li, h('div', { class: 'photos-file' }, h('p', {}, item.file.name), h('p', { class: 'error' }, plain(e))), cross(item));
    }
    update();
  }

  const d = formDialog('Add photos', h('div', { class: 'stack' }, zone, status, bar, list), {
    action: 'Add photos',
    submit: async (v) => {
      const ready = by('ready');
      if (!ready.length) throw new Error('Choose a photo first.');
      for (const i of ready) checkDate(v[`date${i.key}`], today);
      saving = true;
      let saved = 0;
      try {
        for (const [n, i] of ready.entries()) {
          if (closed) break;
          say(`Adding photo ${n + 1} of ${ready.length}`, n / ready.length);
          try {
            await savePhoto(i.p, { kind: 'progress', date: v[`date${i.key}`], pose: v[`pose${i.key}`] });
            saved += 1;
            drop(i);
          } catch (e) { i.problem.textContent = plain(e); i.problem.hidden = false; }
        }
      } finally { saving = false; if (!closed) update(); }
      if (closed) return saved ? { label: `${count(saved, 'photo')} added` } : null;
      if (saved < ready.length) throw new Error(`${saved ? `${count(saved, 'photo')} added. ` : ''}${ready.length - saved === 1 ? '1 photo wasn’t added. Try again, or leave it out.' : `${ready.length - saved} photos weren’t added. Try again, or leave them out.`}`);
      return { label: `${count(saved, 'photo')} added` };
    },
  });
  d.addEventListener('close', () => { closed = true; for (const i of items) if (i.p) URL.revokeObjectURL(i.p.url); });
  const files = (e) => e.dataTransfer?.types.includes('Files');
  let frame = 0;
  /** The grid lights up around the files you are holding. */
  const light = (e) => { frame ||= requestAnimationFrame(() => { frame = 0; const r = zone.getBoundingClientRect(); zone.style.setProperty('--file-x', `${e.clientX - r.x}px`); zone.style.setProperty('--file-y', `${e.clientY - r.y}px`); }); };
  d.addEventListener('dragover', (e) => { if (!files(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; zone.classList.add('photos-over-zone'); light(e); });
  d.addEventListener('dragleave', (e) => { if (!d.contains(e.relatedTarget)) zone.classList.remove('photos-over-zone'); });
  d.addEventListener('drop', (e) => { if (!files(e)) return; e.preventDefault(); zone.classList.remove('photos-over-zone'); take([...e.dataTransfer.files]); });
  choose.focus();
}
