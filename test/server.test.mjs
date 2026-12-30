import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { request } from 'node:http';
import { connect } from 'node:net';
import { mkdtempSync, rmSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { deflateSync, crc32 } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../lib/store.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PORT = 4757;
const HOST = `localhost:${PORT}`;
const data = mkdtempSync(join(tmpdir(), 'repbook-server-'));
let server;
let errors = '';
let jar = ''; // the cookie of the account these tests use. test/accounts.test.mjs has more than one

before(async () => {
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(HERE, '..', 'server.mjs')], {
    env: { ...process.env, PORT: String(PORT), REPBOOK_DATA: data, REPBOOK_CLAUDE: join(HERE, 'fake-claude') }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr.setEncoding('utf8').on('data', (t) => { errors += t; });
  await new Promise((ok, no) => { server.stdout.once('data', ok); server.once('exit', () => no(new Error(`The server didn’t start: ${errors}`))); });
  const r = await send('POST', '/api/signup', { name: 'Kiran', email: 'kiran@example.test', password: 'marble kettle orbit' });
  jar = r.headers['set-cookie'][0].split(';')[0];
  await api('PUT', '/api/profile', { name: null });
});
after(async () => {
  if (server.exitCode === null) { server.kill('SIGKILL'); await new Promise((r) => { server.once('exit', r); }); }
  rmSync(data, { recursive: true, force: true });
});

/** A request with exactly these headers and this path: fetch would tidy both up. */
function raw(method, path, { headers = {}, body } = {}) {
  return new Promise((ok, no) => {
    const req = request({ host: '127.0.0.1', port: PORT, method, path, headers: { host: HOST, ...(jar && { cookie: jar }), ...headers }, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c)).on('error', no).on('end', () => {
        const buffer = Buffer.concat(chunks);
        ok({ status: res.statusCode, headers: res.headers, buffer, text: buffer.toString(), get json() { return JSON.parse(buffer.toString()); } });
      });
    });
    req.on('error', no);
    req.end(body);
  });
}
const send = (method, path, body, headers = {}) => raw(method, path, { headers: { 'x-repbook': '1', 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body) });
/** The same, when it has to work. */
async function api(method, path, body) { const r = await send(method, path, body); assert.equal(r.status, 200, `${method} ${path}: ${r.text}`); return r.json; }
async function refused(method, path, body, status = 400) {
  const r = await send(method, path, body);
  assert.equal(r.status, status, `${method} ${path} ${String(body).slice(0, 80)}: ${r.text}`);
  assert.ok(r.json.error);
  assert.doesNotMatch(r.json.error, /undefined|null|NaN|SQLite|not a function|at \w+ \(/);
  return r.json.error;
}
const fresh = () => api('POST', '/api/mode', { mode: 'mine' });
const jpeg = (size, fill) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(size - 4, fill)]);
const upload = (full, small, query = {}) => send('POST', `/api/photos?${new URLSearchParams({ full: full.length, w: 300, h: 400, ...query })}`, Buffer.concat([full, small]));

describe('who may ask', () => {
  const weigh = JSON.stringify({ kg: 80 });
  const post = (headers) => raw('POST', '/api/weights', { headers: { 'content-type': 'application/json', ...headers }, body: weigh });
  test('other hosts are turned away, whatever they ask for', async () => {
    for (const host of ['evil.example', `evil.example:${PORT}`, 'localhost', 'localhost:4545', `localhost.evil.example:${PORT}`, `192.168.1.5:${PORT}`]) {
      for (const path of ['/', '/api/state', '/api/export', '/styles.css']) assert.equal((await raw('GET', path, { headers: { host } })).status, 403, `${host} ${path}`);
      assert.equal((await post({ host, 'x-repbook': '1' })).status, 403);
    }
    assert.equal((await raw('GET', '/api/state', { headers: { host: `127.0.0.1:${PORT}` } })).status, 200);
  });
  test('saving needs the app’s own header and origin', async () => {
    for (const headers of [{}, { 'x-repbook': '0' }, { 'x-repbook': '1', origin: 'https://evil.example' }, { 'x-repbook': '1', origin: 'null' }, { 'x-repbook': '1', origin: `https://${HOST}` }, { 'x-repbook': '1', origin: 'http://localhost:3000' }, { 'x-repbook': '1', 'sec-fetch-site': 'cross-site' }, { 'x-repbook': '1', 'sec-fetch-site': 'same-site' }, { 'x-repbook': '1', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' }]) {
      const r = await post(headers);
      assert.equal(r.status, 403, JSON.stringify(headers));
      assert.equal(r.headers['access-control-allow-origin'], undefined);
    }
    for (const method of ['PUT', 'PATCH', 'DELETE']) assert.equal((await raw(method, '/api/messages')).status, 403);
    assert.deepEqual((await api('GET', '/api/progress')).weights, [], 'nothing got through');
  });
  test('the app itself gets in', async () => {
    for (const origin of [`http://${HOST}`, `http://127.0.0.1:${PORT}`]) {
      const r = await post({ 'x-repbook': '1', origin, 'sec-fetch-site': 'same-origin' });
      assert.equal(r.status, 200);
      await api('POST', `/api/undo/${r.json.change}`);
    }
  });
  test('another site can link here but not read from here', async () => {
    const from = (mode) => ({ headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': mode } });
    assert.equal((await raw('GET', '/food', from('navigate'))).status, 200);
    for (const mode of ['cors', 'no-cors']) for (const path of ['/api/state', '/api/export', '/api/events']) assert.equal((await raw('GET', path, from(mode))).status, 403);
    const preflight = await raw('OPTIONS', '/api/weights', { headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST', 'access-control-request-headers': 'x-repbook' } });
    assert.ok(preflight.status >= 400);
    assert.equal(preflight.headers['access-control-allow-origin'], undefined);
  });
  test('pages can’t be framed or run other people’s scripts', async () => {
    const { headers } = await raw('GET', '/');
    assert.match(headers['content-security-policy'], /default-src 'self'/);
    assert.match(headers['content-security-policy'], /frame-ancestors 'none'/);
    assert.equal(headers['x-content-type-options'], 'nosniff');
  });
  test('it listens on this Mac only', () => {
    return new Promise((ok, no) => {
      const lsof = spawn('/usr/sbin/lsof', ['-nP', `-iTCP:${PORT}`, '-sTCP:LISTEN', '-a', '-p', String(server.pid)]);
      let out = '';
      lsof.stdout.on('data', (c) => { out += c; });
      lsof.on('error', () => ok()); // not every system has it
      lsof.on('close', () => { try { if (out) { assert.match(out, /127\.0\.0\.1:4757/); assert.doesNotMatch(out, /\*:4757/); } ok(); } catch (e) { no(e); } });
    });
  });
});

describe('found in review', () => {
  test('a page showing one log can’t change the other', async () => {
    await fresh();
    const mine = await api('POST', '/api/weights', { kg: 80 });
    const from = (log, method, path, body) => send(method, path, body, { 'x-repbook-log': log });
    const r = await from('example', 'POST', '/api/undo', { change: mine.change });
    assert.equal(r.status, 409);
    assert.match(r.json.error, /your own log/);
    assert.equal((await from('example', 'POST', '/api/weights', { kg: 70 })).status, 409);
    assert.equal((await from('example', 'POST', '/api/chat', { text: 'say hi' })).status, 409);
    assert.equal((await from('example', 'POST', '/api/photos?full=1&w=1&h=1', Buffer.from('xx'))).status, 409);
    assert.equal((await api('GET', '/api/progress')).weights.at(-1).kg, 80);
    assert.equal((await from('example', 'GET', '/api/state')).status, 200, 'looking is fine');
    assert.equal((await from('mine', 'POST', '/api/weights', { kg: 79 })).status, 200);
  });
});

describe('files', () => {
  test('nothing outside the public folder is served', async () => {
    for (const path of ['/../server.mjs', '/../lib/store.mjs', '/%2e%2e/server.mjs', '/..%2fserver.mjs', '/..%2f..%2fpackage.json', '/lib/..%2f..%2fpackage.json', '/views/../../package.json', '/.%2e/.%2e/etc/passwd', '//etc/passwd', '/%2fetc%2fpasswd', '/..%5cserver.mjs', '/..%00/server.mjs', '/%00.js', '/photos/..%2f..%2frepbook.db', '/photos/../../mine/repbook.db', `/photos/${'a'.repeat(36)}.jpg`, '/../public-other/x.js']) {
      const r = await raw('GET', path);
      assert.ok([200, 400, 404].includes(r.status), `${path}: ${r.status}`);
      assert.doesNotMatch(r.text, /DatabaseSync|"name": "fytmi"|root:|SQLite format|createServer/, path);
      if (r.status === 200) assert.match(r.text, /<!doctype html>/i, path);
    }
  });
  test('an address that can’t be read is a bad request, not a crash', async () => {
    for (const path of ['/%', '/%E0%A4%A', '/api/%ff', '//', 'http://[', '/photos/%zz.jpg']) assert.equal((await raw('GET', path)).status, 400, path);
  });
  test('every screen’s address opens the app; missing files say so', async () => {
    for (const path of ['/', '/food?date=2026-12-20', '/goal', '/something']) { const r = await raw('GET', path); assert.equal(r.status, 200); assert.match(r.headers['content-type'], /text\/html/); }
    assert.match((await raw('GET', '/styles.css')).headers['content-type'], /text\/css/);
    assert.match((await raw('GET', '/lib/ui.js')).headers['content-type'], /javascript/);
    assert.equal((await raw('GET', '/nope.js')).status, 404);
    assert.equal((await raw('GET', '/api/nope')).status, 404);
    assert.equal((await send('DELETE', '/food')).status, 405);
    const head = await raw('HEAD', '/styles.css');
    assert.deepEqual([head.status, head.text], [200, '']);
    assert.ok(Number(head.headers['content-length']) > 0);
  });
});

describe('bodies', () => {
  test('what isn’t a JSON object is refused', async () => {
    for (const body of ['{', '[1]', '"x"', '5', 'null', 'kg=80', '\u0000']) assert.match(await refused('POST', '/api/weights', body), /couldn’t be read/);
    await refused('POST', '/api/weights', '');
    await refused('POST', '/api/weights', {});
  });
  test('too big gets an answer, not a dropped connection', async () => {
    assert.match(await refused('POST', '/api/meals', JSON.stringify({ name: 'x'.repeat(3e6) }), 413), /too big/);
    assert.match(await refused('POST', '/api/photos?full=5', Buffer.alloc(31e6), 413), /too big/);
    assert.equal((await raw('GET', '/api/state')).status, 200);
  });
  test('and it reads all of it, because browsers send everything before they listen', { timeout: 8000 }, async () => {
    const big = Buffer.alloc(31e6);
    const socket = connect(PORT, '127.0.0.1');
    let trouble = null;
    socket.pause().setEncoding('utf8').on('error', (e) => { trouble = e; });
    socket.write(`POST /api/photos?full=5 HTTP/1.1\r\nHost: ${HOST}\r\nCookie: ${jar}\r\nx-repbook: 1\r\nContent-Length: ${big.length}\r\nConnection: close\r\n\r\n`);
    const sent = await Promise.race([new Promise((r) => { socket.write(big, () => r(true)); }), new Promise((r) => { setTimeout(r, 4000, false).unref(); })]);
    assert.equal(sent, true, `the upload got stuck, ${trouble}`);
    let answer = '';
    for await (const t of socket) answer += t;
    assert.match(answer, /^HTTP\/1\.1 413 [\s\S]*too big/);
  });
  test('wrong values come back as a sentence, on every route', async () => {
    const wrong = [
      ['POST', '/api/weights', { kg: 'heavy' }], ['POST', '/api/weights', { kg: 80, date: '2026-02-30' }], ['POST', '/api/weights', { kg: [80] }], ['POST', '/api/measurements', {}],
      ['POST', '/api/meals', { slot: 'lunch', name: {}, kcal: 1 }], ['PATCH', '/api/meals/99999', { kcal: 1 }], ['DELETE', '/api/meals/99999999999999999999999'], ['POST', '/api/water', { ml: 'much' }],
      ['POST', '/api/workouts', { name: 'x', exercises: [null] }], ['POST', '/api/workouts', { name: 'x', exercises: 'squats' }], ['PATCH', '/api/workouts/5', {}],
      ['PUT', '/api/profile', { height_cm: 5 }], ['PUT', '/api/profile', { units: ['metric'] }], ['PUT', '/api/model', { model: 'gpt' }], ['POST', '/api/mode', { mode: '../x' }], ['POST', '/api/mode', {}],
      ['POST', '/api/goal', {}], ['PATCH', '/api/goal', { target_kg: 5 }], ['POST', '/api/goal/preview', { goal: 'thin' }], ['POST', '/api/facts', { text: ' ' }], ['PATCH', '/api/facts/9', { text: 'x' }],
      ['PATCH', '/api/photos/00000000-0000-0000-0000-000000000000', {}], ['DELETE', '/api/photos/00000000-0000-0000-0000-000000000000'], ['POST', '/api/undo/99999'],
      ['POST', '/api/chat', {}], ['POST', '/api/chat', { text: '  ' }], ['POST', '/api/chat', { text: {} }], ['POST', '/api/chat', { text: 'x'.repeat(4001) }], ['POST', '/api/chat', { text: 'hi', photo: 'gone' }], ['POST', '/api/chat', { text: 'hi', photo: { a: 1 } }],
    ];
    for (const [method, path, body] of wrong) await refused(method, path, body);
    const r = await raw('GET', '/api/day?date=2026-02-30');
    assert.equal(r.status, 400);
    assert.deepEqual(await api('GET', '/api/messages'), []);
  });
});

describe('the log', () => {
  test('add, change, delete, undo', async () => {
    const { today } = await api('GET', '/api/state');
    const meal = await api('POST', '/api/meals', { slot: 'lunch', name: "Robert'); DROP TABLE meals;-- <script>", kcal: 500 });
    await api('PATCH', `/api/meals/${meal.id}`, { protein: 30 });
    const gone = await api('DELETE', `/api/meals/${meal.id}`);
    assert.equal((await api('GET', `/api/day?date=${today}`)).meals.length, 0);
    await api('POST', `/api/undo/${gone.change}`);
    assert.equal((await api('POST', `/api/undo/${gone.change}`)).already, true);
    const [m] = (await api('GET', `/api/day?date=${today}`)).meals;
    assert.deepEqual([m.name, m.kcal, m.protein], ["Robert'); DROP TABLE meals;-- <script>", 500, 30]);
    await refused('POST', `/api/undo/${meal.change}`);
    await api('DELETE', `/api/meals/${m.id}`);
  });
  test('the weight history has what the screen needs to delete and explain an entry', async () => {
    const w = await api('POST', '/api/weights', { kg: 80, note: 'after a run' });
    const [row] = (await api('GET', '/api/progress')).weights;
    assert.deepEqual([row.id, row.note, row.kg, row.trend], [w.id, 'after a run', 80, 80]);
    await api('DELETE', `/api/weights/${row.id}`);
  });
  test('a goal can be tried out with details that aren’t saved yet', async () => {
    const goal = { kind: 'lose', current_kg: 82, target_kg: 76 };
    const without = await api('POST', '/api/goal/preview', { goal });
    assert.deepEqual([without.suggested.ok, without.suggested.missing], [false, ['height', 'birth year']]);
    const profile = { sex: 'male', birth_year: 1997, height_cm: 178, activity: 'moderate' };
    const { suggested } = await api('POST', '/api/goal/preview', { goal, profile });
    assert.ok(suggested.ok && suggested.kcal > 1500);
    for (const bad of [{ birth_year: 3000 }, { height_cm: 'tall' }, { height_cm: 2 }, { sex: 'x' }]) await refused('POST', '/api/goal/preview', { goal, profile: { ...profile, ...bad } });
    const s = await api('GET', '/api/state');
    assert.deepEqual([s.goal, s.ready, s.profile.height_cm], [null, false, null]);
  });
  test('the export is a file with everything in it', async () => {
    await api('POST', '/api/facts', { topic: 'food', text: 'Vegetarian' });
    const r = await raw('GET', '/api/export');
    assert.match(r.headers['content-disposition'], /attachment; filename="fytmi-\d{4}-\d{2}-\d{2}\.json"/);
    assert.equal(r.json.facts[0].text, 'Vegetarian');
    await api('DELETE', `/api/facts/${r.json.facts[0].id}`);
  });
  test('making the example new removes only its own files', async () => {
    await api('POST', '/api/mode', { mode: 'example' });
    const folder = join(data, 'example');
    const pictures = readdirSync(join(folder, 'photos')).length;
    assert.ok(pictures > 0);
    writeFileSync(join(folder, 'my-notes.txt'), 'mine');
    writeFileSync(join(folder, 'photos', 'holiday.jpg'), 'mine');
    const x = new Store(folder);
    x.setSetting('made', '2020-01-01');
    x.close();
    await fresh();
    await api('POST', '/api/mode', { mode: 'example' });
    assert.ok(existsSync(join(folder, 'my-notes.txt')) && existsSync(join(folder, 'photos', 'holiday.jpg')));
    assert.equal(readdirSync(join(folder, 'photos')).length, pictures + 1, 'the old example photos are gone');
    assert.ok((await api('GET', '/api/state')).goal, 'and the example is filled again');
    await fresh();
  });
  test('example data stays away from yours', async () => {
    await api('POST', '/api/water', { ml: 300 });
    const mine = (await raw('GET', '/api/export')).json;
    assert.equal((await api('POST', '/api/mode', { mode: 'example' })).mode, 'example');
    const s = await api('GET', '/api/state');
    assert.deepEqual([s.mode, s.ready, s.profile.name], ['example', true, 'Sam']);
    await api('POST', '/api/weights', { kg: 70 });
    await fresh();
    const { exported, ...now } = (await raw('GET', '/api/export')).json;
    delete mine.exported;
    assert.deepEqual(now, mine);
    await api('POST', '/api/water', { ml: -300 });
  });
});

describe('photos', () => {
  const files = () => readdirSync(join(data, 'mine', 'photos'));
  test('upload, look, change, delete for good', async () => {
    const [full, small] = [jpeg(5000, 1), jpeg(900, 2)];
    const r = await upload(full, small, { date: '2026-12-01', pose: 'side' });
    assert.equal(r.status, 200, r.text);
    const { id } = r.json;
    assert.deepEqual([r.json.pose, r.json.date, r.json.w], ['side', '2026-12-01', 300]);
    const got = await raw('GET', `/photos/${id}.jpg`);
    assert.equal(got.headers['content-type'], 'image/jpeg');
    assert.ok(got.buffer.equals(full));
    assert.ok((await raw('GET', `/photos/${id}-small.jpg`)).buffer.equals(small));
    assert.equal((await raw('GET', `/photos/${id}.jpg`, { headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors' } })).status, 403, 'other sites can’t show it');
    await api('PATCH', `/api/photos/${id}`, { pose: 'back', note: 'x' });
    assert.equal((await api('GET', '/api/photos'))[0].pose, 'back');
    await api('DELETE', `/api/photos/${id}`);
    assert.equal((await raw('GET', `/photos/${id}.jpg`)).status, 404);
    assert.deepEqual([files(), await api('GET', '/api/photos')], [[], []]);
  });
  test('what isn’t two JPEGs is refused and leaves nothing behind', async () => {
    const ok = jpeg(500, 1);
    const png = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(500)]);
    const html = Buffer.from(`<script>alert(1)</script>${'x'.repeat(500)}`);
    for (const [a, b, q] of [[png, ok], [ok, png], [html, html], [ok, Buffer.alloc(0)], [ok, ok, { full: '' }], [ok, ok, { full: 'x' }], [ok, ok, { full: 99999 }], [ok, ok, { full: -5 }], [ok, ok, { date: '2026-02-30' }], [ok, ok, { date: '2999-01-01' }], [ok, ok, { pose: 'top' }], [ok, ok, { kind: '../..' }]]) {
      const r = await upload(a, b, q);
      assert.equal(r.status, 400, `${JSON.stringify(q)} ${r.text}`);
    }
    assert.deepEqual(files(), []);
  });
  test('other picture formats are turned into a JPEG, everything else is refused', { skip: !existsSync('/usr/bin/sips') }, async () => {
    const chunk = (type, body) => { const b = Buffer.concat([Buffer.from(type), body]); const out = Buffer.alloc(b.length + 8); out.writeUInt32BE(body.length); b.copy(out, 4); out.writeUInt32BE(crc32(b), b.length + 4); return out; };
    const head = Buffer.from([0, 0, 0, 40, 0, 0, 0, 30, 8, 2, 0, 0, 0]);
    const png = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.alloc(30 * (1 + 40 * 3), 120).map((v, i) => (i % 121 ? v : 0)))), chunk('IEND', Buffer.alloc(0))]);
    const r = await send('POST', '/api/convert', png);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([...r.buffer.subarray(0, 3)], [0xff, 0xd8, 0xff]);
    const at = r.buffer.findIndex((b, i) => b === 0xff && [0xc0, 0xc2].includes(r.buffer[i + 1]));
    assert.deepEqual([r.buffer.readUInt16BE(at + 5), r.buffer.readUInt16BE(at + 7)], [30, 40], 'small pictures keep their size');
    for (const body of ['hello', Buffer.alloc(0), '<svg xmlns="http://www.w3.org/2000/svg"/>']) assert.match(await refused('POST', '/api/convert', body), /isn’t a photo/);
  });
});

describe('live updates', () => {
  /** Opens the stream and counts what arrives. */
  function listen() {
    return new Promise((ok) => {
      const s = { count: 0, async next(ms) { const n = s.count; const t = Date.now(); while (s.count === n) { if (Date.now() - t > ms) throw new Error('no update'); await new Promise((r) => setTimeout(r, 10)); } }, close: () => req.destroy() };
      const req = request({ host: '127.0.0.1', port: PORT, path: '/api/events', headers: { host: HOST, cookie: jar }, agent: false }, (res) => {
        assert.match(res.headers['content-type'], /text\/event-stream/);
        res.setEncoding('utf8').on('data', (t) => { s.count += t.split('data: changed\n\n').length - 1; }).on('error', () => {});
        ok(s);
      });
      req.on('error', () => {});
      req.end();
    });
  }
  test('every open page hears about a change, from here or from the terminal', async () => {
    const [a, b] = await Promise.all([listen(), listen()]);
    await Promise.all([a.next(1000), b.next(1000), api('POST', '/api/water', { ml: 100 })]);
    b.close();
    await new Promise((r) => setTimeout(r, 1200));
    const quiet = a.count;
    await api('GET', '/api/state');
    await new Promise((r) => setTimeout(r, 1200));
    assert.equal(a.count, quiet, 'reading is not a change');
    const terminal = new Store(join(data, 'mine'));
    terminal.addWater({ ml: -100 });
    terminal.close();
    await a.next(2500);
    a.close();
    await api('POST', '/api/water', { ml: 0 });
  });
  test('a refused change and a preview are not changes', async () => {
    const a = await listen();
    await new Promise((r) => setTimeout(r, 50));
    const n = a.count;
    await refused('POST', '/api/weights', { kg: 'x' });
    await api('POST', '/api/goal/preview', { goal: { kind: 'maintain' } });
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(a.count, n);
    a.close();
  });
});

describe('the agent, over the web', () => {
  const lines = (r) => r.text.trim().split('\n').map((l) => JSON.parse(l));
  test('streams its words, says what it saved, and the conversation is kept', async () => {
    const r = await send('POST', '/api/chat', { text: `tools ${JSON.stringify([['log_weight', { kg: 80.5 }], ['remember', { text: 'Vegetarian', topic: 'food' }]])}` });
    assert.match(r.headers['content-type'], /x-ndjson/);
    const events = lines(r);
    assert.deepEqual(events.filter((e) => e.type === 'saved').map((e) => e.change.label), ['Weight, 80.5 kg', 'About you: Vegetarian']);
    assert.equal(events.filter((e) => e.type === 'text').map((e) => e.text).join(''), 'Done.');
    const { message } = events.at(-1);
    assert.deepEqual([events.at(-1).type, message.text, message.failed, message.changes.length], ['done', 'Done.', 0, 2]);
    const kept = await api('GET', '/api/messages');
    assert.deepEqual(kept.map((m) => m.role), ['user', 'agent']);
    assert.equal(kept[1].changes.length, 2);
    for (const c of [...message.changes].reverse()) await api('POST', `/api/undo/${c.change}`);
    assert.deepEqual((await api('GET', '/api/messages'))[1].changes.map((c) => c.undone), [1, 1]);
    assert.deepEqual([(await api('GET', '/api/facts')).length, (await api('GET', '/api/progress')).weights.length], [0, 0]);
  });
  test('one message at a time, and Stop stops it', async () => {
    const first = send('POST', '/api/chat', { text: 'hang' });
    while (!(await api('GET', '/api/state')).agent.busy) await new Promise((r) => setTimeout(r, 10));
    assert.match(await refused('POST', '/api/chat', { text: 'say hi' }, 409), /still answering/);
    await refused('POST', '/api/mode', { mode: 'example' });
    await new Promise((r) => setTimeout(r, 400));
    await api('POST', '/api/chat/stop');
    const end = lines(await first).at(-1);
    assert.equal(end.message.text, 'Let me think');
    assert.equal((await api('GET', '/api/state')).agent.busy, false);
    assert.equal(lines(await send('POST', '/api/chat', { text: 'say hello again' })).at(-1).message.text, 'hello again');
    assert.equal((await send('POST', '/api/chat/stop')).status, 200, 'stopping nothing is fine');
  });
  test('clearing the conversation takes its photos with it', async () => {
    const { id } = (await upload(jpeg(500, 1), jpeg(300, 2), { kind: 'chat' })).json;
    assert.equal((await api('GET', '/api/photos')).length, 0, 'a chat photo is not a progress photo');
    assert.equal(lines(await send('POST', '/api/chat', { text: 'say ok', photo: id })).at(-1).message.text, 'ok');
    await api('DELETE', '/api/messages');
    assert.deepEqual(await api('GET', '/api/messages'), []);
    assert.equal((await raw('GET', `/photos/${id}.jpg`)).status, 404);
  });
});

test('none of this upset the server, and it closes when asked', async () => {
  assert.equal(errors, '');
  server.kill('SIGTERM');
  const code = await new Promise((r) => { server.once('exit', r); });
  assert.equal(code, 0);
});
