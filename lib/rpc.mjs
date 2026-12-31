// The part of an MCP server that has nothing to do with Fytmi: questions come in on stdin, one a line, and the answers go out on stdout.
import { createInterface } from 'node:readline';

/** `tools` is what tools/list shows. `call(name, input)` gives {content, isError}, now or later. One after the other: they change the same log. */
export function serve({ tools, call, onClose = () => {} }) {
  const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);
  const no = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });
  async function handle(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { return no(null, -32700, 'Not valid JSON'); }
    if (msg == null || typeof msg !== 'object') return no(null, -32600, 'Not a request');
    const { id, method, params } = msg;
    if (id === undefined) return undefined;
    const ok = (result) => send({ jsonrpc: '2.0', id, result });
    if (method === 'initialize') return ok({ protocolVersion: params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'repbook', version: '1.0.0' } });
    if (method === 'ping') return ok({});
    if (method === 'tools/list') return ok({ tools });
    if (method === 'tools/call') {
      try { return ok(await call(String(params?.name ?? ''), params?.arguments)); } catch (e) { return ok({ content: [{ type: 'text', text: e.message }], isError: true }); }
    }
    return no(id, -32601, `Unknown method ${method}`);
  }
  let last = Promise.resolve();
  createInterface({ input: process.stdin })
    .on('line', (line) => { if (line.trim()) last = last.then(() => handle(line)); })
    .on('close', () => { last.then(onClose); }); // then it ends by itself, once the last answer is out
  process.stdout.on('error', () => process.exit(0));
}
