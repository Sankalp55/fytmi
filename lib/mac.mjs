// Fytmi on your own Mac: the logs are files on it, and the agent is the Claude Code that is signed in there.
// lib/online/home.mjs is the same thing for the web. server.mjs only ever talks to one of the two.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { InputError, DATA_ROOT } from './store.mjs';
import { Accounts, LOGIN_DAYS } from './accounts.mjs';
import { Person } from './people.mjs';

const run = promisify(execFile);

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

export function openHome(PORT) {
  const accounts = new Accounts(DATA_ROOT);
  const people = new Map();
  /** The person an account belongs to. Everything a request reads or saves goes through theirs. */
  const person = (account) => {
    if (!people.has(account.id)) people.set(account.id, new Person(DATA_ROOT, account));
    return people.get(account.id);
  };
  // A login can also end in Terminal, with ./fit --password.
  setInterval(() => { for (const p of people.values()) { p.hangUp((key) => !accounts.has(key)); p.look(); } }, 1000).unref();

  return {
    online: false,
    accounts,
    host: '127.0.0.1',
    ready: `Fytmi is running at http://localhost:${PORT}\nThe data: ${DATA_ROOT}\nPress Ctrl-C to stop.`,
    refusal: `Open Fytmi from this Mac at http://localhost:${PORT}`,
    /** Only this app, opened on this Mac, may call the server: not other websites, and not a rebound hostname. */
    allowed(req) {
      const hosts = [`localhost:${PORT}`, `127.0.0.1:${PORT}`];
      if (!hosts.includes(req.headers.host)) return false;
      const site = req.headers['sec-fetch-site'];
      if (site && !['same-origin', 'none'].includes(site)) return req.method === 'GET' && req.headers['sec-fetch-mode'] === 'navigate';
      if (req.method === 'GET' || req.method === 'HEAD') return true;
      return req.headers['x-repbook'] === '1' && (!req.headers.origin || hosts.some((h) => req.headers.origin === `http://${h}`));
    },
    // Cookies don't tell ports apart, so the name does: two copies of the app don't log each other out.
    cookieName: `fytmi_${PORT}`,
    cookie: (token) => `fytmi_${PORT}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${token ? LOGIN_DAYS * 86400 : 0}`,
    welcome: () => ({ app: 'fytmi', accounts: accounts.count() > 0, waiting: accounts.waiting() }),
    anyone: () => accounts.count() > 0,
    signUp: (b) => accounts.signUp({ email: b.email, password: b.password, keep: b.keep === true }),
    logIn: (b) => accounts.logIn(b),
    person(who) { const p = person(who); p.email = who.email; return p; },
    convert,
    close() { for (const p of people.values()) { p.turn?.abort(); p.rest(); } accounts.close(); },
  };
}
