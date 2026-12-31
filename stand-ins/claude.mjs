// A stand-in for POST /v1/messages, for tests. Plain Node, no packages, listens on 127.0.0.1 on a free port.
//
//   const api = await start();
//   api.next({ content: [{ text: 'Saving it.' }, { tool: 'log_water', input: { ml: 500 } }] });   // stop_reason works itself out
//   api.next({ content: [{ text: 'Done.' }] });
//   api.next({ status: 429, type: 'rate_limit_error', message: 'Slow down', headers: { 'retry-after': '1' } });
//   new Anthropic({ apiKey: 'test', baseURL: api.url });    // or ANTHROPIC_BASE_URL=api.url
//   api.requests[0].body                                    // what was sent
//   await api.close();
//
// A script is an object, or a function (body, request) => object. Fields:
//   content     [{text}|{thinking}|{redacted}|{tool,input,id?,json?}|{raw}]   json = raw text in place of input; raw = a whole block
//   stop, stopDetails, usage        override what is sent in message_delta
//   delay       ms to wait before each event
//   wait        ms to wait before the headers (Infinity: never answer)
//   cutAfter    drop the connection after this many events;  endAfter: end it politely after this many, with no message_stop
//   stallAfter  go silent after this many events
//   errorAfter  after this many events send an `error` event: { errorAfter: 3, error: { type: 'overloaded_error', message: 'Overloaded' } }
//   status, type, message, details, headers     an HTTP error instead of a stream
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';

const hash = (x) => createHash('sha256').update(JSON.stringify(x)).digest('base64').slice(0, 32);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms).unref());
const pieces = (s, n) => s.match(new RegExp(`[\\s\\S]{1,${n}}`, 'g')) ?? [''];
const bare = (x) => JSON.parse(JSON.stringify(x ?? null, (k, v) => (k === 'cache_control' ? undefined : v)));
const blocks = (c) => (typeof c === 'string' ? [{ type: 'text', text: c }] : c ?? []);
const STRICT_THINKERS = /^claude-(sonnet|opus)-5-6/;

/** The documented rules that turn into a 400 on the real API. Returns the message, or nothing when the request is fine. */
function problem(b) {
  if (!b.model || !b.max_tokens || !Array.isArray(b.messages) || !b.messages.length) return 'model, max_tokens and messages are required';
  for (const k of ['temperature', 'top_p', 'top_k']) if (k in b) return `${k}: Extra inputs are not permitted`;
  const effort = b.output_config?.effort ?? 'medium', t = b.thinking?.type;
  if (!['low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) return `output_config.effort: ${effort} is not valid`;
  if (t === 'enabled' || t === 'between_tools' || 'budget_tokens' in (b.thinking ?? {})) return `thinking.type: "${t}" is not supported for this model`;
  if (t === 'disabled' && (STRICT_THINKERS.test(b.model) || ['xhigh', 'max'].includes(effort))) return 'thinking.type: "disabled" is not supported for this model';
  if (['any', 'tool'].includes(b.tool_choice?.type) && STRICT_THINKERS.test(b.model)) return 'tool_choice: type "tool" and "any" are not supported for this model.';
  if ('fallbacks' in b) return 'fallbacks: Extra inputs are not permitted';
  if ((JSON.stringify(b).match(/"cache_control":\{/g) ?? []).length > 4) return 'A maximum of 4 blocks with cache_control may be provided';
  if (b.messages[0].role !== 'user') return 'messages: first message must use the "user" role';
  if (b.messages.at(-1).role === 'assistant' && !blocks(b.messages.at(-1).content).some((x) => x.type === 'server_tool_use')) return 'This model does not support assistant message prefill. The conversation must end with a user message.';
  for (const [i, m] of b.messages.entries()) {
    const c = blocks(m.content), next = blocks(b.messages[i + 1]?.content);
    const calls = m.role === 'assistant' ? c.filter((x) => x.type === 'tool_use') : [];
    const answered = next.filter((x) => x.type === 'tool_result').map((x) => x.tool_use_id);
    if (calls.some((x) => !answered.includes(x.id)) || (calls.length && next[0]?.type !== 'tool_result')) return `messages.${i}: \`tool_use\` ids were found without \`tool_result\` blocks immediately after`;
    for (const r of c.filter((x) => x.type === 'tool_result')) {
      if (!blocks(b.messages[i - 1]?.content).some((x) => x.type === 'tool_use' && x.id === r.tool_use_id)) return `messages.${i}: unexpected \`tool_use_id\` found in \`tool_result\` blocks: ${r.tool_use_id}`;
      if (r.is_error && blocks(r.content).some((x) => x.type !== 'text')) return `messages.${i}: tool_result with is_error can only contain text`;
      for (const x of blocks(r.content)) if (x.type === 'image' && !(x.source?.type === 'base64' && /^image\/(jpeg|png|gif|webp)$/.test(x.source.media_type) && x.source.data)) return `messages.${i}: invalid image source`;
    }
    // Preserved thinking: the block must be ours, unchanged, and everything before it must be the same as when it was made.
    for (const [j, x] of c.entries()) if (x.type === 'thinking' && x.signature !== sign(b, b.messages.slice(0, i), c.slice(0, j), x.thinking)) return `messages.${i}.content.${j}: Invalid \`signature\` in \`thinking\` block. The block is bound to a different conversation.`;
  }
}
const sign = (b, before, inMessage, text) => `sig_${hash(bare([b.system, b.tools, before, inMessage.filter((x) => x.type !== 'thinking'), text]))}`;

/** Prompt caching as documented: a marked prefix is stored, and the longest stored prefix is read. Tokens are characters / 2.5. */
function cacheUsage(b, stored) {
  const parts = [...(b.tools ?? []), ...blocks(b.system), ...b.messages.flatMap((m) => blocks(m.content))];
  const marks = parts.flatMap((p, i) => (p.cache_control ? [i] : []));
  if (b.cache_control) marks.push(parts.length - 1);
  let text = b.model, read = 0, mark = 0; const tokens = (s) => Math.ceil((s.length - b.model.length) / 2.5), write = [];
  for (const [i, p] of parts.entries()) {
    text += JSON.stringify(bare(p));
    if (stored.has(hash(text))) read = tokens(text);
    if (marks.includes(i) && tokens(text) >= 512) { mark = tokens(text); write.push(hash(text)); }
  }
  write.forEach((h) => stored.add(h));
  read = Math.min(read, mark || 0);
  return { input_tokens: tokens(text) - Math.max(mark, read), cache_creation_input_tokens: Math.max(0, mark - read), cache_read_input_tokens: read };
}

function events(s, b, n, usage) {
  const out = [], content = []; let made = 0;
  const say = (type, more = {}) => out.push([type, { type, ...more }]);
  say('message_start', { message: { id: `msg_fake_${n}`, type: 'message', role: 'assistant', model: b.model, content: [], stop_reason: null, stop_sequence: null, stop_details: null, usage: { ...usage, output_tokens: 1 } } });
  for (const [index, c] of (s.content ?? []).entries()) {
    const delta = (d) => say('content_block_delta', { index, delta: d });
    const open = (content_block) => { say('content_block_start', { index, content_block }); if (!index) say('ping'); };
    if ('text' in c) {
      open({ type: 'text', text: '' });
      for (const p of pieces(c.text, 7)) delta({ type: 'text_delta', text: p });
      content.push({ type: 'text', text: c.text });
    } else if ('thinking' in c) {
      open({ type: 'thinking', thinking: '', signature: '' });
      delta({ type: 'thinking_delta', thinking: c.thinking });
      delta({ type: 'signature_delta', signature: sign(b, b.messages, content, c.thinking) });
      content.push({ type: 'thinking' });
    } else if ('redacted' in c || c.raw) {
      const block = c.raw ?? { type: 'redacted_thinking', data: c.redacted };
      open(block); content.push(block);
    } else {
      const id = c.id ?? `toolu_fake_${n}_${++made}`;
      open({ type: 'tool_use', id, name: c.tool, input: {} });
      delta({ type: 'input_json_delta', partial_json: '' });
      const json = c.json ?? JSON.stringify(c.input ?? {});
      for (const p of pieces(json, 9)) delta({ type: 'input_json_delta', partial_json: p });
      let input = {}; try { input = JSON.parse(json); } catch { /* a test sent broken JSON on purpose */ }
      content.push({ type: 'tool_use', id, name: c.tool, input });
    }
    say('content_block_stop', { index });
  }
  const stop = s.stop ?? ((s.content ?? []).some((c) => 'tool' in c) ? 'tool_use' : 'end_turn');
  say('message_delta', { delta: { stop_reason: stop, stop_sequence: null, stop_details: s.stopDetails ?? null }, usage: { ...usage, output_tokens: Math.ceil(JSON.stringify(s.content ?? []).length / 2.5), ...s.usage } });
  say('message_stop');
  return out;
}

export async function start() {
  const queue = [], requests = [], stored = new Set(); let always = null;
  const server = createServer(async (req, res) => {
    let raw = ''; for await (const c of req) raw += c;
    const n = requests.length + 1;
    const record = { n, method: req.method, path: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : null, aborted: false, problem: null };
    requests.push(record);
    let gone = false; res.on('close', () => { gone = true; record.aborted = !res.writableFinished; }); res.on('error', () => {});
    const id = { 'request-id': `req_fake_${n}` };
    const fail = (status, type, message, details, headers = {}) => res.writeHead(status, { 'content-type': 'application/json', ...id, ...headers }).end(JSON.stringify({ type: 'error', error: { type, message, ...(details && { details }) }, request_id: id['request-id'] }));
    if (req.method !== 'POST' || req.url.split('?')[0] !== '/v1/messages') return fail(404, 'not_found_error', 'Not found');
    if (!/^Bearer \S+/.test(req.headers.authorization ?? '') && !req.headers['x-api-key']) return fail(401, 'authentication_error', 'authentication required');
    if (!req.headers['anthropic-version']) return fail(400, 'invalid_request_error', 'anthropic-version: header is required');
    record.problem = problem(record.body) ?? null;
    if (record.problem) return fail(400, 'invalid_request_error', record.problem);
    let s = queue.shift() ?? always; if (typeof s === 'function') s = s(record.body, record);
    if (!s) return fail(500, 'api_error', 'The test ran out of scripted answers', null, { 'x-should-retry': 'false' });
    if (s.wait === Infinity) return; if (s.wait) await sleep(s.wait);
    if (s.status) return fail(s.status, s.type ?? 'api_error', s.message ?? 'Error', s.details, s.headers);
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', ...id });
    let sent = 0;
    for (const [type, data] of events(s, record.body, n, cacheUsage(record.body, stored))) {
      if (gone) return;
      if (sent === s.cutAfter) { await sleep(30); return res.destroy(); } // let what was sent arrive first
      if (sent === s.endAfter) return res.end();
      if (sent === s.stallAfter) return;
      if (sent === s.errorAfter) return res.end(`event: error\ndata: ${JSON.stringify({ type: 'error', error: s.error ?? { type: 'overloaded_error', message: 'Overloaded' } })}\n\n`);
      if (s.delay) await sleep(s.delay);
      if (!res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`)) await new Promise((r) => { res.once('drain', r); res.once('close', r); });
      sent++;
    }
    res.end();
  });
  await new Promise((ok, no) => server.once('error', no).listen(0, '127.0.0.1', ok));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    next: (...scripts) => { queue.push(...scripts); },
    /** What to answer whenever nothing is scripted. */
    always: (script) => { always = script; },
    left: () => queue.length,
    reset: () => { queue.length = 0; requests.length = 0; stored.clear(); },
    close: () => new Promise((r) => { server.close(r); server.closeAllConnections(); }),
  };
}
