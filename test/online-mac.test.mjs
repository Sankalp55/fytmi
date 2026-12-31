// The online agent without a Claude API key: somebody's own Mac answers. The site runs twice, as on Vercel, the Mac's program is the real one
// (./fit --online --agent) and the Claude CLI is test/fake-claude, so no real account is used. Skipped where the online version can't run.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findPostgres } from '../stand-ins/postgres.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORTS = [4775, 4776];
const GOOD = 'marble kettle orbit';
const why = !findPostgres() ? 'Postgres isn’t installed' : !existsSync(join(ROOT, 'node_modules', 'pg')) ? 'run npm install first' : false;
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const until = async (what, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) { const v = await what(); if (v) return v; } throw new Error('It never happened.'); };

let site;
let errors = '';
const folders = [];
const macs = [];
let people = 0;

class Visitor {
  constructor(email, app = 0) { Object.assign(this, { email, app, jar: '' }); }
  async send(method, path, body, { app = this.app, signal } = {}) {
    const bytes = Buffer.isBuffer(body);
    const res = await fetch(`http://localhost:${PORTS[app]}${path}`, { method, signal, headers: { 'x-repbook': '1', 'x-real-ip': `10.1.0.${this.ip ??= ++people}`, cookie: `${this.jar}; fytmi_zone=Asia%2FKolkata`, ...(body && !bytes && { 'content-type': 'application/json' }) }, body: bytes ? body : body && JSON.stringify(body) });
    const set = res.headers.getSetCookie()[0];
    if (set) this.jar = set.split(';')[0];
    return res;
  }
  async api(method, path, body, more) { const res = await this.send(method, path, body, more); const text = await res.text(); assert.equal(res.status, 200, `${method} ${path}: ${text}`); return JSON.parse(text); }
  async refused(status, method, path, body) { const res = await this.send(method, path, body); const text = await res.text(); assert.equal(res.status, status, `${method} ${path}: ${text}`); return JSON.parse(text).error; }
  async say(text, { photo, onEvent } = {}) {
    const res = await this.send('POST', '/api/chat', { text, photo });
    assert.equal(res.status, 200);
    const events = [];
    let rest = '';
    for await (const c of res.body.pipeThrough(new TextDecoderStream())) { rest += c; const lines = rest.split('\n'); rest = lines.pop(); for (const l of lines) { events.push(JSON.parse(l)); onEvent?.(events.at(-1)); } }
    return { events, message: events.at(-1).message, streamed: events.filter((e) => e.type === 'text').map((e) => e.text).join('') };
  }
  state() { return this.api('GET', '/api/state'); }
  messages() { return this.api('GET', '/api/messages'); }
}
async function joined(name) {
  const v = new Visitor(`${name.toLowerCase()}${++people}@example.test`);
  await v.api('POST', '/api/signup', { name, email: v.email, password: GOOD, invite: 'try-it-out' });
  return v;
}
function run(command, { typed, env = {}, data } = {}) {
  data ??= mkdtempSync(join(tmpdir(), 'fytmi-mac-'));
  folders.push(data);
  const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', ...command], { env: { PATH: process.env.PATH, HOME: data, TMPDIR: tmpdir(), REPBOOK_DATA: data, REPBOOK_CLAUDE: join(ROOT, 'test', 'fake-claude'), ...env } });
  const mac = { p, data, said: '', gone: null };
  for (const s of [p.stdout, p.stderr]) s.setEncoding('utf8').on('data', (t) => { mac.said += t; });
  mac.end = new Promise((r) => { p.on('close', (code) => { mac.gone = code; r(code); }); });
  mac.stop = () => { p.kill('SIGINT'); return mac.end; };
  p.stdin.on('error', () => {});
  if (typed !== undefined) p.stdin.end(typed);
  macs.push(mac);
  return mac;
}
/** ./fit --online --agent, answered the way a person would. It asks the other copy of the app than the browser does. */
const connect = (v, { password = GOOD, ...more } = {}) => run([join(ROOT, 'fit'), '--online', '--agent', `http://localhost:${PORTS[1]}`], { typed: `${v.email}\n${password}\nn\n`, ...more });
const connected = async (v, more) => { const mac = connect(v, more); await until(() => /Answering as long as/.test(mac.said) || mac.gone !== null); assert.equal(mac.gone, null, mac.said); return mac; };
const weigh = (kg) => ['log_weight', { kg }];

describe('the agent on your own Mac', { skip: why, concurrency: true }, () => {
  before(async () => {
    const { open } = await import('../stand-ins/site.mjs');
    site = await open({ ports: PORTS, mac: true, onError: (t) => { errors += t; } });
  });
  after(async () => {
    for (const m of macs) if (m.gone === null) { m.p.kill('SIGKILL'); await m.end; }
    await site?.close();
    for (const f of folders) rmSync(f, { recursive: true, force: true });
    assert.equal(errors, '', 'the site had nothing to complain about');
  });

  test('only the one who connects a Mac has an agent, and it answers nobody else', async () => {
    const [asha, ben] = await Promise.all([joined('Asha'), joined('Ben')]);
    assert.equal((await asha.state()).agent.available, false);
    assert.match(await asha.refused(409, 'POST', '/api/chat', { text: 'hi' }), /isn’t connected to your Mac/);
    assert.equal((await asha.messages()).length ?? 0, 0, 'what couldn’t be answered isn’t kept');
    const before = (await asha.api('GET', '/api/version')).version;
    const mac = await connected(asha);
    assert.doesNotMatch(mac.said, new RegExp(GOOD));
    assert.notEqual((await asha.api('GET', '/api/version')).version, before, 'so an open page shows the agent by itself');
    const link = join(mac.data, 'online', 'link.json');
    assert.equal(statSync(link).mode & 0o777, 0o600);
    assert.doesNotMatch(readFileSync(link, 'utf8'), new RegExp(GOOD));
    assert.deepEqual([(await asha.state()).agent.available, (await ben.state()).agent.available], [true, false]);
    await ben.refused(409, 'POST', '/api/chat', { text: 'say hi' });

    const { events, message, streamed } = await asha.say(`tools ${JSON.stringify([weigh(70.5), ['get_day', {}]])}`);
    assert.deepEqual([message.text, message.failed, message.changes.map((c) => c.label)], ['Done.', 0, ['Weight, 70.5 kg']]);
    assert.equal(events.filter((e) => e.type === 'saved').length, 1);
    assert.ok(['', 'Done.'].includes(streamed));
    const long = 'It goes on for a while. '.repeat(30).trim();
    const said = await asha.say(`say ${long}`);
    assert.equal(said.message.text, long);
    assert.ok(long.startsWith(said.streamed));
    assert.equal((await ben.api('GET', '/api/progress')).weights.length, 0);

    // Ben is logged in, but nothing of Asha's can be reached with that.
    const id = randomUUID();
    for (const what of ['say', 'tool', 'done']) await ben.refused(403, 'POST', `/api/helper/${what}`, { id, said: '', steps: [] });
    const stranger = new Visitor('nobody');
    for (const what of ['link', 'say', 'tool', 'done']) await stranger.refused(401, 'POST', `/api/helper/${what}`, { id });
    await mac.stop();
    assert.equal(mac.gone, 0);
  });

  test('what Claude gets: the rules, the log and Fytmi’s own tools, and nothing of this Mac', async () => {
    const cara = await joined('Cara');
    await cara.api('PUT', '/api/model', { model: 'haiku' });
    assert.equal((await cara.state()).agent.model, 'haiku');
    await cara.refused(400, 'PUT', '/api/model', { model: 'gpt' });
    await connected(cara);
    const { message } = await cara.say('report');
    const { args, prompt, cwd, env } = JSON.parse(message.text);
    assert.ok(env.includes('CLAUDE_CODE_DISABLE_ATTACHMENTS'));
    const files = JSON.parse((await cara.say('report @/etc/hosts and (@"/etc/my hosts") for me@example.test, https://example.test/@me, रवि@example.test, 5x5 @ 80 kg @70')).message.text).prompt;
    assert.match(files, /report @ \/etc\/hosts and \(@ "\/etc\/my hosts"\) for me@example.test, https:\/\/example.test\/@me, रवि@example.test, 5x5 @ 80 kg @ 70\n/, 'no file of this Mac is read by naming it');
    assert.doesNotMatch(files, /(^|[\s。、？！])@\S/m);
    const after = (name) => args[args.indexOf(name) + 1];
    assert.equal(after('--model'), 'haiku');
    assert.equal(after('--tools'), '');
    assert.equal(after('--allowedTools'), 'mcp__repbook');
    assert.match(cwd, /fytmi-agent-/);
    assert.ok(!existsSync(cwd), 'cleared away afterwards');
    assert.match(prompt, /<message>\nreport\n<\/message>$/);
    const token = cara.jar.split('=')[1];
    assert.ok(!args.join(' ').includes(token) && !/__Host-fytmi/.test(args.join(' ')), 'others on this Mac can see these');
  });

  test('a photo, the example log, and an answer that goes on when the page has gone', async () => {
    const dev = await joined('Dev');
    await connected(dev);
    const jpeg = (size) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(size - 4, 7)]);
    const photo = await dev.api('POST', '/api/photos?full=3000&w=300&h=400', Buffer.concat([jpeg(3000), jpeg(900)]));
    const seen = await dev.say(`tools ${JSON.stringify([['look_at_photo', { id: photo.id }]])}`, { photo: photo.id });
    assert.equal(seen.message.failed, 0);

    const leave = new AbortController();
    const res = await dev.send('POST', '/api/chat', { text: `tools ${JSON.stringify([weigh(66)])}` }, { signal: leave.signal });
    await res.body.getReader().read();
    leave.abort();
    await until(async () => (await dev.api('GET', '/api/progress')).weights[0]?.kg === 66);
    await until(async () => JSON.stringify(await dev.messages()).split('"Done."').length === 3);

    await dev.api('POST', '/api/mode', { mode: 'example' });
    await until(async () => !(await dev.state()).agent.busy);
    const inExample = await dev.say(`tools ${JSON.stringify([weigh(99)])}`);
    assert.equal(inExample.message.changes.length, 1);
    await dev.api('POST', '/api/mode', { mode: 'mine' });
    assert.deepEqual((await dev.api('GET', '/api/progress')).weights.map((w) => w.kg), [66]);
  });

  test('Stop reaches the Mac, and what goes wrong there is said in words', async () => {
    const eve = await joined('Eve');
    await connected(eve);
    const at = Date.now();
    const { message } = await eve.say('hang', { onEvent: (e) => { if (e.type === 'text') eve.api('POST', '/api/chat/stop').catch(() => {}); } });
    assert.ok(Date.now() - at < 9000, `it took ${Date.now() - at} ms`);
    assert.equal(message.text, 'Let me think');
    for (const [text, says] of [['signin', /signed in on your Mac/], ['limit', /usage limit/], ['crash', /Nothing was saved/], ['empty', /Try again/]]) {
      const r = await eve.say(text);
      assert.match(r.message.text, says);
      assert.equal(r.message.failed, 1);
    }
    const half = await eve.say(`toolsfail ${JSON.stringify([weigh(61)])}`);
    assert.match(half.message.text, /What’s listed here was saved/);
    assert.equal(half.message.changes.length, 1);
  });

  test('a new password disconnects the Mac, and a second Mac takes over from the first', async () => {
    const fay = await joined('Fay');
    const wrong = connect(fay, { password: 'not this one at all' });
    assert.equal(await wrong.end, 1);
    assert.match(wrong.said, /don’t match/);
    assert.ok(!existsSync(join(wrong.data, 'online')));
    const first = await connected(fay);
    const second = await connected(fay);
    assert.equal((await fay.say('say Here.')).message.text, 'Here.');
    assert.equal(await until(() => first.gone !== null && first.gone + 1, 20000), 2);
    assert.match(first.said, /logged out/, 'its login is over too, so nobody can use what is left on that Mac');
    const old = JSON.parse(readFileSync(join(first.data, 'online', 'link.json'), 'utf8')).cookie;
    for (const [method, path] of [['GET', '/api/export'], ['POST', '/api/helper/link']]) assert.equal((await fetch(`http://localhost:${PORTS[0]}${path}`, { method, headers: { 'x-repbook': '1', cookie: old } })).status, 401);
    // The copy it made works on its own, with as little around it as macOS gives a program it starts itself.
    await second.stop();
    const online = join(second.data, 'online');
    const own = run([join(online, 'helper.mjs'), join(online, 'link.json')], { data: second.data, env: { PATH: '/usr/bin:/bin' } });
    assert.equal((await fay.say(`tools ${JSON.stringify([weigh(58)])}`)).message.changes.length, 1);
    // Started again, it doesn't ask for the password again.
    const again = run([join(ROOT, 'fit'), '--online', '--agent'], { data: second.data, typed: 'n\n' });
    await until(() => /Answering as long as/.test(again.said));
    assert.doesNotMatch(again.said, /Password/);
    await fay.api('POST', '/api/password', { current: GOOD, password: 'copper lantern field' });
    assert.equal((await fay.state()).agent.available, false);
    await Promise.all([own.end, again.end]);
    assert.equal(own.gone, 0, 'on purpose, so macOS leaves it stopped');
    assert.match(own.said, /logged out/);
    fay.email = fay.email.toUpperCase();
    const back = await connected(fay, { password: 'copper lantern field', data: second.data });
    await back.stop();
    const stop = run([join(ROOT, 'fit'), '--online', '--agent', 'stop'], { data: second.data });
    assert.equal(await stop.end, 0, stop.said);
    assert.ok(!existsSync(online));
    assert.equal((await fay.state()).agent.available, false);
    const none = run([join(ROOT, 'fit'), '--online', '--agent', 'stop'], { data: second.data });
    assert.equal(await none.end, 1);
    for (const address of ['http://fytmi.example', 'ftp://x', '::']) { const no = run([join(ROOT, 'fit'), '--online', '--agent', address], { typed: '' }); assert.equal(await no.end, 1); assert.match(no.said, /isn’t the address/); }
  });

  test('the password goes to a Fytmi only', async () => {
    const { createServer } = await import('node:http');
    const asked = [];
    const server = createServer((req, res) => {
      asked.push(`${req.method} ${req.headers.host.startsWith('localhost') ? 'moved' : ''}${req.url}`);
      req.resume();
      if (req.headers.host.startsWith('localhost')) return res.writeHead(308, { location: `http://localhost:${PORTS[0]}${req.url}` }).end();
      return res.writeHead(404, { 'content-type': 'text/html' }).end('<html>');
    });
    await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
    server.unref(); // a test that fails doesn't keep everything waiting
    const { port } = server.address();
    const fit = (address, typed) => run([join(ROOT, 'fit'), '--online', '--agent', address], { typed });
    const gus = await joined('Gus');
    const [stranger, nobody, moved] = [fit(`http://127.0.0.1:${port}`, `${gus.email}\n${GOOD}\nn\n`), fit('http://127.0.0.1:1', `${gus.email}\n${GOOD}\nn\n`), fit(`http://localhost:${port}`, `${gus.email}\n${GOOD}\nn\n`)];
    assert.deepEqual([await stranger.end, await nobody.end], [1, 1]);
    assert.match(stranger.said, /no Fytmi at that address/);
    assert.match(nobody.said, /Can’t reach the site/);
    assert.doesNotMatch(stranger.said + nobody.said, /Email/);
    await until(() => /Answering as long as/.test(moved.said) || moved.gone !== null);
    assert.match(moved.said, new RegExp(`Log in to http://localhost:${PORTS[0]}`));
    assert.deepEqual([...new Set(asked)].sort(), ['GET /api/welcome', 'GET moved/api/welcome']);
  });

  test('a login that can’t be read ends it, instead of starting it again every 30 seconds', async () => {
    const { help } = await import('../lib/helper.mjs');
    assert.match(await help('/nowhere/link.json'), /can’t be read/);
  });

  test('the program goes on after the site couldn’t be reached for a while', async () => {
    const { help } = await import('../lib/helper.mjs');
    const { createServer } = await import('node:http');
    const { writeFileSync } = await import('node:fs');
    // Not Fytmi's own words: Vercel holding everybody up, and an answer that isn't one. Then something this Mac mustn't do, and then the site again, saying that it was logged out.
    const answers = [[403, 'text/html', '<html>Checking your browser'], [200, 'application/json', '{"job":{"id":"${HOME}","prompt":"x","rules":"x","tools":[]}}'], [401, 'application/json', '{"error":"This Mac was logged out."}']];
    const asked = [];
    const server = createServer((req, res) => { asked.push(req.url); req.resume(); const [status, type, body] = answers[Math.min(asked.length, 3) - 1]; res.writeHead(status, { 'content-type': type }).end(body); });
    await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
    server.unref(); // a test that fails doesn't keep everything waiting
    const dir = mkdtempSync(join(tmpdir(), 'fytmi-mac-'));
    folders.push(dir);
    writeFileSync(join(dir, 'link.json'), JSON.stringify({ site: `http://127.0.0.1:${server.address().port}`, cookie: 'a=b' }));
    const said = [];
    assert.equal(await help(join(dir, 'link.json'), { say: (t) => said.push(t) }), 'This Mac was logged out.');
    assert.equal(asked.length, 3);
    assert.deepEqual(said, ['The site answered with error 403.', 'Connected again.', 'Answering a message.', 'The site sent something this Mac doesn’t understand.']);
  });

  describe('when answers get lost, or the Mac goes away', { concurrency: true }, () => {
    /** The site's half by itself, with a clock that runs 20 times as fast. */
    async function half() {
      const [{ openDatabase }, { OnlineAccounts }, { Logs }, { Macs }, { OnlinePerson }] = await Promise.all(['db', 'accounts', 'logs', 'macs', 'person'].map((f) => import(`../lib/online/${f}.mjs`)));
      const db = openDatabase(site.pg.url);
      let asked = 0;
      let fault = () => false; // for a database that breaks down at one statement
      const counted = { ...db, q: async (sql, args) => { asked += 1; if (fault(sql)) throw Object.assign(new Error('The database isn’t answering.'), { status: 503 }); return db.q(sql, args); } };
      const from = Date.now();
      const now = () => Math.round(from + (Date.now() - from) * 20);
      const accounts = new OnlineAccounts(counted, { invite: 'try-it-out', now });
      const logs = new Logs(counted);
      const parts = { accounts, logs, claude: null, daily: 0 };
      const person = (who, { log, zone }) => new OnlinePerson(parts, { ...who, mode: log }, zone);
      const make = () => new Macs(counted, { accounts, person, now });
      parts.macs = make();
      const { id } = await accounts.signUp({ email: `half${++people}@example.test`, password: GOOD, invite: 'try-it-out' }, `there ${people}`);
      const [browser, mac] = [await accounts.open(id), await accounts.open(id)];
      await parts.macs.answer('link', mac, {});
      const me = async () => new OnlinePerson(parts, await accounts.who(browser), 'UTC');
      return {
        accounts, me, make, macs: parts.macs, asked: () => asked, browser, fault: (f) => { fault = f; },
        mac: (what, b = {}) => parts.macs.answer(what, mac, b),
        async say(text) { const t = await (await me()).begin(); const events = []; return { events, answer: t.run({ text, onEvent: (e) => events.push(e) }).finally(t.end) }; },
        job: (take = randomUUID()) => until(async () => (await parts.macs.answer('next', mac, { take })).job, 3000),
        close: async () => { logs.close(); await db.close(); },
      };
    }

    test('a Mac that is off: a word after a while, and nothing hangs', async () => {
      const h = await half();
      try {
        const { answer } = await h.say('hi');
        const m = await answer;
        assert.match(m.text, /Your Mac isn’t answering/);
        assert.equal(m.failed, 1);
        assert.equal((await h.mac('next', { take: randomUUID() })).job, undefined, 'and it isn’t answered later, out of the blue');
        const { answer: second } = await h.say('again');
        const job = await h.job();
        await h.mac('done', { id: job.id, end: 'done', text: 'There.' });
        assert.equal((await second).text, 'There.');
      } finally { await h.close(); }
    });
    test('a Mac that goes away halfway: what it saved counts, and the rest is over', async () => {
      const h = await half();
      try {
        const { answer, events } = await h.say('hi');
        const job = await h.job();
        await h.mac('tool', { id: job.id, once: randomUUID(), name: 'log_weight', input: { kg: 80 } });
        const m = await answer;
        assert.match(m.text, /stopped answering halfway. What’s listed here was saved/);
        assert.deepEqual(m.changes.map((c) => c.label), ['Weight, 80 kg']);
        assert.equal(events.filter((e) => e.type === 'saved').length, 1);
        const late = await h.mac('tool', { id: job.id, once: randomUUID(), name: 'log_weight', input: { kg: 81 } });
        assert.equal(late.isError, true);
        assert.deepEqual(await h.mac('say', { id: job.id, said: 'late', steps: [] }), { stop: true });
        await h.mac('done', { id: job.id, end: 'done', text: 'late' });
        const me = await h.me();
        assert.deepEqual(await me.work((s) => [s.progress().weights.length, s.messages().length]), [1, 2]);
      } finally { await h.close(); }
    });
    test('everything can be asked twice', async () => {
      const h = await half();
      try {
        const { answer, events } = await h.say('hi');
        const take = randomUUID();
        const job = await h.job(take);
        assert.deepEqual((await h.mac('next', { take })).job, job);
        assert.equal((await h.mac('next', { take: randomUUID() })).job, undefined, 'one message, one answer');
        const save = { id: job.id, once: randomUUID(), name: 'log_weight', input: { kg: 80 } };
        assert.deepEqual(await h.mac('tool', save), await h.mac('tool', save));
        const wrong = await h.mac('tool', { ...save, once: randomUUID(), input: { kg: -5 } });
        assert.equal(wrong.isError, true);
        assert.equal((await h.mac('tool', { ...save, once: randomUUID(), name: 'rm' })).isError, true);
        for (const [said, steps] of [['Well', ['mcp__repbook__log_weight']], ['Well done', ['mcp__repbook__log_weight', 'mcp__repbook__get_day']], ['We', []]]) await h.mac('say', { id: job.id, said, steps });
        await sleep(700);
        const done = { id: job.id, end: 'done', text: 'Well done.' };
        await Promise.all([h.mac('done', done), h.mac('done', done)]);
        await h.mac('done', done);
        assert.equal((await answer).text, 'Well done.');
        assert.equal(events.filter((e) => e.type === 'text').map((e) => e.text).join(''), 'Well done');
        assert.equal(events.filter((e) => e.type === 'working').length, 2);
        const me = await h.me();
        assert.deepEqual(await me.work((s) => [s.progress().weights.length, s.messages().length]), [1, 2]);
        for (const b of [{}, { id: 'x' }, { id: job.id, said: 5 }, { id: job.id, said: 'x', steps: [5] }]) await assert.rejects(h.mac('say', b), /couldn’t be read/);
      } finally { await h.close(); }
    });
    test('a database that breaks down for a moment costs nobody an answer', async () => {
      const h = await half();
      const count = async () => (await h.me()).work((s) => [s.progress().weights.length, s.messages().length]);
      try {
        // While the page waits.
        const one = await h.say('hi');
        const job = await h.job();
        let left = 2;
        h.fault((sql) => /^SELECT started/.test(sql) && left-- > 0);
        await sleep(400);
        await h.mac('tool', { id: job.id, once: randomUUID(), name: 'log_weight', input: { kg: 80 } });
        await h.mac('done', { id: job.id, end: 'done', text: 'Saved it.' });
        assert.equal((await one.answer).text, 'Saved it.');
        assert.deepEqual(await count(), [1, 2]);
        // While the message is handed over, and while Stop is written down.
        let first = 1;
        h.fault((sql) => /SET ask/.test(sql) && first-- > 0);
        const over = await h.say('hi');
        await h.mac('done', { id: (await h.job()).id, end: 'done', text: 'There.' });
        assert.equal((await over.answer).text, 'There.');
        const faults = [/SET ending/, /^UPDATE logs/];
        const stop = await h.say('hi');
        await until(async () => (await h.me()).busy);
        h.fault((sql) => faults[0]?.test(sql) && Boolean(faults.shift()));
        await (await h.me()).stop();
        assert.equal((await stop.answer).text, 'Stopped.');
        assert.deepEqual([faults.length, await count()], [0, [1, 6]]);
        // While the answer is handed in: at the log, and at the last note about it. Also when it is an answer that failed.
        for (const [i, [at, end]] of [[/^UPDATE logs/, 'done'], [/SET result/, 'done'], [/SET result/, 'error']].entries()) {
          const two = await h.say('hi');
          const next = await h.job();
          let once = 1;
          h.fault((sql) => at.test(sql) && once-- > 0);
          const done = { id: next.id, end, text: end === 'done' ? 'There.' : '' };
          await assert.rejects(h.mac('done', done), { status: 503 });
          await h.mac('done', done);
          const m = await two.answer;
          assert.equal(m.failed, end === 'done' ? 0 : 1);
          assert.match(m.text, end === 'done' ? /^There\.$/ : /Nothing was saved/);
          assert.deepEqual(await count(), [1, 8 + 2 * i]);
        }
      } finally { await h.close(); }
    });
    test('what the end says about saving is true, whatever comes late', async () => {
      const h = await half();
      try {
        // The note about a save got lost, and then the Mac went away.
        const one = await h.say('hi');
        const job = await h.job();
        h.fault((sql) => /SET saved/.test(sql));
        await assert.rejects(h.mac('tool', { id: job.id, once: randomUUID(), name: 'log_weight', input: { kg: 80 } }), { status: 503 });
        const m = await one.answer;
        assert.match(m.text, /What’s listed here was saved/);
        assert.equal(m.changes.length, 1);
        // A save that is still on its way when the answer ends isn't done any more.
        h.fault(() => false);
        const two = await h.say('hi');
        const next = await h.job();
        let hold;
        let there;
        const reached = new Promise((r) => { there = r; });
        const { person } = h.macs;
        h.macs.person = (...a) => { const p = person(...a); const { work } = p; p.work = async (...w) => { if (w[1]?.as?.source === 'agent') { there(); await new Promise((r) => { hold = r; }); } return work.apply(p, w); }; return p; };
        const late = h.mac('tool', { id: next.id, once: randomUUID(), name: 'log_weight', input: { kg: 81 } });
        await reached;
        await h.mac('done', { id: next.id, end: 'timeout', text: '' });
        assert.match((await two.answer).text, /Nothing was saved/);
        hold();
        assert.equal((await late).isError, true);
        assert.equal(await (await h.me()).work((s) => s.progress().weights.length), 1);
      } finally { await h.close(); }
    });
    test('when the site itself can’t pass the message on, it doesn’t blame the Mac', async () => {
      const h = await half();
      try {
        h.macs.bell.shared = () => ({ get: async () => null, set: async () => {} });
        assert.match((await (await h.say('hi')).answer).text, /This site couldn’t pass your message on/);
      } finally { await h.close(); }
    });
    test('with nobody there, a Mac that asks all day leaves the database asleep', async () => {
      const h = await half();
      try {
        await sleep(100);
        const other = h.make(); // another instance of the site
        const [quiet, before] = [h.make(), h.asked()];
        for (let i = 0; i < 20; i += 1) assert.deepEqual(await quiet.answer('next', randomUUID(), { take: randomUUID() }), { wait: 10000 });
        assert.equal(h.asked(), before);
        // Somebody opens the app, on one instance. The Mac hears of it on another.
        const who = await h.accounts.who(h.browser);
        await other.noticed(who);
        const { wait } = await h.mac('next', { take: randomUUID() });
        assert.equal(wait, 1000);
        await sleep(6500); // two of its minutes
        const later = h.asked();
        assert.deepEqual(await h.mac('next', { take: randomUUID() }), { wait: 10000 });
        assert.equal(h.asked(), later);
      } finally { await h.close(); }
    });
  });
});

test('a site with a key for the Claude API has no use for a Mac', { skip: why }, async () => {
  const { openHome } = await import('../lib/online/home.mjs');
  const home = openHome({ DATABASE_URL: 'postgresql://nobody@127.0.0.1:1/none', BLOB_STORE_ID: 'store_x', FYTMI_INVITE_CODE: 'kiteriver42', ANTHROPIC_API_KEY: 'a-made-up-key' });
  assert.throws(() => home.helper('next', 'x', {}), /doesn’t need your Mac/);
  await home.close();
});
