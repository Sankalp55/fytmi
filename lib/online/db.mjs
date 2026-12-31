// The online database. Everything that has to be shared between function instances is in it.
import pg from 'pg';
import { attachDatabasePool } from '@vercel/functions';
import { InputError } from '../store.mjs';
import { TABLES } from './accounts.mjs';

const WHOLE = 20; // Postgres's name for bigint, which pg gives back as text. Times in milliseconds fit in a number.
/** The connection broke, or the database was still waking up. Nothing is wrong with what was asked. */
const CODES = new Set(['57P01', '57P02', '57P03', '08000', '08001', '08003', '08004', '08006', '08P01', 'ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN']);
const broken = (e) => CODES.has(e.code) || /Connection terminated|not queryable|Query read timeout|timeout exceeded when trying to connect|Couldn't connect to compute node/i.test(e.message ?? '');

/** `patience` is how long one question may take. A connection can go silent without closing, and then nobody would ever hear of it. */
export function openDatabase(address, { patience = 20000 } = {}) {
  const url = new URL(address);
  // For pg these mean the same as verify-full, but it warns that they won't for ever. This says outright: check who answers.
  if (['require', 'prefer', 'verify-ca'].includes(url.searchParams.get('sslmode'))) url.searchParams.set('sslmode', 'verify-full');
  const pool = new pg.Pool({
    connectionString: url.href, max: 3, idleTimeoutMillis: 1000, connectionTimeoutMillis: 15000, query_timeout: patience,
    types: { getTypeParser: (type, format) => (type === WHOLE ? Number : pg.types.getTypeParser(type, format)) },
  });
  pool.on('error', (e) => console.error('Database connection:', e.message)); // one that was resting. The next question opens another
  attachDatabasePool(pool); // closes what is resting before Vercel puts the instance to sleep. Does nothing anywhere else

  /** Asks again after a broken connection, so each statement has to be one that may run twice. */
  const ask = async (sql, args) => {
    for (let again = 1; ; again += 1) {
      try { return await pool.query(sql, args); } catch (e) {
        if (broken(e) && again < 5) { await new Promise((r) => { setTimeout(r, 100 * 2 ** (again - 1) + Math.random() * 100); }); continue; }
        // Everything refers to the account, so it was deleted while this was on its way.
        if (e.code === '23503') throw Object.assign(new InputError('Log in to open your log.'), { status: 401 });
        if (e.code === '53000') { console.error(e); throw Object.assign(new InputError('Fytmi has used up its free database allowance for this month, so your log can’t be opened now. It is still there.'), { status: 503 }); }
        if (/project size limit/.test(e.message ?? '')) { console.error(e); throw Object.assign(new InputError('The database is full, so this wasn’t saved. Tell whoever runs this site.'), { status: 503 }); }
        if (broken(e)) { console.error(e); throw Object.assign(new InputError('The database isn’t answering. Try again in a moment.'), { status: 503 }); }
        throw e;
      }
    }
  };
  /** The tables, made the first time, one instance at a time: two making the same table at once would fail. Sent as one, it all happens or none of it. */
  let made = null;
  const ready = () => (made ??= (async () => {
    if (!(await ask("SELECT to_regclass('tries') AS last")).rows[0].last) await ask(`SELECT pg_advisory_xact_lock(7234119); ${TABLES}`);
  })().catch((e) => { made = null; throw e; }));
  return {
    async q(sql, args = []) { await ready(); return ask(sql, args); },
    close: () => pool.end(),
  };
}
