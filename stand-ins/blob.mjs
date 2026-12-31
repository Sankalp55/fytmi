// A stand-in for a PRIVATE Vercel Blob store, for tests. Plain Node, no dependencies, this Mac only.
// The real @vercel/blob SDK (3.0.1) can put, get, head, list and del against it.
//
//   const blob = await start();                 // or start(4600); 0 or nothing picks a free port
//   Object.assign(process.env, blob.env);       // or spawn(..., { env: { ...process.env, ...blob.env } })
//   ...
//   await blob.close();
//
// Writes, head, list and del follow VERCEL_BLOB_API_URL. Reads do not: get(pathname) always goes to
// https://<store>.private.blob.vercel-storage.com. So either read by URL, get(`${origin}/${pathname}`), which the SDK
// allows when the origin is the one in VERCEL_BLOB_API_URL, or call redirectReads() in the process under test.
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';

const STORE = 'fakestore';
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
// Looks like a Vercel OIDC token that is still valid, so the SDK uses it and never tries to refresh it over the network.
const OIDC = `${b64({ alg: 'none' })}.${b64({ sub: 'fake', exp: 4102444800 })}.fake`;
const RW = `vercel_blob_rw_${STORE}_fakesecret`;
const TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', txt: 'text/plain', json: 'application/json' };

export async function start(port = 0) {
  /** pathname -> { body: Buffer, contentType, cacheControl, etag, uploadedAt: Date } */
  const files = new Map();
  /** Every request, oldest first: { op: 'put' | 'read' | 'head' | 'list' | 'del', pathname?, count? } */
  const calls = [];
  const fake = { files, calls, fail: null };
  let origin = '';

  const meta = (pathname, f) => ({
    url: `${origin}/${encodeURI(pathname)}`, downloadUrl: `${origin}/${encodeURI(pathname)}?download=1`, pathname, size: f.body.length,
    contentType: f.contentType, contentDisposition: `inline; filename="${pathname.split('/').pop()}"`, cacheControl: f.cacheControl,
    uploadedAt: f.uploadedAt.toISOString(), etag: f.etag,
  });
  /** The API takes a full URL or a bare pathname. */
  const nameOf = (v) => (/^https?:\/\//.test(v) ? decodeURIComponent(new URL(v).pathname.slice(1)) : v);

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const h = req.headers;
    const url = new URL(req.url, origin);
    const json = (status, v) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
    const no = (status, code, message = code) => json(status, { error: { code, message } });

    if (fake.fail) return no(fake.fail.status ?? 403, fake.fail.code ?? 'store_suspended', fake.fail.message);
    if (![`Bearer ${OIDC}`, `Bearer ${RW}`].includes(h.authorization)) return no(403, 'forbidden');

    if (!url.pathname.startsWith('/api/blob')) { // a read: https://<store>.private.blob.vercel-storage.com/<pathname>
      const pathname = decodeURIComponent(url.pathname.slice(1));
      const f = files.get(pathname);
      calls.push({ op: 'read', pathname });
      if (!f) return no(404, 'not_found');
      const head = { etag: f.etag, 'cache-control': f.cacheControl, 'last-modified': f.uploadedAt.toUTCString() };
      if (h['if-none-match'] === f.etag) { res.writeHead(304, head); return res.end(); }
      res.writeHead(200, { ...head, 'content-type': f.contentType, 'content-length': f.body.length, 'content-disposition': meta(pathname, f).contentDisposition });
      return res.end(f.body);
    }

    const path = url.pathname.slice('/api/blob'.length).replace(/\/$/, '');
    const q = url.searchParams;
    if (h['x-vercel-blob-store-id'] !== STORE) return no(404, 'store_not_found');

    if (req.method === 'PUT' && path === '' && !q.has('fromUrl')) {
      let pathname = q.get('pathname');
      if (h['x-vercel-blob-access'] !== 'private') return no(400, 'bad_request', 'This is a private store. Use access: "private".');
      const ext = /\.([^./]+)$/.exec(pathname)?.[1] ?? '';
      if (h['x-add-random-suffix'] === '1') pathname = `${ext ? pathname.slice(0, -ext.length - 1) : pathname}-${randomBytes(15).toString('hex')}${ext && `.${ext}`}`;
      const old = files.get(pathname);
      if (h['x-if-match'] && old?.etag !== h['x-if-match']) return no(412, 'precondition_failed');
      if (old && h['x-allow-overwrite'] !== '1') return no(400, 'bad_request', 'This blob already exists. Use allowOverwrite: true to replace it.');
      const age = Number(h['x-cache-control-max-age'] ?? 2592000);
      if (age < 60) return no(400, 'bad_request', 'cacheControlMaxAge must be at least 60.');
      const f = { body, contentType: h['x-content-type'] ?? TYPES[ext.toLowerCase()] ?? 'application/octet-stream', cacheControl: `private, max-age=${age}`, etag: `"${createHash('md5').update(body).digest('hex')}"`, uploadedAt: new Date() };
      files.set(pathname, f);
      calls.push({ op: 'put', pathname });
      return json(200, meta(pathname, f));
    }
    if (req.method === 'POST' && path === '/delete') {
      const names = JSON.parse(body).urls.map(nameOf);
      if (names.length > 1000) return no(400, 'bad_request', 'At most 1000 blobs per request.');
      if (h['x-if-match'] && files.get(names[0])?.etag !== h['x-if-match']) return no(412, 'precondition_failed');
      calls.push({ op: 'del', count: names.length });
      for (const n of names) files.delete(n); // one that is already gone is fine
      return json(200, null);
    }
    if (req.method === 'GET' && path === '' && q.has('url')) {
      const pathname = nameOf(q.get('url'));
      calls.push({ op: 'head', pathname });
      return files.has(pathname) ? json(200, meta(pathname, files.get(pathname))) : no(404, 'not_found');
    }
    if (req.method === 'GET' && path === '') {
      const prefix = q.get('prefix') ?? '';
      calls.push({ op: 'list', pathname: prefix });
      const all = [...files.keys()].filter((n) => n.startsWith(prefix) && n > (q.get('cursor') ?? '')).sort();
      const page = all.slice(0, Math.min(Number(q.get('limit') ?? 1000), 1000));
      const hasMore = all.length > page.length;
      return json(200, { blobs: page.map((n) => meta(n, files.get(n))), hasMore, ...(hasMore && { cursor: page.at(-1) }) });
    }
    return no(400, 'bad_request', `The stand-in doesn't know ${req.method} ${req.url}`); // copy, rename, multipart, signed URLs
  });

  await new Promise((ok, bad) => server.once('error', bad).listen(port, '127.0.0.1', ok));
  origin = `http://127.0.0.1:${server.address().port}`;
  const both = { VERCEL_BLOB_API_URL: `${origin}/api/blob`, VERCEL_BLOB_RETRIES: '0' };
  return Object.assign(fake, {
    url: origin,
    /** As on Vercel after connecting a store: a store id and an OIDC token. */
    env: { ...both, BLOB_STORE_ID: `store_${STORE}`, VERCEL_OIDC_TOKEN: OIDC },
    /** As with "Add a read-write token env var to this connection" and no OIDC. */
    envToken: { ...both, BLOB_READ_WRITE_TOKEN: RW },
    close: () => new Promise((ok) => { server.close(ok); server.closeAllConnections(); }),
  });
}

/** Sends reads of the real blob host to the stand-in, for code that calls get() with a pathname. Returns the undo. */
export function redirectReads(origin = new URL(process.env.VERCEL_BLOB_API_URL).origin) {
  const real = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const u = typeof input === 'string' || input instanceof URL ? new URL(input) : null;
    return u?.hostname.endsWith('.blob.vercel-storage.com') ? real(origin + u.pathname + u.search, init) : real(input, init);
  };
  return () => { globalThis.fetch = real; };
}
