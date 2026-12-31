// Accounts: getting in, staying in, and above all that nobody gets at anyone else's log.
import { test, describe, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { request } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Accounts } from '../lib/accounts.mjs';
import { Store } from '../lib/store.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FAKE = join(HERE, 'fake-claude');
const GOOD = 'marble kettle orbit';

describe('accounts', () => {
  let root;
  let now;
  let a;
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'repbook-accounts-')); now = Date.UTC(2026, 11, 30); a = new Accounts(root, { now: () => now }); });
  afterEach(() => { a.close(); rmSync(root, { recursive: true, force: true }); });
  const join1 = (email = 'asha@example.test', more = {}) => a.signUp({ email, password: GOOD, ...more });

  test('sign up, log in, and the email may be typed any way', async () => {
    const one = await join1('  Asha@Example.TEST ');
    assert.equal(one.email, 'asha@example.test');
    assert.equal((await a.logIn({ email: 'ASHA@example.test', password: GOOD })).id, one.id);
    await assert.rejects(join1('asha@EXAMPLE.test'), { field: 'email', status: 409, message: /already an account/ });
    assert.equal(a.count(), 1);
  });
  test('what is wrong is said, and at which box', async () => {
    for (const email of [undefined, '', '  ', 'asha', 'asha@', '@example.test', 'asha@example', 'a b@example.test', 'a@b@example.test', 'a@example..test', 'a@.test', { a: 1 }, ['x@example.test'], `${'x'.repeat(250)}@example.test`, '<x>@example.test']) await assert.rejects(a.signUp({ email, password: GOOD }), (e) => e.field === 'email' && e.status === 400, JSON.stringify(email));
    for (const password of [undefined, '', 'short', 'password', 'PASSWORD123', '12345678', '87654321', 'aaaaaaaa', 'abababab', 'abcdefgh', 'asha@example.test', 'x'.repeat(201), 12345678, ['marble kettle orbit']]) await assert.rejects(a.signUp({ email: 'asha@example.test', password }), (e) => e.field === 'password', JSON.stringify(password));
    assert.equal(a.count(), 0);
  });
  test('passwords are never kept as they are, and two the same look different', async () => {
    await join1();
    await join1('ben@example.test');
    const rows = a.db.prepare('SELECT password FROM accounts').all().map((r) => r.password);
    assert.notEqual(rows[0], rows[1]);
    a.close();
    const files = readdirSync(root).filter((f) => f.startsWith('accounts.db')).map((f) => readFileSync(join(root, f)).toString('latin1')).join('');
    assert.doesNotMatch(files, new RegExp(GOOD));
    assert.equal(statSync(root).mode & 0o077, 0, 'only you can open the folder');
    a = new Accounts(root, { now: () => now });
  });
  test('spaces and accents in a password count, however the keyboard writes them', async () => {
    await a.signUp({ email: 'zoe@example.test', password: ' caf\u00e9 au lait ' });
    await a.logIn({ email: 'zoe@example.test', password: ' cafe\u0301 au lait ' });
    await assert.rejects(a.logIn({ email: 'zoe@example.test', password: 'caf\u00e9 au lait' }), { status: 401 });
  });
  test('a wrong password and an unknown email get the same answer', async () => {
    await join1();
    const answers = [];
    for (const [email, password] of [['asha@example.test', 'wrong'], ['nobody@example.test', GOOD]]) await a.logIn({ email, password }).catch((e) => answers.push([e.message, e.field, e.status]));
    assert.deepEqual(answers[0], answers[1]);
  });
  test('guessing gets slower, also when many are sent at once, and stops nobody else', async () => {
    await join1();
    await join1('ben@example.test');
    const tries = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => a.logIn({ email: 'asha@example.test', password: `guess ${i}` })));
    assert.equal(tries.filter((t) => t.reason.status === 401).length, 5);
    assert.equal(tries.filter((t) => t.reason.status === 429).length, 7);
    await assert.rejects(a.logIn({ email: 'asha@example.test', password: GOOD }), { status: 429, message: /Wait 15 seconds/ });
    await a.logIn({ email: 'ben@example.test', password: GOOD });
    now += 16000;
    await assert.rejects(a.logIn({ email: 'asha@example.test', password: 'one more' }), { status: 401 });
    now += 16000;
    await assert.rejects(a.logIn({ email: 'asha@example.test', password: GOOD }), { status: 429 }, 'the wait has doubled');
    now += 16000;
    await a.logIn({ email: 'asha@example.test', password: GOOD });
    await assert.rejects(a.logIn({ email: 'asha@example.test', password: 'typo' }), { status: 401 }, 'and the count starts again');
    await a.logIn({ email: 'asha@example.test', password: GOOD });
  });
  test('a new password starts with a clean count, and guesses from outside never block changing it', async () => {
    const { id } = await join1();
    const who = a.who(a.open(id));
    for (let i = 0; i < 5; i++) await a.logIn({ email: 'asha@example.test', password: `guess ${i}` }).catch(() => {});
    await assert.rejects(a.logIn({ email: 'asha@example.test', password: GOOD }), { status: 429 });
    await a.changePassword(who, { current: GOOD, password: 'copper lantern field' });
    await a.logIn({ email: 'asha@example.test', password: 'copper lantern field' });
    for (let i = 0; i < 5; i++) await a.logIn({ email: 'asha@example.test', password: `guess ${i}` }).catch(() => {});
    await a.setPassword('asha@example.test', GOOD);
    await a.logIn({ email: 'asha@example.test', password: GOOD });
    const again = a.who(a.open(id));
    for (let i = 0; i < 5; i++) await assert.rejects(a.changePassword(again, { current: `guess ${i}`, password: GOOD }), { status: 400 });
    await assert.rejects(a.changePassword(again, { current: GOOD, password: 'copper lantern field' }), { status: 429 }, 'guessing there gets slower as well');
  });
  test('an old password that is being checked while it changes no longer counts', async () => {
    const { id } = await join1();
    await join1('ben@example.test', { password: 'copper lantern field' });
    const late = a.logIn({ email: 'asha@example.test', password: GOOD });
    a.run('UPDATE accounts SET password = (SELECT password FROM accounts WHERE email = ?) WHERE id = ?', 'ben@example.test', id);
    await assert.rejects(late, { status: 401 });
    const who = a.who(a.open(id));
    const both = await Promise.allSettled(['silver bridge morning', 'velvet harbour stone'].map((password) => a.changePassword(who, { current: 'copper lantern field', password })));
    assert.deepEqual(both.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
    assert.equal(both.find((r) => r.reason).reason.status, 409);
  });
  test('trying thousands of other emails doesn’t end a wait, and a crowd is told to come back', async () => {
    await join1();
    for (let i = 0; i < 5; i++) await a.logIn({ email: 'asha@example.test', password: `guess ${i}` }).catch(() => {});
    for (let i = 0; i < 6000; i++) a.guard.start(`junk${i}@example.test`);
    assert.ok(a.guard.tries.size <= 5000);
    await assert.rejects(a.logIn({ email: 'asha@example.test', password: GOOD }), { status: 429, message: /15 seconds/ });
    const crowd = await Promise.allSettled(Array.from({ length: 60 }, (_, i) => a.logIn({ email: `crowd${i}@example.test`, password: 'x' })));
    assert.deepEqual([401, 429].map((s) => crowd.filter((r) => r.reason.status === s).length), [32, 28]);
    now += 16000;
    await a.logIn({ email: 'asha@example.test', password: GOOD });
  });
  test('trying other emails after the wait doesn’t start the count again', async () => {
    await join1();
    const guess = () => a.logIn({ email: 'asha@example.test', password: 'a guess' }).then(() => 200, (e) => e.status);
    for (let i = 0; i < 5; i++) assert.equal(await guess(), 401);
    now += 16000;
    for (let i = 0; i < 6000; i++) a.guard.start(`junk${i}@example.test`);
    assert.deepEqual([await guess(), await guess()], [401, 429], 'the sixth try, then a longer wait');
    now += 16000;
    assert.equal(await guess(), 429);
  });
  test('a login lasts 30 days from the last visit, and its key is not in the file', async () => {
    const { id } = await join1();
    const token = a.open(id);
    assert.equal(a.db.prepare('SELECT count(*) AS n FROM logins WHERE key = ?').get(token).n, 0);
    assert.equal(a.who(token).renew, false);
    now += 29 * 86400000;
    assert.deepEqual([a.who(token).id, a.who(token).renew], [id, false], 'renewed once, by the first of the two');
    now += 29 * 86400000;
    assert.equal(a.who(token).renew, true);
    now += 31 * 86400000;
    assert.equal(a.who(token), null);
    for (const t of [undefined, '', 'x', `${token}x`, token.slice(1), 'x'.repeat(5000)]) assert.equal(a.who(t), null);
  });
  test('a new password logs you out everywhere else', async () => {
    const { id } = await join1();
    const [here, there] = [a.open(id), a.open(id)];
    const who = a.who(here);
    await assert.rejects(a.changePassword(who, { current: 'wrong', password: 'copper lantern field' }), { field: 'current' });
    await assert.rejects(a.changePassword(who, { current: GOOD, password: 'short' }), { field: 'password' });
    assert.ok(a.who(there));
    await a.changePassword(who, { current: GOOD, password: 'copper lantern field' });
    assert.ok(a.who(here));
    assert.equal(a.who(there), null);
    await assert.rejects(a.logIn({ email: 'asha@example.test', password: GOOD }), { status: 401 });
    await a.setPassword('asha@example.test', GOOD);
    assert.equal(a.who(here), null, 'set from the terminal, everywhere');
    await assert.rejects(a.setPassword('nobody@example.test', GOOD), /no account/);
  });

  describe('the log that was here before accounts', () => {
    const old = () => { const s = new Store(join(root, 'mine')); s.logWeight({ kg: 80 }); s.close(); };
    test('goes to the one who asks for it, and to nobody after', async () => {
      old();
      assert.match(a.waiting().since, /^\d{4}-\d\d-\d\d$/);
      const one = await join1('asha@example.test', { keep: true });
      assert.equal(one.folder, '.');
      assert.equal(a.waiting(), null);
      await assert.rejects(join1('ben@example.test', { keep: true }), { field: 'keep', status: 409 });
      assert.match((await join1('ben@example.test')).folder, /^users\//);
    });
    test('is never handed out without asking', async () => {
      old();
      assert.match((await join1()).folder, /^users\//);
      assert.ok(a.waiting(), 'and stays there for later');
    });
    test('asking twice with your own email says you have an account, not that the log is someone else’s', async () => {
      old();
      await join1('asha@example.test', { keep: true });
      await assert.rejects(join1('asha@example.test', { keep: true }), { field: 'email', status: 409 });
    });
    test('says the day it was started here, not in London', async () => {
      old();
      const s = new Store(join(root, 'mine'));
      const at = new Date(2026, 11, 30, 0, 20); // twenty past midnight on this Mac
      const late = new Date(2026, 11, 30, 23, 40);
      for (const t of [at, late]) { s.run('UPDATE changes SET at = ?', t.toISOString()); assert.equal(a.waiting().since, '2026-12-30'); }
      s.close();
    });
    test('the terminal asks whose log it is while nobody has it', async () => {
      old();
      await join1('ben@example.test');
      const fit = (...args) => new Promise((ok) => {
        const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(HERE, '..', 'fit'), ...args], { env: { ...process.env, REPBOOK_DATA: root, REPBOOK_CLAUDE: FAKE } });
        let out = '';
        for (const from of [p.stdout, p.stderr]) from.on('data', (c) => { out += c; });
        p.on('close', (code) => ok({ code, out }));
        p.stdin.end();
      });
      const say = `tools ${JSON.stringify([['log_weight', { kg: 71 }]])}`;
      const unclear = await fit(say);
      assert.equal(unclear.code, 1);
      assert.match(unclear.out, /--as ben@example\.test/);
      const r = await fit('--as', 'ben@example.test', say);
      assert.equal(r.code, 0, r.out);
      const s = new Store(join(root, 'mine'));
      assert.deepEqual(s.weights().map((w) => w.kg), [80], 'the old log is as it was');
      s.close();
    });
    test('counts when there is only a photo in it', async () => {
      const s = new Store(join(root, 'mine'));
      s.addPhoto({ date: s.today, pose: 'front', w: 3, h: 4 }, () => {});
      s.close();
      assert.ok(a.waiting());
      assert.match((await join1()).folder, /^users\//);
    });
    test('two who ask at the same moment: one gets it', async () => {
      old();
      const both = await Promise.allSettled([join1('asha@example.test', { keep: true }), join1('ben@example.test', { keep: true })]);
      assert.deepEqual(both.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
      assert.equal(a.count(), 1);
    });
    test('an empty one is not worth asking about', async () => {
      new Store(join(root, 'mine')).close();
      assert.equal(a.waiting(), null);
      assert.equal((await join1()).folder, '.');
      assert.match((await join1('ben@example.test')).folder, /^users\//);
    });
  });
});

describe('two people on one server', () => {
  const PORT = 4761;
  const HOST = `localhost:${PORT}`;
  const data = mkdtempSync(join(tmpdir(), 'repbook-people-'));
  let server;
  let errors = '';
  const people = {};
  const jpeg = (size, fill) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(size - 4, fill)]);
  function raw(method, path, { cookie, headers = {}, body } = {}) {
    const bytes = Buffer.isBuffer(body) || body === undefined ? body : Buffer.from(JSON.stringify(body));
    return new Promise((ok, no) => {
      // Node leaves the length out of a DELETE. Browsers don't, and without it the body would be read as a second request.
      const req = request({ host: '127.0.0.1', port: PORT, method, path, agent: false, headers: { host: HOST, 'x-repbook': '1', ...(cookie && { cookie }), ...(bytes && { 'content-type': 'application/json', 'content-length': bytes.length }), ...headers } }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c)).on('error', no).on('end', () => { const buffer = Buffer.concat(chunks); ok({ status: res.statusCode, headers: res.headers, buffer, text: buffer.toString(), get json() { return JSON.parse(buffer.toString()); } }); });
      });
      req.on('error', no);
      req.end(bytes);
    });
  }
  const cookieOf = (r) => r.headers['set-cookie'][0].split(';')[0];
  /** Asks as somebody, and it has to work. */
  const as = async (who, method, path, body) => { const r = await raw(method, path, { cookie: people[who].cookie, body }); assert.equal(r.status, 200, `${who} ${method} ${path}: ${r.text}`); return r.json; };

  before(async () => {
    server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(HERE, '..', 'server.mjs')], { env: { ...process.env, PORT: String(PORT), REPBOOK_DATA: data, REPBOOK_CLAUDE: FAKE }, stdio: ['ignore', 'pipe', 'pipe'] });
    server.stderr.setEncoding('utf8').on('data', (t) => { errors += t; });
    await new Promise((ok, no) => { server.stdout.once('data', ok); server.once('exit', () => no(new Error(`The server didn’t start: ${errors}`))); });
    assert.deepEqual((await raw('GET', '/api/welcome')).json, { app: 'fytmi', accounts: false, waiting: null });
    assert.equal((await raw('GET', '/')).headers.location, '/signup', 'the first visitor is asked to sign up');
    for (const [who, name] of [['asha', 'Asha'], ['ben', 'Ben']]) {
      const r = await raw('POST', '/api/signup', { body: { name, email: `${who}@example.test`, password: GOOD } });
      assert.equal(r.status, 200, r.text);
      people[who] = { cookie: cookieOf(r), set: r.headers['set-cookie'][0] };
      people[who].id = (await as(who, 'GET', '/api/state')).account.id;
    }
  });
  after(async () => {
    if (server.exitCode === null) { server.kill('SIGKILL'); await new Promise((r) => { server.once('exit', r); }); }
    rmSync(data, { recursive: true, force: true });
  });

  test('without logging in there is nothing but the way in', async () => {
    const source = readFileSync(join(HERE, '..', 'server.mjs'), 'utf8');
    // Every route there is, taken from the server itself, so a new one can't be forgotten here.
    const routes = [...source.matchAll(/^ {2}\['([A-Z]+)', \/\^(.+?)\$\/, /gm)].map(([, method, re]) => [method, re.replaceAll('\\/', '/').replace(/\(\\d\+\)/, '1').replace(/\(\[0-9a-f-\]\{36\}\)/, '0'.repeat(36))]);
    assert.ok(routes.length > 28, `${routes.length} routes`);
    for (const more of [['GET', '/api/events'], ['POST', '/api/chat'], ['POST', '/api/convert'], ['POST', '/api/photos?full=1'], ['POST', '/api/password'], ['GET', '/api/export'], ['GET', `/photos/${'0'.repeat(36)}.jpg`], ['GET', '/api/nope'], ['HEAD', '/api/state'], ['DELETE', '/food']]) routes.push(more);
    for (const cookie of [undefined, `fytmi_${PORT}=`, `fytmi_${PORT}=${'A'.repeat(43)}`, `other=${people.asha.cookie.split('=')[1]}`]) {
      for (const [method, path] of routes) { const r = await raw(method, path, { cookie, body: method === 'GET' || method === 'HEAD' ? undefined : {} }); assert.equal(r.status, 401, `${method} ${path}: ${r.status}`); }
      for (const [path, to] of [['/', '/login'], ['/food?date=2026-12-20', '/login?next=%2Ffood%3Fdate%3D2026-12-20'], ['//evil.example', null], ['/anything', '/login?next=%2Fanything']]) { const r = await raw('GET', path, { cookie }); if (to) assert.deepEqual([r.status, r.headers.location], [302, to]); }
    }
    for (const path of ['/login', '/signup', '/login.js', '/login.css', '/styles.css']) assert.equal((await raw('GET', path)).status, 200, path);
  });
  test('the cookie can’t be read by a page or sent by another site', () => {
    assert.match(people.asha.set, /HttpOnly/);
    assert.match(people.asha.set, /SameSite=Lax/);
    assert.match(people.asha.set, /Path=\//);
    assert.match(people.asha.set, /Max-Age=2592000/);
  });
  test('another site can’t log you in, sign you up or log you out', async () => {
    for (const path of ['/api/login', '/api/signup', '/api/logout', '/api/password']) for (const headers of [{ 'x-repbook': '0' }, { origin: 'https://evil.example' }, { 'sec-fetch-site': 'cross-site' }]) assert.equal((await raw('POST', path, { cookie: people.asha.cookie, headers, body: { email: 'asha@example.test', password: GOOD } })).status, 403);
    await as('asha', 'GET', '/api/state');
  });

  test('each has a log of their own: everything one saves is invisible to the other', async () => {
    const { today } = await as('asha', 'GET', '/api/state');
    const mine = {
      weight: await as('asha', 'POST', '/api/weights', { kg: 61.7, note: 'asha-secret' }),
      size: await as('asha', 'POST', '/api/measurements', { waist: 71 }),
      meal: await as('asha', 'POST', '/api/meals', { slot: 'lunch', name: 'asha-secret soup', kcal: 300 }),
      workout: await as('asha', 'POST', '/api/workouts', { name: 'asha-secret run', minutes: 20, exercises: [] }),
      fact: await as('asha', 'POST', '/api/facts', { topic: 'health', text: 'asha-secret knee' }),
      goal: await as('asha', 'POST', '/api/goal', { kind: 'lose', current_kg: 61.7, target_kg: 60.9, workouts_per_week: 3, why: 'asha-secret' }),
    };
    const [full, small] = [jpeg(5000, 7), jpeg(700, 8)];
    const up = await raw('POST', `/api/photos?full=${full.length}&w=300&h=400`, { cookie: people.asha.cookie, body: Buffer.concat([full, small]) });
    const photo = up.json.id;
    const chat = await raw('POST', '/api/chat', { cookie: people.asha.cookie, body: { text: `tools ${JSON.stringify([['remember', { text: 'asha-secret allergy', topic: 'food' }]])}` } });
    assert.match(chat.text, /asha-secret allergy/);

    // Ben looks everywhere.
    for (const path of ['/api/state', `/api/day?date=${today}`, '/api/progress', '/api/foods', '/api/workouts', '/api/photos', '/api/facts', '/api/messages', '/api/export']) {
      const r = await raw('GET', path, { cookie: people.ben.cookie });
      assert.equal(r.status, 200);
      assert.doesNotMatch(r.text.replace(/"exported":\s*"[^"]*"/, ''), /asha|61\.7|60\.9/i, path); // no time or random id can hold these
    }
    for (const end of ['', '-small']) assert.equal((await raw('GET', `/photos/${photo}${end}.jpg`, { cookie: people.ben.cookie })).status, 404);
    assert.ok((await raw('GET', `/photos/${photo}.jpg`, { cookie: people.asha.cookie })).buffer.equals(full));

    // Ben tries to change or delete each entry by its number, and to undo it.
    const before = await as('asha', 'GET', '/api/export');
    for (const [method, path, body] of [
      ['DELETE', `/api/weights/${mine.weight.id}`], ['DELETE', `/api/measurements/${mine.size.id}`], ['PATCH', `/api/meals/${mine.meal.id}`, { kcal: 1 }], ['DELETE', `/api/meals/${mine.meal.id}`],
      ['PATCH', `/api/workouts/${mine.workout.id}`, { name: 'x' }], ['DELETE', `/api/workouts/${mine.workout.id}`], ['PATCH', `/api/facts/${mine.fact.id}`, { text: 'x' }], ['DELETE', `/api/facts/${mine.fact.id}`],
      ['PATCH', `/api/photos/${photo}`, { note: 'x' }], ['DELETE', `/api/photos/${photo}`], ['PATCH', '/api/goal', { target_kg: 50 }], ['POST', `/api/undo/${mine.goal.change}`], ['POST', '/api/chat', { text: 'say hi', photo }],
    ]) assert.ok((await raw(method, path, { cookie: people.ben.cookie, body: body ?? {} })).status >= 400, `${method} ${path}`);
    await as('ben', 'DELETE', '/api/messages');
    const { exported, ...now } = await as('asha', 'GET', '/api/export');
    delete before.exported;
    assert.deepEqual(now, before);
    assert.equal((await as('asha', 'GET', '/api/messages')).length, 2);
  });
  test('and on disk: two folders, one database each', () => {
    assert.ok(existsSync(join(data, 'mine', 'repbook.db')) && existsSync(join(data, 'users', people.ben.id, 'mine', 'repbook.db')));
    const db = new DatabaseSync(join(data, 'accounts.db'));
    const text = JSON.stringify(db.prepare('SELECT * FROM accounts').all());
    db.close();
    assert.doesNotMatch(text, /secret|61\.7|Asha"/, 'the list of accounts says nothing about a log');
  });
  test('the agent of one is told nothing about the other, and writes in the right log', async () => {
    const r = await raw('POST', '/api/chat', { cookie: people.ben.cookie, body: { text: 'report' } });
    const { prompt, args } = JSON.parse(JSON.parse(r.text.trim().split('\n').at(-1)).message.text);
    assert.doesNotMatch(prompt, /asha|61\.7/i);
    assert.match(prompt, /Ben/);
    assert.equal(JSON.parse(args[args.indexOf('--mcp-config') + 1]).mcpServers.repbook.env.REPBOOK_DIR, join(data, 'users', people.ben.id, 'mine'));
    await raw('POST', '/api/chat', { cookie: people.ben.cookie, body: { text: `tools ${JSON.stringify([['log_weight', { kg: 90.5 }]])}` } });
    assert.deepEqual((await as('ben', 'GET', '/api/progress')).weights.map((w) => w.kg), [90.5]);
    assert.deepEqual((await as('asha', 'GET', '/api/progress')).weights.map((w) => w.kg), [61.7]);
  });
  test('both agents answer at the same time, and Stop only stops your own', async () => {
    const slow = raw('POST', '/api/chat', { cookie: people.asha.cookie, body: { text: 'hang' } });
    while (!(await as('asha', 'GET', '/api/state')).agent.busy) await new Promise((r) => { setTimeout(r, 10); });
    assert.equal((await as('ben', 'GET', '/api/state')).agent.busy, false);
    await as('ben', 'POST', '/api/chat/stop');
    assert.match((await raw('POST', '/api/chat', { cookie: people.ben.cookie, body: { text: 'say hello' } })).text, /hello/);
    assert.equal((await as('asha', 'GET', '/api/state')).agent.busy, true);
    await new Promise((r) => { setTimeout(r, 300); });
    await as('asha', 'POST', '/api/chat/stop');
    assert.match((await slow).text, /"type":"done"/);
  });
  test('looking around in the example is each person’s own choice', async () => {
    await as('ben', 'POST', '/api/mode', { mode: 'example' });
    assert.deepEqual([(await as('ben', 'GET', '/api/state')).mode, (await as('asha', 'GET', '/api/state')).mode], ['example', 'mine']);
    assert.equal((await as('ben', 'GET', '/api/state')).account.name, 'Ben', 'the menu keeps saying who you are');
    await as('ben', 'POST', '/api/weights', { kg: 70 });
    await as('ben', 'POST', '/api/mode', { mode: 'mine' });
    assert.deepEqual((await as('ben', 'GET', '/api/progress')).weights.map((w) => w.kg), [90.5]);
    await as('ben', 'PUT', '/api/model', { model: 'haiku' });
    assert.notEqual((await as('asha', 'GET', '/api/state')).agent.model, 'haiku');
  });

  /** Opens the live updates and counts them. */
  const listen = (cookie) => new Promise((ok) => {
    const s = { count: 0, ended: false, close: () => req.destroy() };
    const req = request({ host: '127.0.0.1', port: PORT, path: '/api/events', headers: { host: HOST, cookie }, agent: false }, (res) => { res.setEncoding('utf8').on('data', (t) => { s.count += t.split('data: changed').length - 1; }).on('end', () => { s.ended = true; }).on('error', () => {}); ok(s); });
    req.on('error', () => {});
    req.end();
  });
  const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
  test('live updates go to the pages of the one who changed something', async () => {
    const [a, b] = [await listen(people.asha.cookie), await listen(people.ben.cookie)];
    await wait(1100);
    const was = b.count;
    await as('asha', 'POST', '/api/water', { ml: 200 });
    await wait(1200);
    assert.ok(a.count > 0);
    assert.equal(b.count, was);
    a.close();
    b.close();
  });
  test('a page left open by one can’t save into the log of the next', async () => {
    const headers = { 'x-repbook-account': people.asha.id };
    for (const [method, path] of [['GET', '/api/state'], ['POST', '/api/weights'], ['POST', '/api/chat'], ['POST', '/api/photos?full=1']]) {
      const r = await raw(method, path, { cookie: people.ben.cookie, headers, body: method === 'GET' ? undefined : { kg: 50, text: 'say hi' } });
      assert.deepEqual([r.status, r.json.reload], [409, true], path);
    }
    assert.deepEqual((await as('ben', 'GET', '/api/progress')).weights.map((w) => w.kg), [90.5]);
  });
  test('logging out ends that login only, and hangs up its live updates', async () => {
    const second = cookieOf(await raw('POST', '/api/login', { body: { email: 'asha@example.test', password: GOOD } }));
    assert.notEqual(second, people.asha.cookie);
    const [first, other] = [await listen(people.asha.cookie), await listen(second)];
    const out = await raw('POST', '/api/logout', { cookie: second });
    assert.match(out.headers['set-cookie'][0], /=; .*Max-Age=0/);
    await wait(100);
    assert.deepEqual([first.ended, other.ended], [false, true]);
    first.close();
    const gone = await raw('GET', '/api/state', { cookie: second });
    assert.deepEqual([gone.status, gone.json.ended], [401, true], 'a page can tell it ended from elsewhere');
    assert.equal((await raw('GET', '/api/state')).json.ended, false);
    await as('asha', 'GET', '/api/state');
    assert.equal((await raw('GET', '/login', { cookie: people.asha.cookie })).headers.location, '/', 'logged in, there is nothing to log in to');
    assert.equal((await raw('POST', '/api/logout')).status, 200, 'twice is fine');
  });
  test('what was on its way when a login ended isn’t saved', async () => {
    const second = cookieOf(await raw('POST', '/api/login', { body: { email: 'asha@example.test', password: GOOD } }));
    const facts = await as('asha', 'GET', '/api/facts');
    const held = ['/api/facts', '/api/chat', '/api/password', '/api/photos?full=1'].map((path) => {
      const text = JSON.stringify({ topic: 'other', text: 'say too late', current: GOOD, password: 'copper lantern field' });
      let go;
      const answer = new Promise((ok, no) => {
        const req = request({ host: '127.0.0.1', port: PORT, method: 'POST', path, agent: false, headers: { host: HOST, 'x-repbook': '1', cookie: second, 'content-length': Buffer.byteLength(text) } }, (res) => { res.resume(); res.on('end', () => ok(res.statusCode)); });
        req.on('error', no);
        req.write(text.slice(0, 5));
        go = () => req.end(text.slice(5));
      });
      return { answer, go };
    });
    await wait(150);
    await raw('POST', '/api/logout', { cookie: second });
    held.forEach((x) => x.go());
    assert.deepEqual(await Promise.all(held.map((x) => x.answer)), [401, 401, 401, 401]);
    assert.deepEqual(await as('asha', 'GET', '/api/facts'), facts);
  });
  test('a photo deleted while it loads, or a browser that goes away half-way, stops nobody', async () => {
    const [full, small] = [jpeg(3000000, 7), jpeg(700, 8)];
    const add = async () => (await raw('POST', `/api/photos?full=${full.length}&w=300&h=400&date=2026-12-01`, { cookie: people.ben.cookie, body: Buffer.concat([full, small]) })).json.id;
    for (let i = 0; i < 3; i++) {
      const id = await add();
      const busy = Array.from({ length: 6 }, (_, n) => raw('POST', '/api/login', { body: { email: `x${i}${n}@example.test`, password: 'x' } }));
      await wait(10);
      const get = raw('GET', `/photos/${id}.jpg`, { cookie: people.ben.cookie }).catch(() => null);
      await wait(3);
      await as('ben', 'DELETE', `/api/photos/${id}`);
      await Promise.all([get, ...busy]);
    }
    const id = await add();
    for (let i = 0; i < 30; i++) await new Promise((done) => {
      const req = request({ host: '127.0.0.1', port: PORT, path: `/photos/${id}.jpg`, agent: false, headers: { host: HOST, cookie: people.ben.cookie } }, (res) => { res.once('data', () => { res.destroy(); done(); }).on('error', () => {}); });
      req.on('error', () => {});
      req.end();
    });
    await wait(200);
    const open = await new Promise((ok) => { const p = spawn('/usr/sbin/lsof', ['-p', String(server.pid)]); let out = ''; p.stdout.on('data', (c) => { out += c; }); p.on('error', () => ok(0)); p.on('close', () => ok(out.split('\n').filter((l) => l.includes('.jpg')).length)); });
    assert.equal(open, 0, 'no photo stays open');
    await as('ben', 'DELETE', `/api/photos/${id}`);
  });
  test('changing the password hangs up everywhere else', async () => {
    const second = cookieOf(await raw('POST', '/api/login', { body: { email: 'ben@example.test', password: GOOD } }));
    const other = await listen(second);
    assert.equal((await raw('POST', '/api/password', { cookie: people.ben.cookie, body: { current: 'nope', password: 'copper lantern field' } })).status, 400);
    await as('ben', 'POST', '/api/password', { current: GOOD, password: 'copper lantern field' });
    await wait(100);
    assert.equal(other.ended, true);
    assert.equal((await raw('GET', '/api/state', { cookie: second })).status, 401);
    await as('ben', 'GET', '/api/state');
  });
  test('bad sign-ups make no account and say why', async () => {
    for (const [body, field] of [[{}, 'name'], [{ name: 'X' }, 'email'], [{ name: 'X', email: 'x@example.test' }, 'password'], [{ name: 'x'.repeat(61), email: 'x@example.test', password: GOOD }, 'name'], [{ name: 'X', email: 'asha@example.test', password: GOOD }, 'email'], [{ name: 'X', email: 'x@example.test', password: GOOD, keep: true }, 'keep']]) {
      const r = await raw('POST', '/api/signup', { body });
      assert.ok(r.status >= 400 && !r.headers['set-cookie'], r.text);
      assert.equal(r.json.field, field);
    }
    assert.equal(readdirSync(join(data, 'users')).length, 1);
  });
  test('the terminal opens the right log', async () => {
    const fit = (args, input) => new Promise((ok) => {
      const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(HERE, '..', 'fit'), ...args], { env: { ...process.env, REPBOOK_DATA: data, REPBOOK_CLAUDE: FAKE } });
      let out = '';
      p.stdout.on('data', (c) => { out += c; });
      p.stderr.on('data', (c) => { out += c; });
      p.on('close', (code) => ok({ code, out }));
      p.stdin.end(input);
    });
    const unclear = await fit(['say hi']);
    assert.deepEqual([unclear.code, /--as/.test(unclear.out)], [1, true]);
    assert.equal((await fit(['--as', 'nobody@example.test', 'say hi'])).code, 1);
    const r = await fit(['--as', 'Ben@example.test', `tools ${JSON.stringify([['log_weight', { kg: 88 }]])}`]);
    assert.equal(r.code, 0, r.out);
    assert.deepEqual((await as('ben', 'GET', '/api/progress')).weights.map((w) => w.kg), [88]);
    assert.deepEqual((await as('asha', 'GET', '/api/progress')).weights.map((w) => w.kg), [61.7]);
    assert.equal((await fit(['--password', 'ben@example.test'], 'short\n')).code, 1);
    const [ben, asha] = [await listen(people.ben.cookie), await listen(people.asha.cookie)];
    const changed = await fit(['--password', 'ben@example.test'], 'silver bridge morning\n');
    assert.equal(changed.code, 0, changed.out);
    await wait(1300);
    assert.deepEqual([ben.ended, asha.ended], [true, false], 'an open page of his is told at once');
    asha.close();
    assert.doesNotMatch(changed.out, /silver/);
    assert.equal((await raw('GET', '/api/state', { cookie: people.ben.cookie })).status, 401);
    assert.equal((await raw('POST', '/api/login', { body: { email: 'ben@example.test', password: 'silver bridge morning' } })).status, 200);
  });
  test('none of this upset the server', () => assert.equal(errors, ''));
});
