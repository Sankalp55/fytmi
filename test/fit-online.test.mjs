// The password reset that whoever runs the online version can do from their own computer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findPostgres, start } from '../stand-ins/postgres.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const why = !findPostgres() ? 'Postgres isn’t installed' : !existsSync(join(ROOT, 'node_modules', 'pg')) ? 'run npm install first' : false;
const fit = (args, typed) => new Promise((ok) => {
  const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'fit'), ...args], { env: { PATH: process.env.PATH, HOME: '/nowhere' } });
  let said = '';
  for (const s of [p.stdout, p.stderr]) s.setEncoding('utf8').on('data', (t) => { said += t; });
  p.on('close', (code) => ok({ code, said }));
  p.stdin.end(typed);
});

test('./fit --online --password sets a new one and logs them out everywhere', { skip: why }, async () => {
  const [{ openDatabase }, { OnlineAccounts }] = await Promise.all([import('../lib/online/db.mjs'), import('../lib/online/accounts.mjs')]);
  const pg = await start();
  const db = openDatabase(pg.url);
  try {
    const a = new OnlineAccounts(db, { invite: 'kiteriver42' });
    const { id } = await a.signUp({ email: 'asha@example.test', password: 'marble kettle orbit', invite: 'kiteriver42' }, 'here');
    const token = await a.open(id);
    const [short, nobody, notOne] = await Promise.all([fit(['--online', '--password', 'asha@example.test'], `${pg.url}\nshort\n`), fit(['--online', '--password', 'ben@example.test'], `${pg.url}\ncopper lantern field\n`), fit(['--online', '--password', 'asha@example.test'], 'hello\ncopper lantern field\n')]);
    for (const [r, says] of [[short, /at least 8/], [nobody, /no account/], [notOne, /postgresql:\/\//]]) { assert.equal(r.code, 1, r.said); assert.match(r.said, says); assert.doesNotMatch(r.said, /at \w+ \(|127\.0\.0\.1/); }
    assert.ok(await a.who(token), 'nothing changed yet');
    const done = await fit(['--online', '--password', 'Asha@example.test'], `psql '${pg.url}'\ncopper lantern field\n`);
    assert.equal(done.code, 0, done.said);
    assert.doesNotMatch(done.said, /copper lantern|127\.0\.0\.1/);
    assert.equal(await a.who(token), null);
    await a.logIn({ email: 'asha@example.test', password: 'copper lantern field' }, 'here');
  } finally { await db.close(); await pg.close(); }
});
