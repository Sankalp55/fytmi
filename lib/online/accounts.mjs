// Who may open which log, online. The same rules for emails and passwords as on a Mac (lib/accounts.mjs), kept in the database,
// because one visitor's requests can be answered by several function instances that don't know of each other.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { DAY, LOGIN_DAYS, NOBODY, email, hash, lock, newPassword, no, opens } from '../accounts.mjs';

/** An answer that is being written says so every second. One that hasn't for this long was cut off, and doesn't keep the agent busy. */
const TURN = 60000;

/** An invite code may be typed with other capitals or with spaces, as phones like to do. */
const plain = (code) => createHash('sha256').update(String(code).normalize('NFKC').toLowerCase().replace(/[\s-]+/g, '')).digest();
const wait = (left) => `Wait ${left > 90 ? `${Math.ceil(left / 60)} minutes` : `${left} second${left === 1 ? '' : 's'}`}, then try again.`;

export class OnlineAccounts {
  constructor(db, { invite, now = () => Date.now() }) {
    this.db = db;
    this.invite = plain(invite);
    this.now = now;
  }
  async one(sql, args) { return (await this.db.q(sql, args)).rows[0] ?? null; }

  /* ---- slowing down guesses: after `free` tries, each next one has to wait longer ---- */
  /** Counts the try before anything is checked, so many at once don't slip through. */
  async start(who, free = 5) {
    const now = this.now();
    const key = hash(who);
    const counted = await this.one(`INSERT INTO tries AS t (who, count, until, last) VALUES ($1, 1, 0, $2)
      ON CONFLICT (who) DO UPDATE SET last = $2, count = CASE WHEN t.last < $2 - $4::bigint THEN 1 ELSE t.count + 1 END,
        until = CASE WHEN t.last >= $2 - $4::bigint AND t.count + 1 >= $3 THEN $2 + 1000 * least(300, 15 * 2 ^ least(t.count + 1 - $3, 10))::bigint ELSE 0 END
      WHERE t.until <= $2 RETURNING count`, [key, now, free, DAY]);
    if (counted) return;
    const { until } = await this.one('SELECT until FROM tries WHERE who = $1', [key]) ?? { until: now };
    no(`Too many wrong tries. ${wait(Math.max(1, Math.ceil((until - now) / 1000)))}`, null, 429);
  }
  async right(...who) {
    await this.db.q('DELETE FROM tries WHERE who = ANY($1) OR last < $2', [who.map(hash), this.now() - 2 * DAY]);
  }

  async signUp({ email: e, password: p, invite }, place) {
    if (typeof invite !== 'string' || !invite.trim()) no('Add the invite code. You get it from whoever told you about Fytmi.', 'invite');
    // Before anything else, so nobody without one can find out who has an account.
    await this.start(`invite ${place}`, 10);
    if (!timingSafeEqual(plain(invite.slice(0, 200)), this.invite)) no('That invite code isn’t right. Check it and try again.', 'invite', 403);
    await this.right(`invite ${place}`);
    const mail = email(e);
    const locked = await lock(newPassword(p, [mail, mail.split('@')[0]]));
    // Asked again after a broken connection, it finds the account it has just made: that one has the same id.
    const made = await this.one(`INSERT INTO accounts (id, email, password) VALUES ($1, $2, $3)
      ON CONFLICT (email) DO UPDATE SET email = excluded.email WHERE accounts.id = excluded.id RETURNING id, email, mode`, [randomUUID(), mail, locked]);
    return made ?? no('There’s already an account with this email. Log in instead.', 'email', 409);
  }
  async logIn({ email: e, password: p }, place) {
    const mail = email(e);
    if (typeof p !== 'string' || !p) no('Add your password.', 'password');
    const a = await this.one('SELECT * FROM accounts WHERE email = $1', [mail]);
    const tries = `login ${a?.password ?? mail}`; // a new password starts with a clean count
    const from = `login from ${place}`;
    await this.start(from, 40); // one place trying many emails
    await this.start(`${tries} from ${place}`); // and one email from there. Others can't keep you out with their guesses
    await this.start(tries, 1000); // unless they guess from very many places
    const right = await opens(p.slice(0, 1000), a?.password ?? NOBODY);
    // Looked up again: it may have been changed while this one was being checked.
    if (!a || !right || (await this.one('SELECT password FROM accounts WHERE id = $1', [a.id]))?.password !== a.password) no('That email and password don’t match. Check both and try again.', 'password', 401);
    await this.right(tries, `${tries} from ${place}`);
    // One that was right isn't a guess, and must not hold up others who share the address.
    await this.db.q('UPDATE tries SET count = greatest(count - 1, 0), until = 0 WHERE who = $1', [hash(from)]);
    return { id: a.id, email: a.email, mode: a.mode };
  }

  /* ---- staying logged in: the browser gets a long random key, and only its fingerprint is kept here ---- */
  async open(id) {
    const token = randomBytes(32).toString('base64url');
    await this.db.q('DELETE FROM logins WHERE seen < $1', [this.now() - LOGIN_DAYS * DAY]);
    await this.db.q('INSERT INTO logins (key, account, seen) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [hash(token), id, this.now()]);
    return token;
  }
  /** Whose key this is: {id, email, mode, busy, mac, key, renew}. `mac` is the key of the Mac that answers for their agent, or null. `renew` is true once a day, when its 30 days start again. */
  async who(token) {
    if (!token || token.length > 100) return null;
    const key = hash(token);
    const now = this.now();
    const r = await this.one(`SELECT a.id, a.email, a.mode, l.seen, coalesce(t.started > $2, false) AS busy, m.key AS mac
      FROM logins l JOIN accounts a ON a.id = l.account LEFT JOIN turns t ON t.account = a.id LEFT JOIN macs m ON m.account = a.id WHERE l.key = $1 AND l.seen >= $3`, [key, now - TURN, now - LOGIN_DAYS * DAY]);
    if (!r) return null;
    const { seen, ...who } = r;
    const renew = seen < now - DAY;
    if (renew) await this.db.q('UPDATE logins SET seen = $1 WHERE key = $2', [now, key]);
    return { ...who, key, renew };
  }
  async logOut(key) { await this.db.q('DELETE FROM logins WHERE key = $1', [key]); }
  async show(id, mode) { await this.db.q('UPDATE accounts SET mode = $2 WHERE id = $1', [id, mode]); }

  /** Whether this is really them, asked again before something that can't be undone. */
  async sure(who, password, field, empty) {
    const a = await this.one('SELECT * FROM accounts WHERE id = $1', [who.id]);
    if (!a) no('Log in to open your log.', null, 401);
    if (typeof password !== 'string' || !password) no(empty, field);
    const tries = `change ${a.password}`; // apart from logging in, so nobody else's guesses get in your way here
    await this.start(tries);
    if (!(await opens(password.slice(0, 1000), a.password))) no('That isn’t the password you use now.', field);
    await this.right(tries);
    return a;
  }
  /** Everywhere else you were logged in is logged out. */
  async changePassword(who, { current, password: p }) {
    const a = await this.sure(who, current, 'current', 'Add the password you use now.');
    const locked = await lock(newPassword(p, [a.email, a.email.split('@')[0]]));
    // Or $1: asked again after a broken connection, it may be saved already. No two saved passwords are the same, so that one is this one.
    if (!(await this.db.q('UPDATE accounts SET password = $1 WHERE id = $2 AND password IN ($3, $1)', [locked, a.id, a.password])).rowCount) no('Your password was changed somewhere else just now, so this one wasn’t saved.', null, 409);
    await this.db.q('DELETE FROM logins WHERE account = $1 AND key <> $2', [a.id, who.key]);
  }

  /* ---- for ./fit --online, on the Mac of whoever runs the site ---- */
  async list() { return (await this.db.q('SELECT id, email, created FROM accounts ORDER BY created')).rows; }
  async find(e) { return await this.one('SELECT id, email FROM accounts WHERE email = $1', [email(e)]) ?? no('There’s no account with that email online.'); }
  async setPassword(e, p) {
    const a = await this.find(e);
    const locked = await lock(newPassword(p, [a.email, a.email.split('@')[0]]));
    await this.db.q('UPDATE accounts SET password = $1 WHERE id = $2', [locked, a.id]);
    await this.db.q('DELETE FROM logins WHERE account = $1', [a.id]);
  }
  /** With it go the logins, the logs and everything else that belongs to the account. The photos have to be gone already. */
  async remove(id) { await this.db.q('DELETE FROM accounts WHERE id = $1', [id]); }

  /* ---- the agent: one answer at a time for each person, and so many a day ---- */
  async beginTurn(who, id) {
    const now = this.now();
    return Boolean(await this.one(`INSERT INTO turns AS t (account, id, started) VALUES ($1, $2, $3)
      ON CONFLICT (account) DO UPDATE SET id = $2, started = $3, stop = false, ask = NULL, taken = NULL, steps = '[]', saved = '[]', said = '', ending = NULL, result = NULL WHERE t.started <= $4 OR t.id = $2 RETURNING id`, [who.id, id, now, now - TURN]));
  }
  async stopTurn(who) { await this.db.q('UPDATE turns SET stop = true WHERE account = $1', [who.id]); }
  /** Whether this answer should stop, and says at the same time that it is still being written. */
  async stopped(id) { return Boolean((await this.one('UPDATE turns SET started = $2 WHERE id = $1 RETURNING stop', [id, this.now()]))?.stop ?? true); }
  async endTurn(id) { await this.db.q('DELETE FROM turns WHERE id = $1', [id]); }
  /** Counts one more of something for this person: a message for a day, a photo for a month. False when they have had the most. */
  async spend(who, day, most) {
    return most > 0 && Boolean(await this.one(`INSERT INTO spent AS s (account, day, messages) VALUES ($1, $2, 1)
      ON CONFLICT (account, day) DO UPDATE SET messages = s.messages + 1 WHERE s.messages < $3 RETURNING messages`, [who.id, day, most]));
  }
  /** The same for everybody together, so that more accounts don't get more, and a deleted one doesn't start again. */
  async spendAll(day, most) {
    return most > 0 && Boolean(await this.one(`INSERT INTO spent_all AS s (day, messages) VALUES ($1, 1)
      ON CONFLICT (day) DO UPDATE SET messages = s.messages + 1 WHERE s.messages < $2 RETURNING messages`, [day, most]));
  }

  /* ---- how much room the photos take, for everybody together ---- */
  /** False when it doesn't fit any more. */
  async keepPhoto(who, id, bytes, most) {
    return Boolean(await this.one(`INSERT INTO photos (account, id, bytes) SELECT $1::uuid, $2::uuid, $3::integer WHERE (SELECT coalesce(sum(bytes), 0) FROM photos) + $3::integer <= $4::bigint
      ON CONFLICT (account, id) DO UPDATE SET bytes = excluded.bytes RETURNING id`, [who.id, id, bytes, most]));
  }
  async dropPhotos(who, ids) { await this.db.q('DELETE FROM photos WHERE account = $1 AND id = ANY($2::uuid[])', [who.id, ids]); }
}
export const TABLES = `
CREATE TABLE IF NOT EXISTS accounts (id uuid PRIMARY KEY, email text NOT NULL UNIQUE, password text NOT NULL, mode text NOT NULL DEFAULT 'mine', created timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS logins (key text PRIMARY KEY, account uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, seen bigint NOT NULL);
CREATE INDEX IF NOT EXISTS logins_account ON logins (account);
CREATE TABLE IF NOT EXISTS logs (account uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, name text NOT NULL, version uuid NOT NULL, past uuid[] NOT NULL DEFAULT '{}', data bytea NOT NULL, saved timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (account, name));
CREATE TABLE IF NOT EXISTS turns (account uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE, id uuid NOT NULL, started bigint NOT NULL, stop boolean NOT NULL DEFAULT false,
  ask text, taken text, steps jsonb NOT NULL DEFAULT '[]', saved text NOT NULL DEFAULT '[]', said text NOT NULL DEFAULT '', ending bigint, result text);
CREATE TABLE IF NOT EXISTS macs (account uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE, key text NOT NULL REFERENCES logins(key) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS spent (account uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, day text NOT NULL, messages integer NOT NULL, PRIMARY KEY (account, day));
CREATE TABLE IF NOT EXISTS spent_all (day text PRIMARY KEY, messages integer NOT NULL);
CREATE TABLE IF NOT EXISTS photos (account uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, id uuid NOT NULL, bytes integer NOT NULL, PRIMARY KEY (account, id));
CREATE TABLE IF NOT EXISTS tries (who text PRIMARY KEY, count integer NOT NULL, until bigint NOT NULL, last bigint NOT NULL);
`;
