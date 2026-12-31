// The online version, complete, on this computer only: a throwaway database, photo storage and Claude API, and the app as it runs on Vercel.
// The tests use it, with two copies of the app because Vercel runs several at a time. To look around in it yourself:
//   npm run try-online      then open http://localhost:4600, invite code: try-it-out
// With `-- --mac` behind it there is no pretend Claude: connect this Mac with ./fit --online --agent http://localhost:4600
// Everything you enter is gone when you stop it.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as blob from './blob.mjs';
import * as cache from './cache.mjs';
import * as claude from './claude.mjs';
import * as postgres from './postgres.mjs';

const SERVER = join(dirname(fileURLToPath(import.meta.url)), '..', 'server.mjs');

export async function open({ ports, env = {}, mac = false, onError = () => {} }) {
  const parts = {};
  const home = mkdtempSync(join(tmpdir(), 'fytmi-online-'));
  const apps = [];
  const close = async () => {
    for (const app of apps) if (app.exitCode === null && app.signalCode === null) { const gone = new Promise((r) => { app.once('exit', r); }); app.kill('SIGTERM'); await gone; }
    await Promise.all(Object.values(parts).map((p) => p.close()));
    rmSync(home, { recursive: true, force: true });
  };
  try {
    const [pg, files, api, shared] = await Promise.all([postgres.start(), blob.start(), claude.start(), cache.start()]);
    Object.assign(parts, { pg, files, api, shared });
    // Nothing of this computer's own settings goes along, so it can't reach a real database or a real account by accident.
    const all = {
      PATH: process.env.PATH, HOME: home, TMPDIR: home, TZ: 'UTC', FYTMI_ONLINE: '1', DATABASE_URL: pg.url, ...files.env, ...shared.env,
      ANTHROPIC_API_KEY: 'a-made-up-key', ANTHROPIC_BASE_URL: api.url, FYTMI_INVITE_CODE: 'try-it-out', ...env,
    };
    // With `mac` there is no key for the Claude API: everybody's own Mac answers.
    if (mac) delete all.ANTHROPIC_API_KEY;
    await Promise.all(ports.map((port) => new Promise((ok, no) => {
      const app = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', SERVER], { env: { ...all, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
      apps.push(app);
      let said = '';
      app.stderr.setEncoding('utf8').on('data', (t) => { said += t; onError(t); });
      app.stdout.once('data', ok);
      app.once('exit', () => no(new Error(`The app didn’t start: ${said}`)));
    })));
    return { ...parts, apps, close };
  } catch (e) { await close(); throw e; }
}

/* ---- trying it by hand: a Claude that knows three things ---- */
function pretend({ messages }) {
  const last = messages.at(-1).content;
  if (Array.isArray(last)) return { content: [{ text: 'Done. You can see it below, and undo it there.' }], delay: 15 };
  const said = last.slice(last.lastIndexOf('<message>')).toLowerCase();
  const kg = /(\d+(?:\.\d+)?)\s*kg/.exec(said);
  if (kg) return { content: [{ tool: 'log_weight', input: { kg: Number(kg[1]) } }] };
  if (/water|ml/.test(said)) return { content: [{ tool: 'log_water', input: { ml: Number(/(\d+)\s*ml/.exec(said)?.[1] ?? 500) } }] };
  if (/ate|had|egg|lunch|dinner|breakfast/.test(said)) return { content: [{ tool: 'log_meal', input: { slot: 'lunch', name: 'Two eggs on toast', kcal: 320, protein: 19, carbs: 28, fat: 14, estimated: true } }] };
  return { content: [{ text: 'This is a pretend Claude for trying the app. Tell me your weight in kg, some water in ml, or that you ate something.' }], delay: 25 };
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 4600;
  const mac = process.argv.includes('--mac');
  const site = await open({ ports: [port], mac, onError: (t) => process.stderr.write(t) });
  site.api.always(pretend);
  console.log(`The online version, pretending, is at http://localhost:${port}\nInvite code: try-it-out\nPress Ctrl-C to stop. Everything you entered is gone then.`);
  for (const s of ['SIGINT', 'SIGTERM']) process.once(s, async () => { await site.close(); process.exit(0); });
}
