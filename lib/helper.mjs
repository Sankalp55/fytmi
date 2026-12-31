// The Mac's half of the online agent (lib/online/macs.mjs is the site's half). It keeps asking your online Fytmi whether you wrote something,
// and lets the Claude CLI that is signed in on this Mac answer. It opens nothing on this Mac to the outside: every question goes out from here.
// Claude gets no files, no shell and no web here either, only Fytmi's own tools, and the site is what carries those out.
//   ./fit --online --agent https://your-fytmi     connects this Mac and starts this
// It needs only claude.mjs and rpc.mjs next to it, because ./fit can put a copy where it doesn't matter what happens to the Fytmi folder.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { node, runClaude } from './claude.mjs';
import { serve } from './rpc.mjs';

const SELF = fileURLToPath(import.meta.url);
const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });

/** Asks the site something. `link` is {site, cookie}. After a broken connection it asks again, `tries` times in all, with exactly the same words. Once `signal` says stop, no more. */
export async function ask(link, what, body, { tries = 1, timeout = 20000, signal } = {}) {
  for (let n = 1; ; n += 1) {
    let trouble;
    try {
      const res = await fetch(`${link.site}/api/${what}`, {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(timeout), body: JSON.stringify(body ?? {}),
        headers: { 'content-type': 'application/json', 'x-repbook': '1', ...(link.cookie && { cookie: link.cookie }) },
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data) return { data, cookie: res.headers.getSetCookie()[0]?.split(';')[0] };
      // Without words from Fytmi itself it is something in between, like Vercel holding a visitor up, and that passes.
      trouble = Object.assign(new Error(typeof data?.error === 'string' ? data.error : inBetween(res)), { status: typeof data?.error === 'string' ? res.status : 0 });
    } catch (e) { trouble = Object.assign(new Error('Can’t reach the site.', { cause: e }), { status: 0 }); }
    if ((trouble.status > 0 && trouble.status < 500) || n >= tries || signal?.aborted) throw trouble;
    await wait(Math.min(8000, 500 * 2 ** (n - 1)), signal);
  }
}

const inBetween = (res) => {
  const to = res.headers.get('location') ?? '';
  // On Vercel only the main address is open to everybody.
  if (res.status === 401 || /^https:\/\/vercel\.com\//.test(to)) return 'This address asks for a Vercel login first. Use the site’s main address: in Vercel, open the project and copy the one under Domains.';
  return to ? `This address leads to another one: ${to}` : `The site answered with error ${res.status}.`;
};

/** One message, from the question to the end of the answer. */
async function answer(link, file, job, signal) {
  // It goes into the CLI's settings, which fill in things like ${HOME}. So it can only be a number.
  if (!/^[0-9a-f-]{36}$/.test(job.id)) throw new Error('The site sent something this Mac doesn’t understand.');
  const dir = mkdtempSync(join(tmpdir(), 'fytmi-agent-'));
  const abort = new AbortController();
  const stop = () => abort.abort();
  signal?.addEventListener('abort', stop, { once: true });
  const now = { id: job.id, said: '', steps: [] };
  let going = true;
  // Tells the site how far it is. Also when there is nothing new, because that is how the site knows this Mac is still there.
  const telling = (async () => {
    let [told, at] = ['', 0];
    while (going) {
      const news = JSON.stringify(now);
      if (news !== told || Date.now() - at > 1500) {
        [told, at] = [news, Date.now()];
        const r = await ask(link, 'helper/say', { ...now, said: now.said.replace(/[\uD800-\uDBFF]$/, '') }, { timeout: 10000 }).catch(() => null); // the next one says it all again
        if (r?.data.stop) { stop(); return; }
      }
      await pause(250);
    }
  })();
  try {
    const tools = join(dir, 'tools.json');
    writeFileSync(tools, JSON.stringify(job.tools), { mode: 0o600 });
    const { end, text, result } = await runClaude({
      prompt: job.prompt, rules: job.rules, model: job.model, signal: abort.signal, cwd: join(dir, 'empty'),
      // Whoever looks at the list of running programs can see these, so the login itself isn't among them.
      tools: { command: node(), args: ['--disable-warning=ExperimentalWarning', SELF, 'tools'], env: { FYTMI_LINK: file, FYTMI_TOOLS: tools, FYTMI_JOB: job.id } },
      onText: (more) => { now.said += more; }, onTool: (name) => { now.steps.push(name); },
    });
    going = false;
    await telling;
    await ask(link, 'helper/done', { id: job.id, end, text, result }, { tries: 8, signal });
  } finally {
    going = false;
    signal?.removeEventListener('abort', stop);
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Answers until `signal` says stop, or until this Mac is no longer the one that answers. Then it gives the reason. */
export async function help(file, { signal, say = () => {} } = {}) {
  let link;
  try { link = JSON.parse(readFileSync(file, 'utf8')); } catch { return 'This Mac’s login can’t be read.'; }
  let take = randomUUID();
  let helloed = 0;
  let trouble = 0;
  while (!signal?.aborted) {
    try {
      const hello = Date.now() - helloed > 12 * 3600000; // now and then the site has to hear from it, or its login ends after 30 days
      const { data } = await ask(link, 'helper/next', { take, hello });
      if (hello) helloed = Date.now();
      if (trouble) say('Connected again.');
      trouble = 0;
      if (data.job) {
        take = randomUUID();
        say('Answering a message.');
        await answer(link, file, data.job, signal);
        continue;
      }
      await wait(data.wait ?? 10000, signal);
    } catch (e) {
      if ([401, 403].includes(e.status)) return e.message;
      if (!trouble) say(e.message);
      trouble += 1;
      await wait(Math.min(10000, 2000 * 2 ** Math.min(trouble, 5)), signal); // sooner than the site gives up on this Mac
    }
  }
  return null;
}
const wait = (ms, signal) => new Promise((ok) => {
  if (signal?.aborted) { ok(); return; }
  const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); ok(); };
  const timer = setTimeout(done, ms);
  signal?.addEventListener('abort', done, { once: true });
});

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(SELF)) { // started by itself, not by ./fit
  if (process.argv[2] === 'tools') {
    // What the Claude CLI starts to get its tools. It passes each one on to the site.
    const link = JSON.parse(readFileSync(process.env.FYTMI_LINK, 'utf8'));
    serve({
      tools: JSON.parse(readFileSync(process.env.FYTMI_TOOLS, 'utf8')),
      async call(name, input) {
        try { return (await ask(link, 'helper/tool', { id: process.env.FYTMI_JOB, once: randomUUID(), name, input }, { tries: 4, timeout: 40000 })).data; } catch (e) {
          throw new Error(e.status ? e.message : 'The site couldn’t be reached, so it isn’t certain whether this was saved. Look it up before you try again.');
        }
      },
    });
  } else {
    const abort = new AbortController();
    for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => abort.abort());
    const why = await help(process.argv[2], { signal: abort.signal, say: (t) => console.error(new Date().toISOString(), t) });
    if (why) console.error(new Date().toISOString(), `${why} To connect this Mac again: ./fit --online --agent`);
    process.exit(0); // on purpose, so macOS doesn't start it again
  }
}
