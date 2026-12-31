// One turn of the agent, online: through the Claude API, paid for by whoever runs the site. The rules, what the agent knows and the tools
// are the ones the Mac version uses. On a Mac, Claude Code runs the loop below; here it is written out.
import Anthropic from '@anthropic-ai/sdk';
import { InputError } from '../store.mjs';
import { RULES, labelFor, promptFor } from '../agent.mjs';
import { TOOLS, asText, useTool } from '../tools.mjs';

/** The names someone can choose from with FYTMI_MODEL. The first is far the cheapest, and what a site starts with. */
export const ONLINE_MODELS = { haiku: ['claude-haiku-5-5', 'medium', 'Claude Haiku 5.5'], sonnet: ['claude-sonnet-5-6', 'low', 'Claude Sonnet 5.6'], opus: ['claude-opus-5-6', 'low', 'Claude Opus 5.6'] };
const ROUNDS = 12;

export function openClaude({ key, model = 'haiku' }) {
  const [id, effort, name] = ONLINE_MODELS[model] ?? ONLINE_MODELS.haiku;
  // It tries again by itself, but only until an answer starts. A function has five minutes for everything.
  return { id, effort, name, client: new Anthropic({ apiKey: key, maxRetries: 2, timeout: 60000, streamIdleTimeout: 60000 }) };
}

/* The same list in the same words for everybody, so Claude can reuse what it has read before, which costs a tenth. */
const LIST = Object.entries(TOOLS).map(([name, t]) => ({ name, description: t.description, input_schema: t.input }));
const reuse = { cache_control: { type: 'ephemeral' } };

/**
 * Asks, does what Claude asks for, and tells it how that went, until it has said what it wants to say. Never throws.
 * Gives {text, end, error}, where end is 'done', 'stopped', 'timeout', 'refused', 'cut' or 'error'.
 */
async function talk({ claude, prompt, use, onText, onTool, signal, timeout }) {
  const clock = AbortSignal.timeout(timeout);
  const halt = AbortSignal.any([signal, clock]);
  const messages = [{ role: 'user', content: prompt }];
  let text = '';
  let asked = false;
  const say = (t) => { text += t; onText(t); };
  try {
    for (let round = 1; round <= ROUNDS; round += 1) {
      const before = text;
      const stream = claude.client.messages.stream({
        model: claude.id, max_tokens: 8000, output_config: { effort: claude.effort }, ...reuse,
        system: [{ type: 'text', text: RULES, ...reuse }], tools: LIST, messages,
        ...(round === ROUNDS && { tool_choice: { type: 'none' } }), // the last chance to say something
      }, { signal: halt });
      let gap = false; // what it says before and after using a tool are separate paragraphs
      stream.on('streamEvent', (e) => {
        if (e.type !== 'content_block_start') return;
        if (e.content_block.type === 'tool_use') onTool(e.content_block.name);
        if (e.content_block.type === 'text') gap = Boolean(text) && !text.endsWith('\n');
      });
      stream.on('text', (t) => { if (!t) return; if (gap) say('\n\n'); gap = false; say(t); });
      let answer;
      try { answer = await stream.finalMessage(); } catch (e) {
        // Broken off before a word was shown. Nothing was done either: the tools wait for the whole answer.
        if (halt.aborted || asked || !stream.response || text !== before) throw e;
        asked = true;
        round -= 1;
        continue;
      }
      if (answer.stop_reason === 'end_turn' || answer.stop_reason === 'stop_sequence') return { text, end: 'done' };
      if (answer.stop_reason === 'refusal') return { text: before, end: 'refused' };
      // Cut off. What it wanted to do may be half written, so none of it is done.
      if (answer.stop_reason === 'max_tokens' || answer.stop_reason === 'model_context_window_exceeded') return { text, end: 'cut' };
      if (answer.stop_reason !== 'tool_use') return { text: before, end: 'error', error: new Error(`Unexpected stop: ${answer.stop_reason}`) };
      const results = [];
      for (const call of answer.content.filter((b) => b.type === 'tool_use')) { // one after the other: they change the same log
        halt.throwIfAborted();
        results.push({ type: 'tool_result', tool_use_id: call.id, ...(await use(call.name, call.input)) });
      }
      messages.push({ role: 'assistant', content: answer.content }, { role: 'user', content: results }); // its own words back exactly as they came
    }
    return { text, end: 'cut' };
  } catch (error) {
    if (signal.aborted) return { text, end: 'stopped' };
    if (clock.aborted) return { text, end: 'timeout' };
    return { text, end: 'error', error };
  }
}

/** What went wrong, for the person. The real reason goes to the site's own log: it is for whoever pays the bill. */
function sorry(e) {
  const why = String(e?.apiMessage ?? e?.message ?? e);
  console.error('Claude API:', e?.status ?? '', e?.type ?? '', why.slice(0, 600));
  if (/specified (workspace )?API usage limits/i.test(why) || e?.errorCode === 'enforced_spend_limit_reached') return 'The agent has used up what it may cost this month. Everything else in the app still works.';
  if ([401, 402, 403, 404].includes(e?.status) || /credit balance is too low/i.test(why)) return 'The agent is switched off at the moment. Everything else in the app still works. Tell whoever runs this site.';
  if (e?.status === 429 || e?.status >= 500 || ['overloaded_error', 'api_error'].includes(e?.type)) return 'Claude is busy right now. Everything in the app still works; try me again in a minute.';
  if (/^APIConnection/.test(e?.name)) return 'I couldn’t reach Claude.';
  return 'Something went wrong and I couldn’t finish.';
}

/** Puts their message in the log. Gives what Claude is to be asked, and finish(reply, failed) for the end of the answer. `reply` can also be made from
    the sentence about what was saved, which is only certain at the moment it is written down. */
export async function startTurn({ me, turn, text, photo }) {
  const moment = new Date(); // something said just before midnight stays on that day
  const now = () => moment;
  const prompt = await me.work((s) => {
    const p = promptFor(s, { text, photo });
    s.addMessage({ role: 'user', text: text || 'Sent a photo', turn, photo_id: photo });
    return p;
  }, { as: { now } });
  const finish = (reply, failed = false) => me.work((s) => {
    const had = s.endOf(turn); // the end came from two sides at the same moment
    if (had) return had;
    const changes = s.changesFor(turn);
    const text = typeof reply === 'function' ? reply(changes.length ? 'What’s listed here was saved.' : 'Nothing was saved.') : reply;
    return { id: s.addMessage({ role: 'agent', text, turn, failed }), role: 'agent', text, failed: failed ? 1 : 0, turn, changes };
  });
  return { prompt, moment, finish };
}

/** The same as runTurn on a Mac, with the same events. `me` is the OnlinePerson. `stopped()` tells whether they pressed Stop, maybe on another device. */
export async function runTurn({ me, claude, turn, text, photo = null, onEvent = () => {}, stopped = async () => false, timeout = 180000 }) {
  const { prompt, moment, finish } = await startTurn({ me, turn, text, photo });
  const now = () => moment;
  // Everything Claude reads is paid for again in every round, and costs five times as much per word once it is very long.
  let room = 200000 - prompt.length;
  if (room < 100000) return finish('There’s more in your notes, today’s entries and our last messages than I can read at once. Delete some notes or clear this conversation, then try again.', true);

  const seen = new Set();
  const use = async (name, input) => {
    try {
      const { result, changes } = await me.work((s) => ({ result: useTool(s, name, input), changes: s.changesFor(turn) }), { as: { source: 'agent', turn, now } });
      for (const c of changes) if (!seen.has(c.change)) { seen.add(c.change); onEvent({ type: 'saved', change: c }); }
      if (!result?.look) {
        const text = asText(result);
        if (/^(get|list)_/.test(name) && (room -= text.length) < 0) throw new InputError('That is too much to read at once. Ask for fewer days.');
        return { content: [{ type: 'text', text }] };
      }
      const picture = await me.picture(result.look, false) ?? (() => { throw new InputError('That photo is gone.'); })();
      return { content: [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: picture.toString('base64') } }, { type: 'text', text: JSON.stringify(result.about) }] };
    } catch (e) {
      if (!(e instanceof InputError)) console.error(e);
      return { is_error: true, content: [{ type: 'text', text: e instanceof InputError ? e.message : 'That didn’t work, and nothing was saved by it.' }] };
    }
  };

  const abort = new AbortController();
  let asking = false; // when the database is slow, one question at a time is enough
  const watch = setInterval(() => {
    if (asking) return;
    asking = true;
    stopped().then((yes) => { if (yes) abort.abort(); }, () => {}).finally(() => { asking = false; });
  }, 1000);
  let r;
  try {
    r = await talk({ claude, prompt, use, signal: abort.signal, timeout, onText: (t) => onEvent({ type: 'text', text: t }), onTool: (name) => onEvent({ type: 'working', label: labelFor(name) }) });
  } finally { clearInterval(watch); }

  const reply = r.text.trim();
  const saved = seen.size ? 'What’s listed here was saved.' : 'Nothing was saved.';
  if (r.end === 'done') return finish(reply || (seen.size ? 'Saved.' : 'I didn’t get an answer. Try again.'), !reply && !seen.size);
  if (r.end === 'stopped') return finish(reply || 'Stopped.', !reply);
  if (r.end === 'timeout') return finish(`That took too long, so I stopped. ${saved}`, true);
  if (r.end === 'refused') return finish(`I can’t help with that one. ${saved}`, true);
  if (r.end === 'cut') return finish(reply ? `${reply} …` : `That got too long, so I stopped. ${saved}`, !reply);
  return finish(`${sorry(r.error)} ${saved}`, true);
}
