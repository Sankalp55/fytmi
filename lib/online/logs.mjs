// Everybody's log, online. A log is the same SQLite file as on a Mac, so every rule in lib/store.mjs holds here too.
// The database keeps the file, squeezed, with a version. A function instance unpacks it into its own temporary folder, lets the
// Store work on it, and puts it back only if the version is still the one it took. If another device was faster, the change
// starts again from what that one saved, so neither is lost.
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import { Store, InputError } from '../store.mjs';

const squeeze = promisify(gzip);
const unpack = promisify(gunzip);
/** Far more than years of logging. It keeps one person from filling the database. */
const MOST = 8 * 1024 * 1024;

export class Logs {
  held = new Map(); // logs unpacked in this instance: 'account/name' → {store, dir, version}
  line = new Map(); // the last job for each of them
  constructor(db, { keep = 30 } = {}) {
    this.db = db;
    this.keep = keep;
    this.root = mkdtempSync(join(tmpdir(), 'fytmi-'));
  }

  /** One job at a time for each log. A job may wait for the database halfway, and another must not see what isn't saved yet. */
  queue(key, job) {
    const run = (this.line.get(key) ?? Promise.resolve()).then(job);
    const tail = run.catch(() => {}).then(() => { if (this.line.get(key) === tail) this.line.delete(key); });
    this.line.set(key, tail);
    return run;
  }

  unpacked(key, version, bytes = null) {
    const dir = join(this.root, randomUUID());
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (bytes) writeFileSync(join(dir, 'repbook.db'), bytes, { mode: 0o600 });
    const log = { store: new Store(dir, { journal: 'MEMORY' }), dir, version };
    this.held.set(key, log);
    // The one that was used longest ago makes room, unless something is happening with it.
    for (const old of this.held.keys()) { if (this.held.size <= this.keep) break; if (old !== key && !this.line.has(old)) this.drop(old); }
    return log;
  }
  drop(key) {
    const log = this.held.get(key);
    if (!log) return;
    this.held.delete(key);
    log.store.close();
    rmSync(log.dir, { recursive: true, force: true });
  }
  /** The log as it is saved now. Only its version is fetched when this instance has it already. */
  async latest(key, account, name) {
    const has = this.held.get(key);
    // As text in base64, because pg would send the bytes in a form twice their size, and what leaves the database is rationed.
    const { rows: [saved] } = await this.db.q("SELECT version, CASE WHEN version = $3 THEN NULL ELSE encode(data, 'base64') END AS data FROM logs WHERE account = $1 AND name = $2", [account, name, has?.version ?? null]);
    if (has && has.version === (saved?.version ?? null)) {
      this.held.delete(key);
      this.held.set(key, has);
      return has;
    }
    this.drop(key);
    return this.unpacked(key, saved?.version ?? null, saved && await unpack(Buffer.from(saved.data, 'base64')));
  }
  /** True when it was saved, false when somebody else saved first. */
  async save(log, account, name) {
    const data = await squeeze(readFileSync(join(log.dir, 'repbook.db')));
    if (data.length > MOST) throw new InputError('Your log is full, so this wasn’t saved.');
    const next = randomUUID();
    const args = [account, name, log.version, data, next];
    const { rowCount } = await (log.version
      ? this.db.q('UPDATE logs SET data = $4, version = $5, past = (version || past)[1:20], saved = now() WHERE account = $1 AND name = $2 AND version = $3', args)
      : this.db.q('INSERT INTO logs (account, name, version, data) SELECT $1::uuid, $2::text, $4::uuid, $3::bytea WHERE EXISTS (SELECT 1 FROM accounts WHERE id = $1::uuid) ON CONFLICT DO NOTHING', [account, name, data, next])
    );
    // After a broken connection the first try may have worked without anybody hearing of it, and somebody else may have saved on top of it since.
    const mine = rowCount > 0 || (await this.db.q('SELECT 1 FROM logs WHERE account = $1 AND name = $2 AND $3::uuid = ANY(version || past)', [account, name, next])).rowCount > 0;
    if (mine) log.version = next; // if somebody saved on top of it, the next job sees that and fetches theirs
    // Each save leaves the old copy behind. A database that sleeps most of the time doesn't get round to clearing those away by itself.
    if (mine && Math.random() < 0.01) await this.db.q('VACUUM logs').catch((e) => console.error('Tidying up:', e.message));
    return mine;
  }

  /**
   * Hands the log to `fn(store)`, which does its work at once (never a promise), and saves what it changed.
   * `as` says who is writing and what day it is for them: {source, turn, now, zone}. `forget(ids)` deletes the files of photos that
   * were taken out, before that is saved: a photo you deleted must not stay behind. `startOver(store)` true begins with an empty log.
   */
  work(account, name, as, fn, { forget = async () => {}, startOver = () => false } = {}) {
    const key = `${account}/${name}`;
    return this.queue(key, async () => {
      for (let tries = 0; tries < 12; tries += 1) {
        // Not all at the same moment again.
        if (tries) await new Promise((r) => { setTimeout(r, Math.random() * Math.min(400, 15 * 2 ** tries)); });
        let log = await this.latest(key, account, name);
        const gone = [];
        let same = false; // whether it still holds just what is saved
        const dress = (store) => Object.assign(store, { source: 'app', turn: null, now: () => new Date(), ...as, gone: (id) => gone.push(id) });
        dress(log.store);
        try {
          let before = log.store.writes();
          same = !startOver(log.store);
          if (!same) {
            gone.push(...log.store.all('SELECT id FROM photos').map((p) => p.id));
            const { version } = log;
            this.drop(key);
            log = this.unpacked(key, version);
            dress(log.store);
            before = log.store.writes();
          }
          const out = log.store.tx(() => fn(log.store)); // all of it or nothing, so after a no it can stay as it is
          if (same && log.store.writes() === before) return out;
          same = false;
          if (gone.length) await forget(gone);
          if (await this.save(log, account, name)) return out;
          if (!(await this.db.q('SELECT 1 FROM accounts WHERE id = $1', [account])).rowCount) throw Object.assign(new InputError('Log in to open your log.'), { status: 401 });
        } catch (e) {
          // Whatever it holds now may not be what is saved. When only a rule said no, everything was taken back, and it can stay.
          if (!same || !(e instanceof InputError)) this.drop(key);
          throw e;
        }
        this.drop(key);
      }
      throw Object.assign(new InputError('Your log is being changed somewhere else right now. Try again in a moment.'), { status: 409 });
    });
  }
  /** Changes with every save, so an open page can ask whether there is anything new. */
  async version(account, name) { return (await this.db.q('SELECT version FROM logs WHERE account = $1 AND name = $2', [account, name])).rows[0]?.version ?? 'new'; }
  /** Nothing of a deleted account stays in this instance. Others hold on to a copy nobody can reach until they make room or stop. */
  async forgetAccount(account) { for (const name of ['mine', 'example']) { const key = `${account}/${name}`; await this.queue(key, () => this.drop(key)); } }
  close() { for (const key of [...this.held.keys()]) this.drop(key); rmSync(this.root, { recursive: true, force: true }); }
}
