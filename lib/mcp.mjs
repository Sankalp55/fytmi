// Hands the agent its tools: a small MCP server over stdin/stdout. The tools themselves are in tools.mjs.
import { readFileSync } from 'node:fs';
import { serve } from './rpc.mjs';
import { Store } from './store.mjs';
import { useTool, asText, toolList } from './tools.mjs';

const store = new Store(process.env.REPBOOK_DIR, { source: 'agent', turn: process.env.REPBOOK_TURN || null,
  // The moment they wrote, so something said just before midnight stays on that day.
  now: () => new Date(process.env.REPBOOK_NOW || Date.now()) });

serve({
  tools: toolList(),
  call(name, input) {
    const result = useTool(store, name, input);
    const picture = result?.look ? [{ type: 'image', data: readFileSync(store.photoPath(result.look)).toString('base64'), mimeType: 'image/jpeg' }] : [];
    return { content: [...picture, { type: 'text', text: result?.look ? JSON.stringify(result.about) : asText(result) }] };
  },
  onClose: () => store.close(),
});
