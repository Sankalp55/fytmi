// Fytmi's local web server. It listens on this Mac only and uses nothing but Node itself.
import { createServer } from 'node:http';
import { createReadStream, existsSync, statSync, writeFileSync, rmSync, mkdtempSync, readFileSync } from 'node:fs';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { pipeline } from 'node:stream';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { InputError, DATA_ROOT } from './lib/store.mjs';
import { runTurn, findClaude, MODELS } from './lib/agent.mjs';
import { suggestTargets } from './lib/goal.mjs';
import { Accounts, LOGIN_DAYS } from './lib/accounts.mjs';
import { Person } from './lib/people.mjs';

const run = promisify(execFile);
const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), 'public');
const PORT = Number(process.env.PORT) || 4545;
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webmanifest': 'application/manifest+json' };
const HEADERS = {
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', 'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

/* ---- who is asking ---- */
const accounts = new Accounts(DATA_ROOT);
const people = new Map();
/** The person an account belongs to. Everything a request reads or saves goes through theirs. */
function person(account) {
  if (!people.has(account.id)) people.set(account.id, new Person(DATA_ROOT, account));
  return people.get(account.id);
}
// A login can also end in Terminal, with ./fit --password.
setInterval(() => { for (const p of people.values()) { p.hangUp((key) => !accounts.has(key)); p.look(); } }, 1000).unref();

// Cookies don't tell ports apart, so the name does: two copies of the app don't log each other out.
const COOKIE = `fytmi_${PORT}`;
const cookie = (res, token) => res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${token ? LOGIN_DAYS * 86400 : 0}`);
const tokenOf = (req) => (req.headers.cookie ?? '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);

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
  // Closes the file when the browser goes away, and a file that has just been deleted ends this answer only.
  return pipeline(createReadStream(path), res, () => {});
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

/* ---- the agent: one turn at a time for each person ---- */
async function chat(res, me, { text, photo }) {
  if ([text, photo].some((v) => v != null && typeof v !== 'string')) throw new InputError('That message couldn’t be read.');
  const message = (text ?? '').trim();
  if (!message && !photo) throw new InputError('Write something first.');
  if (message.length > 4000) throw new InputError('That message is too long. Keep it under 4,000 characters.');
  if (photo && !me.store.photo(photo)) throw new InputError('That photo is gone. Attach it again.');
  if (me.turn) { const e = new InputError('The agent is still answering. Wait a moment, or press Stop.'); e.status = 409; throw e; }
  const abort = new AbortController();
  me.turn = abort;
  res.writeHead(200, { ...HEADERS, 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' });
  const send = (e) => { if (!res.writableEnded && !res.destroyed) res.write(`${JSON.stringify(e)}\n`); };
  try {
    const done = await runTurn({ store: me.store, text: message, photo: photo || null, onEvent: send, signal: abort.signal, model: me.model });
    send({ type: 'done', message: done });
  } catch (e) {
    console.error(e);
    send({ type: 'error', error: 'Something went wrong. Try again.' });
  } finally { me.turn = null; res.end(); me.announce(); }
}

/* ---- routes ---- */
const id = (m) => Number(m[1]);
/** Each gets the person first: `me` is the only way to a log. */
const routes = [
  ['GET', /^\/api\/state$/, (me) => ({ account: { id: me.id, email: me.email, name: me.name }, mode: me.mode, ...me.store.state(), agent: { available: Boolean(findClaude()), busy: Boolean(me.turn), model: me.model, models: MODELS }, dataFolder: me.store.dir })],
  ['POST', /^\/api\/mode$/, (me, m, b) => {
    if (!['mine', 'example'].includes(b.mode)) throw new InputError('Unknown mode.');
    if (me.turn) throw new InputError('Wait for the agent to finish first.');
    me.show(b.mode);
    me.announce();
    return { mode: me.mode };
  }],
  ['PUT', /^\/api\/profile$/, (me, m, b) => me.store.saveProfile(b)],
  ['PUT', /^\/api\/model$/, (me, m, b) => { if (!MODELS.includes(b.model)) throw new InputError('Unknown model.'); me.open('mine').setSetting('model', b.model); return { model: b.model }; }],
  ['POST', /^\/api\/goal\/preview$/, (me, m, b) => {
    // Uses details still being typed, without saving them.
    const s = me.store;
    const { goal } = s.draftGoal(b.goal ?? {});
    return { goal, suggested: suggestTargets({ profile: s.checkProfile(b.profile ?? {}), goal, weightKg: goal.start_kg, today: s.today }) };
  }],
  ['POST', /^\/api\/goal$/, (me, m, b) => me.store.setGoal(b)],
  ['PATCH', /^\/api\/goal$/, (me, m, b) => me.store.editGoal(b)],
  ['GET', /^\/api\/day$/, (me, m, b, q) => me.store.day(q.get('date'))],
  ['GET', /^\/api\/progress$/, (me) => me.store.progress()],
  ['POST', /^\/api\/weights$/, (me, m, b) => me.store.logWeight(b)],
  ['DELETE', /^\/api\/weights\/(\d+)$/, (me, m) => me.store.removeWeight(id(m))],
  ['POST', /^\/api\/measurements$/, (me, m, b) => me.store.logMeasurements(b)],
  ['DELETE', /^\/api\/measurements\/(\d+)$/, (me, m) => me.store.removeMeasurements(id(m))],
  ['GET', /^\/api\/foods$/, (me) => me.store.recentFoods()],
  ['POST', /^\/api\/meals$/, (me, m, b) => me.store.logMeal(b)],
  ['PATCH', /^\/api\/meals\/(\d+)$/, (me, m, b) => me.store.editMeal(id(m), b)],
  ['DELETE', /^\/api\/meals\/(\d+)$/, (me, m) => me.store.removeMeal(id(m))],
  ['POST', /^\/api\/water$/, (me, m, b) => me.store.addWater(b)],
  ['GET', /^\/api\/workouts$/, (me) => ({ workouts: me.store.workouts().reverse(), exercises: me.store.exerciseNames(), lifts: me.store.lifts() })],
  ['POST', /^\/api\/workouts$/, (me, m, b) => me.store.logWorkout(b)],
  ['PATCH', /^\/api\/workouts\/(\d+)$/, (me, m, b) => me.store.editWorkout(id(m), b)],
  ['DELETE', /^\/api\/workouts\/(\d+)$/, (me, m) => me.store.removeWorkout(id(m))],
  ['GET', /^\/api\/photos$/, (me) => me.store.photos()],
  ['PATCH', /^\/api\/photos\/([0-9a-f-]{36})$/, (me, m, b) => me.store.editPhoto(m[1], b)],
  ['DELETE', /^\/api\/photos\/([0-9a-f-]{36})$/, (me, m) => me.store.removePhoto(m[1])],
  ['GET', /^\/api\/facts$/, (me) => me.store.facts()],
  ['POST', /^\/api\/facts$/, (me, m, b) => me.store.addFact(b)],
  ['PATCH', /^\/api\/facts\/(\d+)$/, (me, m, b) => me.store.editFact(id(m), b)],
  ['DELETE', /^\/api\/facts\/(\d+)$/, (me, m) => me.store.removeFact(id(m))],
  ['GET', /^\/api\/messages$/, (me) => me.store.messages()],
  ['DELETE', /^\/api\/messages$/, (me) => { me.store.clearMessages(); return { ok: true }; }],
  ['POST', /^\/api\/chat\/stop$/, (me) => { me.turn?.abort(); return { ok: true }; }],
  ['POST', /^\/api\/undo\/(\d+)$/, (me, m) => me.store.undo(id(m))],
];

const redirect = (res, to) => { res.writeHead(302, { ...HEADERS, Location: to, 'Cache-Control': 'no-store' }); res.end(); };
/** Logs somebody in on this browser, in place of whoever was. */
function welcome(res, account, before) {
  if (before) { accounts.logOut(before.key); person(before).hangUp((key) => key === before.key); }
  cookie(res, accounts.open(account.id));
  return json(res, 200, { ok: true });
}

async function handle(req, res) {
  if (!allowed(req)) return json(res, 403, { error: 'Open Fytmi from this Mac at http://localhost:' + PORT });
  let url;
  let path;
  try { url = new URL(req.url, `http://localhost:${PORT}`); path = decodeURIComponent(url.pathname); } catch { return json(res, 400, { error: 'That address couldn’t be read.' }); }

  const looking = req.method === 'GET' || req.method === 'HEAD';

  // What anyone may have: the login screens and the files the screens are made of. None of it is about anybody.
  const file = normalize(join(PUBLIC, path));
  if (looking && !path.startsWith('/photos/') && file.startsWith(PUBLIC + sep) && extname(file)) return sendFile(req, res, file, 'no-cache');
  if (path === '/api/welcome' && req.method === 'GET') return json(res, 200, { app: 'fytmi', accounts: accounts.count() > 0, waiting: accounts.waiting() });

  const token = tokenOf(req);
  const who = accounts.who(token);
  if (who?.renew) cookie(res, token);
  if (path === '/api/signup' && req.method === 'POST') {
    const b = await body(req);
    const name = typeof b.name === 'string' ? b.name.trim() : '';
    if (!name || name.length > 60) throw Object.assign(new InputError(name ? 'Keep your name under 60 characters.' : 'Add your name.'), { field: 'name' });
    const account = await accounts.signUp({ email: b.email, password: b.password, keep: b.keep === true });
    const mine = person(account).open('mine');
    mine.setSetting('profile', { ...mine.profile(), name });
    return welcome(res, account, who);
  }
  if (path === '/api/login' && req.method === 'POST') return welcome(res, await accounts.logIn(await body(req)), who);
  if (path === '/api/logout' && req.method === 'POST') {
    if (who) { accounts.logOut(who.key); person(who).hangUp((key) => key === who.key); }
    cookie(res, '');
    res.setHeader('Clear-Site-Data', '"cache"');
    return json(res, 200, { ok: true });
  }
  if (looking && ['/login', '/signup'].includes(path)) return who ? redirect(res, '/') : sendFile(req, res, join(PUBLIC, 'login.html'), 'no-store');

  if (!who) {
    if (looking && !/^\/(api|photos)\//.test(path)) return redirect(res, `${accounts.count() ? '/login' : '/signup'}${path === '/' && !url.search ? '' : `?next=${encodeURIComponent(path + url.search)}`}`);
    req.resume();
    return json(res, 401, { error: 'Log in to open your log.', ended: Boolean(token) }); // logging out takes the cookie away, so one that is still here ended some other way
  }
  const me = person(who);
  me.email = who.email;
  // A page left open by someone who has logged out since must not read or change the log of whoever came next.
  const page = req.headers['x-repbook-account'];
  if (page && page !== me.id) {
    req.resume();
    return json(res, 409, { error: 'Someone else is logged in now. Reload the page.', reload: true });
  }

  if (path === '/api/events' && req.method === 'GET') {
    res.writeHead(200, { ...HEADERS, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    res.write(': hello\n\n');
    me.listeners.set(res, who.key);
    req.on('close', () => me.listeners.delete(res));
    return undefined;
  }
  // Both logs number their entries from 1, so a page still showing one must not change the other.
  const showing = req.headers['x-repbook-log'];
  if (showing && showing !== me.mode && req.method !== 'GET' && path !== '/api/mode') {
    req.resume();
    return json(res, 409, { error: `Fytmi now has ${me.mode === 'mine' ? 'your own log' : 'the example data'} open, so this wasn’t saved. Reload the page.` });
  }
  /** What was sent. Reading it can take a while, and a login that ended meanwhile gets nothing any more. */
  const sent = async (reading) => {
    const b = await reading;
    if (accounts.who(token)?.id !== me.id) throw Object.assign(new InputError('Log in to open your log.'), { status: 401 });
    return b;
  };
  if (path === '/api/chat' && req.method === 'POST') return chat(res, me, await sent(body(req)));
  if (path === '/api/password' && req.method === 'POST') {
    await accounts.changePassword(who, await sent(body(req)));
    me.hangUp((key) => key !== who.key);
    return json(res, 200, { ok: true });
  }
  if (path === '/api/convert' && req.method === 'POST') {
    const { image, taken } = await convert(await read(req, 60e6));
    res.writeHead(200, { ...HEADERS, 'Content-Type': 'image/jpeg', 'X-Taken': taken, 'Cache-Control': 'no-store' });
    return res.end(image);
  }
  if (path === '/api/photos' && req.method === 'POST') {
    // Body: the full JPEG, then the small one. The first one's size comes in the query.
    const raw = await sent(read(req, 30e6));
    const cut = Number(url.searchParams.get('full'));
    const full = raw.subarray(0, cut);
    const small = raw.subarray(cut);
    if (!isJpeg(full) || !isJpeg(small)) throw new InputError('That file isn’t a photo this app can open.');
    const f = Object.fromEntries(url.searchParams);
    const saved = me.store.addPhoto({ kind: f.kind || undefined, date: f.date, pose: f.pose, w: f.w, h: f.h }, (a, b) => { writeFileSync(a, full, { mode: 0o600 }); writeFileSync(b, small, { mode: 0o600 }); });
    me.announce();
    return json(res, 200, saved);
  }
  const photo = /^\/photos\/([0-9a-f-]{36})(-small)?\.jpg$/.exec(path);
  if (photo) return sendFile(req, res, me.store.photoPath(photo[1], Boolean(photo[2])), 'private, no-cache');
  if (path === '/api/export' && req.method === 'GET') {
    res.writeHead(200, { ...HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="fytmi-${me.store.today}.json"`, 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify(me.store.exportAll(), null, 2));
  }

  for (const [method, re, fn] of routes) {
    const m = re.exec(path);
    if (!m || method !== req.method) continue;
    const out = fn(me, m, method === 'GET' ? {} : await sent(body(req)), url.searchParams);
    json(res, 200, out);
    if (method !== 'GET' && path !== '/api/goal/preview') me.announce(); // a preview saves nothing
    return undefined;
  }
  if (path.startsWith('/api/')) return json(res, 404, { error: 'Not found.' });
  if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Not allowed.' });

  return sendFile(req, res, join(PUBLIC, 'index.html'), 'no-store'); // or Back would still show it after logging out
}

const server = createServer((req, res) => {
  handle(req, res).catch((e) => {
    if (!(e instanceof InputError)) console.error(e);
    if (res.headersSent) return res.end();
    return json(res, e.status ?? (e instanceof InputError ? 400 : 500), { error: e instanceof InputError ? e.message : 'Something went wrong. Try again.', ...(e.field && { field: e.field }) });
  });
});
server.on('error', (e) => {
  if (e.code !== 'EADDRINUSE') throw e;
  console.error(`Port ${PORT} is already in use. If Fytmi is already running, open http://localhost:${PORT}\nTo use another port: PORT=4600 npm start`);
  process.exit(1);
});
server.listen(PORT, '127.0.0.1', () => {
  console.log(`Fytmi is running at http://localhost:${PORT}\nThe data: ${DATA_ROOT}\nPress Ctrl-C to stop.`);
});
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { for (const p of people.values()) { p.turn?.abort(); p.rest(); } accounts.close(); process.exit(0); });
