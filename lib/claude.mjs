// Runs the Claude CLI that is signed in on this Mac, for one answer. It uses nothing else of Fytmi, so the helper for the online version
// can take this file along and work on its own.
import { spawn } from 'node:child_process';
import { accessSync, constants, existsSync, mkdirSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { homedir, userInfo } from 'node:os';

export const MODELS = ['opus', 'sonnet', 'haiku'];
export const DEFAULT_MODEL = 'opus';

/** Finds the claude program even when the app was started by double-clicking and has a short PATH. */
export function findClaude() {
  const names = process.env.REPBOOK_CLAUDE ? [process.env.REPBOOK_CLAUDE] : [
    ...(process.env.PATH ?? '').split(delimiter).filter(Boolean).map((d) => join(d, 'claude')),
    join(dirname(process.execPath), 'claude'), join(homedir(), '.local/bin/claude'), join(homedir(), '.claude/local/claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude',
  ];
  for (const n of names) { try { accessSync(n, constants.X_OK); return n; } catch { /* keep looking */ } }
  return null;
}

/** The Node to start a program with. Homebrew takes the folder of the running one away when it updates; then the one it put in its place will do. */
export const node = () => (existsSync(process.execPath) ? process.execPath : 'node');

/** To the CLI, "@/some/file" in a message means: read that file to Claude. Nobody who writes to the agent may reach this Mac's files with that, so no @
    is left in front of a word. It isn't the only lock: the setting below switches it off altogether. An email address and a link stay as they are. */
const plain = (prompt) => prompt.replace(/(^|[^\p{L}\p{M}\p{N}._%+/-])@+(?=\S)/gu, '$1@ ');

/**
 * `tools` is the program that gives Claude its tools: {command, args, env}. `cwd` is an empty folder, so the CLI picks up no project files.
 * Calls onText(more), onTool(name) and onUsed() when a tool has answered. Never throws.
 * Gives {text, result, end, why}, where end is 'done', 'stopped', 'timeout', 'missing', 'signin', 'limit' or 'error'.
 */
export async function runClaude({ prompt, rules, tools, cwd, signal, timeout = 180000, model = DEFAULT_MODEL, onText = () => {}, onTool = () => {}, onUsed = () => {} }) {
  const bin = findClaude();
  if (!bin) return { text: '', result: '', end: 'missing', why: '' };
  mkdirSync(cwd, { recursive: true });
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE(?!_CONFIG_DIR)|ANTHROPIC_|MCP_)/.test(k)));
  env.PATH = [dirname(process.execPath), dirname(bin), env.PATH].filter(Boolean).join(delimiter);
  env.CLAUDE_CODE_DISABLE_ATTACHMENTS = '1';
  env.USER ??= userInfo().username; // the CLI finds its login in the keychain by this, and not everything that starts a program sets it
  const child = spawn(bin, [
    '-p', '--output-format', 'stream-json', '--include-partial-messages', '--verbose', '--no-session-persistence',
    '--model', MODELS.includes(model) ? model : DEFAULT_MODEL, '--effort', 'low', '--system-prompt', rules,
    '--mcp-config', JSON.stringify({ mcpServers: { repbook: { type: 'stdio', ...tools } } }), '--strict-mcp-config', '--setting-sources', '', '--tools', '', '--allowedTools', 'mcp__repbook', '--permission-mode', 'dontAsk', '--disable-slash-commands',
  ], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });

  let text = '';
  let errorText = '';
  let result = null;
  let stopped = false;
  const say = (more) => { text += more; onText(more); };
  // Asks it to stop, then insists. Without that, a program that ignores it would keep the agent busy for good.
  let insist = null;
  const end = () => { child.kill('SIGTERM'); insist ??= setTimeout(() => child.kill('SIGKILL'), 2000); };
  // Something it started may still hold the pipes open after it has gone.
  child.on('exit', () => { clearTimeout(insist); insist = setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); }, 2000); });
  const stop = () => { stopped = true; end(); };
  if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(() => { errorText = 'timeout'; end(); }, timeout);

  const onLine = (line) => {
    let m;
    try { m = JSON.parse(line); } catch { return; }
    if (m?.type === 'stream_event') {
      const e = { content_block: {}, delta: {}, ...m.event };
      if (e.type === 'content_block_start' && e.content_block.type === 'text' && text && !text.endsWith('\n')) say('\n\n');
      if (e.type === 'content_block_delta' && e.delta.type === 'text_delta') say(e.delta.text);
      if (e.type === 'content_block_start' && e.content_block.type === 'tool_use') onTool(e.content_block.name);
    } else if (m?.type === 'user') onUsed();
    else if (m?.type === 'result') result = m;
  };
  let buffer = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    buffer += chunk;
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) { onLine(buffer.slice(0, i)); buffer = buffer.slice(i + 1); }
  });
  child.stderr.setEncoding('utf8').on('data', (c) => { errorText = (errorText + c).slice(-2000); });
  child.stdin.on('error', () => {});
  child.stdin.end(plain(prompt));

  const code = await new Promise((resolve) => { child.on('error', (e) => { errorText = e.message; resolve(-1); }); child.on('close', resolve); });
  clearTimeout(timer);
  clearTimeout(insist);
  signal?.removeEventListener('abort', stop);
  if (buffer) onLine(buffer);

  const why = `${result?.result ?? ''} ${errorText}`;
  const kind = () => {
    if (stopped) return 'stopped';
    if (code === 0 && result && !result.is_error) return 'done';
    if (/timeout/.test(why)) return 'timeout';
    if (/log ?in|logged|authenticat|\b401\b|oauth|api key/i.test(why)) return 'signin';
    if (/limit|\b429\b|overloaded|\b529\b/i.test(why)) return 'limit';
    console.error('Agent failed:', code, why.slice(0, 600));
    return 'error';
  };
  return { text: text.trim(), end: kind(), result: String(result?.result ?? '').trim(), why };
}
