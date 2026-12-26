'use strict';
// Claude reads hook stdout as context, so only SessionStart context belongs there.
// Nothing here may block Claude, so every path exits 0 and every wait is bounded.
// Wire: apps/engine/contracts/hook-protocol.ts.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const HOOK_POST_MAX_BYTES = 256 * 1024;
// PostToolUse and PostToolUseFailure are read up to the 4 MiB cap and cut down by allow-list; see plan T4.1 review rulings
const POST_TOOL_USE_MAX_STDIN_BYTES = 4 * 1024 * 1024;
// see plan T4.1 review rulings (allow-list)
const POST_TOOL_USE_FIELDS = [
  'hook_event_name',
  'session_id',
  'transcript_path',
  'cwd',
  'tool_name',
  'tool_use_id',
  'agent_id',
];
const POST_TOOL_USE_EVENTS = new Set(['PostToolUse', 'PostToolUseFailure']);
const POST_TOOL_USE_INPUT_FIELDS = new Map([
  ['Bash', ['command']],
  ['Edit', ['file_path']],
  ['Write', ['file_path']],
  ['MultiEdit', ['file_path']],
  ['NotebookEdit', ['notebook_path']],
]);
const STDIN_MS = 2000;
const POST_MS = 1500;
const STATUS_POST_MS = 300;
const USER_STATUS_LINE_MS = 5000;

const envValue = (env, name) => {
  const v = env[name];
  // An unexpanded ${...} placeholder is a config template, never a real token or endpoint.
  return v && !v.startsWith('${') ? v : null;
};

function readStdin(maxBytes, ms = STDIN_MS) {
  return new Promise((resolve) => {
    const chunks = [];
    let bytes = 0;
    let overflow = false;
    const finish = () => {
      clearTimeout(timer);
      resolve({ text: Buffer.concat(chunks).toString('utf8'), overflow });
    };
    const timer = setTimeout(finish, ms);
    process.stdin.on('data', (c) => {
      bytes += c.length;
      if (bytes > maxBytes) {
        overflow = true;
        finish();
        return;
      }
      chunks.push(c);
    });
    process.stdin.on('end', finish);
    process.stdin.on('error', finish);
  });
}

function parseObject(text) {
  // Claude always sends JSON; a line that is not still gets the user's status line, just no post.
  try {
    const v = JSON.parse(text);
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

function pick(source, keys) {
  const out = {};
  for (const key of keys) if (source[key] !== undefined) out[key] = source[key];
  return out;
}

function forwardable(event, payload) {
  if (!POST_TOOL_USE_EVENTS.has(event)) return payload;
  const name = typeof payload.tool_name === 'string' ? payload.tool_name : '';
  const out = { ...pick(payload, POST_TOOL_USE_FIELDS), hook_event_name: event };
  if (name.startsWith('mcp__')) return out;
  const input =
    payload.tool_input !== null && typeof payload.tool_input === 'object' ? payload.tool_input : {};
  return { ...out, tool_input: pickStrings(input, POST_TOOL_USE_INPUT_FIELDS.get(name) ?? []) };
}

function pickStrings(source, keys) {
  const out = {};
  for (const key of keys) if (typeof source[key] === 'string') out[key] = source[key];
  return out;
}

function post(endpoint, token, event, payload, ms) {
  return request(endpoint, { conduitHook: 1, token, event, payload }, ms);
}

function request(endpoint, message, ms) {
  const line = JSON.stringify(message);
  if (Buffer.byteLength(line, 'utf8') > HOOK_POST_MAX_BYTES) return Promise.resolve();
  return new Promise((resolve) => {
    const socket = net.connect(endpoint);
    let got = '';
    let timer = null;
    const done = () => {
      clearTimeout(timer);
      socket.destroy();
      resolve();
    };
    timer = setTimeout(done, ms);
    socket.setEncoding('utf8');
    socket.on('connect', () => socket.write(`${line}\n`));
    socket.on('data', (chunk) => {
      got += chunk;
      const end = got.indexOf('\n');
      if (end >= 0 || got.length > 4096) {
        resolve(end >= 0 && end <= 4096 ? parseObject(got.slice(0, end)) : undefined);
        done();
      }
    });
    socket.on('error', done);
    socket.on('close', done);
  });
}

async function hook(event, env) {
  const endpoint = envValue(env, 'CONDUIT_MCP_ENDPOINT');
  const token = envValue(env, 'CONDUIT_SESSION_TOKEN');
  if (!endpoint || !token || !event) return;
  const max = POST_TOOL_USE_EVENTS.has(event) ? POST_TOOL_USE_MAX_STDIN_BYTES : HOOK_POST_MAX_BYTES;
  const { text, overflow } = await readStdin(max);
  // Nothing to forward: an oversized or non-JSON payload is dropped, since stderr is not allowed.
  if (overflow) return;
  const payload = parseObject(text);
  if (payload === null) return;
  await post(endpoint, token, event, forwardable(event, payload), POST_MS);
}

async function sessionContext(cli, mode, env) {
  const token = envValue(env, 'CONDUIT_SESSION_TOKEN');
  const endpoint = envValue(env, 'CONDUIT_MCP_ENDPOINT');
  if (!token || !endpoint || (cli !== 'claude' && cli !== 'codex')) return;
  const launched = cli === 'claude' && env.CONDUIT_CLAUDE_LAUNCH === '1';
  if ((mode === 'global' && launched) || (mode === 'launch' && !launched)) return;
  if (mode !== 'global' && mode !== 'launch') return;

  const deadline = performance.now() + 1000;
  const { text, overflow } = await readStdin(HOOK_POST_MAX_BYTES, 1000);
  const payload = !overflow && parseObject(text);
  if (payload?.hook_event_name !== 'SessionStart') return;
  const { source, session_id: conversationId } = payload;
  const ms = deadline - performance.now();
  if (ms <= 0) return;
  if (source !== 'startup' && source !== 'resume' && source !== 'compact') {
    // Claude's /clear still feeds the transcript observer.
    if (mode === 'launch' && source === 'clear') {
      await post(endpoint, token, 'SessionStart', payload, ms);
    }
    return;
  }
  if (typeof conversationId !== 'string' || !conversationId || conversationId.length > 128) return;

  const reply = await request(
    endpoint,
    { conduitHook: 2, token, event: 'session-context', cli, source, mode, conversationId, payload },
    ms,
  );
  const context = reply?.context;
  if (reply?.conduitHook !== 2 || typeof context !== 'string' || !context || context.length > 600)
    return;
  const output = {
    hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: context },
  };
  return new Promise((resolve) => process.stdout.write(`${JSON.stringify(output)}\n`, resolve));
}

function statusLineCommand(projectDir, configDir) {
  const files = [
    ...(projectDir
      ? [
          path.join(projectDir, '.claude', 'settings.local.json'),
          path.join(projectDir, '.claude', 'settings.json'),
        ]
      : []),
    path.join(configDir, 'settings.json'),
  ];
  for (const file of files) {
    const command = commandOf(readJson(file));
    if (command) return command;
  }
  return null;
}

// Mirrors readUserStatusLine in apps/engine/agents/claude-user-status-line.ts; keep the two in step.
function commandOf(settings) {
  const sl = settings?.statusLine;
  if (sl?.type !== 'command') return null;
  if (typeof sl.command !== 'string' || sl.command === '') return null;
  if (sl.command.includes('conduit-hook.cjs')) return null;
  return sl.command;
}

function readJson(file) {
  try {
    return parseObject(fs.readFileSync(file, 'utf8'));
  } catch {
    // Most layers are absent in practice; an unreadable one must not stop the next from applying.
    return null;
  }
}

// see docs/plans/2026-11-13-scheduler-auto-resume.plan.md "Amendments after review" (C)
// A bare `bash` on Windows PATH can be WSL's launcher, so without a Git Bash there is no shell.
function statusLineShell(platform, env, command) {
  if (platform === 'win32') {
    const bash = env.CONDUIT_GIT_BASH || env.CLAUDE_CODE_GIT_BASH_PATH;
    return bash ? { file: bash, args: ['-c', command] } : null;
  }
  return { file: '/bin/sh', args: ['-c', command] };
}

function runUserStatusLine(input, text, platform, env) {
  const projectDir = input?.workspace?.project_dir || input?.cwd || null;
  const configDir = env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const command = statusLineCommand(typeof projectDir === 'string' ? projectDir : null, configDir);
  const shell = command ? statusLineShell(platform, env, command) : null;
  if (!shell) return Promise.resolve(Buffer.alloc(0));
  return new Promise((resolve) => {
    // The wrapper's own env marks it as Electron-as-node; the user's process must not inherit that.
    const childEnv = { ...env };
    delete childEnv.ELECTRON_RUN_AS_NODE;
    const child = spawn(shell.file, shell.args, {
      shell: false,
      windowsHide: true,
      env: childEnv,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const out = [];
    let timer = null;
    const done = () => {
      clearTimeout(timer);
      resolve(Buffer.concat(out));
    };
    timer = setTimeout(() => {
      child.kill();
      done();
    }, USER_STATUS_LINE_MS);
    child.stdout.on('data', (c) => {
      out.push(c);
    });
    child.on('error', done);
    child.on('close', done);
    // A command that exits before reading its stdin raises EPIPE; its output still counts.
    child.stdin.on('error', () => undefined);
    child.stdin.end(text);
  });
}

async function statusLineOutput(text, platform, env) {
  const input = parseObject(text);
  const endpoint = envValue(env, 'CONDUIT_MCP_ENDPOINT');
  const token = envValue(env, 'CONDUIT_SESSION_TOKEN');
  const forwarding =
    endpoint && token && input?.rate_limits && typeof input.rate_limits === 'object'
      ? post(endpoint, token, 'StatusLine', { rate_limits: input.rate_limits }, STATUS_POST_MS)
      : Promise.resolve();
  const [, out] = await Promise.all([forwarding, runUserStatusLine(input, text, platform, env)]);
  return out;
}

async function main() {
  const [mode, event, origin] = process.argv.slice(2);
  if (mode === 'session-context') return sessionContext(event, origin ?? 'global', process.env);
  if (mode === 'hook') return hook(event, process.env);
  if (mode === 'statusline') {
    const { text } = await readStdin(Infinity);
    const out = await statusLineOutput(text, process.platform, process.env);
    return new Promise((resolve) => process.stdout.write(out, resolve));
  }
  return undefined;
}

module.exports = { statusLineShell, statusLineOutput };

if (require.main === module) {
  process.stdout.on('error', () => process.exit(0));
  main().finally(() => process.exit(0));
}
