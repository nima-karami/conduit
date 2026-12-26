import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as net from 'node:net';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { STATUS_LINE_CASES } from '../../helpers/claude-status-line-cases';
import { onLines } from '../../helpers/line-socket';
import { MANUAL_CLOCK_ARGS } from '../../helpers/manual-clock';
import { tempRoots } from '../../helpers/temp-roots';
import { testEndpoint } from '../../helpers/test-endpoint';

const HOOK = path.join(__dirname, '../../../apps/engine/resources/conduit-mcp/conduit-hook.cjs');
const FIXTURE_DIR = path.join(__dirname, '../../fixtures/claude-hooks');
const fixtureText = (name: string): string => fs.readFileSync(path.join(FIXTURE_DIR, name), 'utf8');
const TOKEN = 'tok_hook_test';
const ACK = '{"conduitHook":1,"ok":true}';
const roots = tempRoots('conduit-hook-');
/** The fixtures name /work/project; an empty temp project keeps the host's own settings out. */
const hermetic = (text: string, projectDir: string): string => {
  const o = JSON.parse(text);
  o.cwd = projectDir;
  o.workspace = { ...o.workspace, current_dir: projectDir, project_dir: projectDir };
  return JSON.stringify(o);
};
const EMPTY_PROJECT = roots.root();
const STARTUP = hermetic(fixtureText('statusline-startup.json'), EMPTY_PROJECT);
const RATE_LIMITS = hermetic(fixtureText('statusline-rate-limits.json'), EMPTY_PROJECT);
const NODE = process.execPath;
const printing = (text: string) => `"${NODE}" -e "process.stdout.write('${text}')"`;
const ECHO = `"${NODE}" -e "process.stdin.pipe(process.stdout)"`;

interface HookModule {
  statusLineOutput(
    text: string,
    platform: string,
    env: Record<string, string | undefined>,
  ): Promise<Buffer>;
  statusLineShell(
    platform: string,
    env: Record<string, string | undefined>,
    command: string,
  ): { file: string; args: string[] } | null;
}
const hookModule = createRequire(__filename)(HOOK) as HookModule;

const onDisk = (v: unknown): string =>
  typeof v === 'string'
    ? v
    : JSON.stringify(v, (key, value: unknown) =>
        key === 'command' && typeof value === 'string' && value !== '' ? printing(value) : value,
      );

const peers: Peer[] = [];
afterEach(async () => {
  for (const p of peers.splice(0)) await p.close();
  roots.cleanup();
});

interface Peer {
  path: string;
  lines: string[];
  readonly connections: number;
  close(): Promise<void>;
}

async function peer(mode: 'ack' | 'silent' | 'context'): Promise<Peer> {
  const sockets: net.Socket[] = [];
  const lines: string[] = [];
  let connections = 0;
  const server = net.createServer((socket) => {
    connections += 1;
    sockets.push(socket);
    socket.on('error', () => undefined);
    onLines(socket, (line) => {
      lines.push(line);
      if (mode === 'ack') socket.write(`${ACK}\n`);
      if (mode === 'context') socket.write('{"conduitHook":2,"context":"test context"}\n');
    });
  });
  const endpoint = testEndpoint();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(endpoint, () => resolve());
  });
  const self: Peer = {
    path: endpoint,
    lines,
    get connections() {
      return connections;
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
  peers.push(self);
  return self;
}

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

interface RunOptions {
  /** Stops the hook's clock, so only this moves its time on. Without it, no wait can end. */
  clock?: (advance: (ms: number) => void) => Promise<void>;
  stdinStaysOpen?: boolean;
}

const stopped = async () => {};

async function run(
  args: string[],
  env: Record<string, string>,
  stdin: string,
  { clock, stdinStaysOpen = false }: RunOptions = {},
): Promise<RunResult> {
  const child = spawn(NODE, [...(clock ? MANUAL_CLOCK_ARGS : []), HOOK, ...args], {
    env,
    stdio: ['pipe', 'pipe', 'pipe', ...(clock ? (['ipc'] as const) : [])],
  });
  const result = new Promise<RunResult>((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    child.stdout?.setEncoding('utf8').on('data', (c: string) => {
      stdout += c;
    });
    child.stderr?.setEncoding('utf8').on('data', (c: string) => {
      stderr += c;
    });
    // A hook that never gives up is killed, and reads as `code: null`.
    const guard = setTimeout(() => child.kill(), 10_000);
    child.on('error', (err) => {
      clearTimeout(guard);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(guard);
      resolve({ code, stdout, stderr });
    });
  });
  child.stdin?.on('error', () => undefined);
  if (!stdinStaysOpen) child.stdin?.end(stdin);
  await clock?.((ms) => child.send(ms));
  return result;
}

/** Moves the hook's clock on by `ms` once `p` holds its post: the hook must be gone by then. */
const givesUpAfter =
  (ms: number, p: Peer): RunOptions['clock'] =>
  async (advance) => {
    await vi.waitFor(() => expect(p.lines).toHaveLength(1), { timeout: 10_000 });
    advance(ms);
  };

function envFor(opts: {
  config: string;
  endpoint?: string;
  token?: string;
  extra?: Record<string, string>;
}): Record<string, string> {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '',
    CLAUDE_CONFIG_DIR: opts.config,
    ...opts.extra,
  };
  if (opts.endpoint !== undefined) env.CONDUIT_MCP_ENDPOINT = opts.endpoint;
  if (opts.token !== undefined) env.CONDUIT_SESSION_TOKEN = opts.token;
  return env;
}

function userSettings(config: string, command: string): void {
  fs.writeFileSync(
    path.join(config, 'settings.json'),
    JSON.stringify({ statusLine: { type: 'command', command } }),
  );
}

describe('conduit-hook.cjs hook <Event>', () => {
  it('posts one HookPost line to the endpoint and exits 0', async () => {
    const p = await peer('ack');
    const config = roots.root();
    const payload = fixtureText('stop-failure-rate-limit.json');
    const r = await run(
      ['hook', 'StopFailure'],
      envFor({ config, endpoint: p.path, token: TOKEN }),
      payload,
    );
    expect(r.code).toBe(0);
    expect(p.lines.map((l) => JSON.parse(l))).toEqual([
      { conduitHook: 1, token: TOKEN, event: 'StopFailure', payload: JSON.parse(payload) },
    ]);
  });

  it('prints nothing to stdout or stderr, even when the server acks', async () => {
    const p = await peer('ack');
    const r = await run(
      ['hook', 'Stop'],
      envFor({ config: roots.root(), endpoint: p.path, token: TOKEN }),
      fixtureText('stop.json'),
    );
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe('');
  });

  it('with no token it exits 0 without connecting', async () => {
    const p = await peer('ack');
    const r = await run(
      ['hook', 'Stop'],
      envFor({ config: roots.root(), endpoint: p.path }),
      fixtureText('stop.json'),
    );
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('');
    expect(p.connections).toBe(0);
  });

  it('with no endpoint it exits 0 silently', async () => {
    const r = await run(
      ['hook', 'Stop'],
      envFor({ config: roots.root(), token: TOKEN }),
      fixtureText('stop.json'),
    );
    expect(r.code).toBe(0);
    expect(r.stdout + r.stderr).toBe('');
  });

  it('an unreachable endpoint exits 0 without waiting out a timeout', async () => {
    const root = roots.root();
    const r = await run(
      ['hook', 'StopFailure'],
      envFor({ config: root, endpoint: path.join(root, 'missing.sock'), token: TOKEN }),
      fixtureText('stop-failure-rate-limit.json'),
      { clock: stopped },
    );
    expect(r.code).toBe(0);
    expect(r.stdout + r.stderr).toBe('');
  });

  it('a server that never acks is abandoned within the post budget, exiting 0', async () => {
    const p = await peer('silent');
    const r = await run(
      ['hook', 'Stop'],
      envFor({ config: roots.root(), endpoint: p.path, token: TOKEN }),
      fixtureText('stop.json'),
      { clock: givesUpAfter(2000, p) },
    );
    expect(r.code).toBe(0);
    expect(p.lines).toHaveLength(1);
  });

  it('stdin over the contract limit is not posted', async () => {
    const p = await peer('ack');
    const r = await run(
      ['hook', 'Notification'],
      envFor({ config: roots.root(), endpoint: p.path, token: TOKEN }),
      JSON.stringify({ message: 'x'.repeat(300_000) }),
    );
    expect(r.code).toBe(0);
    expect(p.lines).toEqual([]);
  });

  it('stdin over the read cap is not posted, even when its JSON is small', async () => {
    const p = await peer('ack');
    const r = await run(
      ['hook', 'Stop'],
      envFor({ config: roots.root(), endpoint: p.path, token: TOKEN }),
      `${JSON.stringify({ stop_hook_active: false })}${' '.repeat(300_000)}`,
    );
    expect(r.code).toBe(0);
    expect(p.lines).toEqual([]);
  });

  it('stdin that is not JSON is not posted', async () => {
    const p = await peer('ack');
    const r = await run(
      ['hook', 'Stop'],
      envFor({ config: roots.root(), endpoint: p.path, token: TOKEN }),
      'not json',
    );
    expect(r.code).toBe(0);
    expect(p.lines).toEqual([]);
  });
});

describe('conduit-hook.cjs statusline', () => {
  it('prints the user command output unchanged, given the same stdin', async () => {
    const config = roots.root();
    userSettings(config, ECHO);
    const r = await run(['statusline'], envFor({ config }), STARTUP);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe(STARTUP);
    expect(r.stderr).toBe('');
  });

  it('the user status line never inherits ELECTRON_RUN_AS_NODE from the hook command', async () => {
    const config = roots.root();
    userSettings(
      config,
      `"${NODE}" -e "process.stdout.write(process.env.ELECTRON_RUN_AS_NODE || 'unset')"`,
    );
    const r = await run(
      ['statusline'],
      envFor({ config, extra: { ELECTRON_RUN_AS_NODE: '1' } }),
      STARTUP,
    );
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('unset');
  });

  it('falls back to cwd for the project settings when the payload has no workspace', async () => {
    const config = roots.root();
    const project = roots.root();
    fs.mkdirSync(path.join(project, '.claude'));
    fs.writeFileSync(
      path.join(project, '.claude', 'settings.json'),
      JSON.stringify({ statusLine: { type: 'command', command: printing('FROM_CWD') } }),
    );
    const o = JSON.parse(STARTUP);
    delete o.workspace;
    o.cwd = project;
    const r = await run(['statusline'], envFor({ config }), JSON.stringify(o));
    expect(r.stdout).toBe('FROM_CWD');
  });

  it("passes the user command's bytes through unchanged, invalid UTF-8 included", async () => {
    const config = roots.root();
    userSettings(config, `printf 'a\\377b'`);
    const out = await hookModule.statusLineOutput(STARTUP, 'linux', {
      PATH: process.env.PATH ?? '',
      CLAUDE_CONFIG_DIR: config,
    });
    expect([...out]).toEqual([0x61, 0xff, 0x62]);
  });

  it('prints nothing when the user has no status line', async () => {
    const r = await run(['statusline'], envFor({ config: roots.root() }), STARTUP);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('');
  });

  it('resolves the project settings before the user config, from workspace.project_dir', async () => {
    const config = roots.root();
    const project = roots.root();
    fs.mkdirSync(path.join(project, '.claude'));
    fs.writeFileSync(
      path.join(project, '.claude', 'settings.json'),
      JSON.stringify({ statusLine: { type: 'command', command: printing('PROJECT') } }),
    );
    userSettings(config, printing('USER'));
    const stdin = JSON.stringify({ ...JSON.parse(STARTUP), workspace: { project_dir: project } });
    const r = await run(['statusline'], envFor({ config }), stdin);
    expect(r.stdout).toBe('PROJECT');
  });

  it('ignores a user command that names conduit-hook.cjs', async () => {
    const config = roots.root();
    userSettings(config, `${printing('SHOULD NOT RUN')} conduit-hook.cjs`);
    const r = await run(['statusline'], envFor({ config }), STARTUP);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('');
  });

  it('exits 0 and prints nothing when the user command fails', async () => {
    const config = roots.root();
    userSettings(config, `"${NODE}" -e "process.exit(3)"`);
    const r = await run(['statusline'], envFor({ config }), STARTUP);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('');
  });

  it('forwards rate_limits to the endpoint and still prints the user output', async () => {
    const p = await peer('ack');
    const config = roots.root();
    userSettings(config, printing('USER'));
    const r = await run(
      ['statusline'],
      envFor({ config, endpoint: p.path, token: TOKEN }),
      RATE_LIMITS,
    );
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('USER');
    expect(p.lines.map((l) => JSON.parse(l))).toEqual([
      {
        conduitHook: 1,
        token: TOKEN,
        event: 'StatusLine',
        payload: { rate_limits: JSON.parse(RATE_LIMITS).rate_limits },
      },
    ]);
  });

  it('posts nothing when the stdin has no rate_limits', async () => {
    const p = await peer('ack');
    const r = await run(
      ['statusline'],
      envFor({ config: roots.root(), endpoint: p.path, token: TOKEN }),
      STARTUP,
    );
    expect(r.code).toBe(0);
    expect(p.lines).toEqual([]);
  });

  it('prints the user output without waiting out a timeout when the server is unreachable', async () => {
    const config = roots.root();
    userSettings(config, ECHO);
    const r = await run(
      ['statusline'],
      envFor({ config, endpoint: path.join(config, 'missing.sock'), token: TOKEN }),
      RATE_LIMITS,
      { clock: stopped },
    );
    expect(r.code).toBe(0);
    expect(r.stdout).toBe(RATE_LIMITS);
  });
});

describe('conduit-hook.cjs statusLineShell', () => {
  const CMD = 'echo a | tr a b';

  it('win32 runs the status line in Git Bash from CLAUDE_CODE_GIT_BASH_PATH when it is set', () => {
    expect(
      hookModule.statusLineShell(
        'win32',
        { CLAUDE_CODE_GIT_BASH_PATH: 'C:\\Git\\bin\\bash.exe' },
        CMD,
      ),
    ).toEqual({ file: 'C:\\Git\\bin\\bash.exe', args: ['-c', CMD] });
  });

  it('win32 prefers the Git Bash the launcher resolved', () => {
    expect(
      hookModule.statusLineShell(
        'win32',
        { CONDUIT_GIT_BASH: 'D:\\Git\\bin\\bash.exe', CLAUDE_CODE_GIT_BASH_PATH: 'C:\\x' },
        CMD,
      ),
    ).toEqual({ file: 'D:\\Git\\bin\\bash.exe', args: ['-c', CMD] });
  });

  it('win32 with no Git Bash has no shell: never bash on PATH, never cmd.exe', () => {
    expect(hookModule.statusLineShell('win32', {}, CMD)).toBeNull();
  });

  it('other platforms run /bin/sh, whatever the Git Bash variable says', () => {
    const env = { CLAUDE_CODE_GIT_BASH_PATH: 'C:\\Git\\bin\\bash.exe' };
    expect(hookModule.statusLineShell('linux', env, CMD)).toEqual({
      file: '/bin/sh',
      args: ['-c', CMD],
    });
    expect(hookModule.statusLineShell('darwin', {}, CMD)).toEqual({
      file: '/bin/sh',
      args: ['-c', CMD],
    });
  });
});

describe('conduit-hook.cjs statusline budgets and precedence', () => {
  it('a server that accepts but never acks holds the user output up for under a second', async () => {
    const p = await peer('silent');
    const config = roots.root();
    userSettings(config, ECHO);
    const r = await run(
      ['statusline'],
      envFor({ config, endpoint: p.path, token: TOKEN }),
      RATE_LIMITS,
      { clock: givesUpAfter(999, p) },
    );
    expect(r.code).toBe(0);
    expect(r.stdout).toBe(RATE_LIMITS);
    expect(p.lines).toHaveLength(1);
  });

  it.each(STATUS_LINE_CASES)('$name', async (c) => {
    const config = roots.root();
    const project = roots.root();
    fs.mkdirSync(path.join(project, '.claude'));
    if (c.files.local !== undefined)
      fs.writeFileSync(path.join(project, '.claude', 'settings.local.json'), onDisk(c.files.local));
    if (c.files.shared !== undefined)
      fs.writeFileSync(path.join(project, '.claude', 'settings.json'), onDisk(c.files.shared));
    if (c.files.user !== undefined)
      fs.writeFileSync(path.join(config, 'settings.json'), onDisk(c.files.user));
    const stdin = JSON.stringify({ ...JSON.parse(STARTUP), workspace: { project_dir: project } });
    const r = await run(['statusline'], envFor({ config }), stdin);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe(c.expect ?? '');
  });
});

describe('conduit-hook.cjs statusLineOutput on win32', () => {
  it('runs the user command as `bash -c <command>` in CLAUDE_CODE_GIT_BASH_PATH and prints its stdout', async () => {
    const dir = roots.root();
    const record = path.join(dir, 'argv.txt');
    const bash = path.join(dir, 'bash-stub');
    fs.writeFileSync(
      bash,
      `#!/bin/sh\nprintf '%s\\n' "$1" "$2" > '${record}'\nprintf 'STUB:%s' "$2"\n`,
    );
    fs.chmodSync(bash, 0o755);
    const config = roots.root();
    const command = `echo 'it works' "quoted"`;
    userSettings(config, command);
    const out = await hookModule.statusLineOutput(STARTUP, 'win32', {
      PATH: process.env.PATH ?? '',
      CLAUDE_CONFIG_DIR: config,
      CLAUDE_CODE_GIT_BASH_PATH: bash,
    });
    expect(out.toString()).toBe(`STUB:${command}`);
    expect(fs.readFileSync(record, 'utf8')).toBe(`-c\n${command}\n`);
  });
});

describe('conduit-hook.cjs hook PostToolUse', () => {
  const FOUR_MIB = 4 * 1024 * 1024;

  it('forwards only the fields Activity reads, and the Edit path alone from tool_input', async () => {
    const p = await peer('ack');
    const fixture = JSON.parse(fixtureText('post-tool-use-edit.json'));
    const r = await run(
      ['hook', 'PostToolUse'],
      envFor({ config: roots.root(), endpoint: p.path, token: TOKEN }),
      JSON.stringify(fixture),
    );
    expect(r.code).toBe(0);
    expect(p.lines).toHaveLength(1);
    expect(p.lines[0]).not.toMatch(/FIXTURE-CONTENT|tool_response|originalFile|structuredPatch/);
    expect(JSON.parse(p.lines[0]).payload).toEqual({
      hook_event_name: fixture.hook_event_name,
      session_id: fixture.session_id,
      transcript_path: fixture.transcript_path,
      cwd: fixture.cwd,
      tool_name: 'Edit',
      tool_use_id: fixture.tool_use_id,
      tool_input: { file_path: '/work/project/a.txt' },
    });
  });

  it('drops the Bash output and every input field but the command', async () => {
    const p = await peer('ack');
    const r = await run(
      ['hook', 'PostToolUse'],
      envFor({ config: roots.root(), endpoint: p.path, token: TOKEN }),
      fixtureText('post-tool-use-bash.json'),
    );
    expect(r.code).toBe(0);
    expect(p.lines[0]).not.toContain('FIXTURE-OUTPUT');
    expect(JSON.parse(p.lines[0]).payload.tool_input).toEqual({ command: 'echo hi' });
  });

  it('drops the content of a MultiEdit at any depth', async () => {
    const p = await peer('ack');
    const o = JSON.parse(fixtureText('post-tool-use-edit.json'));
    o.tool_name = 'MultiEdit';
    o.tool_input = {
      file_path: '/work/project/b.txt',
      content: 'FIXTURE-TOP-CONTENT',
      edits: [{ old_string: 'FIXTURE-NESTED-OLD', new_string: 'FIXTURE-NESTED-NEW' }],
      deep: { list: [{ inner: { content: 'FIXTURE-DEEP-CONTENT' } }] },
    };
    const r = await run(
      ['hook', 'PostToolUse'],
      envFor({ config: roots.root(), endpoint: p.path, token: TOKEN }),
      JSON.stringify(o),
    );
    expect(r.code).toBe(0);
    expect(p.lines[0]).not.toMatch(/FIXTURE-(TOP|NESTED|DEEP)/);
    expect(JSON.parse(p.lines[0]).payload.tool_input).toEqual({ file_path: '/work/project/b.txt' });
  });

  it('a NotebookEdit forwards its path and never new_source', async () => {
    const p = await peer('ack');
    const o = JSON.parse(fixtureText('post-tool-use-edit.json'));
    o.tool_name = 'NotebookEdit';
    o.tool_input = {
      notebook_path: '/work/project/n.ipynb',
      cell_id: 'FIXTURE-CELL',
      new_source: 'FIXTURE-NOTEBOOK-SOURCE',
      edit_mode: 'replace',
    };
    const r = await run(
      ['hook', 'PostToolUse'],
      envFor({ config: roots.root(), endpoint: p.path, token: TOKEN }),
      JSON.stringify(o),
    );
    expect(r.code).toBe(0);
    expect(p.lines[0]).not.toMatch(/FIXTURE-NOTEBOOK-SOURCE|new_source/);
    expect(JSON.parse(p.lines[0]).payload.tool_input).toEqual({
      notebook_path: '/work/project/n.ipynb',
    });
  });

  it('an MCP call forwards its name and no arguments', async () => {
    const p = await peer('ack');
    const r = await run(
      ['hook', 'PostToolUse'],
      envFor({ config: roots.root(), endpoint: p.path, token: TOKEN }),
      fixtureText('post-tool-use-mcp.json'),
    );
    expect(r.code).toBe(0);
    expect(p.lines[0]).not.toMatch(/FIXTURE-ARG|FIXTURE-OUTPUT/);
    const payload = JSON.parse(p.lines[0]).payload;
    expect(payload.tool_name).toBe('mcp__example__do_thing');
    expect('tool_input' in payload).toBe(false);
  });

  it('forwards agent_id when the hook fires inside a subagent', async () => {
    const p = await peer('ack');
    const o = JSON.parse(fixtureText('post-tool-use-bash.json'));
    o.agent_id = 'agent-FIXTURE-1';
    const r = await run(
      ['hook', 'PostToolUse'],
      envFor({ config: roots.root(), endpoint: p.path, token: TOKEN }),
      JSON.stringify(o),
    );
    expect(r.code).toBe(0);
    expect(JSON.parse(p.lines[0]).payload).toMatchObject({ agent_id: 'agent-FIXTURE-1' });
  });

  it('a non-string tool_input value is not forwarded', async () => {
    const p = await peer('ack');
    const o = JSON.parse(fixtureText('post-tool-use-bash.json'));
    o.tool_input = { command: { text: 'FIXTURE-OBJECT-COMMAND' } };
    const r = await run(
      ['hook', 'PostToolUse'],
      envFor({ config: roots.root(), endpoint: p.path, token: TOKEN }),
      JSON.stringify(o),
    );
    expect(r.code).toBe(0);
    expect(p.lines[0]).not.toContain('FIXTURE-OBJECT-COMMAND');
    expect(JSON.parse(p.lines[0]).payload.tool_input).toEqual({});
  });

  it('a failed Bash forwards its name and command, and never the error', async () => {
    const p = await peer('ack');
    const fixture = JSON.parse(fixtureText('post-tool-use-failure-bash.json'));
    const r = await run(
      ['hook', 'PostToolUseFailure'],
      envFor({ config: roots.root(), endpoint: p.path, token: TOKEN }),
      JSON.stringify(fixture),
    );
    expect(r.code).toBe(0);
    expect(p.lines).toHaveLength(1);
    expect(p.lines[0]).not.toMatch(/FIXTURE-ERROR|"error"|is_interrupt/);
    expect(JSON.parse(p.lines[0]).payload).toEqual({
      hook_event_name: 'PostToolUseFailure',
      session_id: fixture.session_id,
      transcript_path: fixture.transcript_path,
      cwd: fixture.cwd,
      tool_name: 'Bash',
      tool_use_id: fixture.tool_use_id,
      tool_input: { command: 'echo hi' },
    });
  });

  it('a tool response over the post cap is still posted, because it is dropped before the post', async () => {
    const p = await peer('ack');
    const o = JSON.parse(fixtureText('post-tool-use-bash.json'));
    o.tool_response = { stdout: 'x'.repeat(1024 * 1024) };
    const r = await run(
      ['hook', 'PostToolUse'],
      envFor({ config: roots.root(), endpoint: p.path, token: TOKEN }),
      JSON.stringify(o),
    );
    expect(r.code).toBe(0);
    expect(p.lines).toHaveLength(1);
  });

  it('stdin over 4 MiB is not posted', async () => {
    const p = await peer('ack');
    const o = JSON.parse(fixtureText('post-tool-use-bash.json'));
    o.tool_response = { stdout: 'x'.repeat(FOUR_MIB + 1) };
    const r = await run(
      ['hook', 'PostToolUse'],
      envFor({ config: roots.root(), endpoint: p.path, token: TOKEN }),
      JSON.stringify(o),
    );
    expect(r.code).toBe(0);
    expect(p.lines).toEqual([]);
  });
});

describe('SessionStart context', () => {
  const payload = JSON.stringify({
    hook_event_name: 'SessionStart',
    session_id: 'cli-session',
    source: 'startup',
  });

  it('exits silently without a token, waiting for neither time nor stdin', async () => {
    const result = await run(['session-context', 'claude'], {}, '', {
      clock: stopped,
      stdinStaysOpen: true,
    });
    expect(result).toMatchObject({ code: 0, stdout: '', stderr: '' });
  });

  it('exits silently on a global Claude hook in a Conduit launch', async () => {
    const p = await peer('silent');
    const env = envFor({
      config: EMPTY_PROJECT,
      endpoint: p.path,
      token: TOKEN,
      extra: { CONDUIT_CLAUDE_LAUNCH: '1' },
    });
    expect(await run(['session-context', 'claude'], env, payload)).toMatchObject({
      code: 0,
      stdout: '',
      stderr: '',
    });
    expect(p.connections).toBe(0);
  });

  it('gives up on a stalled response once a second has passed', async () => {
    const p = await peer('silent');
    const env = envFor({ config: EMPTY_PROJECT, endpoint: p.path, token: TOKEN });
    const result = await run(['session-context', 'codex'], env, payload, {
      clock: givesUpAfter(1000, p),
    });
    expect(result).toMatchObject({ code: 0, stdout: '', stderr: '' });
    expect(p.lines).toHaveLength(1);
  });

  it('gives up on a silent peer by itself, on the real clock', async () => {
    const p = await peer('silent');
    const env = envFor({ config: EMPTY_PROJECT, endpoint: p.path, token: TOKEN });
    const result = await run(['session-context', 'codex'], env, payload);
    expect(result).toMatchObject({ code: 0, stdout: '', stderr: '' });
    expect(p.lines).toHaveLength(1);
  });

  it.each(['claude', 'codex'])('prints one additionalContext line for %s', async (cli) => {
    const p = await peer('context');
    const env = envFor({ config: EMPTY_PROJECT, endpoint: p.path, token: TOKEN });
    const result = await run(['session-context', cli], env, payload);
    expect(result).toMatchObject({ code: 0, stderr: '' });
    expect(
      result.stdout
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
    ).toEqual([
      { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'test context' } },
    ]);
    expect(JSON.parse(p.lines[0])).toMatchObject({
      conduitHook: 2,
      event: 'session-context',
      cli,
      source: 'startup',
    });
    expect(result.stdout).not.toContain(TOKEN);
    expect(result.stdout).not.toContain(p.path);
  });
});
