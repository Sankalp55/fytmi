// One person's side of the running app: their own log, the example they look around in, their agent and their open pages.
// The server gets hold of a log only through the Person of whoever is logged in.
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { Store } from './store.mjs';
import { fillExample } from './example.mjs';
import { DEFAULT_MODEL } from './agent.mjs';

const REST = 10 * 60000; // after this long without a request the files are closed until the next one

export class Person {
  mode = 'mine';
  turn = null; // the answer the agent is writing now
  listeners = new Map(); // open pages, each with the login it belongs to
  stores = {};
  version = null;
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
  show(mode) {
    if (mode === 'example') this.openExample();
    this.mode = mode;
    this.version = null;
  }
  /** One choice of model, whichever log is open. */
  get model() { return this.open('mine').setting('model', DEFAULT_MODEL); }
  /** The name they signed up with or changed since. In the example the screens show someone else's. */
  get name() { return this.open('mine').profile().name; }

  /* ---- live updates: tells their open pages when anything changes, including from the terminal ---- */
  announce() { for (const res of this.listeners.keys()) res.write('data: changed\n\n'); }
  /** Once a second. */
  look() {
    if (!this.listeners.size) {
      if (!this.turn && Object.keys(this.stores).length && Date.now() - this.used > REST) this.rest();
      return;
    }
    // The day is part of it, so a page left open overnight moves on to the new one.
    const v = `${this.mode}:${this.store.today}:${this.store.dataVersion()}`;
    if (this.version !== null && v !== this.version) this.announce();
    this.version = v;
  }
  /** Hangs up on the pages that `gone` says no longer belong to a login. */
  hangUp(gone) { for (const [res, key] of this.listeners) if (gone(key)) { this.listeners.delete(res); res.end(); } }
  rest() { for (const s of Object.values(this.stores)) s.close(); this.stores = {}; this.version = null; }
}
