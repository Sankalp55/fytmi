// Who may open which log. accounts.db holds emails, scrambled passwords and who is logged in, and nothing from anyone's log.
// Every person's log is a folder of its own with its own database, so one person's screens can't reach into another's.
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Store, InputError } from './store.mjs';
import { localDate } from './goal.mjs';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password TEXT NOT NULL, folder TEXT NOT NULL UNIQUE, created TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS logins (key TEXT PRIMARY KEY, account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, seen INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS logins_account ON logins(account);
`;
export const DAY = 86400000;
export const LOGIN_DAYS = 30;
/** The folder of the log this Mac had before there were accounts. Only one account can have it. */
const FIRST = '.';

/** A problem with one box of the form, or with none in particular. */
export const no = (message, field = null, status = 400) => { throw Object.assign(new InputError(message), { field, status }); };
export const hash = (token) => createHash('sha256').update(token).digest('hex');

/* ---- passwords: scrypt, slow on purpose and different for every account even when two people choose the same one ---- */
const slow = promisify(scrypt);
const COST = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
/* Each one keeps a processor core busy for a moment. Two at a time leave room for everything else the app does, and a long line is refused. */
let working = 0;
const line = [];
async function scramble(password, salt) {
  if (working < 2) working += 1;
  else {
    if (line.length >= 30) no('Too many people are logging in right now. Try again in a moment.', null, 429);
    await new Promise((go) => { line.push(go); });
  }
  try { return await slow(password.normalize('NFKC'), salt, 32, COST); } finally { const go = line.shift(); if (go) go(); else working -= 1; }
}
export async function lock(password) {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('base64')}$${(await scramble(password, salt)).toString('base64')}`;
}
export async function opens(password, stored) {
  const [, salt, want] = stored.split('$').map((s, i) => (i ? Buffer.from(s, 'base64') : s));
  return timingSafeEqual(await scramble(password, salt), want);
}
/** Checked when nobody has the email, so an unknown one takes as long as a wrong password. */
export const NOBODY = `scrypt$${randomBytes(16).toString('base64')}$${randomBytes(32).toString('base64')}`;

const EASY = new Set(['password', 'passw0rd', 'password1', 'password12', 'password123', 'qwertyui', 'qwertyuiop', 'qwerty12', 'qwerty123', '1q2w3e4r', '1q2w3e4r5t', '1qaz2wsx', 'abcd1234', 'abc12345', 'iloveyou', 'sunshine', 'princess', 'football', 'baseball', 'superman', 'trustno1', 'letmein1', 'welcome1', 'admin123', 'fitness1', 'fytmi123', 'fytmifytmi']);
const RUN = '01234567890123456789 98765432109876543210 abcdefghijklmnopqrstuvwxyz';
export function email(v) {
  const e = typeof v === 'string' ? v.trim().normalize('NFC').toLowerCase() : '';
  if (!e) no('Add your email.', 'email');
  if (e.length > 254 || !/^[^\s@<>"]+@[^\s@<>".]+(\.[^\s@<>".]+)+$/.test(e)) no('That email doesn’t look right. It should be like name@example.com.', 'email');
  return e;
}
export function newPassword(v, about = [], field = 'password') {
  if (typeof v !== 'string' || !v) no('Choose a password.', field);
  if ([...v].length < 8) no('Use at least 8 characters.', field);
  if (v.length > 200) no('That password is too long. Keep it under 200 characters.', field);
  const p = v.toLowerCase();
  if (EASY.has(p) || RUN.includes(p) || new Set(p).size < 3 || about.some((a) => a && p === a.toLowerCase())) no('That password is easy to guess. A few unrelated words work well.', field);
  return v;
}

/* ---- slowing down guesses: after 5 wrong tries for one email, each next one has to wait ---- */
class Guard {
  tries = new Map();
  constructor(now) { this.now = now; }
  /** Counts the try before the password is checked, so many at once don't slip through. */
  start(who) {
    const t = this.tries.get(who) ?? { count: 0, until: 0 };
    const left = Math.ceil((t.until - this.now()) / 1000);
    if (left > 0) no(`Too many wrong tries. Wait ${left > 90 ? `${Math.ceil(left / 60)} minutes` : `${left} second${left === 1 ? '' : 's'}`}, then try again.`, null, 429);
    // A full list forgets the one with the fewest tries, and nobody who is waiting. Or trying thousands of
    // other emails would end a wait, or start someone's count again.
    if (this.tries.size >= 5000 && !this.tries.has(who)) {
      let least = null;
      for (const [key, x] of this.tries) if (x.until <= this.now() && (!least || x.count < least.count)) least = { key, count: x.count };
      if (!least) no('Too many wrong tries. Wait a few minutes, then try again.', null, 429);
      this.tries.delete(least.key);
    }
    t.count += 1;
    if (t.count >= 5) t.until = this.now() + Math.min(300, 15 * 2 ** (t.count - 5)) * 1000;
    this.tries.delete(who);
    this.tries.set(who, t);
  }
  clear(who) { this.tries.delete(who); }
}

export class Accounts {
  constructor(root, { now = () => Date.now() } = {}) {
    this.root = root;
    this.now = now;
    this.guard = new Guard(now);
    mkdirSync(root, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(join(root, 'accounts.db'));
    this.db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA secure_delete = ON; PRAGMA foreign_keys = ON;');
    this.db.exec(SCHEMA);
  }
  close() { this.db.close(); }
  get(sql, ...a) { const r = this.db.prepare(sql).get(...a); return r ? { ...r } : null; }
  run(sql, ...a) { return this.db.prepare(sql).run(...a); }

  count() { return this.get('SELECT count(*) AS n FROM accounts').n; }
  list() { return this.db.prepare('SELECT email, folder FROM accounts ORDER BY created').all().map((r) => ({ ...r })); }
  /** The log this Mac already had, if nobody has it yet: {since}. Null when there is none or it is empty. */
  waiting() {
    if (this.get('SELECT 1 FROM accounts WHERE folder = ?', FIRST) || !existsSync(join(this.root, 'mine', 'repbook.db'))) return null;
    const s = new Store(join(this.root, 'mine'));
    try {
      const { at } = s.get('SELECT min(at) AS at FROM (SELECT at FROM changes UNION ALL SELECT at FROM messages UNION ALL SELECT added AS at FROM photos)');
      return at ? { since: localDate(new Date(at)) } : null;
    } finally { s.close(); }
  }

  /** Makes an account with an empty log, or with the one already on this Mac when `keep` is true. */
  async signUp({ email: e, password: p, keep = false }) {
    const mail = email(e);
    const locked = await lock(newPassword(p, [mail, mail.split('@')[0]]));
    const id = randomUUID();
    const taken = () => no('There’s already an account with this email. Log in instead.', 'email', 409);
    if (this.get('SELECT 1 FROM accounts WHERE email = ?', mail)) taken(); // before the log: it may be this account that has it
    const old = this.waiting();
    if (keep && !old) no('The log on this Mac belongs to another account now. Untick the box to start with an empty one.', 'keep', 409);
    // Without an old log the first account simply gets the first folder, which is also what ./fit opens.
    const free = !old && !this.get('SELECT 1 FROM accounts WHERE folder = ?', FIRST);
    try {
      this.run('INSERT INTO accounts (id, email, password, folder, created) VALUES (?,?,?,?,?)', id, mail, locked, (keep && old) || free ? FIRST : join('users', id), new Date(this.now()).toISOString());
    } catch (x) {
      if (/UNIQUE.*email/.test(x.message)) taken();
      if (/UNIQUE.*folder/.test(x.message)) no('Someone else signed up at the same moment. Try again.', null, 409);
      throw x;
    }
    return this.account(id);
  }
  async logIn({ email: e, password: p }) {
    const mail = email(e);
    if (typeof p !== 'string' || !p) no('Add your password.', 'password');
    const a = this.get('SELECT * FROM accounts WHERE email = ?', mail);
    const tries = a?.password ?? mail; // a new password starts with a clean count
    this.guard.start(tries);
    const right = await opens(p.slice(0, 1000), a?.password ?? NOBODY);
    // Looked up again: it may have been changed while this one was being checked.
    if (!a || !right || this.get('SELECT password FROM accounts WHERE id = ?', a.id)?.password !== a.password) no('That email and password don’t match. Check both and try again.', 'password', 401);
    this.guard.clear(tries);
    return this.account(a.id);
  }
  has(key) { return Boolean(this.get('SELECT 1 FROM logins WHERE key = ?', key)); }
  account(id) { return this.get('SELECT id, email, folder FROM accounts WHERE id = ?', id); }

  /* ---- staying logged in: the browser gets a long random key, and only its fingerprint is kept here ---- */
  open(id) {
    const token = randomBytes(32).toString('base64url');
    this.run('DELETE FROM logins WHERE seen < ?', this.now() - LOGIN_DAYS * DAY);
    this.run('INSERT INTO logins (key, account, seen) VALUES (?,?,?)', hash(token), id, this.now());
    return token;
  }
  /** Whose key this is: {id, email, folder, key, renew}. `renew` is true once a day, when its 30 days start again. */
  who(token) {
    if (!token || token.length > 100) return null;
    const key = hash(token);
    const r = this.get('SELECT a.id, a.email, a.folder, l.key, l.seen FROM logins l JOIN accounts a ON a.id = l.account WHERE l.key = ?', key);
    if (!r || r.seen < this.now() - LOGIN_DAYS * DAY) return null;
    const { seen, ...who } = r;
    const renew = seen < this.now() - DAY;
    if (renew) this.run('UPDATE logins SET seen = ? WHERE key = ?', this.now(), key);
    return { ...who, renew };
  }
  logOut(key) { this.run('DELETE FROM logins WHERE key = ?', key); }

  /** Everywhere else you were logged in is logged out. */
  async changePassword(who, { current, password: p }) {
    const a = this.get('SELECT * FROM accounts WHERE id = ?', who.id);
    if (typeof current !== 'string' || !current) no('Add the password you use now.', 'current');
    const tries = `change ${a.password}`; // apart from logging in, so nobody else's guesses get in your way here
    this.guard.start(tries);
    if (!(await opens(current.slice(0, 1000), a.password))) no('That isn’t the password you use now.', 'current');
    this.guard.clear(tries);
    const locked = await lock(newPassword(p, [a.email, a.email.split('@')[0]]));
    if (!this.run('UPDATE accounts SET password = ? WHERE id = ? AND password = ?', locked, a.id, a.password).changes) no('Your password was changed somewhere else just now, so this one wasn’t saved.', null, 409);
    this.run('DELETE FROM logins WHERE account = ? AND key <> ?', a.id, who.key);
  }
  /** For ./fit --password: whoever can open Terminal on this Mac can already open the files. */
  async setPassword(e, p) {
    const a = this.get('SELECT * FROM accounts WHERE email = ?', email(e)) ?? no('There’s no account with that email on this Mac.');
    const locked = await lock(newPassword(p, [a.email, a.email.split('@')[0]]));
    this.run('UPDATE accounts SET password = ? WHERE id = ?', locked, a.id);
    this.run('DELETE FROM logins WHERE account = ?', a.id);
  }
}
