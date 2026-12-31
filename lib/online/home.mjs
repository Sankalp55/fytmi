// Fytmi online, on Vercel: accounts and logs in a Postgres database, photos in a private Blob store, and the agent through the
// Claude API. lib/mac.mjs is the same thing for one Mac. server.mjs only ever talks to one of the two.
import { InputError } from '../store.mjs';
import { LOGIN_DAYS } from '../accounts.mjs';
import { OnlineAccounts } from './accounts.mjs';
import { openClaude, ONLINE_MODELS } from './agent.mjs';
import { openDatabase } from './db.mjs';
import { Logs } from './logs.mjs';
import { Macs } from './macs.mjs';
import { OnlinePerson } from './person.mjs';

const COOKIE = '__Host-fytmi'; // browsers take a name like this only over a safe connection, and from this site itself
const cookies = (req) => Object.fromEntries((req.headers.cookie ?? '').split(';').map((c) => c.trim().split(/=(.*)/s).slice(0, 2)));

/** Pasted settings tend to bring a space or a line end along. */
const setting = (env, name) => env[name]?.trim() || null;
const isDatabase = (url) => { try { return ['postgres:', 'postgresql:'].includes(new URL(url).protocol); } catch { return false; } };

/** What still has to be added in Vercel, in words for whoever set the site up. Without all of it nothing works, on purpose. */
function toAdd(env) {
  const code = setting(env, 'FYTMI_INVITE_CODE');
  return [
    !isDatabase(setting(env, 'DATABASE_URL')) && 'The database. In your Vercel project, open Storage and add Neon. It sets DATABASE_URL.',
    !(setting(env, 'BLOB_STORE_ID') || setting(env, 'BLOB_READ_WRITE_TOKEN')) && 'The photo storage. In your Vercel project, open Storage and add a private Blob store. It sets BLOB_STORE_ID.',
    !(code && code.replace(/[\s-]/g, '').length >= 8) && `The invite code, as the environment variable FYTMI_INVITE_CODE.${code ? ' The one there is too short:' : ' Make it up yourself:'} at least 8 letters and digits. Only people you give it to can sign up.`,
  ].filter(Boolean);
}

/** The person's own day, not the server's. Their browser says where they are; until it has, Vercel guesses from the address. */
function zoneOf(req) {
  let said = null;
  try { said = decodeURIComponent(cookies(req).fytmi_zone ?? ''); } catch { /* not ours */ }
  for (const zone of [said, req.headers['x-vercel-ip-timezone']]) {
    if (!zone || zone.length > 60) continue;
    try { return new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone; } catch { /* no such place */ }
  }
  return 'UTC';
}
/** Where a visitor comes from, for counting wrong tries. Vercel sets this itself, whatever the visitor sent. One home has a whole block of the long kind of address. */
function placeOf(req) {
  const ip = String(req.headers['x-real-ip'] ?? req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').split(',')[0].trim();
  if (!ip.includes(':') || ip.includes('.')) return ip;
  const [head, tail] = ip.split('::').map((half) => half.split(':').filter(Boolean)); // "::" stands for as many zeros as are missing
  return [...head, ...(tail ? [...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail] : [])].slice(0, 4).map((part) => part.toLowerCase().replace(/^0+(?=.)/, '')).join(':');
}

export function openHome(env = process.env) {
  const trying = Boolean(env.FYTMI_ONLINE); // on somebody's own computer, with stand-ins
  const allowed = (req) => {
    const site = req.headers['sec-fetch-site'];
    if (site && !['same-origin', 'none'].includes(site)) return req.method === 'GET' && req.headers['sec-fetch-mode'] === 'navigate';
    if (req.method === 'GET' || req.method === 'HEAD') return true;
    // Another website can't send this header without asking first, and nobody here says yes to that.
    return req.headers['x-repbook'] === '1' && (!req.headers.origin || req.headers.origin === `${trying ? 'http' : 'https'}://${req.headers.host}`);
  };
  const same = {
    online: true,
    host: '127.0.0.1', // only when it's being tried. Vercel does its own listening
    ready: 'Fytmi is running online.',
    refusal: 'Open Fytmi at its own address.',
    allowed,
    cookieName: COOKIE,
    cookie: (token) => `${COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${token ? LOGIN_DAYS * 86400 : 0}`,
    close() {},
  };
  const missing = toAdd(env);
  if (missing.length) { console.error(`Fytmi isn't set up yet:\n- ${missing.join('\n- ')}`); return { ...same, missing }; }

  const db = openDatabase(setting(env, 'DATABASE_URL'));
  const accounts = new OnlineAccounts(db, { invite: setting(env, 'FYTMI_INVITE_CODE') });
  const logs = new Logs(db);
  const model = setting(env, 'FYTMI_MODEL')?.toLowerCase();
  if (model && !Object.hasOwn(ONLINE_MODELS, model)) console.error(`FYTMI_MODEL is ${JSON.stringify(model)}, but it can only be ${Object.keys(ONLINE_MODELS).join(', ')}. Using haiku.`);
  // With a key the agent answers through the Claude API, for everybody. Without one it answers from each person's own Mac.
  const key = setting(env, 'ANTHROPIC_API_KEY');
  const claude = key ? openClaude({ key, model }) : null;
  const wanted = setting(env, 'FYTMI_DAILY_MESSAGES');
  const daily = /^\d{1,5}$/.test(wanted ?? '') ? Number(wanted) : 40;
  const parts = { accounts, logs, claude, daily };
  if (!claude) parts.macs = new Macs(db, { accounts, person: (who, { log, zone }) => new OnlinePerson(parts, { ...who, mode: log }, zone) });

  return {
    ...same,
    accounts,
    // Neither asks the database, so somebody who only comes to look doesn't wake it.
    welcome: () => ({ app: 'fytmi', online: true, accounts: true, waiting: null }),
    anyone: () => true,
    signUp: (b, req) => accounts.signUp(b, placeOf(req)),
    logIn: (b, req) => accounts.logIn(b, placeOf(req)),
    noticed: (who) => parts.macs?.noticed(who),
    helper(what, token, b) {
      if (claude) throw Object.assign(new InputError('This site answers through the Claude API, so it doesn’t need your Mac.'), { status: 409 });
      return parts.macs.answer(what, token, b);
    },
    person: (who, req) => new OnlinePerson(parts, who, req ? zoneOf(req) : 'UTC'),
    convert() { throw new InputError('This browser can’t open that kind of photo. Save it as a JPEG first, or add it from your iPhone.'); },
    async close() { logs.close(); await db.close(); },
  };
}
