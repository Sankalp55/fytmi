// The online version, with two copies of the app running at the same time, as on Vercel. The database, the photo storage and Claude are
// stand-ins on this computer (stand-ins/). Skipped where Postgres or the npm packages aren't installed: the Mac version needs neither.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { request } from 'node:http';
import { createServer, connect } from 'node:net';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findPostgres } from '../stand-ins/postgres.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORTS = [4771, 4772];
const GOOD = 'marble kettle orbit';
const INVITE = 'Try it out';
const why = !findPostgres() ? 'Postgres isn’t installed' : !existsSync(join(ROOT, 'node_modules', 'pg')) ? 'run npm install first' : false;
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

let site;
let errors = '';
/** What the app is meant to write down for whoever runs it when a test breaks something on purpose. */
const expected = (re) => { assert.match(errors, re); errors = ''; };

/** A request with exactly these headers. `app` is which of the two copies answers. */
function raw(method, path, { headers = {}, body, app = 0, port = PORTS[app], onData } = {}) {
  return new Promise((ok, no) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers: { host: `localhost:${port}`, ...headers, ...(body && { 'content-length': Buffer.byteLength(body) }) }, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => { chunks.push(c); onData?.(c.toString()); }).on('error', no).on('end', () => {
        const buffer = Buffer.concat(chunks);
        ok({ status: res.statusCode, headers: res.headers, buffer, text: buffer.toString(), get json() { return JSON.parse(buffer.toString()); } });
      });
    });
    req.on('error', no);
    req.end(body);
  });
}
let turnOf = 0;
/** Somebody with a browser. Each request goes to the other copy of the app, unless `app` says which. */
class Visitor {
  constructor({ zone = 'Asia/Kolkata', ip = `10.0.0.${++Visitor.count}` } = {}) { Object.assign(this, { zone, ip, jar: '' }); }
  static count = 0;
  async send(method, path, body, { headers = {}, app = turnOf++ % 2, onData } = {}) {
    const bytes = Buffer.isBuffer(body);
    const r = await raw(method, path, {
      app, onData, body: body === undefined ? undefined : bytes ? body : JSON.stringify(body),
      headers: { 'x-repbook': '1', 'x-real-ip': this.ip, cookie: [this.jar, this.zone && `fytmi_zone=${encodeURIComponent(this.zone)}`].filter(Boolean).join('; '), ...(body !== undefined && !bytes && { 'content-type': 'application/json' }), ...headers },
    });
    const set = r.headers['set-cookie']?.[0];
    if (set) { this.cookie = set; this.jar = set.split(';')[0]; }
    return r;
  }
  async api(method, path, body, more) { const r = await this.send(method, path, body, more); assert.equal(r.status, 200, `${method} ${path}: ${r.text}`); return r.json; }
  async refused(status, method, path, body, more) {
    const r = await this.send(method, path, body, more);
    assert.equal(r.status, status, `${method} ${path}: ${r.text}`);
    assert.doesNotMatch(r.json.error, /undefined|null|NaN|SQL|postgres|blob|vercel|key|at \w+ \(/i);
    return r.json;
  }
  /** Says something to the agent and gives back everything that came. */
  async say(text, scripts, { photo, app, onEvent } = {}) {
    site.api.next(...scripts);
    let rest = '';
    const events = [];
    const r = await this.send('POST', '/api/chat', { text, photo }, { app, onData: (t) => { rest += t; const lines = rest.split('\n'); rest = lines.pop(); for (const l of lines) { events.push(JSON.parse(l)); onEvent?.(events.at(-1)); } } });
    assert.equal(r.status, 200, r.text);
    return { events, message: events.at(-1).message, streamed: events.filter((e) => e.type === 'text').map((e) => e.text).join('') };
  }
}
let people = 0;
async function joined(name = 'Asha', more) {
  const v = new Visitor(more);
  v.email = `${name.toLowerCase()}${++people}@example.test`;
  await v.api('POST', '/api/signup', { name, email: v.email, password: GOOD, invite: INVITE });
  return v;
}
const jpeg = (size, fill) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(size - 4, fill)]);
const upload = (v, fill = 7, more) => v.send('POST', '/api/photos?full=3000&w=300&h=400', Buffer.concat([jpeg(3000, fill), jpeg(900, fill)]), more);
const inDatabase = async (sql, args) => {
  const { default: pg } = await import('pg');
  const c = new pg.Client(site.pg.url);
  await c.connect();
  try { return (await c.query(sql, args)).rows; } finally { await c.end(); }
};

describe('online', { skip: why }, () => {
  before(async () => {
    const { open } = await import('../stand-ins/site.mjs');
    site = await open({ ports: PORTS, env: { FYTMI_DAILY_MESSAGES: '12' }, onError: (t) => { errors += t; } });
  });
  after(() => site?.close());

  describe('getting in', () => {
    test('nobody signs up without the invite code, and it tells nothing about who has an account', async () => {
      const asha = await joined();
      const v = new Visitor();
      const add = (more) => ({ name: 'Eve', email: asha.email, password: GOOD, ...more });
      for (const invite of [undefined, '', '  ', 5, null]) assert.equal((await v.refused(400, 'POST', '/api/signup', add({ invite }))).field, 'invite');
      assert.equal((await v.refused(403, 'POST', '/api/signup', add({ invite: 'try it' }))).field, 'invite');
      assert.equal((await v.refused(403, 'POST', '/api/signup', add({ invite: 'try it', email: 'new@example.test' }))).field, 'invite');
      assert.equal((await v.refused(409, 'POST', '/api/signup', add({ invite: 'TRY-IT-OUT ' }))).field, 'email');
      assert.equal(v.jar, '');
    });
    test('guessing the invite code gets slower, whichever copy of the app is asked', async () => {
      const v = new Visitor();
      const answers = await Promise.all(Array.from({ length: 16 }, (_, i) => v.send('POST', '/api/signup', { name: 'Eve', email: 'eve@example.test', password: GOOD, invite: `guess ${i}` })));
      assert.equal(answers.filter((r) => r.status === 403).length, 10);
      assert.equal(answers.filter((r) => r.status === 429).length, 6);
      await v.refused(429, 'POST', '/api/signup', { name: 'Eve', email: 'eve@example.test', password: GOOD, invite: INVITE });
      await joined('Ben'); // somebody else isn't held up
    });
    test('so does guessing a password', async () => {
      const [asha, eve] = [await joined(), new Visitor()];
      const answers = await Promise.all(Array.from({ length: 12 }, (_, i) => eve.send('POST', '/api/login', { email: asha.email, password: `guess ${i}` })));
      assert.equal(answers.filter((r) => r.status === 401).length, 5);
      assert.match((await eve.refused(429, 'POST', '/api/login', { email: asha.email, password: GOOD })).error, /Wait \d+ seconds/);
      await asha.api('GET', '/api/state');
      await new Visitor().api('POST', '/api/login', { email: asha.email, password: GOOD }); // Eve's guesses don't keep Asha out on a new phone
      // Unless they come from very many places.
      const { hash } = await import('../lib/accounts.mjs');
      const [{ password }] = await inDatabase('SELECT password FROM accounts WHERE email = $1', [asha.email]);
      await inDatabase('INSERT INTO tries (who, count, until, last) VALUES ($1, 1000, 0, $2) ON CONFLICT (who) DO UPDATE SET count = 1000', [hash(`login ${password}`), Date.now()]);
      await new Visitor().refused(401, 'POST', '/api/login', { email: asha.email, password: 'guess' });
      await new Visitor().refused(429, 'POST', '/api/login', { email: asha.email, password: GOOD });
    });
    test('people who share an address don’t hold each other up by logging in', async () => {
      const asha = await joined();
      const cafe = { ip: '198.51.100.7' };
      for (let i = 0; i < 12; i++) await Promise.all(Array.from({ length: 4 }, () => new Visitor(cafe).api('POST', '/api/login', { email: asha.email, password: GOOD })));
      const answers = await Promise.all(Array.from({ length: 44 }, (_, i) => new Visitor(cafe).send('POST', '/api/login', { email: `nobody${i}@example.test`, password: 'guess' })));
      assert.ok(answers.some((r) => r.status === 429), 'guesses still count');
    });
    test('one home is one place, however its long address is written', async () => {
      const guess = (ip) => new Visitor({ ip }).send('POST', '/api/signup', { name: 'Eve', email: 'eve@example.test', password: GOOD, invite: 'a guess' });
      const same = ['2001:db8::1:2:3:4', '2001:DB8:0:0:9:9:9:9', '2001:db8::', '2001:0db8:0000:0000::5', '2001:db8::7'];
      for (const ip of [...same, ...same]) assert.equal((await guess(ip)).status, 403, ip);
      for (const ip of same) assert.equal((await guess(ip)).status, 429, ip);
      assert.equal((await guess('2001:db8:0:1::1')).status, 403);
    });
    test('a login works on both copies, and so does ending it', async () => {
      const asha = await joined();
      for (const app of [0, 1]) assert.equal((await asha.api('GET', '/api/state', undefined, { app })).account.email, asha.email);
      const old = asha.jar;
      await asha.api('POST', '/api/logout', undefined, { app: 0 });
      asha.jar = old;
      for (const app of [0, 1]) assert.equal((await asha.refused(401, 'GET', '/api/state', undefined, { app })).ended, true);
      await asha.api('POST', '/api/login', { email: asha.email.toUpperCase(), password: GOOD });
      await asha.api('GET', '/api/state');
    });
    test('the cookie only travels over a safe connection, to this site, and no script can read it', async () => {
      const asha = await joined();
      assert.match(asha.cookie, /^__Host-fytmi=[\w-]{43}; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=2592000$/);
      assert.ok(!(await inDatabase('SELECT key FROM logins')).some((r) => asha.jar.includes(r.key)), 'the database has only its fingerprint');
    });
    test('a new password logs you out everywhere else', async () => {
      const asha = await joined();
      const phone = new Visitor();
      await phone.api('POST', '/api/login', { email: asha.email, password: GOOD });
      await asha.refused(400, 'POST', '/api/password', { current: 'wrong', password: 'copper lantern field' });
      await asha.api('POST', '/api/password', { current: GOOD, password: 'copper lantern field' });
      await phone.refused(401, 'GET', '/api/state');
      await asha.api('GET', '/api/state');
      await new Visitor().refused(401, 'POST', '/api/login', { email: asha.email, password: GOOD });
      await new Visitor().api('POST', '/api/login', { email: asha.email, password: 'copper lantern field' });
    });
    test('other websites can’t do anything here, and strangers only get the way in', async () => {
      const asha = await joined();
      const host = (app) => `localhost:${PORTS[app]}`;
      for (const headers of [{ 'x-repbook': '0' }, { origin: 'https://evil.example' }, { origin: 'null' }, { origin: `https://${host(0)}` }, { origin: `http://${host(1)}` }, { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }]) {
        const r = await asha.send('POST', '/api/weights', { kg: 70 }, { app: 0, headers });
        assert.equal(r.status, 403, JSON.stringify(headers));
        assert.equal(r.headers['access-control-allow-origin'], undefined);
      }
      await asha.api('POST', '/api/weights', { kg: 70 }, { app: 0, headers: { origin: `http://${host(0)}`, 'sec-fetch-site': 'same-origin' } });
      assert.equal((await asha.send('GET', '/api/export', undefined, { headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors' } })).status, 403);
      const stranger = new Visitor();
      for (const path of ['/api/state', '/api/export', '/api/version', '/api/photos', '/photos/00000000-0000-4000-8000-000000000001.jpg']) assert.equal((await stranger.send('GET', path)).status, 401, path);
      for (const [method, path] of [['POST', '/api/chat'], ['DELETE', '/api/account'], ['POST', '/api/photos?full=10']]) assert.equal((await stranger.send(method, path, {})).status, 401, path);
      assert.equal((await stranger.send('GET', '/')).headers.location, '/login');
      for (const jar of ['__Host-fytmi=', '__Host-fytmi=x', `__Host-fytmi=${'a'.repeat(5000)}`, "__Host-fytmi=' OR 1=1 --"]) { stranger.jar = jar; assert.equal((await stranger.send('GET', '/api/state')).status, 401); }
    });
  });

  describe('each their own log', () => {
    test('what one saves is invisible to the other, on both copies', async () => {
      const [asha, ben] = [await joined('Asha'), await joined('Ben')];
      await asha.api('POST', '/api/weights', { kg: 71.5 });
      await asha.api('POST', '/api/meals', { slot: 'lunch', name: 'Secret soup', kcal: 300, protein: 12 });
      await asha.api('POST', '/api/facts', { topic: 'health', text: 'Asha’s secret knee' });
      const { id } = (await upload(asha)).json;
      for (const app of [0, 1]) {
        for (const path of ['/api/state', '/api/export', '/api/day', '/api/progress', '/api/facts', '/api/photos', '/api/foods', '/api/messages']) {
          const r = await ben.send('GET', path, undefined, { app });
          assert.equal(r.status, 200);
          assert.doesNotMatch(r.text, new RegExp(`Secret|secret|71\\.5|${id}`), path);
        }
        assert.equal((await ben.send('GET', `/photos/${id}.jpg`, undefined, { app })).status, 404);
        assert.equal((await ben.send('GET', `/photos/${id}-small.jpg`, undefined, { app })).status, 404);
        assert.equal((await ben.send('DELETE', `/api/photos/${id}`, undefined, { app })).status, 400);
        assert.equal((await ben.send('POST', '/api/chat', { text: 'look', photo: id }, { app })).status, 400);
        assert.equal((await asha.send('GET', `/photos/${id}.jpg`, undefined, { app })).status, 200);
      }
      await ben.refused(400, 'DELETE', '/api/weights/1');
      assert.equal((await asha.api('GET', '/api/progress')).weights.length, 1);
    });
    test('sixty things saved at the same moment on two copies are all there', async () => {
      const asha = await joined();
      const all = await Promise.all(Array.from({ length: 60 }, (_, i) => asha.send('POST', '/api/meals', { slot: 'snack', name: `Nut ${i}`, kcal: 10, protein: 1 })));
      assert.deepEqual(all.filter((r) => r.status !== 200).map((r) => r.text), []);
      for (const app of [0, 1]) {
        const { meals } = await asha.api('GET', '/api/export', undefined, { app });
        assert.equal(new Set(meals.map((m) => m.name)).size, 60);
        assert.equal(new Set(meals.map((m) => m.id)).size, 60);
      }
    });
    test('undo works on the other copy, and once', async () => {
      const asha = await joined();
      const { change } = await asha.api('POST', '/api/water', { ml: 500 }, { app: 0 });
      const both = await Promise.all([0, 1].map((app) => asha.send('POST', `/api/undo/${change}`, undefined, { app })));
      assert.deepEqual(both.map((r) => [r.status, Boolean(r.json.already)]).sort(), [[200, false], [200, true]]);
      assert.equal((await asha.api('GET', '/api/day')).water, 0);
    });
    test('an open page hears of changes, and of nothing else', async () => {
      const [asha, ben] = [await joined(), await joined('Ben')];
      const now = async (app) => (await asha.api('GET', '/api/version', undefined, { app })).version;
      const first = await now(0);
      assert.equal(await now(1), first);
      await ben.api('POST', '/api/water', { ml: 250 });
      assert.equal(await now(1), first);
      await asha.api('POST', '/api/water', { ml: 250 }, { app: 0 });
      assert.notEqual(await now(1), first);
    });
    test('a mistake changes nothing and doesn’t get in the way of what comes next', async () => {
      const asha = await joined();
      await asha.api('POST', '/api/weights', { kg: 70 }, { app: 0 });
      for (const kg of [0, -5, 'x', null, 9000]) await asha.refused(400, 'POST', '/api/weights', { kg }, { app: 0 });
      await asha.api('POST', '/api/water', { ml: 250 }, { app: 1 });
      assert.equal((await asha.api('GET', '/api/progress', undefined, { app: 0 })).weights.length, 1);
    });
    test('when half of something is refused, the other half isn’t saved either', async () => {
      const asha = await joined();
      await asha.refused(400, 'POST', '/api/goal', { kind: 'lose', current_kg: 70, target_kg: 80 }, { app: 0 });
      await asha.api('POST', '/api/water', { ml: 250 }, { app: 0 });
      for (const app of [0, 1]) assert.deepEqual((await asha.api('GET', '/api/progress', undefined, { app })).weights, []);
    });
    test('something sent again because its answer got lost is saved once', async () => {
      const asha = await joined();
      const egg = { slot: 'snack', name: 'Egg', kcal: 78, protein: 6 };
      const [once, other] = [randomUUID(), randomUUID()].map((n) => ({ 'x-fytmi-once': n }));
      const first = await asha.api('POST', '/api/meals', egg, { app: 0, headers: once });
      const again = await asha.api('POST', '/api/meals', egg, { app: 1, headers: once });
      assert.deepEqual(again, first);
      await Promise.all([0, 1, 0, 1].map((app) => asha.api('POST', '/api/water', { ml: 250 }, { app, headers: other })));
      assert.equal((await asha.api('GET', '/api/day')).water, 250);
      assert.equal((await asha.api('GET', '/api/export')).meals.length, 1);
      await asha.api('POST', '/api/meals', egg); // a second egg is a second egg
      await asha.api('POST', '/api/meals', egg, { headers: { 'x-fytmi-once': 'nonsense' } });
      assert.equal((await asha.api('GET', '/api/export')).meals.length, 3);
      await asha.refused(400, 'POST', '/api/meals', { ...egg, kcal: 'x' }, { headers: { 'x-fytmi-once': randomUUID() } });
    });
    test('the day is the day where they are', async () => {
      const day = (zone) => new Intl.DateTimeFormat('sv-SE', { timeZone: zone }).format(new Date());
      for (const zone of ['Asia/Kolkata', 'Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
        const v = await joined('Zoe', { zone });
        assert.equal((await v.api('GET', '/api/state')).today, day(zone));
        await v.api('POST', '/api/weights', { kg: 70 });
        assert.equal((await v.api('GET', '/api/progress')).weights[0].date, day(zone));
      }
      const v = await joined('Zoe', { zone: 'Nowhere/<script>' });
      assert.equal((await v.api('GET', '/api/state')).today, day('UTC'));
      assert.equal((await v.api('GET', '/api/state', undefined, { headers: { 'x-vercel-ip-timezone': 'Pacific/Kiritimati' } })).today, day('Pacific/Kiritimati'));
    });
    test('looking around in the example never touches your own log or the photo storage', async () => {
      const asha = await joined();
      await asha.api('POST', '/api/weights', { kg: 71.5 });
      const before = site.files.calls.length;
      await asha.api('POST', '/api/mode', { mode: 'example' }, { app: 0 });
      const photos = await asha.api('GET', '/api/photos', undefined, { app: 1 });
      assert.equal(photos.length, 5);
      for (const p of photos) for (const end of ['', '-small']) assert.ok((await asha.send('GET', `/photos/${p.id}${end}.jpg`)).buffer.length > 5000);
      await asha.api('DELETE', `/api/photos/${photos[0].id}`);
      assert.equal(site.files.calls.length, before);
      const state = await asha.api('GET', '/api/state');
      assert.equal(state.mode, 'example');
      assert.equal(state.account.name, 'Asha');
      await asha.api('POST', '/api/weights', { kg: 99 });
      await asha.refused(409, 'POST', '/api/weights', { kg: 99 }, { headers: { 'x-repbook-log': 'mine' } });
      await asha.api('POST', '/api/mode', { mode: 'mine' });
      assert.deepEqual((await asha.api('GET', '/api/progress')).weights.map((w) => w.kg), [71.5]);
    });
  });

  describe('photos', () => {
    test('they come back as they were, to their owner only, and a browser that has one isn’t sent it again', async () => {
      const asha = await joined();
      const { id } = (await upload(asha, 9)).json;
      const full = await asha.send('GET', `/photos/${id}.jpg`);
      assert.ok(full.buffer.equals(jpeg(3000, 9)));
      assert.ok((await asha.send('GET', `/photos/${id}-small.jpg`)).buffer.equals(jpeg(900, 9)));
      assert.match(full.headers['cache-control'], /private/);
      const reads = site.files.calls.length;
      const again = await asha.send('GET', `/photos/${id}.jpg`, undefined, { headers: { 'if-none-match': full.headers.etag } });
      assert.equal(again.status, 304);
      assert.equal(site.files.calls.length, reads);
      await asha.api('DELETE', `/api/photos/${id}`);
      assert.ok(![...site.files.files.keys()].some((k) => k.includes(id)), 'the files are gone too');
      assert.equal((await asha.send('GET', `/photos/${id}.jpg`, undefined, { headers: { 'if-none-match': full.headers.etag } })).status, 404);
    });
    test('when the photo storage is away, that is said and nothing is half done', async () => {
      const asha = await joined();
      const { id } = (await upload(asha)).json;
      errors = '';
      site.files.fail = { status: 403, code: 'store_suspended', message: 'Store suspended' };
      try {
        assert.equal((await upload(asha)).status, 503);
        assert.equal((await asha.send('GET', `/photos/${id}.jpg`)).status, 503);
        await asha.refused(503, 'DELETE', `/api/photos/${id}`);
      } finally { site.files.fail = null; }
      expected(/Photo storage:/);
      assert.deepEqual((await asha.api('GET', '/api/photos')).map((p) => p.id), [id]);
      assert.equal((await asha.send('GET', `/photos/${id}.jpg`)).status, 200);
      await asha.api('POST', '/api/water', { ml: 250 });
    });
    test('a photo sent again because its answer got lost is there once, and opens', async () => {
      const asha = await joined();
      const id = randomUUID();
      const send = (app) => asha.send('POST', `/api/photos?full=3000&w=300&h=400&id=${id}`, Buffer.concat([jpeg(3000, 3), jpeg(900, 3)]), { app });
      const answers = [...await Promise.all([send(0), send(1)]), await send(0)];
      for (const r of answers) { assert.equal(r.status, 200, r.text); assert.equal(r.json.id, id); }
      assert.equal((await asha.api('GET', '/api/photos')).length, 1);
      assert.ok((await asha.send('GET', `/photos/${id}.jpg`)).buffer.equals(jpeg(3000, 3)));
      // Sent again with another day or pose, it gets those.
      const r = await asha.send('POST', `/api/photos?full=3000&w=300&h=400&id=${id}&pose=side&date=2026-01-02`, Buffer.concat([jpeg(3000, 3), jpeg(900, 3)]));
      assert.deepEqual([r.status, r.json.id, r.json.pose, r.json.date], [200, id, 'side', '2026-01-02']);
      assert.equal((await asha.api('GET', '/api/photos')).length, 1);
      // The numbers of the example's own pictures, or no number at all, are never used.
      for (const wanted of ['00000000-0000-4000-8000-000000000001', '../../x', '']) {
        const r = await asha.send('POST', `/api/photos?full=3000&id=${encodeURIComponent(wanted)}`, Buffer.concat([jpeg(3000, 4), jpeg(900, 4)]));
        assert.equal(r.status, 200, r.text);
        assert.notEqual(r.json.id, wanted);
      }
    });
    test('a photo that arrives twice keeps its pictures when one of the two fails', async () => {
      const [{ openDatabase }, { OnlineAccounts }, { Logs }, { OnlinePerson }] = await Promise.all(['db', 'accounts', 'logs', 'person'].map((f) => import(`../lib/online/${f}.mjs`)));
      const db = openDatabase(site.pg.url);
      const accounts = new OnlineAccounts(db, { invite: INVITE });
      const logs = new Logs(db);
      const before = Object.keys(site.files.env).map((k) => [k, process.env[k]]);
      const fail = { status: 403, code: 'store_suspended', message: 'Store suspended' };
      try {
        Object.assign(process.env, site.files.env);
        const who = await accounts.signUp({ email: `twice${++people}@example.test`, password: GOOD, invite: INVITE }, 'twice');
        const person = () => new OnlinePerson({ accounts, logs, claude: null, daily: 5 }, { ...who, mode: 'mine' }, 'UTC');
        const [first, second, id] = [person(), person(), randomUUID()];
        const send = (p) => p.addPhoto({}, jpeg(3000, 5), jpeg(900, 5), id);
        // The second has just seen that the photo isn't there yet. Then the first one finishes, and the storage fails the second.
        const { keepPhoto } = accounts;
        let once = true;
        second.accounts = Object.assign(Object.create(accounts), { async keepPhoto(...a) {
          const room = await keepPhoto.apply(accounts, a);
          if (once) { once = false; await send(first); site.files.fail = fail; }
          return room;
        } });
        await assert.rejects(send(second), /photo storage isn’t answering/);
        site.files.fail = null;
        assert.equal([...site.files.files.keys()].filter((k) => k.includes(id)).length, 2);
        assert.ok((await first.picture(id)).equals(jpeg(3000, 5)));
        assert.equal((await inDatabase('SELECT 1 FROM photos WHERE id = $1', [id])).length, 1);
        // One that fails and isn't in the log leaves nothing behind.
        const other = randomUUID();
        site.files.fail = fail;
        await assert.rejects(first.addPhoto({}, jpeg(3000, 5), jpeg(900, 5), other), /photo storage isn’t answering/);
        site.files.fail = null;
        assert.equal((await inDatabase('SELECT 1 FROM photos WHERE id = $1', [other])).length, 0);
      } finally {
        site.files.fail = null;
        for (const [k, v] of before) if (v === undefined) delete process.env[k]; else process.env[k] = v;
        logs.close(); await db.close();
      }
    });
    test('there is a most for a month and for the room they take, before the storage locks everybody out', async () => {
      const [asha, ben] = [await joined(), await joined('Ben')];
      const { id } = (await asha.api('GET', '/api/state')).account;
      const month = `photos ${new Date().toISOString().slice(0, 7)}`;
      const mine = (await upload(asha)).json.id;
      assert.equal((await inDatabase('SELECT bytes FROM photos WHERE account = $1', [id]))[0].bytes, 3900);
      const files = site.files.files.size;
      const full = async (sql, args, back, backArgs, who, status, says) => {
        await inDatabase(sql, args);
        try { const r = await upload(who); assert.equal(r.status, status, r.text); assert.match(r.json.error, says); } finally { await inDatabase(back, backArgs); }
      };
      await full('UPDATE spent SET messages = 150 WHERE account = $1 AND day = $2', [id, month], 'UPDATE spent SET messages = 1 WHERE account = $1 AND day = $2', [id, month], asha, 429, /150 photos this month/);
      await full('UPDATE spent_all SET messages = messages + 900 WHERE day = $1', [month], 'UPDATE spent_all SET messages = messages - 900 WHERE day = $1', [month], ben, 429, /Everyone here together/);
      await full('UPDATE photos SET bytes = 950000000 WHERE account = $1', [id], 'UPDATE photos SET bytes = 3900 WHERE account = $1', [id], ben, 409, /storage of this site is full/);
      assert.equal(site.files.files.size, files);
      assert.equal((await upload(ben)).status, 200);
      await asha.api('DELETE', `/api/photos/${mine}`);
      assert.equal((await inDatabase('SELECT 1 FROM photos WHERE account = $1', [id])).length, 0);
    });
    test('something that isn’t a photo is turned away before anything is stored', async () => {
      const asha = await joined();
      const files = site.files.files.size;
      assert.equal((await asha.send('POST', '/api/photos?full=300&w=30&h=40', Buffer.alloc(600, 1))).status, 400);
      assert.equal((await asha.send('POST', '/api/photos?full=3000&w=300&h=400&date=nonsense', Buffer.concat([jpeg(3000, 1), jpeg(900, 1)]))).status, 400);
      assert.equal(site.files.files.size, files);
      assert.match((await asha.refused(400, 'POST', '/api/convert', Buffer.from('heic'))).error, /JPEG/);
    });
  });

  describe('the agent', () => {
    const water = (ml = 500) => ({ content: [{ text: 'Saving it.' }, { tool: 'log_water', input: { ml } }] });
    const done = { content: [{ text: 'Done.' }] };

    test('it does what it was told, in the right log, and says so as it goes', async () => {
      const [asha, ben] = [await joined(), await joined('Ben')];
      site.api.reset();
      const { events, message, streamed } = await asha.say('I drank half a litre and weigh 71.5', [{ content: [{ thinking: '' }, { text: 'Saving both.' }, { tool: 'log_water', input: { ml: 500 } }, { tool: 'log_weight', input: { kg: 71.5 } }] }, { content: [{ text: 'All saved.' }] }]);
      assert.equal(streamed, 'Saving both.\n\nAll saved.');
      assert.equal(message.text, streamed);
      assert.equal(events[0].type, 'heard'); // the page knows at once that its message arrived
      assert.equal(message.changes.length, 2);
      assert.equal(events.filter((e) => e.type === 'saved').length, 2);
      assert.ok(events.some((e) => e.type === 'working' && e.label === 'Saving'));
      assert.deepEqual(site.api.requests.map((r) => r.problem), [null, null]);
      assert.deepEqual((await asha.api('GET', '/api/progress')).weights.map((w) => w.kg), [71.5]);
      assert.deepEqual((await ben.api('GET', '/api/progress')).weights, []);
      assert.deepEqual((await asha.api('GET', '/api/messages')).map((m) => m.role), ['user', 'agent']);
      await asha.api('POST', `/api/undo/${message.changes[0].change}`);
    });
    test('what is the same for everybody comes first and never changes, so it can be reused', async () => {
      const [asha, ben] = [await joined('Asha'), await joined('Ben')];
      site.api.reset();
      await asha.say('hello', [water(), done]);
      await ben.say('hi', [done]);
      const [a, b, c] = site.api.requests.map((r) => r.body);
      for (const x of [b, c]) { assert.deepEqual(x.system, a.system); assert.deepEqual(x.tools, a.tools); }
      assert.equal(a.model, 'claude-haiku-5-5');
      assert.doesNotMatch(JSON.stringify([a.system, a.tools]), /Asha|Ben\b|example\.test|20\d\d-\d\d-\d\d/);
      assert.match(JSON.stringify(c.messages), /Ben/);
      assert.doesNotMatch(JSON.stringify(c.messages), /Asha/);
    });
    test('it can look at a photo of theirs, and at nobody else’s', async () => {
      const [asha, ben] = [await joined(), await joined('Ben')];
      const { id } = (await upload(asha, 5)).json;
      site.api.reset();
      const look = [{ content: [{ tool: 'look_at_photo', input: { id } }] }, done];
      await asha.say('How do I look?', look, { photo: id });
      const seen = site.api.requests[1].body.messages.at(-1).content[0];
      assert.ok(Buffer.from(seen.content[0].source.data, 'base64').equals(jpeg(3000, 5)));
      site.api.reset();
      await ben.say('Show me that photo', look);
      const no = site.api.requests[1].body.messages.at(-1).content[0];
      assert.equal(no.is_error, true);
      assert.doesNotMatch(JSON.stringify(no), /base64/);
    });
    test('a wrong request from Claude is explained to it, saves nothing, and it can go on', async () => {
      const asha = await joined();
      site.api.reset();
      const { message } = await asha.say('x', [{ content: [{ tool: 'log_weight', input: { kg: 'heavy' } }, { tool: 'no_such_tool', input: {} }, { tool: 'log_water', input: {} }] }, done]);
      assert.deepEqual(site.api.requests[1].body.messages.at(-1).content.map((r) => r.is_error), [true, true, true]);
      assert.equal(site.api.requests[1].problem, null);
      assert.equal(message.text, 'Done.');
      assert.equal(message.changes.length, 0);
    });
    test('one answer at a time for each person, whichever copy they ask, and Stop works from the other one', async () => {
      const [asha, ben] = [await joined(), await joined('Ben')];
      let begun;
      const started = new Promise((r) => { begun = r; });
      const slow = asha.say('Tell me a lot', [{ content: [{ text: 'word '.repeat(400) }], delay: 60 }], { app: 0, onEvent: (e) => { if (e.type === 'text') begun(); } });
      await started;
      assert.equal((await asha.api('GET', '/api/state', undefined, { app: 1 })).agent.busy, true);
      await asha.refused(409, 'POST', '/api/chat', { text: 'And this?' }, { app: 1 });
      await asha.refused(400, 'POST', '/api/mode', { mode: 'example' }, { app: 1 });
      await asha.refused(400, 'DELETE', '/api/messages', undefined, { app: 1 });
      assert.equal((await ben.say('Quick one', [done], { app: 1 })).message.text, 'Done.');
      await asha.api('POST', '/api/water', { ml: 250 }, { app: 1 }); // the rest of the app goes on meanwhile
      await asha.api('POST', '/api/chat/stop', undefined, { app: 1 });
      const { message } = await slow;
      assert.match(message.text, /^word word/);
      assert.ok(message.text.length < 1900, 'it didn’t go on to the end');
      assert.equal((await asha.api('GET', '/api/state', undefined, { app: 1 })).agent.busy, false);
      assert.equal((await asha.api('GET', '/api/messages')).length, 2);
    });
    test('when Claude can’t answer, the person hears what they can do, and the reason stays with whoever runs the site', async () => {
      const asha = await joined();
      const no = (status, type, message, more = {}) => ({ status, type, message, headers: { 'x-should-retry': 'false' }, ...more });
      for (const [script, says, logged] of [
        [no(401, 'authentication_error', 'invalid x-api-key'), /switched off/, /invalid x-api-key/],
        [no(400, 'invalid_request_error', 'Your credit balance is too low to access the Anthropic API.'), /switched off/, /credit balance/],
        [no(400, 'invalid_request_error', 'You have reached your specified API usage limits.'), /this month/, /usage limits/],
        [no(529, 'overloaded_error', 'Overloaded'), /busy/, /Overloaded/],
        [no(400, 'invalid_request_error', 'tools.3: something is off'), /went wrong/, /something is off/],
      ]) {
        errors = '';
        const { message } = await asha.say('Hello', [script]);
        assert.match(message.text, says);
        assert.match(message.text, /Nothing was saved/);
        assert.doesNotMatch(message.text, /api|credit|balance|x-api|tools\.3/i);
        assert.equal(message.failed, 1);
        expected(logged);
      }
    });
    test('an answer that is refused, cut off or breaks half-way leaves nothing half done', async () => {
      const asha = await joined();
      const refused = await asha.say('x', [{ content: [{ text: 'Well' }], stop: 'refusal', stopDetails: { type: 'refusal', category: null, explanation: null } }]);
      assert.match(refused.message.text, /can’t help with that/);
      const cut = await asha.say('x', [{ content: [{ text: 'Here goes' }, { tool: 'log_water', input: { ml: 900 } }], stop: 'max_tokens' }]);
      assert.match(cut.message.text, /Here goes …/);
      // Breaks off before anything was shown: asked once more. After a save, what was saved stays and is listed.
      const again = await asha.say('x', [{ content: [{ tool: 'log_water', input: { ml: 900 } }], cutAfter: 3 }, water(300), { content: [{ text: 'Half of' }], cutAfter: 4 }]);
      assert.match(again.message.text, /What’s listed here was saved/);
      assert.equal(again.message.changes.length, 1);
      expected(/Claude API:/);
      assert.equal((await asha.api('GET', '/api/day')).water, 300);
      assert.equal((await asha.api('GET', '/api/state')).agent.busy, false);
    });
    test('a message sent again because its answer got lost isn’t answered or saved twice', async () => {
      const asha = await joined();
      site.api.reset();
      const once = randomUUID();
      const send = () => asha.send('POST', '/api/chat', { text: 'drank 300 ml' }, { headers: { 'x-fytmi-once': once } });
      const last = (r) => JSON.parse(r.text.trim().split('\n').at(-1)).message;
      site.api.next(water(300), done);
      const first = last(await send());
      const again = last(await send());
      assert.equal(again.text, first.text);
      assert.deepEqual(again.changes, first.changes);
      assert.equal(site.api.requests.length, 2);
      assert.equal((await asha.api('GET', '/api/day')).water, 300);
      const messages = await asha.api('GET', '/api/messages');
      assert.deepEqual(messages.map((m) => [m.role, m.turn]), [['user', once], ['agent', once]]);
    });
    test('an answer that was cut off with its copy of the app holds the agent up for a minute at most', async () => {
      const asha = await joined();
      const { id } = (await asha.api('GET', '/api/state')).account;
      const left = (ago) => inDatabase('INSERT INTO turns (account, id, started) VALUES ($1, $2, $3) ON CONFLICT (account) DO UPDATE SET started = $3', [id, randomUUID(), Date.now() - ago]);
      await left(50000);
      await asha.refused(409, 'POST', '/api/chat', { text: 'hello' });
      await left(61000);
      assert.equal((await asha.api('GET', '/api/state')).agent.busy, false);
      // One that is still being written keeps saying so.
      const slow = asha.say('Tell me a lot', [{ content: [{ text: 'word '.repeat(60) }], delay: 60 }]);
      await sleep(600);
      const [a] = await inDatabase('SELECT started FROM turns WHERE account = $1', [id]);
      await sleep(1500);
      const [b] = await inDatabase('SELECT started FROM turns WHERE account = $1', [id]);
      assert.ok(Number(b.started) > Number(a.started));
      await slow;
    });
    test('there is a most for everybody together as well, so more accounts don’t get more', async () => {
      const ben = await joined('Ben');
      const day = new Date().toISOString().slice(0, 10);
      await ben.say('hello', [done]);
      await inDatabase('UPDATE spent_all SET messages = messages + 120 WHERE day = $1', [day]);
      try { assert.match((await ben.refused(429, 'POST', '/api/chat', { text: 'one more' })).error, /Everyone here together/); } finally { await inDatabase('UPDATE spent_all SET messages = messages - 120 WHERE day = $1', [day]); }
      await ben.say('hello', [done]);
    });
    test('there is a most for one day, because somebody pays for it', async () => {
      const [asha, ben] = [await joined(), await joined('Ben')];
      for (let i = 0; i < 12; i++) await asha.say('hello', [done]);
      assert.match((await asha.refused(429, 'POST', '/api/chat', { text: 'one more' })).error, /12 messages today/);
      assert.equal((await asha.api('GET', '/api/state')).agent.busy, false);
      await ben.say('hello', [done]);
      await asha.api('POST', '/api/water', { ml: 250 });
      assert.equal(site.api.left(), 0);
    });
    test('nobody online can pick a dearer model', async () => {
      const asha = await joined();
      await asha.refused(400, 'PUT', '/api/model', { model: 'opus' });
    });
  });

  describe('leaving', () => {
    test('deleting an account takes everything of theirs with it, and nothing of anybody else’s', async () => {
      const [asha, ben] = [await joined(), await joined('Ben')];
      for (const v of [asha, ben]) { await v.api('POST', '/api/weights', { kg: 70 }); assert.equal((await upload(v)).status, 200); await v.say('hello', [{ content: [{ text: 'Hi' }] }]); }
      const { id } = (await asha.api('GET', '/api/state')).account;
      const other = (await ben.api('GET', '/api/state')).account.id;
      const phone = new Visitor();
      await phone.api('POST', '/api/login', { email: asha.email, password: GOOD });
      assert.equal((await asha.refused(400, 'DELETE', '/api/account', {})).field, 'password');
      assert.equal((await asha.refused(400, 'DELETE', '/api/account', { password: 'wrong' })).field, 'password');
      await asha.api('DELETE', '/api/account', { password: GOOD });
      await phone.refused(401, 'GET', '/api/state');
      for (const t of ['logins', 'logs', 'turns', 'spent']) assert.equal((await inDatabase(`SELECT 1 FROM ${t} WHERE account = $1`, [id])).length, 0, t);
      assert.equal((await inDatabase('SELECT 1 FROM accounts WHERE id = $1', [id])).length, 0);
      assert.ok(![...site.files.files.keys()].some((k) => k.includes(id)));
      assert.equal([...site.files.files.keys()].filter((k) => k.includes(other)).length, 2);
      assert.equal((await ben.api('GET', '/api/progress')).weights.length, 1);
      await new Visitor().refused(401, 'POST', '/api/login', { email: asha.email, password: GOOD });
      await new Visitor().api('POST', '/api/signup', { name: 'Asha', email: asha.email, password: GOOD, invite: INVITE });
    });
    test('a photo that arrives while the account is being deleted doesn’t stay behind', async () => {
      await Promise.all(Array.from({ length: 6 }, async () => {
        const asha = await joined();
        const { id } = (await asha.api('GET', '/api/state')).account;
        let on = true;
        const phone = (async () => { while (on) { const r = await upload(asha, 7, { app: 0 }); if (r.status !== 200) { assert.equal(r.status, 401, r.text); break; } } })();
        await sleep(60);
        await asha.api('DELETE', '/api/account', { password: GOOD }, { app: 1 });
        await phone;
        on = false;
        assert.deepEqual([...site.files.files.keys()].filter((k) => k.includes(id)), []);
      }));
    });
    test('if the photos can’t be deleted, the account is still there', async () => {
      const asha = await joined();
      await upload(asha);
      errors = '';
      site.files.fail = { status: 503, code: 'service_unavailable' };
      try { await asha.refused(503, 'DELETE', '/api/account', { password: GOOD }); } finally { site.files.fail = null; }
      expected(/Photo storage/);
      assert.equal((await asha.api('GET', '/api/photos')).length, 1);
    });
  });

  describe('when something breaks', () => {
    test('connections the database drops are opened again, and nothing is lost or saved twice', async () => {
      const asha = await joined();
      const saving = [];
      for (let i = 0; i < 30; i++) {
        saving.push(asha.send('POST', '/api/meals', { slot: 'snack', name: `Nut ${i}`, kcal: 10, protein: 1 }));
        if (i % 6 === 3) await inDatabase('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND backend_type = $1', ['client backend']);
        await sleep(15);
      }
      const all = await Promise.all(saving);
      errors = '';
      assert.deepEqual(all.filter((r) => r.status !== 200).map((r) => r.text), []);
      const { meals } = await asha.api('GET', '/api/export');
      assert.equal(meals.length, 30);
      assert.equal(new Set(meals.map((m) => m.name)).size, 30);
    });
    describe('and the answer to something that worked gets lost', () => {
      const parts = async (more) => {
        const [{ openDatabase }, { OnlineAccounts }, { Logs }] = await Promise.all(['db', 'accounts', 'logs'].map((f) => import(`../lib/online/${f}.mjs`)));
        const db = openDatabase(site.pg.url, more);
        // Asks everything that matches `twice` a second time, as after a broken connection. What `between` does comes in between.
        const lossy = { twice: /^$/, between: async () => {}, async q(sql, args) { if (this.twice.test(sql)) { await db.q(sql, args); await this.between(); } return db.q(sql, args); } };
        const accounts = new OnlineAccounts(lossy, { invite: INVITE });
        const account = (n) => accounts.signUp({ email: `lossy${n}${++people}@example.test`, password: GOOD, invite: INVITE }, 'lossy');
        return { db, lossy, accounts, account, Logs };
      };
      test('signing up and a new password are done once, and say so', async () => {
        const { db, lossy, accounts, account } = await parts();
        try {
          lossy.twice = /INSERT INTO accounts|UPDATE accounts SET password/;
          const { id, email } = await account('a');
          const [here, there] = [await accounts.open(id), await accounts.open(id)];
          await accounts.changePassword(await accounts.who(here), { current: GOOD, password: 'copper lantern field' });
          assert.ok(await accounts.who(here));
          assert.equal(await accounts.who(there), null);
          await assert.rejects(accounts.signUp({ email, password: GOOD, invite: INVITE }, 'lossy'), /already an account/);
        } finally { await db.close(); }
      });
      test('a change is made once, also when another copy saved on top of it meanwhile', async () => {
        const { db, lossy, account, Logs } = await parts();
        const [a, b] = [new Logs(lossy), new Logs(db)];
        const eat = (logs, id, name) => logs.work(id, 'mine', {}, (s) => s.logMeal({ slot: 'snack', name, kcal: 10, protein: 1 }));
        const names = (logs, id) => logs.work(id, 'mine', {}, (s) => s.all('SELECT name FROM meals ORDER BY id').map((m) => m.name));
        try {
          const { id } = await account('b');
          await eat(a, id, 'Dal');
          lossy.twice = /^UPDATE logs/;
          lossy.between = async () => { lossy.twice = /^$/; await eat(b, id, 'Toast'); };
          await eat(a, id, 'Apple');
          for (const logs of [a, b]) assert.deepEqual(await names(logs, id), ['Dal', 'Apple', 'Toast']);
        } finally { a.close(); b.close(); await db.close(); }
      });
      test('a connection that dies with a word, or goes silent, is replaced', async () => {
        const to = Number(new URL(site.pg.url).port);
        const open = new Set();
        let how = null; // what happens to the next answer
        const middle = createServer((c) => {
          const s = connect(to, '127.0.0.1');
          for (const x of [c, s]) { open.add(x); x.on('error', () => {}).on('close', () => { c.destroy(); s.destroy(); }); }
          let deaf = false;
          c.pipe(s);
          s.on('data', (d) => {
            if (deaf) return;
            if (!how || !d.includes('INSERT')) { c.write(d); return; } // the answer to an INSERT says so
            deaf = true;
            if (how === 'word') { const text = Buffer.from('SFATAL\0VFATAL\0C08P01\0Mserver conn crashed?\0\0'); const size = Buffer.alloc(4); size.writeInt32BE(text.length + 4); c.end(Buffer.concat([Buffer.from('E'), size, text])); }
            how = null;
          });
        });
        await new Promise((r) => { middle.listen(0, '127.0.0.1', r); });
        const url = new URL(site.pg.url);
        url.port = middle.address().port;
        const { openDatabase } = await import('../lib/online/db.mjs');
        const db = openDatabase(url.href, { patience: 400 });
        try {
          for (how of ['word', 'silence']) {
            const who = `${how} ${randomUUID()}`;
            await db.q('INSERT INTO tries (who, count, until, last) VALUES ($1, 1, 0, 0) ON CONFLICT DO NOTHING', [who]);
            assert.equal(how, null, 'it did break');
            assert.equal((await db.q('SELECT 1 FROM tries WHERE who = $1', [who])).rowCount, 1);
          }
        } finally { await db.close(); for (const s of open) s.destroy(); middle.close(); }
      });
      test('somebody with more notes than anyone writes gets a word, and it costs nothing', async () => {
        const { db, account, accounts, Logs } = await parts();
        const [{ OnlinePerson }, { openClaude }] = await Promise.all([import('../lib/online/person.mjs'), import('../lib/online/agent.mjs')]);
        const logs = new Logs(db);
        try {
          const who = await account('c');
          const claude = openClaude({ key: 'a-made-up-key' });
          const me = new OnlinePerson({ accounts, logs, claude, daily: 5 }, who, 'UTC');
          await me.work((s) => { for (let i = 0; i < 400; i++) s.addFact({ topic: 'life', text: `${i} ${'x'.repeat(280)}` }); });
          const turn = await me.begin();
          const m = await turn.run({ text: 'hi' });
          await turn.end();
          assert.match(m.text, /more in your notes/);
          assert.equal(m.failed, 1);
          const off = new OnlinePerson({ accounts, logs, claude, daily: 0 }, who, 'UTC');
          assert.equal((await off.agent()).available, false);
          await assert.rejects(off.begin(), /switched off on this site/);
        } finally { logs.close(); await db.close(); }
      });
    });
    test('none of this upset the app', () => { assert.equal(errors, ''); assert.deepEqual(site.apps.map((a) => a.exitCode), [null, null]); });
  });
});

describe('a site that isn’t set up yet', { skip: why }, () => {
  const all = { DATABASE_URL: 'postgresql://nobody@127.0.0.1:1/none', BLOB_STORE_ID: 'store_x', FYTMI_INVITE_CODE: 'kiteriver42' };
  /** Starts it with only these settings, asks, and stops it. */
  async function look(env, port, ask) {
    const app = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'server.mjs')], { env: { PATH: process.env.PATH, FYTMI_ONLINE: '1', PORT: String(port), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let said = '';
    app.stderr.on('data', (t) => { said += t; });
    try {
      await new Promise((ok, no) => { app.stdout.once('data', ok); app.once('exit', () => no(new Error(said))); });
      return await ask((path, headers) => raw('GET', path, { port, headers }));
    } finally { app.kill('SIGKILL'); }
  }
  test('it says what is still to add, and nothing about what is there', async () => {
    await Promise.all([
      look({}, 4781, async (get) => {
        const page = await get('/');
        assert.equal(page.status, 503);
        for (const name of ['DATABASE_URL', 'BLOB_STORE_ID', 'FYTMI_INVITE_CODE', 'Redeploy']) assert.match(page.text, new RegExp(name));
        assert.doesNotMatch(page.text, /ANTHROPIC/); // it can do without
        assert.equal((await get('/api/state')).status, 503);
        assert.equal((await get('/styles.css')).status, 200);
      }),
      ...[['DATABASE_URL', 'not an address'], ['BLOB_STORE_ID', ''], ['FYTMI_INVITE_CODE', 'short']].map(([name, value], i) => look({ ...all, [name]: value }, 4782 + i, async (get) => {
        const { status, text } = await get('/login');
        assert.equal(status, 503);
        assert.deepEqual(Object.keys(all).filter((n) => text.includes(n)), [name]);
        assert.doesNotMatch(text, /kiteriver42|made-up|nobody@|>[^<]*short"/);
      })),
    ]);
  });
  test('with a database that doesn’t answer, a person gets a page they can read', async () => {
    await look(all, 4787, async (get) => {
      assert.equal((await get('/login')).status, 200);
      const page = await get('/', { cookie: '__Host-fytmi=abc', 'sec-fetch-dest': 'document' });
      assert.equal(page.status, 503);
      assert.match(page.headers['content-type'], /text\/html/);
      assert.match(page.text, /database isn’t answering/);
      assert.equal((await get('/api/state', { cookie: '__Host-fytmi=abc' })).json.error, 'The database isn’t answering. Try again in a moment.');
    });
  });
});
