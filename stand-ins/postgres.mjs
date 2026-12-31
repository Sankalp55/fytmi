// A throwaway Postgres on this Mac for the tests, in place of the online one. Needs Postgres installed (brew install postgresql).
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { delimiter, join } from 'node:path';

/** The folder that holds initdb and postgres, or null when Postgres isn't installed. */
export function findPostgres() {
  const places = [...(process.env.PATH ?? '').split(delimiter), '/opt/homebrew/bin', '/usr/local/bin', '/usr/lib/postgresql/17/bin', '/usr/lib/postgresql/16/bin'];
  return places.find((p) => p && existsSync(join(p, 'initdb')) && existsSync(join(p, 'postgres'))) ?? null;
}
const freePort = () => new Promise((ok, no) => { const s = createServer().on('error', no).listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });

export async function start() {
  const bin = findPostgres();
  if (!bin) throw new Error('Postgres isn’t installed on this computer.');
  const dir = mkdtempSync('/tmp/fytmi-pg-'); // short, because the path of its socket may not be longer than about 100 characters
  const data = join(dir, 'data');
  execFileSync(join(bin, 'initdb'), ['-D', data, '-U', 'fytmi', '-A', 'trust', '-E', 'UTF8', '--locale=C', '--no-sync'], { stdio: 'pipe' });
  const port = await freePort();
  const server = spawn(join(bin, 'postgres'), ['-D', data, '-p', String(port), '-h', '127.0.0.1', '-k', dir, '-c', 'fsync=off', '-c', 'full_page_writes=off', '-c', 'max_connections=60'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let said = '';
  await new Promise((ok, no) => {
    server.stderr.setEncoding('utf8').on('data', (t) => { said += t; if (/ready to accept connections/.test(said)) ok(); });
    server.once('exit', () => no(new Error(`Postgres didn’t start: ${said.slice(-800)}`)));
  });
  return {
    url: `postgresql://fytmi@127.0.0.1:${port}/postgres`,
    pid: server.pid,
    async close() {
      if (server.exitCode === null) { server.kill('SIGQUIT'); await new Promise((r) => { server.once('exit', r); }); }
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
