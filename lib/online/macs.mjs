// The agent, online, without a Claude API key: each person's own Mac answers for them, with the Claude they are signed in to there.
// The site can't reach a Mac, so a small program on it (lib/helper.mjs) keeps asking whether there is something to do. It is logged in as
// that person, like one more device, and gets nobody else's messages. What Claude wants to look up or save is done here, not there.
import { getCache } from '@vercel/functions';
import { InputError } from '../store.mjs';
import { hash } from '../accounts.mjs';
import { RULES, labelFor, lastWords } from '../agent.mjs';
import { asText, toolList, useTool } from '../tools.mjs';
import { startTurn } from './agent.mjs';

const no = (text, status) => { throw Object.assign(new InputError(text), { status }); };
const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });

const AWAKE = 120000; // this long after somebody used the app, their Mac asks often
const SOON = 1000;
const LATER = 10000; // each question counts towards the million a month that Vercel's free plan allows
const WAIT = 25000; // a Mac that is on asks well within this
const OVER = 'This answer was stopped, so nothing was saved by this.';
const GONE = 45000; // one that is answering says so every second or two

/** Whether somebody is using the app just now. A question to the database keeps it running, and it may only run so many hours a month. A Mac
    asks all day, so as long as nobody is there it is answered from here, without the database. Instances tell each other through Vercel's
    cache, and it doesn't matter when that forgets something: the next thing the person does says it again. */
class Bell {
  here = new Map();
  told = new Map();
  constructor(now) { this.now = now; }
  shared() { return getCache({ namespace: 'fytmi' }); }
  async ring(key, always = false) {
    const now = this.now();
    if (this.here.size > 1000) { this.here.clear(); this.told.clear(); }
    this.here.set(key, now);
    if (!always && now - (this.told.get(key) ?? 0) < 30000) return;
    this.told.set(key, now);
    await this.shared().set(key, now, { ttl: AWAKE / 1000, name: 'awake' }).catch((e) => console.error('Cache:', e?.message));
  }
  async rung(key) {
    const now = this.now();
    if (now - (this.here.get(key) ?? 0) < AWAKE) return true;
    const at = await this.shared().get(key).catch(() => null);
    if (typeof at !== 'number' || now - at >= AWAKE) return false;
    this.here.set(key, at); // so it isn't looked up again for every question
    return true;
  }
  /** Whether the cache still has it. If not, the Mac may never have heard. */
  async kept(key) { return typeof await this.shared().get(key).catch(() => null) === 'number'; }
}

export class Macs {
  constructor(db, { accounts, person, now = () => Date.now() }) {
    Object.assign(this, { db, accounts, person, now, bell: new Bell(now) });
  }
  async one(sql, args) { return (await this.db.q(sql, args)).rows[0] ?? null; }

  /* ---- the side of the site ---- */
  /** Somebody is using the app on some device. */
  async noticed(who) { if (who.mac && who.mac !== who.key) await this.bell.ring(who.mac); }

  /** The same as runTurn on a Mac, with the same events, but Claude runs somewhere else. `id` is the turn that was begun, `turn` its number in the log. */
  async runTurn({ me, id, turn, text, photo = null, onEvent = () => {}, patience = 240000 }) {
    const { prompt, moment, finish } = await startTurn({ me, turn, text, photo });
    const begun = this.now();
    /** When the database is away for a moment, this waits for it: the Mac goes on answering. So everything it is used for can be done twice. */
    const sure = async (fn) => {
      for (;;) {
        try { return await fn(); } catch (e) { if (!(e.status >= 500) || this.now() - begun > patience) throw e; }
        await pause(1000);
      }
    };
    const end = (...a) => sure(() => finish(...a));
    const ask = { prompt, turn, model: await sure(() => me.model()), now: moment.toISOString(), log: me.mode, zone: me.zone };
    await sure(() => this.db.q('UPDATE turns SET ask = $2, started = $3 WHERE id = $1', [id, JSON.stringify(ask), this.now()]));
    await this.bell.ring(me.mac, true);

    const seen = new Set();
    let [steps, said] = [0, ''];
    const tell = (t) => {
      for (; steps < t.steps.length; steps += 1) onEvent({ type: 'working', label: labelFor(t.steps[steps]) });
      for (const c of JSON.parse(t.saved)) if (!seen.has(c.change)) { seen.add(c.change); onEvent({ type: 'saved', change: c }); }
      if (t.said.length > said.length) { onEvent({ type: 'text', text: t.said.slice(said.length) }); said = t.said; }
    };
    /** Takes the end of the answer away from the Mac, unless it is just finishing. */
    const mine = async (more = '') => { const at = this.now(); return Boolean(await sure(() => this.one(`UPDATE turns SET ending = $2 WHERE id = $1 AND (ending IS NULL OR ending = $2) ${more} RETURNING id`, [id, at]))); };
    for (;;) {
      const t = await sure(() => this.one('SELECT started, stop, taken, steps, saved, said, ending, result FROM turns WHERE id = $1', [id]));
      // Finished, and another message was begun before this one looked again.
      if (!t) return await sure(() => me.work((s) => s.endOf(turn))) ?? no('The answer was cut off. Anything shown as saved is saved.');
      tell(t);
      if (t.result) return JSON.parse(t.result);
      const now = this.now();
      const quiet = now - t.started;
      if (t.ending) { if (now - t.ending > GONE) return end((so) => `The answer was cut off. ${so}`, true); } else if (t.taken === null) {
        if (t.stop && await mine('AND taken IS NULL')) return end('Stopped.', true);
        if (quiet > WAIT && await mine('AND taken IS NULL')) {
          return end(await this.bell.kept(me.mac) ? 'Your Mac isn’t answering, so nothing was saved. The agent runs on it, so it has to be on, awake and online. Until then you can log everything yourself.'
            : 'This site couldn’t pass your message on to your Mac, so nothing was saved. Try again later. Until then you can log everything yourself.', true);
        }
      } else if (t.stop && quiet > 5000 && await mine()) return end(said || 'Stopped.', !said);
      else if ((quiet > GONE || now - begun > patience) && await mine()) return end((so) => `Your Mac stopped answering halfway. ${so}`, true);
      await pause(300);
    }
  }

  /* ---- the side of the Mac: everything lib/helper.mjs can ask ---- */
  async answer(what, token, b) {
    const key = token && token.length < 100 ? hash(token) : no('Log in first.', 401);
    if (what === 'next' && !b.hello && !(await this.bell.rung(key))) return { wait: LATER };
    const who = await this.accounts.who(token) ?? no('This Mac was logged out.', 401);
    if (what === 'link') return this.link(who);
    if (who.mac !== who.key) no('Another Mac answers for you now.', 403);
    if (what === 'next') return this.next(who, b);
    if (typeof b.id !== 'string' || !/^[0-9a-f-]{36}$/.test(b.id)) no('That request couldn’t be read.', 400);
    if (what === 'say') return this.say(who, b);
    if (what === 'tool') return this.tool(who, b);
    if (what === 'done') return this.done(who, b);
    return no('Not found.', 404);
  }
  /** One Mac for each person. The last one that was connected answers. When its login ends, for example because of a new password, so does this. */
  async link(who) {
    // First of all, so the login on the Mac that answered until now is over also when the rest has to be asked again.
    if (who.mac && who.mac !== who.key) await this.accounts.logOut(who.mac);
    await this.db.q('INSERT INTO macs (account, key) VALUES ($1, $2) ON CONFLICT (account) DO UPDATE SET key = excluded.key', [who.id, who.key]);
    // The first message comes soon after this. And the Mac that answered until now has to hear that it no longer does.
    await Promise.all([this.bell.ring(who.key, true), who.mac && who.mac !== who.key && this.bell.ring(who.mac, true)]);
    return { email: who.email };
  }
  /** `take` is a number the Mac makes up for each question. Asked again with the same one, because the answer got lost, it gets the same message. */
  async next(who, { take }) {
    const wait = await this.bell.rung(who.key) ? SOON : LATER;
    if (typeof take !== 'string' || !/^[0-9a-f-]{36}$/.test(take)) return { wait };
    const t = await this.one(`UPDATE turns SET taken = $2, started = $3 WHERE account = $1 AND ask IS NOT NULL AND (taken IS NULL OR taken = $2) AND ending IS NULL AND NOT stop AND started > $4
      RETURNING id, ask`, [who.id, take, this.now(), this.now() - 60000]); // one nobody waits for any more isn't answered hours later
    if (!t) return { wait };
    const { prompt, model } = JSON.parse(t.ask);
    return { wait, job: { id: t.id, prompt, model, rules: RULES, tools: toolList() } };
  }
  /** Everything it has said and done so far, each time, so it doesn't matter when one gets lost. */
  async say(who, { id, said, steps }) {
    if (typeof said !== 'string' || said.length > 100000 || !Array.isArray(steps) || steps.length > 500 || steps.some((s) => typeof s !== 'string' || s.length > 100)) no('That request couldn’t be read.', 400);
    const t = await this.one(`UPDATE turns SET started = $3, said = CASE WHEN length($4) > length(said) THEN $4 ELSE said END,
      steps = CASE WHEN jsonb_array_length($5::jsonb) > jsonb_array_length(steps) THEN $5::jsonb ELSE steps END
      WHERE id = $1 AND account = $2 AND taken IS NOT NULL AND ending IS NULL RETURNING stop`, [id, who.id, this.now(), said.replaceAll('\0', ''), JSON.stringify(steps).replaceAll('\\u0000', '')]);
    return { stop: t?.stop ?? true };
  }
  async tool(who, { id, once, name, input }) {
    const t = await this.one('UPDATE turns SET started = $3 WHERE id = $1 AND account = $2 AND taken IS NOT NULL AND ending IS NULL AND NOT stop RETURNING ask', [id, who.id, this.now()]);
    if (!t) return { isError: true, content: [{ type: 'text', text: OVER }] };
    const ask = JSON.parse(t.ask);
    const { turn } = ask;
    const me = this.person(who, ask);
    const now = () => new Date(ask.now); // something said just before midnight stays on that day
    try {
      const { result, changes } = await me.work((s) => ({ result: s.onlyOnce(typeof once === 'string' && once.length < 50 ? once : null, () => (s.endOf(turn) ? no(OVER) : useTool(s, String(name), input))), changes: s.changesFor(turn) }), { as: { source: 'agent', turn, now } });
      await this.db.q('UPDATE turns SET saved = $2 WHERE id = $1', [id, JSON.stringify(changes)]);
      if (!result?.look) return { content: [{ type: 'text', text: asText(result) }] };
      let picture = await me.picture(result.look, false) ?? no('That photo is gone.');
      if (picture.length > 3e6) picture = await me.picture(result.look, true); // an answer from Vercel can be 4.5 MB at most
      return { content: [{ type: 'image', data: picture.toString('base64'), mimeType: 'image/jpeg' }, { type: 'text', text: JSON.stringify(result.about) }] };
    } catch (e) {
      if (e.status >= 500) throw e; // the Mac asks again
      if (!(e instanceof InputError)) console.error(e);
      return { isError: true, content: [{ type: 'text', text: e instanceof InputError ? e.message : 'That didn’t work, and nothing was saved by it.' }] };
    }
  }
  /** The end of the answer goes into the log from here, so it is there also when the page that asked has gone. */
  async done(who, { id, end, text, result }) {
    // It may come again after it broke off halfway, or at the same time as the page's own ending. The log has room for one, so either may be first.
    const t = await this.one('UPDATE turns SET ending = $3 WHERE id = $1 AND account = $2 AND taken IS NOT NULL AND ask IS NOT NULL AND result IS NULL RETURNING ask', [id, who.id, this.now()]);
    if (!t) return { ok: true };
    const ask = JSON.parse(t.ask);
    const { turn } = ask;
    const [said, last] = [text, result].map((v) => (typeof v === 'string' ? v.slice(0, 100000) : ''));
    const m = await this.person(who, ask).work((s) => {
      const had = s.endOf(turn);
      if (had) return had;
      const changes = s.changesFor(turn);
      const { reply, failed } = lastWords({ end, text: said, result: last }, changes.length > 0, 'your Mac');
      return { id: s.addMessage({ role: 'agent', text: reply, turn, failed }), role: 'agent', text: reply, failed: failed ? 1 : 0, turn, changes };
    }, { as: { now: () => new Date(ask.now) } });
    // What they wrote isn't kept here any longer than it takes. `started` makes the agent free for the next message, also when nobody is left to end this one.
    await this.db.q("UPDATE turns SET result = $2, ask = NULL, said = '', started = 0 WHERE id = $1", [id, JSON.stringify(m)]);
    return { ok: true };
  }
}
