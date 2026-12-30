// The agent panel: write anything, watch it get saved, undo it if it's wrong.
import { h, api, headers, logName, icon, iconButton, undo, toast, confirmDialog } from './lib/ui.js';
import { preparePhoto, savePhoto } from './lib/photo.js';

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

export function createAgent({ changed }) {
  let messages = [];
  let busy = false;
  let photo = null;
  let live = null;
  let given = ''; // text a button put in the box, which the next button may replace

  const log = h('div', { class: 'agent-log', tabindex: 0, role: 'log', 'aria-label': 'Conversation with the agent' });
  const input = h('textarea', { rows: 1, placeholder: 'Tell it anything', 'aria-label': 'Tell the agent anything', maxlength: 4000 });
  const attached = h('div', { class: 'attached', hidden: true });
  const file = h('input', { type: 'file', accept: 'image/*,.heic,.heif', hidden: true });
  const attach = iconButton('photo', 'Attach a photo', () => file.click());
  const send = h('button', { class: 'btn send' }, 'Send');
  const form = h('form', { class: 'agent-form' }, attached, input, h('div', { class: 'row' }, attach, file, send));
  const clear = iconButton('trash', 'Clear conversation', () => confirmDialog('Clear this conversation?', 'The messages and any photos you attached here are deleted for good. Your log and what the agent remembers about you stay.', 'Clear conversation', async () => { await api('DELETE', '/api/messages'); await load(); }));
  const panel = h('aside', { class: 'agent', id: 'agent', 'aria-label': 'Agent' },
    h('div', { class: 'agent-head' }, h('h2', {}, 'Agent'), h('div', { class: 'row', style: { gap: 0 } }, clear, h('button', { type: 'button', class: 'icon-btn close', 'aria-label': 'Close agent', onclick: () => close() }, icon('close')))), log, form);
  const opener = h('button', { type: 'button', class: 'agent-open', 'aria-controls': 'agent', 'aria-expanded': 'false', onclick: () => open() }, 'Tell it anything');

  // On a phone the panel covers the page, so the page behind it is out of reach until it closes.
  const small = matchMedia('(max-width: 760px)');
  const cover = () => { const on = small.matches && panel.classList.contains('open'); for (const el of [document.querySelector('.skip'), ...panel.parentElement.children]) if (el !== panel) el.inert = on; };
  small.addEventListener('change', cover);
  function open(focus = input) { panel.classList.add('open'); cover(); opener.setAttribute('aria-expanded', 'true'); setTimeout(() => focus.focus({ preventScroll: true }), 60); bottom(); }
  function close() { if (!panel.classList.contains('open')) return; panel.classList.remove('open'); cover(); opener.setAttribute('aria-expanded', 'false'); opener.focus(); }
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.isComposing && !document.querySelector('dialog[open]')) close(); });

  const bottom = () => { log.scrollTop = log.scrollHeight; };
  const nearBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 90;

  const receipt = (c, from = logName()) => h('div', { class: `receipt is-${c.colour}${c.undone ? ' undone' : ''}` }, h('span', {}, c.undone ? `${c.label} (undone)` : c.label),
    !c.undone && h('button', { type: 'button', class: 'btn quiet', 'aria-label': `Undo: ${c.label}`, onclick: async (e) => {
      const byKeyboard = e.currentTarget.matches(':focus-visible');
      if (await undo(c.change, from)) { await load(); changed(); if (byKeyboard) input.focus(); }
    } }, 'Undo'));
  const bubble = (m) => (m.role === 'user'
    ? h('div', { class: 'said' }, h('div', {}, m.photo_id && h('img', { src: m.preview ?? `/photos/${m.photo_id}-small.jpg`, alt: 'Photo you attached' }), m.text,
      // Saved before Fytmi was closed, with no answer to show it under.
      m.changes?.length > 0 && h('div', { class: 'reply' }, m.changes.map((c) => receipt(c)))))
    : h('div', { class: `reply${m.failed ? ' failed' : ''}` }, (m.changes ?? []).map((c) => receipt(c)), prose(m.text)));

  function draw() {
    const stick = nearBottom();
    log.replaceChildren(...(messages.length || live ? messages.map(bubble) : [h('div', { class: 'agent-hint' }, h('p', {}, 'Tell me what you ate, how you trained, what you weigh or what you’re aiming for. I save it in the right place and remember what matters.'), ...EXAMPLES.map((t) => h('button', { type: 'button', onclick: () => ask(t) }, t)))]));
    if (live) log.append(live);
    if (stick) bottom();
    clear.hidden = !messages.length;
  }
  async function load({ again = false } = {}) {
    if (busy) return;
    const next = await api('GET', '/api/messages');
    if (!again && log.firstChild && JSON.stringify(next) === JSON.stringify(messages)) return; // a redraw would lose the focus and any text you selected
    messages = next;
    draw();
  }

  function setPhoto(p) {
    if (photo && photo !== p) URL.revokeObjectURL(photo.url);
    photo = p;
    attached.hidden = !p;
    attached.replaceChildren(...(p ? [h('img', { src: p.url, alt: '' }), h('span', {}, 'Photo attached'), iconButton('close', 'Remove photo', () => setPhoto(null))] : []));
  }
  file.addEventListener('change', async () => {
    const f = file.files[0];
    file.value = '';
    if (!f) return;
    try { setPhoto(await preparePhoto(f)); input.focus(); } catch (e) { toast(e.message); }
  });

  function grow() { input.style.height = 'auto'; input.style.height = `${Math.min(180, input.scrollHeight)}px`; }
  input.addEventListener('input', grow);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!busy) form.requestSubmit(); } });

  function setBusy(on) {
    busy = on;
    send.textContent = on ? 'Stop' : 'Send';
    attach.disabled = on;
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (busy) { api('POST', '/api/chat/stop').catch(() => {}); return; }
    const text = input.value.trim();
    if (!text && !photo) { input.focus(); return; }
    say(text, { typed: true });
  });
  /** One message and its answer. `typed` is what was in the box; otherwise the box and its photo are left alone. */
  async function say(text, { typed = false } = {}) {
    setBusy(true);
    const sent = typed ? photo : null;
    let photoId = null;
    try { if (sent) photoId = (await savePhoto(sent, { kind: 'chat' })).id; } catch (err) { setBusy(false); toast(err.message); return; }
    if (typed) {
      input.value = '';
      grow();
      photo = null;
      setPhoto(null);
    }
    messages.push({ role: 'user', text: text || 'Sent a photo', photo_id: photoId });
    const saves = h('div', { class: 'stack-s' });
    const words = h('div', { class: 'stack-s' });
    const working = h('div', { class: 'working' }, 'Thinking');
    live = h('div', { class: 'reply' }, saves, words, working);
    draw();
    bottom();
    let reply = '';
    let finished = null;
    const kept = [];
    const onEvent = (ev) => {
      const stick = nearBottom();
      if (ev.type === 'text') { reply += ev.text; working.hidden = Boolean(reply.trim()); words.replaceChildren(...prose(reply)); }
      if (ev.type === 'working') { working.hidden = false; working.textContent = ev.label; }
      if (ev.type === 'saved') { kept.push(ev.change); saves.append(receipt(ev.change)); changed(); }
      if (ev.type === 'done') finished = ev.message;
      if (ev.type === 'error') throw new Error(ev.error);
      if (stick) bottom();
    };
    /** Puts the message back when it got no answer, unless you are already writing the next one. */
    const giveBack = () => { if (input.value.trim()) return; input.value = text; grow(); if (sent && !photo) setPhoto(sent); };
    try {
      const res = await fetch('/api/chat', { method: 'POST', headers: { ...headers(), 'content-type': 'application/json' }, body: JSON.stringify({ text, photo: photoId }) });
      if (!res.ok) throw new Error((await res.json()).error);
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
      messages.push(finished);
      if (finished.failed && !finished.changes?.length) giveBack();
    } catch (err) {
      messages.push({ role: 'agent', text: err instanceof TypeError ? 'Fytmi isn’t running. Start it again, then reload this page.' : err.message, failed: 1, changes: kept });
      if (!kept.length) giveBack();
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
    grow();
    input.focus();
  }
  return { panel, opener, load, open, ask, tell };
}
