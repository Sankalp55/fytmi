// One person, for the length of one request. The same questions as lib/people.mjs answers on a Mac, with nothing kept in between:
// the next request may be answered by another function instance.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { InputError } from '../store.mjs';
import { localDate } from '../goal.mjs';
import { fillExample, PICTURES } from '../example.mjs';
import { DEFAULT_MODEL, MODELS } from '../claude.mjs';
import { runTurn } from './agent.mjs';
import { readPhoto, removeAllPhotos, removePhotos, savePhoto } from './photos.mjs';

/** The pictures of the example person come with the app, so they need no storage. Their ids are always these. */
const EXAMPLE = new Map(['front-1', 'side-1', 'front-2', 'front-3', 'side-2'].map((file, i) => [`00000000-0000-4000-8000-00000000000${i + 1}`, file]));
const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/* What Vercel's free photo storage allows is 1 GB and 1,000 photos sent in 30 days. Over that, nobody can open any photo for 30 days, so it stops before.
   On a paid plan these can go up. */
const PHOTOS = { each: 150, all: 900, bytes: 950e6 };
const sorry = (text, status) => Object.assign(new InputError(text), { status });

const placeExample = (store, file, about) => store.addPhoto(about, () => {}, [...EXAMPLE].find(([, f]) => f === file)[0]);

export class OnlinePerson {
  /** `claude` is the Claude API, or null when everybody's own Mac answers for them. `mac` is the one that does, if there is one. */
  constructor({ accounts, logs, claude, macs, daily }, { id, email, mode, busy, key, mac }, zone) {
    Object.assign(this, { accounts, logs, claude, macs, daily, id, email, mode, busy: Boolean(busy), key, mac: mac ?? null, zone });
  }

  /** Hands the open log, or the one named, to `fn`, and saves what it changed. `as` is who is writing, when it isn't the person. */
  work(fn, { log = this.mode, as = {}, startOver } = {}) {
    return this.logs.work(this.id, log, { zone: this.zone, ...as }, fn, { forget: (ids) => this.forget(ids), startOver });
  }
  where() { return { online: true }; }
  async version() { return `${this.mode}${this.mac ? '+' : ''} ${localDate(new Date(), this.zone)} ${await this.logs.version(this.id, this.mode)}`; }
  // Open pages ask for the version by themselves. Holding a connection open for each would use up the site's allowance.
  announce() {}
  hangUp() {}

  /** The example always ends today, so one made on an earlier day is made again. */
  async show(mode) {
    if (mode === 'example') await this.work((s) => fillExample(s, placeExample), { log: 'example', startOver: (s) => Boolean(s.goal()) && s.setting('made') !== s.today });
    await this.accounts.show(this.id, mode);
    this.mode = mode;
  }

  /* ---- photos ---- */
  /** `wanted` is the id the page gave it. When the answer got lost, the page sends the photo again with the same one. */
  async addPhoto(about, full, small, wanted) {
    const id = ID.test(wanted) && !EXAMPLE.has(wanted) ? wanted : randomUUID();
    /** The photo as it is in the log, with the day and pose as they were sent last. */
    const kept = (s) => {
      const [p, now] = [s.photo(id), s.photoRow(about)];
      if (!p) return null;
      if (p.kind === now.kind && (p.date !== now.date || p.pose !== now.pose)) s.editPhoto(id, { date: now.date, pose: now.pose });
      const is = s.photo(id);
      return { ...is, kg: s.weightNear(is.date)?.kg ?? null };
    };
    const had = await this.work(kept); // what is wrong with it is said before anything is sent
    if (had) return had;
    const month = `photos ${new Date().toISOString().slice(0, 7)}`;
    if (!(await this.accounts.spend(this, month, PHOTOS.each))) throw sorry(`You’ve added ${PHOTOS.each} photos this month, and that’s the most. You can add more next month.`, 429);
    if (!(await this.accounts.spendAll(month, PHOTOS.all))) throw sorry('Everyone here together has added as many photos as this site can take in a month. You can add more next month.', 429);
    if (!(await this.accounts.keepPhoto(this, id, full.length + small.length, PHOTOS.bytes))) throw sorry('The photo storage of this site is full, so this photo wasn’t added. Delete some you don’t need, or tell whoever runs this site.', 409);
    try {
      await savePhoto(this.id, id, full, small);
      return await this.work((s) => kept(s) ?? s.addPhoto(about, () => {}, id));
    } catch (e) {
      // It may be in the log all the same: when only the answer got lost, or when the same photo arrived twice. Then it keeps its files.
      if (!(await this.work((s) => Boolean(s.photo(id))).catch(() => true))) {
        await removePhotos(this.id, [id]).catch(() => {});
        await this.accounts.dropPhotos(this, [id]).catch(() => {});
      }
      throw e;
    }
  }
  async forget(ids) {
    const own = ids.filter((id) => !EXAMPLE.has(id));
    if (!own.length) return;
    await removePhotos(this.id, own);
    await this.accounts.dropPhotos(this, own);
  }
  /** The picture as bytes, or null. A photo that was deleted is gone at once, even if the storage still has it for a minute. */
  async picture(id, small) {
    if (!(await this.work((s) => s.photo(id)))) return null;
    return EXAMPLE.has(id) ? readFileSync(join(PICTURES, `${EXAMPLE.get(id)}${small ? '-small' : ''}.jpg`)) : readPhoto(this.id, id, small);
  }
  async sendPhoto(req, res, id, small, headers) {
    // A photo never changes, so a browser that has it only needs to hear that it may still show it.
    const about = { ...headers, 'Cache-Control': 'private, no-cache', ETag: `"${id}${small ? '-small' : ''}"` };
    if (req.headers['if-none-match'] === about.ETag && await this.work((s) => s.photo(id))) { res.writeHead(304, about); return res.end(); }
    const picture = await this.picture(id, small);
    if (!picture) throw sorry('That photo is gone.', 404);
    res.writeHead(200, { ...about, 'Content-Type': 'image/jpeg', 'Content-Length': picture.length });
    return res.end(req.method === 'HEAD' ? undefined : picture);
  }

  /* ---- the agent: one turn at a time for each person ---- */
  /** On their own Mac everybody chooses for themselves. One choice, whichever log is open. */
  model() { return this.work((s) => s.setting('model', DEFAULT_MODEL), { log: 'mine' }); }
  async setModel(model) {
    if (this.claude) throw new InputError('Whoever runs this site chooses the model.');
    if (!MODELS.includes(model)) throw new InputError('Unknown model.');
    await this.work((s) => s.setSetting('model', model), { log: 'mine' });
  }
  async agent() {
    if (this.claude) return { available: this.daily > 0, busy: this.busy, name: this.claude.name, daily: this.daily };
    return { available: Boolean(this.mac), busy: this.busy, mac: true, model: await this.model(), models: MODELS };
  }
  stop() { return this.accounts.stopTurn(this); }
  /** `turn` is the number the page gave this message. Everything the answer saves gets it too. */
  async begin(turn) {
    if (!this.claude && !this.mac) throw sorry('The agent isn’t connected to your Mac yet. You’ll find how under Goal and me, in Settings.', 409);
    if (this.claude && !this.daily) throw sorry('The agent is switched off on this site. You can log everything yourself.', 429);
    const id = randomUUID();
    const end = () => this.accounts.endTurn(id).catch((e) => console.error(e)); // it runs out by itself too
    if (!(await this.accounts.beginTurn(this, id))) throw sorry('The agent is still answering your last message. Wait a moment, then send this again.', 409);
    // Their own Claude, so nobody else pays for it and nobody else has to set a limit.
    if (!this.claude) return { run: (o) => this.macs.runTurn({ ...o, me: this, id, turn: turn ?? id }), end };
    try {
      // Whoever runs the site pays for these.
      if (!(await this.accounts.spend(this, localDate(new Date(), this.zone), this.daily))) throw sorry(`You’ve sent the agent ${this.daily} messages today, and that’s the most for one day. You can still log everything yourself.`, 429);
      // Counted by a day nobody can choose: theirs follows from what their browser says.
      if (!(await this.accounts.spendAll(new Date().toISOString().slice(0, 10), this.daily * 10))) throw sorry('Everyone here together has used up the agent for today. You can still log everything yourself.', 429);
    } catch (e) { await this.accounts.endTurn(id).catch(() => {}); throw e; }
    return {
      run: (o) => runTurn({ ...o, me: this, turn: turn ?? id, claude: this.claude, stopped: () => this.accounts.stopped(id) }),
      end,
    };
  }

  /** Deletes the account and everything in it. */
  async leave({ password }) {
    await this.accounts.sure(this, password, 'password', 'Add your password.');
    await removeAllPhotos(this.id);
    await this.accounts.remove(this.id);
    await removeAllPhotos(this.id).catch(() => {}); // one that was still arriving from another device. From now on they are refused
    await this.logs.forgetAccount(this.id);
  }
}
