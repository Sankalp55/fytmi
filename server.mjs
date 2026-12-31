// Fytmi's web server. On your Mac it listens to that Mac only and uses nothing but Node itself. On Vercel it is the online version:
// the same screens and the same rules, with the logs in a database. Where it is decides which `home` it gets.
import { createServer } from 'node:http';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream';
import { InputError } from './lib/store.mjs';
import { suggestTargets } from './lib/goal.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(HERE, 'public'); // anyone may have these. On Vercel its own network hands them out, and this server never sees the request
const PAGES = join(HERE, 'pages'); // so the two pages are not in there
const PORT = Number(process.env.PORT) || 4545;
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webmanifest': 'application/manifest+json' };
const HEADERS = {
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', 'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};
// Any of these means Vercel. The first two can be switched off in a project's settings, and then this must not take itself for a Mac.
const online = ['VERCEL', 'VERCEL_ENV', 'LAMBDA_TASK_ROOT', 'FYTMI_INVITE_CODE', 'FYTMI_ONLINE'].some((name) => process.env[name]);
// Only the online version needs packages from npm, so the one on your Mac never loads them.
const home = online ? await (await import('./lib/online/home.mjs')).openHome() : (await import('./lib/mac.mjs')).openHome(PORT);

const cookie = (res, token) => res.setHeader('Set-Cookie', home.cookie(token));
const tokenOf = (req) => (req.headers.cookie ?? '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${home.cookieName}=`))?.slice(home.cookieName.length + 1);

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
function sendFile(req, res, path, cache) {
  if (!existsSync(path) || !statSync(path).isFile()) return json(res, 404, { error: 'Not found.' });
  res.writeHead(200, { ...HEADERS, 'Content-Type': TYPES[extname(path)] ?? 'application/octet-stream', 'Content-Length': statSync(path).size, 'Cache-Control': cache });
  if (req.method === 'HEAD') return res.end();
  // Closes the file when the browser goes away, and a file that has just been deleted ends this answer only.
  return pipeline(createReadStream(path), res, () => {});
}
/** One of the app's two pages. The online one says so, because a few things work or are called differently there. */
function sendPage(req, res, name) {
  const page = Buffer.from(readFileSync(join(PAGES, `${name}.html`), 'utf8').replace('<html lang="en">', online ? '<html lang="en" data-online>' : '$&'));
  // Never kept by the browser, or Back would still show it after logging out.
  res.writeHead(200, { ...HEADERS, 'Content-Type': TYPES['.html'], 'Content-Length': page.length, 'Cache-Control': 'no-store' });
  res.end(req.method === 'HEAD' ? undefined : page);
}
/** A page of its own for when the app can't be shown. */
function plainPage(res, status, title, parts) {
  const safe = (t) => String(t).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  res.writeHead(status, { ...HEADERS, 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-store' });
  res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Fytmi</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f2f2f7;color:#1d1d1f;font:17px/1.5 -apple-system,system-ui,sans-serif}main{max-width:34rem;margin:1.25rem;padding:2rem;background:#fff;border-radius:1.5rem}h1{margin:0 0 .5rem;font-size:1.75rem;line-height:1.2}li{margin:.5rem 0}ul{padding-left:1.25rem}a{color:#0066cc}</style>
<main><h1>${safe(title)}</h1>${parts.map((p) => (Array.isArray(p) ? `<ul>${p.map((l) => `<li>${safe(l)}</li>`).join('')}</ul>` : `<p>${safe(p)}</p>`)).join('')}<p><a href="">Try again</a></p></main></html>`);
}
/** The online version, before everything it needs has been added. It says what is missing, never what is there. */
function notReady(req, res, path) {
  req.resume();
  if (path.startsWith('/api/')) return json(res, 503, { error: 'Fytmi isn’t set up yet.' });
  return plainPage(res, 503, 'Fytmi is almost ready', ['If this is your site, these still have to be added in Vercel:', home.missing, 'Then open Deployments and choose Redeploy, because a site only sees new settings after that.']);
}
const isJpeg = (b) => b.length > 100 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

/* ---- the agent ---- */
async function chat(res, me, { text, photo }, once) {
  if ([text, photo].some((v) => v != null && typeof v !== 'string')) throw new InputError('That message couldn’t be read.');
  const message = (text ?? '').trim();
  if (!message && !photo) throw new InputError('Write something first.');
  if (message.length > 4000) throw new InputError('That message is too long. Keep it under 4,000 characters.');
  if (photo && !(await me.work((s) => s.photo(photo)))) throw new InputError('That photo is gone. Attach it again.');
  const send = (e) => { if (!res.writableEnded && !res.destroyed) res.write(`${JSON.stringify(e)}\n`); };
  const begun = () => res.writeHead(200, { ...HEADERS, 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' });
  // Sent again because the answer never arrived. It is here, and doing it all again would save everything twice.
  const had = async () => (once && await me.work((s) => s.answerTo(once))) || null;
  const answer = await had();
  if (answer) { begun(); send({ type: 'done', message: answer }); return res.end(); }
  const turn = await me.begin(once);
  try {
    begun();
    send({ type: 'heard' }); // at once, so the page knows its message arrived, also when the connection breaks before the first word
    try {
      // Asked again, because the first answer may have been finished in between.
      send({ type: 'done', message: await had() ?? await turn.run({ text: message, photo: photo || null, onEvent: send }) });
    } catch (e) {
      console.error(e);
      send({ type: 'error', error: 'Something went wrong. Try again.' });
    }
  } finally { await turn.end(); res.end(); me.announce(); }
  return undefined;
}

/* ---- routes ---- */
const id = (m) => Number(m[1]);
/** Something done with the log that is open. `me` is the only way to a log, so nobody can name somebody else's. */
const log = (fn) => (me, m, b, q, once) => me.work((s) => s.onlyOnce(once, () => fn(s, m, b, q)));
/** The number a page gives to something it sends, or nothing. */
const onceOf = (req) => (/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(req.headers['x-fytmi-once'] ?? '') ? req.headers['x-fytmi-once'] : undefined);
/** Each gets the person first. */
const routes = [
  ['GET', /^\/api\/state$/, async (me) => {
    // Asked before the rest: a change in between is then seen as new, instead of never.
    const version = await me.version();
    const state = await me.work((s) => s.state());
    // The name they signed up with or changed since. In the example the screens show someone else's.
    const name = me.mode === 'mine' ? state.profile.name : await me.work((s) => s.profile().name, { log: 'mine' });
    return { account: { id: me.id, email: me.email, name }, mode: me.mode, ...state, agent: await me.agent(), version, ...me.where() };
  }],
  ['GET', /^\/api\/version$/, async (me) => ({ version: await me.version() })],
  ['POST', /^\/api\/mode$/, async (me, m, b) => {
    if (!['mine', 'example'].includes(b.mode)) throw new InputError('Unknown mode.');
    if (me.busy) throw new InputError('Wait for the agent to finish first.');
    await me.show(b.mode);
    me.announce();
    return { mode: me.mode };
  }],
  ['PUT', /^\/api\/profile$/, log((s, m, b) => s.saveProfile(b))],
  ['PUT', /^\/api\/model$/, async (me, m, b) => { await me.setModel(b.model); return { model: b.model }; }],
  ['POST', /^\/api\/goal\/preview$/, log((s, m, b) => {
    // Uses details still being typed, without saving them.
    const { goal } = s.draftGoal(b.goal ?? {});
    return { goal, suggested: suggestTargets({ profile: s.checkProfile(b.profile ?? {}), goal, weightKg: goal.start_kg, today: s.today }) };
  })],
  ['POST', /^\/api\/goal$/, log((s, m, b) => s.setGoal(b))],
  ['PATCH', /^\/api\/goal$/, log((s, m, b) => s.editGoal(b))],
  ['GET', /^\/api\/day$/, log((s, m, b, q) => s.day(q.get('date')))],
  ['GET', /^\/api\/progress$/, log((s) => s.progress())],
  ['POST', /^\/api\/weights$/, log((s, m, b) => s.logWeight(b))],
  ['DELETE', /^\/api\/weights\/(\d+)$/, log((s, m) => s.removeWeight(id(m)))],
  ['POST', /^\/api\/measurements$/, log((s, m, b) => s.logMeasurements(b))],
  ['DELETE', /^\/api\/measurements\/(\d+)$/, log((s, m) => s.removeMeasurements(id(m)))],
  ['GET', /^\/api\/foods$/, log((s) => s.recentFoods())],
  ['POST', /^\/api\/meals$/, log((s, m, b) => s.logMeal(b))],
  ['PATCH', /^\/api\/meals\/(\d+)$/, log((s, m, b) => s.editMeal(id(m), b))],
  ['DELETE', /^\/api\/meals\/(\d+)$/, log((s, m) => s.removeMeal(id(m)))],
  ['POST', /^\/api\/water$/, log((s, m, b) => s.addWater(b))],
  ['GET', /^\/api\/workouts$/, log((s) => ({ workouts: s.workouts().reverse(), exercises: s.exerciseNames(), lifts: s.lifts() }))],
  ['POST', /^\/api\/workouts$/, log((s, m, b) => s.logWorkout(b))],
  ['PATCH', /^\/api\/workouts\/(\d+)$/, log((s, m, b) => s.editWorkout(id(m), b))],
  ['DELETE', /^\/api\/workouts\/(\d+)$/, log((s, m) => s.removeWorkout(id(m)))],
  ['GET', /^\/api\/photos$/, log((s) => s.photos())],
  ['PATCH', /^\/api\/photos\/([0-9a-f-]{36})$/, log((s, m, b) => s.editPhoto(m[1], b))],
  ['DELETE', /^\/api\/photos\/([0-9a-f-]{36})$/, log((s, m) => s.removePhoto(m[1]))],
  ['GET', /^\/api\/facts$/, log((s) => s.facts())],
  ['POST', /^\/api\/facts$/, log((s, m, b) => s.addFact(b))],
  ['PATCH', /^\/api\/facts\/(\d+)$/, log((s, m, b) => s.editFact(id(m), b))],
  ['DELETE', /^\/api\/facts\/(\d+)$/, log((s, m) => s.removeFact(id(m)))],
  ['GET', /^\/api\/messages$/, log((s) => s.messages())],
  ['DELETE', /^\/api\/messages$/, (me) => {
    // It may be keeping a photo from the conversation right now.
    if (me.busy) throw new InputError('Wait for the agent to finish first.');
    return me.work((s) => { s.clearMessages(); return { ok: true }; });
  }],
  ['POST', /^\/api\/chat\/stop$/, async (me) => { await me.stop(); return { ok: true }; }],
  ['POST', /^\/api\/undo\/(\d+)$/, log((s, m) => s.undo(id(m)))],
];

const redirect = (res, to) => { res.writeHead(302, { ...HEADERS, Location: to, 'Cache-Control': 'no-store' }); res.end(); };
/** Logs somebody in on this browser, in place of whoever was. */
async function welcome(res, account, before) {
  if (before) { await home.accounts.logOut(before.key); home.person(before).hangUp((key) => key === before.key); }
  cookie(res, await home.accounts.open(account.id));
  return json(res, 200, { ok: true });
}

async function handle(req, res) {
  if (!home.allowed(req)) return json(res, 403, { error: home.refusal });
  let url;
  let path;
  try { url = new URL(req.url, `http://localhost:${PORT}`); path = decodeURIComponent(url.pathname); } catch { return json(res, 400, { error: 'That address couldn’t be read.' }); }

  const looking = req.method === 'GET' || req.method === 'HEAD';

  // What anyone may have: the login screens and the files the screens are made of. None of it is about anybody.
  const file = normalize(join(PUBLIC, path));
  if (looking && !path.startsWith('/photos/') && file.startsWith(PUBLIC + sep) && extname(file)) return sendFile(req, res, file, 'no-cache');
  if (home.missing) return notReady(req, res, path);
  if (path === '/api/welcome' && req.method === 'GET') return json(res, 200, await home.welcome());

  const token = tokenOf(req);
  // The program on somebody's own Mac that answers for the agent. Mostly it only asks whether there is anything to do.
  if (path.startsWith('/api/helper/') && req.method === 'POST' && home.helper) return json(res, 200, await home.helper(path.slice('/api/helper/'.length), token, await body(req)));
  const who = await home.accounts.who(token);
  if (who?.renew) cookie(res, token);
  if (path === '/api/signup' && req.method === 'POST') {
    const b = await body(req);
    const name = typeof b.name === 'string' ? b.name.trim() : '';
    if (!name || name.length > 60) throw Object.assign(new InputError(name ? 'Keep your name under 60 characters.' : 'Add your name.'), { field: 'name' });
    const account = await home.signUp(b, req);
    await home.person(account, req).work((s) => s.setSetting('profile', { ...s.profile(), name }), { log: 'mine' });
    return welcome(res, account, who);
  }
  if (path === '/api/login' && req.method === 'POST') return welcome(res, await home.logIn(await body(req), req), who);
  if (path === '/api/logout' && req.method === 'POST') {
    if (who) { await home.accounts.logOut(who.key); home.person(who).hangUp((key) => key === who.key); }
    cookie(res, '');
    res.setHeader('Clear-Site-Data', '"cache"');
    return json(res, 200, { ok: true });
  }
  if (looking && ['/login', '/signup'].includes(path)) return who ? redirect(res, '/') : sendPage(req, res, 'login');

  if (!who) {
    if (looking && !/^\/(api|photos)\//.test(path)) return redirect(res, `${(await home.anyone()) ? '/login' : '/signup'}${path === '/' && !url.search ? '' : `?next=${encodeURIComponent(path + url.search)}`}`);
    req.resume();
    return json(res, 401, { error: 'Log in to open your log.', ended: Boolean(token) }); // logging out takes the cookie away, so one that is still here ended some other way
  }
  const me = home.person(who, req);
  await home.noticed?.(who);
  // A page left open by someone who has logged out since must not read or change the log of whoever came next.
  const page = req.headers['x-repbook-account'];
  if (page && page !== me.id) {
    req.resume();
    return json(res, 409, { error: 'Someone else is logged in now. Reload the page.', reload: true });
  }

  if (path === '/api/events' && req.method === 'GET' && !home.online) {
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
    if ((await home.accounts.who(token))?.id !== me.id) throw Object.assign(new InputError('Log in to open your log.'), { status: 401 });
    return b;
  };
  if (path === '/api/chat' && req.method === 'POST') return chat(res, me, await sent(body(req)), onceOf(req));
  if (path === '/api/password' && req.method === 'POST') {
    await home.accounts.changePassword(who, await sent(body(req)));
    me.hangUp((key) => key !== who.key);
    return json(res, 200, { ok: true });
  }
  if (path === '/api/account' && req.method === 'DELETE' && home.online) {
    await me.leave(await sent(body(req)));
    cookie(res, '');
    res.setHeader('Clear-Site-Data', '"cache"');
    return json(res, 200, { ok: true });
  }
  if (path === '/api/convert' && req.method === 'POST') {
    const { image, taken } = await home.convert(await read(req, home.online ? 4.4e6 : 60e6));
    res.writeHead(200, { ...HEADERS, 'Content-Type': 'image/jpeg', 'X-Taken': taken, 'Cache-Control': 'no-store' });
    return res.end(image);
  }
  if (path === '/api/photos' && req.method === 'POST') {
    // Body: the full JPEG, then the small one. The first one's size comes in the query.
    const raw = await sent(read(req, home.online ? 4.4e6 : 30e6)); // Vercel takes 4.5 MB at most
    const cut = Number(url.searchParams.get('full'));
    const full = raw.subarray(0, cut);
    const small = raw.subarray(cut);
    if (!isJpeg(full) || !isJpeg(small)) throw new InputError('That file isn’t a photo this app can open.');
    const f = Object.fromEntries(url.searchParams);
    const saved = await me.addPhoto({ kind: f.kind || undefined, date: f.date, pose: f.pose, w: f.w, h: f.h }, full, small, f.id);
    me.announce();
    return json(res, 200, saved);
  }
  const photo = /^\/photos\/([0-9a-f-]{36})(-small)?\.jpg$/.exec(path);
  if (photo) {
    if (home.online) return me.sendPhoto(req, res, photo[1], Boolean(photo[2]), HEADERS);
    return sendFile(req, res, me.photoFile(photo[1], Boolean(photo[2])), 'private, no-cache');
  }
  if (path === '/api/export' && req.method === 'GET') {
    const { today, all } = await me.work((s) => ({ today: s.today, all: s.exportAll() }));
    res.writeHead(200, { ...HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="fytmi-${today}.json"`, 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify(all, null, 2));
  }

  for (const [method, re, fn] of routes) {
    const m = re.exec(path);
    if (!m || method !== req.method) continue;
    const out = await fn(me, m, method === 'GET' ? {} : await sent(body(req)), url.searchParams, method === 'POST' ? onceOf(req) : undefined);
    json(res, 200, out);
    if (method !== 'GET' && path !== '/api/goal/preview') me.announce(); // a preview saves nothing
    return undefined;
  }
  if (path.startsWith('/api/')) return json(res, 404, { error: 'Not found.' });
  if (!looking) return json(res, 405, { error: 'Not allowed.' });

  return sendPage(req, res, 'index');
}

/** Vercel calls this itself, once for each request. Everywhere else the server below does. */
export default function app(req, res) {
  return handle(req, res).catch((e) => {
    if (!(e instanceof InputError)) console.error(e);
    if (res.headersSent) return res.end();
    const said = e instanceof InputError ? e.message : 'Something went wrong. Try again.';
    // Somebody opening the app gets a page to read. The app itself gets an answer it can show.
    if (req.method === 'GET' && req.headers['sec-fetch-dest'] === 'document') return plainPage(res, e.status ?? 500, 'Fytmi can’t open right now', [said]);
    return json(res, e.status ?? (e instanceof InputError ? 400 : 500), { error: said, ...(e.field && { field: e.field }) });
  });
}

if (!online || process.env.FYTMI_ONLINE) {
  const server = createServer(app);
  server.on('error', (e) => {
    if (e.code !== 'EADDRINUSE') throw e;
    console.error(`Port ${PORT} is already in use. If Fytmi is already running, open http://localhost:${PORT}\nTo use another port: PORT=4600 npm start`);
    process.exit(1);
  });
  server.listen(PORT, home.host, () => { console.log(home.ready); });
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, async () => { await home.close(); process.exit(0); });
}
