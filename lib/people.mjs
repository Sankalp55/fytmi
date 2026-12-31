// One person's side of the running app: their own log, the example they look around in, their agent and their open pages.
// The server gets hold of a log only through the Person of whoever is logged in.
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Store, InputError } from './store.mjs';
import { fillExample } from './example.mjs';
import { runTurn, findClaude, DEFAULT_MODEL, MODELS } from './agent.mjs';

const REST = 10 * 60000; // after this long without a request the files are closed until the next one

export class Person {
  mode = 'mine';
  turn = null; // the answer the agent is writing now
  listeners = new Map(); // open pages, each with the login it belongs to
  stores = {};
  seen = null; // how the log was when their pages were last told
  used = Date.now();
  constructor(root, { id, folder }) {
    this.id = id;
    this.dir = join(root, folder);
  }

  /* Your data and the example data are two separate folders, so looking around never touches your log. */
  open(name) { this.used = Date.now(); return (this.stores[name] ??= new Store(join(this.dir, name))); }
  get store() { return this.open(this.mode); }
  /** The example always ends today, so one made on an earlier day is made again. */
  openExample() {
    const x = this.open('example');
    if (x.goal() && x.setting('made') !== x.today) {
      // Only the files it made, never the whole folder: with REPBOOK_DATA set, there may be other things in it.
      const made = x.all('SELECT id FROM photos').flatMap((p) => [x.photoPath(p.id), x.photoPath(p.id, true)]);
      x.close();
      delete this.stores.example;
      for (const f of [...made, ...['', '-wal', '-shm'].map((end) => join(this.dir, 'example', `repbook.db${end}`))]) rmSync(f, { force: true });
    }
    fillExample(this.open('example'));
  }
  async show(mode) {
    if (mode === 'example') this.openExample();
    this.mode = mode;
    this.seen = null;
  }
  /** Hands the open log, or the one named, to `fn`. Online the log may have to be fetched first, so callers wait for it here too. */
  async work(fn, { log = this.mode } = {}) { return fn(this.open(log)); }
  where() { return { dataFolder: this.store.dir }; }

  /* ---- photos: files in the log's own folder ---- */
  async addPhoto(about, full, small) {
    return this.store.addPhoto(about, (a, b) => { writeFileSync(a, full, { mode: 0o600 }); writeFileSync(b, small, { mode: 0o600 }); });
  }
  photoFile(id, small) { return this.store.photoPath(id, small); }

  /* ---- the agent: one turn at a time for each person ---- */
  /** One choice of model, whichever log is open. */
  get model() { return this.open('mine').setting('model', DEFAULT_MODEL); }
  setModel(model) {
    if (!MODELS.includes(model)) throw new InputError('Unknown model.');
    this.open('mine').setSetting('model', model);
  }
  get busy() { return Boolean(this.turn); }
  agent() { return { available: Boolean(findClaude()), busy: this.busy, model: this.model, models: MODELS }; }
  stop() { this.turn?.abort(); }
  /** Takes the agent for one answer. The caller gives it back with end(), whatever happens. */
  async begin() {
    if (this.turn) throw Object.assign(new InputError('The agent is still answering your last message. Wait a moment, then send this again.'), { status: 409 });
    const abort = new AbortController();
    this.turn = abort;
    return {
      run: (o) => runTurn({ ...o, store: this.store, signal: abort.signal, model: this.model }),
      end: () => { this.turn = null; },
    };
  }

  /* ---- live updates: tells their open pages when anything changes, including from the terminal ---- */
  announce() { for (const res of this.listeners.keys()) res.write('data: changed\n\n'); }
  /** Changes with the log. The day is part of it, so a page left open overnight moves on to the new one. */
  version() { return `${this.mode}:${this.store.today}:${this.store.dataVersion()}`; }
  /** Once a second. */
  look() {
    if (!this.listeners.size) {
      if (!this.turn && Object.keys(this.stores).length && Date.now() - this.used > REST) this.rest();
      return;
    }
    const v = this.version();
    if (this.seen !== null && v !== this.seen) this.announce();
    this.seen = v;
  }
  /** Hangs up on the pages that `gone` says no longer belong to a login. */
  hangUp(gone) { for (const [res, key] of this.listeners) if (gone(key)) { this.listeners.delete(res); res.end(); } }
  rest() { for (const s of Object.values(this.stores)) s.close(); this.stores = {}; this.seen = null; }
}
