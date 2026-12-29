// Fytmi's local web server. It listens on this Mac only and uses nothing but Node itself.
import { createServer } from 'node:http';
import { createReadStream, existsSync, statSync, writeFileSync, rmSync, mkdtempSync, readFileSync } from 'node:fs';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Store, InputError, DATA_ROOT } from './lib/store.mjs';
import { runTurn, findClaude, MODELS, DEFAULT_MODEL } from './lib/agent.mjs';
import { suggestTargets } from './lib/goal.mjs';
import { fillExample } from './lib/example.mjs';

const run = promisify(execFile);
const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), 'public');
const PORT = Number(process.env.PORT) || 4545;
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webmanifest': 'application/manifest+json' };
const HEADERS = {
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', 'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

/* Your data and the example data are two separate folders, so looking around never touches your log. */
const stores = {};
let mode = 'mine';
const open = (name) => (stores[name] ??= new Store(join(DATA_ROOT, name)));
const store = () => open(mode);
/** The example always ends today, so one made on an earlier day is made again. */
function openExample() {
  if (open('example').goal() && stores.example.setting('made') !== stores.example.today) {
    // Only the files it made, never the whole folder: with REPBOOK_DATA set, there may be other things in it.
    const x = stores.example;
    const made = x.all('SELECT id FROM photos').flatMap((p) => [x.photoPath(p.id), x.photoPath(p.id, true)]);
    x.close();
    delete stores.example;
    for (const f of [...made, ...['', '-wal', '-shm'].map((end) => join(DATA_ROOT, 'example', `repbook.db${end}`))]) rmSync(f, { force: true });
  }
  fillExample(open('example'));
}
/** One choice of model, whichever log is open. */
const model = () => open('mine').setting('model', DEFAULT_MODEL);

/* ---- live updates: tells open pages when anything changes, including from the terminal ---- */
const listeners = new Set();
let version = null;
const announce = () => { for (const res of listeners) res.write('data: changed\n\n'); };
setInterval(() => {
  // The day is part of it, so a page left open overnight moves on to the new one.
  const v = `${mode}:${store().today}:${store().dataVersion()}`;
  if (version !== null && v !== version) announce();
  version = v;
}, 1000).unref();

/* ---- helpers ---- */
const json = (res, status, body) => { res.writeHead(status, { ...HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
async function read(req, limit) {
  const chunks = [];
  let size = 0;
  // Reads past the limit without keeping it: browsers send everything before they listen for the answer.
  for await (const c of req) {
    size += c.length;
    if (size <= limit) chunks.push(c); else chunks.length = 0;
  }
  if (size > limit) { const e = new InputError('That file is too big.'); e.status = 413; throw e; }
  return Buffer.concat(chunks);
}
async function body(req) {
  const raw = await read(req, 1e6);
  if (!raw.length) return {};
  try { const v = JSON.parse(raw); if (v && typeof v === 'object' && !Array.isArray(v)) return v; } catch { /* below */ }
  throw new InputError('That request couldn’t be read.');
}
/** Only this app, opened on this Mac, may call the server: not other websites, and not a rebound hostname. */
function allowed(req) {
  const hosts = [`localhost:${PORT}`, `127.0.0.1:${PORT}`];
  if (!hosts.includes(req.headers.host)) return false;
  const site = req.headers['sec-fetch-site'];
  if (site && !['same-origin', 'none'].includes(site)) return req.method === 'GET' && req.headers['sec-fetch-mode'] === 'navigate';
  if (req.method === 'GET' || req.method === 'HEAD') return true;
  return req.headers['x-repbook'] === '1' && (!req.headers.origin || hosts.some((h) => req.headers.origin === `http://${h}`));
}
function sendFile(req, res, path, cache) {
  if (!existsSync(path) || !statSync(path).isFile()) return json(res, 404, { error: 'Not found.' });
  res.writeHead(200, { ...HEADERS, 'Content-Type': TYPES[extname(path)] ?? 'application/octet-stream', 'Content-Length': statSync(path).size, 'Cache-Control': cache });
  if (req.method === 'HEAD') return res.end();
  return createReadStream(path).pipe(res);
}
const isJpeg = (b) => b.length > 100 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

/** iPhone HEIC photos can't be opened by every browser, so macOS turns them into JPEG first. */
async function convert(raw) {
  const dir = mkdtempSync(join(tmpdir(), 'repbook-'));
  try {
    const from = join(dir, 'in');
    const to = join(dir, 'out.jpg');
    writeFileSync(from, raw, { mode: 0o600 });
    let about = '';
    try {
      about = (await run('/usr/bin/sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', '-g', 'creation', from], { timeout: 30000 })).stdout;
      // -Z would also enlarge a small picture.
      const large = [...about.matchAll(/pixel(?:Width|Height): (\d+)/g)].some((m) => Number(m[1]) > 2400);
      await run('/usr/bin/sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '92', ...(large ? ['-Z', '2400'] : []), from, '--out', to], { timeout: 30000 });
    } catch { /* checked below */ }
    if (!existsSync(to)) throw new InputError('That file isn’t a photo this app can open.');
    const taken = /creation: (\d{4}):(\d{2}):(\d{2})/.exec(about);
    return { image: readFileSync(to), taken: taken ? taken.slice(1).join('-') : '' };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/* ---- the agent: one turn at a time ---- */
let turn = null;
async function chat(req, res) {
  const { text, photo } = await body(req);
  if ([text, photo].some((v) => v != null && typeof v !== 'string')) throw new InputError('That message couldn’t be read.');
  const message = (text ?? '').trim();
  if (!message && !photo) throw new InputError('Write something first.');
  if (message.length > 4000) throw new InputError('That message is too long. Keep it under 4,000 characters.');
  if (photo && !store().photo(photo)) throw new InputError('That photo is gone. Attach it again.');
  if (turn) { const e = new InputError('The agent is still answering. Wait a moment, or press Stop.'); e.status = 409; throw e; }
  const abort = new AbortController();
  turn = abort;
  res.writeHead(200, { ...HEADERS, 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' });
  const send = (e) => { if (!res.writableEnded && !res.destroyed) res.write(`${JSON.stringify(e)}\n`); };
  try {
    const done = await runTurn({ store: store(), text: message, photo: photo || null, onEvent: send, signal: abort.signal, model: model() });
    send({ type: 'done', message: done });
  } catch (e) {
    console.error(e);
    send({ type: 'error', error: 'Something went wrong. Try again.' });
  } finally { turn = null; res.end(); announce(); }
}

/* ---- routes ---- */
const id = (m) => Number(m[1]);
const routes = [
  ['GET', /^\/api\/state$/, () => ({ mode, ...store().state(), agent: { available: Boolean(findClaude()), busy: Boolean(turn), model: model(), models: MODELS }, dataFolder: store().dir })],
  ['POST', /^\/api\/mode$/, (m, b) => {
    if (!['mine', 'example'].includes(b.mode)) throw new InputError('Unknown mode.');
    if (turn) throw new InputError('Wait for the agent to finish first.');
    if (b.mode === 'example') openExample();
    mode = b.mode; version = null; announce();
    return { mode };
  }],
  ['PUT', /^\/api\/profile$/, (m, b) => store().saveProfile(b)],
  ['PUT', /^\/api\/model$/, (m, b) => { if (!MODELS.includes(b.model)) throw new InputError('Unknown model.'); open('mine').setSetting('model', b.model); return { model: b.model }; }],
  ['POST', /^\/api\/goal\/preview$/, (m, b) => {
    // Uses details still being typed, without saving them.
    const s = store();
    const { goal } = s.draftGoal(b.goal ?? {});
    return { goal, suggested: suggestTargets({ profile: s.checkProfile(b.profile ?? {}), goal, weightKg: goal.start_kg, today: s.today }) };
  }],
  ['POST', /^\/api\/goal$/, (m, b) => store().setGoal(b)],
  ['PATCH', /^\/api\/goal$/, (m, b) => store().editGoal(b)],
  ['GET', /^\/api\/day$/, (m, b, q) => store().day(q.get('date'))],
  ['GET', /^\/api\/progress$/, () => store().progress()],
  ['POST', /^\/api\/weights$/, (m, b) => store().logWeight(b)],
  ['DELETE', /^\/api\/weights\/(\d+)$/, (m) => store().removeWeight(id(m))],
  ['POST', /^\/api\/measurements$/, (m, b) => store().logMeasurements(b)],
  ['DELETE', /^\/api\/measurements\/(\d+)$/, (m) => store().removeMeasurements(id(m))],
  ['GET', /^\/api\/foods$/, () => store().recentFoods()],
  ['POST', /^\/api\/meals$/, (m, b) => store().logMeal(b)],
  ['PATCH', /^\/api\/meals\/(\d+)$/, (m, b) => store().editMeal(id(m), b)],
  ['DELETE', /^\/api\/meals\/(\d+)$/, (m) => store().removeMeal(id(m))],
  ['POST', /^\/api\/water$/, (m, b) => store().addWater(b)],
  ['GET', /^\/api\/workouts$/, () => ({ workouts: store().workouts().reverse(), exercises: store().exerciseNames(), lifts: store().lifts() })],
  ['POST', /^\/api\/workouts$/, (m, b) => store().logWorkout(b)],
  ['PATCH', /^\/api\/workouts\/(\d+)$/, (m, b) => store().editWorkout(id(m), b)],
  ['DELETE', /^\/api\/workouts\/(\d+)$/, (m) => store().removeWorkout(id(m))],
  ['GET', /^\/api\/photos$/, () => store().photos()],
  ['PATCH', /^\/api\/photos\/([0-9a-f-]{36})$/, (m, b) => store().editPhoto(m[1], b)],
  ['DELETE', /^\/api\/photos\/([0-9a-f-]{36})$/, (m) => store().removePhoto(m[1])],
  ['GET', /^\/api\/facts$/, () => store().facts()],
  ['POST', /^\/api\/facts$/, (m, b) => store().addFact(b)],
  ['PATCH', /^\/api\/facts\/(\d+)$/, (m, b) => store().editFact(id(m), b)],
  ['DELETE', /^\/api\/facts\/(\d+)$/, (m) => store().removeFact(id(m))],
  ['GET', /^\/api\/messages$/, () => store().messages()],
  ['DELETE', /^\/api\/messages$/, () => { store().clearMessages(); return { ok: true }; }],
  ['POST', /^\/api\/chat\/stop$/, () => { turn?.abort(); return { ok: true }; }],
  ['POST', /^\/api\/undo\/(\d+)$/, (m) => store().undo(id(m))],
];

async function handle(req, res) {
  if (!allowed(req)) return json(res, 403, { error: 'Open Fytmi from this Mac at http://localhost:' + PORT });
  let url;
  let path;
  try { url = new URL(req.url, `http://localhost:${PORT}`); path = decodeURIComponent(url.pathname); } catch { return json(res, 400, { error: 'That address couldn’t be read.' }); }

  if (path === '/api/events' && req.method === 'GET') {
    res.writeHead(200, { ...HEADERS, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    res.write(': hello\n\n');
    listeners.add(res);
    req.on('close', () => listeners.delete(res));
    return undefined;
  }
  // Both logs number their entries from 1, so a page still showing one must not change the other.
  const showing = req.headers['x-repbook-log'];
  if (showing && showing !== mode && req.method !== 'GET' && path !== '/api/mode') {
    req.resume();
    return json(res, 409, { error: `Fytmi now has ${mode === 'mine' ? 'your own log' : 'the example data'} open, so this wasn’t saved. Reload the page.` });
  }
  if (path === '/api/chat' && req.method === 'POST') return chat(req, res);
  if (path === '/api/convert' && req.method === 'POST') {
    const { image, taken } = await convert(await read(req, 60e6));
    res.writeHead(200, { ...HEADERS, 'Content-Type': 'image/jpeg', 'X-Taken': taken, 'Cache-Control': 'no-store' });
    return res.end(image);
  }
  if (path === '/api/photos' && req.method === 'POST') {
    // Body: the full JPEG, then the small one. The first one's size comes in the query.
    const raw = await read(req, 30e6);
    const cut = Number(url.searchParams.get('full'));
    const full = raw.subarray(0, cut);
    const small = raw.subarray(cut);
    if (!isJpeg(full) || !isJpeg(small)) throw new InputError('That file isn’t a photo this app can open.');
    const f = Object.fromEntries(url.searchParams);
    const saved = store().addPhoto({ kind: f.kind || undefined, date: f.date, pose: f.pose, w: f.w, h: f.h }, (a, b) => { writeFileSync(a, full, { mode: 0o600 }); writeFileSync(b, small, { mode: 0o600 }); });
    announce();
    return json(res, 200, saved);
  }
  const photo = /^\/photos\/([0-9a-f-]{36})(-small)?\.jpg$/.exec(path);
  if (photo) return sendFile(req, res, store().photoPath(photo[1], Boolean(photo[2])), 'private, no-cache');
  if (path === '/api/export' && req.method === 'GET') {
    res.writeHead(200, { ...HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="fytmi-${store().today}.json"`, 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify(store().exportAll(), null, 2));
  }

  for (const [method, re, fn] of routes) {
    const m = re.exec(path);
    if (!m || method !== req.method) continue;
    const out = fn(m, method === 'GET' ? {} : await body(req), url.searchParams);
    json(res, 200, out);
    if (method !== 'GET' && path !== '/api/goal/preview') announce(); // a preview saves nothing
    return undefined;
  }
  if (path.startsWith('/api/')) return json(res, 404, { error: 'Not found.' });
  if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Not allowed.' });

  const file = normalize(join(PUBLIC, path));
  if (file.startsWith(PUBLIC + sep) && extname(file)) return sendFile(req, res, file, 'no-cache');
  return sendFile(req, res, join(PUBLIC, 'index.html'), 'no-cache');
}

const server = createServer((req, res) => {
  handle(req, res).catch((e) => {
    if (!(e instanceof InputError)) console.error(e);
    if (res.headersSent) return res.end();
    return json(res, e.status ?? (e instanceof InputError ? 400 : 500), { error: e instanceof InputError ? e.message : 'Something went wrong. Try again.' });
  });
});
server.on('error', (e) => {
  if (e.code !== 'EADDRINUSE') throw e;
  console.error(`Port ${PORT} is already in use. If Fytmi is already running, open http://localhost:${PORT}\nTo use another port: PORT=4600 npm start`);
  process.exit(1);
});
server.listen(PORT, '127.0.0.1', () => {
  store();
  console.log(`Fytmi is running at http://localhost:${PORT}\nYour data: ${join(DATA_ROOT, 'mine')}\nPress Ctrl-C to stop.`);
});
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { turn?.abort(); for (const st of Object.values(stores)) st.close(); process.exit(0); });
