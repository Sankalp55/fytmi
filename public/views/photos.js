import { h, api, field, choices, formDialog, confirmDialog, iconButton, weight, weightNumber, unit, dateShort, dateFull, daysBetween } from '../lib/ui.js';
import { preparePhoto, savePhoto } from '../lib/photo.js';

const POSES = [['front', 'Front'], ['side', 'Side'], ['back', 'Back'], ['other', 'Other']];
const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
/** "Front photo, 3 November 2026" */
const called = (p) => `${p.pose === 'other' ? 'Photo' : `${POSES.find(([v]) => v === p.pose)?.[1] ?? 'Front'} photo`}, ${dateFull(p.date)}`;
const large = (p) => `/photos/${p.id}.jpg`;
const thumb = (p) => `/photos/${p.id}-small.jpg`;

/** Where the line stands in the overlay, in percent. Kept here so a redraw doesn't move it. */
let line = 50;
/** Small pictures already on the screen, by photo. Reused so they don't blink each time the screen redraws. */
const pictures = new Map();
function smallPicture(p) {
  if (!pictures.has(p.id)) pictures.set(p.id, h('img', { src: thumb(p), loading: 'lazy' }));
  const img = pictures.get(p.id);
  img.alt = called(p);
  return img;
}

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
  const views = choices('How to show them', 'view', [['side', 'Side by side'], ['overlay', 'Overlay']], overlay ? 'overlay' : 'side', (v) => set('view', { view: v === 'overlay' && v }));
  views.classList.add('photos-view');

  return h('section', { class: 'card photos-compare' },
    h('div', { class: 'row photos-bar' }, heading, posePicker, views),
    h('p', { class: 'photos-change' }, h('span', { class: 'big' }, words.big), ' ', words.rest),
    h('div', { class: `photos-pair${overlay ? ' photos-overlay' : ''}` },
      h('div', { class: 'photos-one' }, pick('first', 'Earlier photo', a, b), !overlay && frame(a), caption(a)),
      h('div', { class: 'photos-one' }, pick('second', 'Later photo', b, a), !overlay && frame(b), caption(b)),
      overlay && wipe(a, b)),
    (a.kg != null || b.kg != null) && h('p', { class: 'muted small' }, 'Weights come from the weigh-in closest to each photo.'));
}

/** Both photos in one frame. Left of the line is the earlier one, right of it the later one. */
function wipe(a, b) {
  const move = (v) => {
    line = Math.max(0, Math.min(100, Math.round(v)));
    range.value = line;
    range.setAttribute('aria-valuetext', `${line}% ${dateFull(a.date)}, ${100 - line}% ${dateFull(b.date)}`);
    stage.style.setProperty('--at', `${line}%`);
  };
  const follow = (e) => { const box = both.getBoundingClientRect(); move(100 * (e.clientX - box.left) / box.width); };
  const range = h('input', { type: 'range', id: 'photos-line', min: 0, max: 100, step: 1, oninput: () => move(range.valueAsNumber) });
  const layer = (p, cls) => h('div', { class: `photos-layer ${cls}` }, h('img', { src: large(p), alt: called(p), draggable: 'false' }));
  const both = h('div', {
    class: 'photos-frame photos-both',
    onpointerdown: (e) => { if (e.button) return; both.setPointerCapture(e.pointerId); follow(e); },
    onpointermove: (e) => { if (both.hasPointerCapture(e.pointerId)) follow(e); },
  }, layer(b, 'photos-under'), layer(a, 'photos-over'), h('i', { class: 'photos-line' }));
  const stage = h('div', { class: 'photos-wipe' }, both, range, h('label', { for: 'photos-line' }, 'Move the line to go from one photo to the other'));
  move(line);
  return stage;
}

/* ---- every photo, newest first ---- */
function timeline(photos, ctx) {
  const months = new Map();
  for (const p of [...photos].reverse()) {
    const month = dateFull(p.date).replace(/^\d+ /, '');
    months.set(month, [...(months.get(month) ?? []), p]);
  }
  return h('section', { class: 'photos-all', 'aria-labelledby': 'photos-all' }, h('h2', { id: 'photos-all' }, 'All photos'),
    [...months].map(([month, list]) => h('div', { class: 'stack' }, h('h3', {}, month),
      h('ul', { class: 'photos-grid' }, list.map((p) => h('li', { 'data-id': p.id },
        h('button', { type: 'button', class: 'photos-thumb', onclick: () => photoDialog(p, ctx.state.today) },
          h('span', { class: 'photos-frame' }, smallPicture(p)),
          h('span', { class: 'photos-date', 'aria-hidden': 'true' }, dateShort(p.date)),
          h('span', { class: 'muted num' }, p.kg == null ? 'No weigh-in' : weight(p.kg)))))))));
}

function photoDialog(p, today) {
  const remove = h('button', { type: 'button', class: 'btn danger photos-delete', onclick: () => confirmDialog('Delete this photo?', `${called(p)}. It will be removed from this Mac for good, and you can’t undo that.`, 'Delete photo', async () => {
    const r = await api('DELETE', `/api/photos/${p.id}`);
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
  const zone = h('div', { class: 'photos-drop' }, h('p', {}, 'Drop photos here, or choose them. You can add several at once.'), choose, input);
  const status = h('p', { role: 'status' });
  const bar = h('div', { class: 'meter is-me', hidden: true }, h('i'));
  const list = h('ul', { class: 'photos-list' });
  const by = (state) => [...items].filter((i) => i.state === state);

  function say(text, share) {
    status.textContent = text;
    bar.hidden = share == null;
    bar.firstChild.style.setProperty('--v', share ?? 0);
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
    item.li.remove();
    if (item.p) URL.revokeObjectURL(item.p.url);
    if (item.state === 'waiting') batch -= 1;
  }
  const cross = (item) => iconButton('close', `Leave out ${item.file.name}`, () => { if (saving) return; drop(item); update(); choose.focus(); });

  function take(files) {
    if (saving) return;
    for (const file of files) {
      const item = { key: ++made, file, state: 'waiting' };
      item.li = h('li', { class: 'photos-item' }, h('div', { class: 'photos-frame' }), h('p', { class: 'muted photos-file' }, `Getting ${file.name} ready`), cross(item));
      items.add(item);
      batch += 1;
      list.append(item.li);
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
      item.li.replaceChildren(
        h('div', { class: 'photos-frame' }, h('img', { src: p.url, alt: item.file.name })),
        h('div', { class: 'stack', role: 'group', 'aria-label': item.file.name },
          field('Date', { name: `date${item.key}`, type: 'date', value: known ? p.taken : today, max: today, hint: !known && 'This file has no usable date, so check this one.' }),
          choices('Pose', `pose${item.key}`, POSES, 'front'), item.problem),
        cross(item));
    } catch (e) {
      if (closed || !items.has(item)) return;
      item.state = 'failed';
      item.li.classList.add('photos-failed');
      item.li.replaceChildren(h('div', { class: 'photos-file' }, h('p', {}, item.file.name), h('p', { class: 'error' }, plain(e))), cross(item));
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
  d.addEventListener('dragover', (e) => { if (!files(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; zone.classList.add('photos-over-zone'); });
  d.addEventListener('dragleave', (e) => { if (!d.contains(e.relatedTarget)) zone.classList.remove('photos-over-zone'); });
  d.addEventListener('drop', (e) => { if (!files(e)) return; e.preventDefault(); zone.classList.remove('photos-over-zone'); take([...e.dataTransfer.files]); });
  choose.focus();
}
