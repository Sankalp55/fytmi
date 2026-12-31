// ./fit --online --agent https://your-fytmi     lets the Claude on this Mac answer for you on the online version
// ./fit --online --agent stop                   ends that
import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DATA_ROOT } from './store.mjs';
import { findClaude } from './claude.mjs';
import { ask } from './helper.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FOLDER = join(DATA_ROOT, 'online'); // a copy of the helper and this Mac's login, so it goes on working when the Fytmi folder moves
const LINK = join(FOLDER, 'link.json');
const LABEL = 'com.fytmi.agent';
const PLIST = join(homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);

/** Asks one question after the other. What is secret isn't shown while you type it. */
function asker() {
  let quiet = false;
  const rl = createInterface({ input: process.stdin, output: new Writable({ write(c, e, done) { if (!quiet) process.stdout.write(c); done(); } }), terminal: Boolean(process.stdin.isTTY), historySize: 0 }); // or the up arrow would show the password again
  let closed = false;
  rl.on('close', () => { closed = true; });
  const lines = rl[Symbol.asyncIterator]();
  return {
    async ask(question, { secret = false } = {}) {
      if (!closed) { rl.setPrompt(question); rl.prompt(); }
      quiet = secret;
      const { value, done } = await lines.next();
      if (quiet) console.log('');
      quiet = false;
      return done ? null : value.trim();
    },
    close: () => rl.close(),
    /** They pressed Ctrl-C. Answers that come from a file are all there at once, and that closes it too. */
    left: () => closed && Boolean(process.stdin.isTTY),
  };
}

const launchctl = (...args) => new Promise((ok) => { execFile('launchctl', args, (e, out, err) => ok(e ? (err || e.message).trim() : null)); });
const domain = `gui/${process.getuid?.()}`;
const safe = (t) => String(t).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
/** Where this Node is found also after an update: Homebrew puts each version in a folder of its own, and takes the old one away. */
const node = () => (process.env.PATH ?? '').split(delimiter).filter(Boolean).map((d) => join(d, 'node')).find((n) => { try { return realpathSync(n) === realpathSync(process.execPath); } catch { return false; } }) ?? process.execPath;
async function forget() {
  if (existsSync(PLIST) && readFileSync(PLIST, 'utf8').includes(safe(LINK))) { await launchctl('bootout', `${domain}/${LABEL}`); rmSync(PLIST, { force: true }); }
}
async function always() {
  const env = { PATH: process.env.PATH, ...(process.env.CLAUDE_CONFIG_DIR && { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR }) };
  const strings = [node(), '--disable-warning=ExperimentalWarning', join(FOLDER, 'helper.mjs'), LINK].map((a) => `    <string>${safe(a)}</string>`).join('\n');
  mkdirSync(dirname(PLIST), { recursive: true });
  // Started when you log in, and again when it breaks, but not when it stops on purpose.
  writeFileSync(PLIST, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array>
${strings}
  </array>
  <key>EnvironmentVariables</key><dict>${Object.entries(env).map(([k, v]) => `<key>${k}</key><string>${safe(v)}</string>`).join('')}</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardErrorPath</key><string>${safe(join(FOLDER, 'log.txt'))}</string>
</dict></plist>
`);
  let trouble;
  for (let n = 0; n < 5; n += 1) { // right after the old one was stopped, macOS may still be busy with it
    trouble = await launchctl('bootstrap', domain, PLIST);
    if (!trouble) return null;
    await new Promise((r) => { setTimeout(r, 700); });
  }
  rmSync(PLIST, { force: true });
  return trouble;
}

const linked = () => { try { return JSON.parse(readFileSync(LINK, 'utf8')); } catch { return null; } };
/** Only the address itself. Your password goes there, so never without encryption, except to this Mac. */
function siteOf(typed) {
  let url;
  try { url = new URL(/^[a-z]+:\/\//i.test(typed) ? typed : `https://${typed}`); } catch { return null; }
  return url.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(url.hostname) ? url.origin : null;
}

/** Gives what went wrong, or null. */
export async function connect([where]) {
  const before = linked();
  if (where === 'stop') {
    await forget();
    if (!before) return 'This Mac isn’t connected to an online Fytmi.';
    await ask(before, 'logout', {}, { tries: 2 }).catch((e) => { if (!e.status) console.log('The site couldn’t be reached, so it still thinks this Mac is logged in. Changing your password there ends that.'); });
    rmSync(FOLDER, { recursive: true, force: true });
    console.log('Done. This Mac doesn’t answer for you any more.');
    return null;
  }
  if (!where && !before) return 'Say which site: ./fit --online --agent https://your-fytmi';
  let site = where ? siteOf(where) : before.site;
  if (!site) return 'That isn’t the address of a site. It starts with https://';
  if (!findClaude()) return 'I can’t find the Claude CLI on this Mac. Install Claude Code, run "claude" once in Terminal to sign in, then try again.';

  // Before anybody types a password: is this a Fytmi, and can it be reached? An address that leads on to the real one is followed here, and only here.
  if (before?.site !== site) {
    const res = await fetch(`${site}/api/welcome`, { signal: AbortSignal.timeout(20000) }).catch(() => null);
    if (!res) return 'Can’t reach the site.';
    const about = await res.json().catch((e) => (e instanceof SyntaxError ? null : { error: 'Can’t reach the site.' }));
    if (about?.app !== 'fytmi' || !about.online) return typeof about?.error === 'string' ? about.error : res.status === 401 || /(^|\.)vercel\.com$/.test(new URL(res.url).hostname) ? 'This address asks for a Vercel login first. Use the site’s main address: in Vercel, open the project and copy the one under Domains.' : res.ok || res.status === 404 ? 'There is no Fytmi at that address.' : `The site answered with error ${res.status}. Try again later.`;
    site = siteOf(new URL(res.url).origin);
    if (!site) return 'That address leads to one that isn’t safe to type a password for. It has to start with https://';
  }

  const { ask: question, close, left } = asker();
  try {
    let link = null;
    if (before?.site === site) link = await ask(before, 'helper/next', { hello: true }, { tries: 2 }).then(() => before, (e) => { if ([401, 403].includes(e.status)) return null; throw e; });
    if (!link) {
      console.log(`Log in to ${site}, with the email and password you use there.`);
      const email = await question('Email: ');
      const password = email && await question('Password (it isn’t shown): ', { secret: true });
      if (!password) return 'Stopped. Nothing was changed.';
      const { cookie } = await ask({ site }, 'login', { email, password });
      link = { site, cookie, email };
      if (left()) { await ask(link, 'logout').catch(() => {}); return 'Stopped. Nothing was changed.'; }
      try { await ask(link, 'helper/link', {}, { tries: 3 }); } catch (e) { await ask(link, 'logout').catch(() => {}); throw e; }
      await forget(); // one that still answers for the login from before
      if (before) await ask(before, 'logout').catch(() => {});
    }
    mkdirSync(FOLDER, { recursive: true, mode: 0o700 });
    writeFileSync(LINK, JSON.stringify(link), { mode: 0o600 });
    console.log(`Connected as ${link.email}. The agent on ${site} now answers from this Mac, while it is on, awake and online.`);
    const wish = await question('Start this by itself whenever you log in to this Mac? It runs in the background. (y/n) ');
    if (wish === null) { console.log(existsSync(PLIST) ? 'Nothing was changed. It goes on answering in the background.' : 'Stopped. To start answering: ./fit --online --agent'); return null; }
    for (const f of ['helper.mjs', 'claude.mjs', 'rpc.mjs']) copyFileSync(join(HERE, f), join(FOLDER, f));
    await forget();
    const yes = /^y/i.test(wish);
    if (yes) {
      const trouble = await always();
      if (!trouble) { console.log('Done. You can close this window. To end it: ./fit --online --agent stop'); return null; }
      console.log(`macOS didn’t allow that (${trouble}), so it runs in this window instead.`);
    }
  } catch (e) { return e.message; } finally { close(); }
  console.log('Answering as long as this window is open. Press Ctrl-C to stop.');
  const abort = new AbortController();
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(s, () => abort.abort()); // a second Ctrl-C ends it at once
  const { help } = await import(pathToFileURL(join(FOLDER, 'helper.mjs')).href); // the copy, so moving the Fytmi folder does no harm
  return help(LINK, { signal: abort.signal, say: (t) => console.log(`${new Date().toLocaleTimeString()}  ${t}`) });
}
