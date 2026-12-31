// Stands in for Vercel's Runtime Cache: what one copy of the app writes down, the other can read.
import { createServer } from 'node:http';

export async function start() {
  const kept = new Map();
  const calls = [];
  const fake = { kept, calls, forgetful: false };
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    calls.push(req.method);
    if (req.method === 'POST') {
      kept.set(req.url, { body, until: Date.now() + 1000 * Number(req.headers['x-vercel-revalidate'] ?? 3600) });
      return res.writeHead(200).end('{}');
    }
    const it = kept.get(req.url);
    if (!it || it.until < Date.now() || fake.forgetful) return res.writeHead(404).end();
    return res.writeHead(200, { 'content-type': 'application/json', 'x-vercel-cache-state': 'fresh' }).end(it.body);
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  fake.env = { RUNTIME_CACHE_ENDPOINT: `http://127.0.0.1:${server.address().port}/`, RUNTIME_CACHE_HEADERS: '{}' };
  fake.close = () => new Promise((r) => { server.close(r); server.closeAllConnections(); });
  return fake;
}
