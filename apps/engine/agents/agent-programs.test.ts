import { delimiter } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type AgentProgramsDeps, createAgentPrograms } from './agent-programs';

const FILES: Record<string, string> = {
  claude: '/opt/claude',
  codex: '/opt/codex',
  'cursor-agent': '/opt/cursor-agent',
  opencode: '/opt/opencode',
};

function setup(over: Partial<AgentProgramsDeps> = {}) {
  const runs: string[] = [];
  const stamps: Record<string, string> = {};
  const answers: Record<string, string | null> = {
    '/opt/claude --version': '2.1.357 (Claude Code)',
    '/opt/codex --version': 'codex-cli 0.180.0',
    '/opt/claude auth --help': 'Commands:\n  login\n  status [options]  Show it',
    '/opt/claude auth status': '{ "loggedIn": true }',
    '/opt/codex login status': 'Logged in using ChatGPT',
  };
  const typed: [string, string][] = [];
  const opened: string[] = [];
  const closed: string[] = [];
  const deps: AgentProgramsDeps = {
    agents: () => [
      { id: 'claude', command: 'claude' },
      { id: 'cli:codex', command: '/opt/codex' },
      { id: 'bash', command: '/bin/bash' },
    ],
    resolve: (command) => FILES[command] ?? (command.startsWith('/') ? command : undefined),
    stamp: (file) => stamps[file] ?? 'first',
    run: async (file, args) => {
      const line = [file, ...args].join(' ');
      runs.push(line);
      return answers[line] ?? null;
    },
    env: {},
    home: '/home/alex',
    os: 'linux',
    exists: () => true,
    openShell: async (folder) => {
      opened.push(folder);
      return `shell-${opened.length}`;
    },
    prompted: async () => true,
    type: (session, text) => {
      typed.push([session, text]);
      return true;
    },
    isOpen: (session) => !closed.includes(session),
    close: async (session) => void closed.push(session),
    changed: vi.fn(),
    appeared: vi.fn(),
    note: vi.fn(),
    noteRefused: vi.fn(),
    now: () => Date.now(),
    ...over,
  };
  const programs = createAgentPrograms(deps);
  const read = async () => {
    programs.read();
    await vi.advanceTimersByTimeAsync(0);
    return programs.read();
  };
  return { programs, deps, runs, stamps, answers, typed, opened, closed, read };
}
const of = (list: ReturnType<ReturnType<typeof setup>['programs']['read']>, cli: string) =>
  list.find((entry) => entry.cli === cli);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('what is on the machine', () => {
  it('keeps the engine’s own ids and adds the programs that aren’t there', async () => {
    const t = setup({ resolve: (c) => (c === 'opencode' ? undefined : (FILES[c] ?? c)) });
    expect((await t.read()).map(({ cli, state }) => [cli, state])).toEqual([
      ['claude', 'ready'],
      ['cli:codex', 'ready'],
      ['bash', 'ready'],
      ['cursor', 'ready'],
      ['opencode', 'not_installed'],
    ]);
  });

  it('notes what was looked for and not found, once until that changes', () => {
    let found = false;
    const t = setup({
      resolve: (c) => (c === 'opencode' && !found ? undefined : (FILES[c] ?? c)),
      env: { Path: ['/home/alex/.local/bin', '/usr/bin'].join(delimiter) },
    });
    t.programs.read();
    t.programs.read();
    expect(t.deps.note).toHaveBeenCalledTimes(1);
    expect(t.deps.note).toHaveBeenLastCalledWith({
      missing: ['opencode'],
      pathNames: ['Path'],
      pathFolders: 2,
      pathFoldersInHome: 1,
    });
    found = true;
    t.programs.read();
    expect(t.deps.note).toHaveBeenLastCalledWith(expect.objectContaining({ missing: [] }));
  });

  it('answers at once and says so when it knows more', async () => {
    const t = setup();
    expect(of(t.programs.read(), 'claude')).toMatchObject({ state: 'ready', version: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.deps.changed).toHaveBeenCalled();
    expect(of(t.programs.read(), 'claude')?.version).toBe('2.1.357');
    expect(of(t.programs.read(), 'cli:codex')?.version).toBe('0.180.0');
  });

  it('asks for a version once, until the program’s file changes', async () => {
    const t = setup();
    await t.read();
    await t.read();
    const asked = () => t.runs.filter((line) => line === '/opt/codex --version').length;
    expect(asked()).toBe(1);
    t.stamps['/opt/codex'] = 'second';
    t.answers['/opt/codex --version'] = 'codex-cli 0.181.0';
    expect(of(await t.read(), 'cli:codex')?.version).toBe('0.181.0');
    expect(asked()).toBe(2);
  });

  it('asks one program at a time', async () => {
    let running = 0;
    let most = 0;
    const t = setup({
      run: async () => {
        most = Math.max(most, ++running);
        await new Promise((done) => setTimeout(done, 50));
        running--;
        return '1.0.0';
      },
    });
    t.programs.read();
    await vi.advanceTimersByTimeAsync(2000);
    expect(most).toBe(1);
  });

  it('a program that doesn’t answer has no version and isn’t asked again for ten minutes', async () => {
    const t = setup();
    t.answers['/opt/codex --version'] = null;
    expect(of(await t.read(), 'cli:codex')).toMatchObject({ state: 'ready', version: null });
    await t.read();
    const asked = () => t.runs.filter((line) => line === '/opt/codex --version').length;
    expect(asked()).toBe(1);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await t.read();
    expect(asked()).toBe(2);
  });

  it('never runs a program it doesn’t know', async () => {
    const t = setup();
    await t.read();
    expect(t.runs.filter((line) => line.startsWith('/bin/bash'))).toEqual([]);
  });

  it('keeps nothing of what a program printed but its version', async () => {
    const t = setup();
    t.answers['/opt/codex --version'] = 'warning: /home/alex/secret\ncodex-cli 0.180.0\n';
    expect(of(await t.read(), 'cli:codex')?.version).toBe('0.180.0');
    t.stamps['/opt/codex'] = 'second';
    t.answers['/opt/codex --version'] = 'no number here';
    expect(of(await t.read(), 'cli:codex')?.version).toBeNull();
  });
});

it.each([
  ['opencode v2.2.7', '2.2.7'],
  ['2026.11.19-f005e9d', '2026.11.19-f005e9d'],
  ['codex-cli 0.180.0', '0.180.0'],
  ['agent 1.2.3-beta.1 (build 9.9)', '1.2.3-beta.1'],
])('reads the version in %s', async (output, version) => {
  const t = setup();
  t.answers['/opt/codex --version'] = output;
  expect(of(await t.read(), 'cli:codex')?.version).toBe(version);
});

describe('whether it is signed in', () => {
  it('says so when the program does', async () => {
    const t = setup();
    t.answers['/opt/claude auth status'] = '{ "loggedIn": false }';
    t.answers['/opt/codex login status'] = 'Not logged in';
    const list = await t.read();
    expect(of(list, 'claude')?.state).toBe('not_signed_in');
    expect(of(list, 'cli:codex')?.state).toBe('not_signed_in');
  });

  it('notices a sign-in within a minute, without a new version check', async () => {
    const t = setup();
    t.answers['/opt/codex login status'] = 'Not logged in';
    await t.read();
    t.answers['/opt/codex login status'] = 'Logged in using ChatGPT';
    expect(of(await t.read(), 'cli:codex')?.state).toBe('not_signed_in');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(of(await t.read(), 'cli:codex')?.state).toBe('ready');
    expect(t.runs.filter((line) => line === '/opt/codex --version')).toHaveLength(1);
  });

  it('is ready when that can’t be told', async () => {
    const t = setup();
    t.answers['/opt/claude auth status'] = 'unknown command';
    t.answers['/opt/codex login status'] = null;
    const list = await t.read();
    expect(of(list, 'claude')?.state).toBe('ready');
    expect(of(list, 'cli:codex')?.state).toBe('ready');
    expect(of(list, 'cursor')?.state).toBe('ready');
    expect(of(list, 'opencode')?.state).toBe('ready');
    expect(t.runs.some((line) => /cursor.*(status|login)|opencode.*auth/.test(line))).toBe(false);
  });

  it('a Claude that never ran isn’t run to find out: it isn’t signed in', async () => {
    const t = setup({ exists: () => false });
    expect(of(await t.read(), 'claude')?.state).toBe('not_signed_in');
    expect(t.runs).not.toContain('/opt/claude auth status');
    const keyed = setup({ exists: () => false, env: { ANTHROPIC_API_KEY: 'k' } });
    expect(of(await keyed.read(), 'claude')?.state).toBe('ready');
  });

  it('an old Claude, which would take the question for a prompt, isn’t asked', async () => {
    const t = setup();
    t.answers['/opt/claude auth --help'] =
      'Usage: claude [options] [prompt]\n  --verbose  status and more';
    expect(of(await t.read(), 'claude')?.state).toBe('ready');
    expect(t.runs).not.toContain('/opt/claude auth status');
  });
});

describe('setting one up', () => {
  it('opens a terminal at home with the command typed and not run', async () => {
    const t = setup();
    expect(await t.programs.setUp({ cli: 'cli:codex', step: 'login' }, () => true)).toEqual({
      ok: true,
      value: { session: 'shell-1' },
    });
    expect(t.opened).toEqual(['/home/alex']);
    expect(t.typed).toEqual([['shell-1', 'codex login --device-auth']]);
    await t.programs.setUp({ cli: 'opencode', step: 'install' }, () => true);
    expect(t.typed[1][1]).toBe('curl -fsSL https://opencode.ai/install | bash');
    for (const [, text] of t.typed) expect(text).not.toMatch(/[\r\n]/);
  });

  describe('again', () => {
    const LOGIN = { cli: 'claude', step: 'login' } as const;
    const INSTALL = { cli: 'claude', step: 'install' } as const;
    const session = (id: string) => ({ ok: true, value: { session: id } });

    it('returns the terminal that is still open, and types nothing more into it', async () => {
      const t = setup();
      expect(await t.programs.setUp(LOGIN, () => true)).toEqual(session('shell-1'));
      expect(await t.programs.setUp(LOGIN, () => true)).toEqual(session('shell-1'));
      expect(t.opened).toHaveLength(1);
      expect(t.typed).toHaveLength(1);
    });

    it('two at once share one terminal', async () => {
      const t = setup();
      const both = [t.programs.setUp(LOGIN, () => true), t.programs.setUp(LOGIN, () => true)];
      expect(await Promise.all(both)).toEqual([session('shell-1'), session('shell-1')]);
      expect(t.opened).toHaveLength(1);
      expect(t.typed).toHaveLength(1);
    });

    it('Install and Sign in, and two programs, never take each other’s terminal', async () => {
      const t = setup();
      const codex = { cli: 'cli:codex', step: 'login' } as const;
      for (const [request, id] of [
        [INSTALL, 'shell-1'],
        [LOGIN, 'shell-2'],
        [codex, 'shell-3'],
        [INSTALL, 'shell-1'],
        [LOGIN, 'shell-2'],
      ] as const)
        expect(await t.programs.setUp(request, () => true)).toEqual(session(id));
      expect(t.typed.map(([id]) => id)).toEqual(['shell-1', 'shell-2', 'shell-3']);
    });

    it('a closed terminal isn’t returned', async () => {
      const t = setup();
      await t.programs.setUp(LOGIN, () => true);
      t.closed.push('shell-1');
      expect(await t.programs.setUp(LOGIN, () => true)).toEqual(session('shell-2'));
    });

    it('one that failed is tried afresh', async () => {
      const prompted = vi.fn(async () => true).mockResolvedValueOnce(false);
      const t = setup({ prompted });
      expect((await t.programs.setUp(LOGIN, () => true)).ok).toBe(false);
      expect(await t.programs.setUp(LOGIN, () => true)).toEqual(session('shell-2'));
    });

    it('whoever lost access gets no terminal, and takes none from whoever still may', async () => {
      let prompt = (_: boolean) => {};
      const t = setup({ prompted: () => new Promise((resolve) => (prompt = resolve)) });
      let allowed = true;
      const lost = t.programs.setUp(LOGIN, () => allowed);
      const may = t.programs.setUp(LOGIN, () => true);
      await vi.advanceTimersByTimeAsync(0);
      allowed = false;
      prompt(true);
      expect(await lost).toEqual({ ok: false, error: 'no_access' });
      expect(await may).toEqual(session('shell-1'));
      expect(await t.programs.setUp(LOGIN, () => false)).toEqual({ ok: false, error: 'no_access' });
      expect(t.closed).toEqual([]);
    });
  });

  it('types only once the shell shows its prompt', async () => {
    const order: string[] = [];
    const t = setup({
      prompted: async () => {
        await new Promise((done) => setTimeout(done, 300));
        order.push('prompt');
        return true;
      },
      type: () => {
        order.push('typed');
        return true;
      },
    });
    const done = t.programs.setUp({ cli: 'claude', step: 'login' }, () => true);
    await vi.advanceTimersByTimeAsync(300);
    await done;
    expect(order).toEqual(['prompt', 'typed']);
  });

  it('types nothing when whoever asked lost access while the shell started', async () => {
    let allowed = true;
    const t = setup({
      prompted: async () => {
        allowed = false;
        return true;
      },
    });
    expect(await t.programs.setUp({ cli: 'claude', step: 'login' }, () => allowed)).toEqual({
      ok: false,
      error: 'no_access',
    });
    expect(t.typed).toEqual([]);
    expect(t.closed).toEqual(['shell-1']);
  });

  it('logs how far a terminal it gave up on got, and how long it took', async () => {
    const noteRefused = vi.fn();
    const slow = setup({
      noteRefused,
      prompted: async () => {
        vi.advanceTimersByTime(10_000);
        return false;
      },
    });
    await slow.programs.setUp({ cli: 'claude', step: 'login' }, () => true);
    const none = setup({ noteRefused, openShell: () => Promise.reject(Error('secret path')) });
    await none.programs.setUp({ cli: 'claude', step: 'login' }, () => true);
    expect(noteRefused.mock.calls).toEqual([
      [{ shell: true, prompted: false, ms: 10_000 }],
      [{ shell: false, prompted: false, ms: 0 }],
    ]);
  });

  it('refuses what is no agent program, and opens nothing', async () => {
    const t = setup();
    for (const cli of ['bash', 'nonsense', '$(reboot)'])
      expect(await t.programs.setUp({ cli, step: 'install' }, () => true)).toEqual({
        ok: false,
        error: 'invalid',
      });
    expect(t.opened).toEqual([]);
  });

  it('signs in on Windows by the file the program was found as', async () => {
    const windows = setup({
      os: 'windows',
      resolve: (command) =>
        command === 'opencode' ? 'C:\\Users\\u\\AppData\\Roaming\\npm\\opencode.cmd' : undefined,
    });
    await windows.programs.setUp({ cli: 'opencode', step: 'login' }, () => true);
    expect(windows.typed).toEqual([['shell-1', 'opencode.cmd auth login']]);
  });

  it('says once that a program no agent here names has appeared', () => {
    const appeared = vi.fn();
    let installed = false;
    const t = setup({
      appeared,
      agents: () => [{ id: 'bash', command: '/bin/bash' }],
      resolve: (command) => (installed && command === 'codex' ? '/opt/codex' : undefined),
    });
    t.programs.read();
    expect(appeared).not.toHaveBeenCalled();
    installed = true;
    t.programs.read();
    t.programs.read();
    expect(appeared).toHaveBeenCalledTimes(1);
  });

  it('leaves no empty terminal behind when it couldn’t type', async () => {
    const t = setup({ type: () => false });
    expect(await t.programs.setUp({ cli: 'claude', step: 'login' }, () => true)).toEqual({
      ok: false,
      error: 'conflict',
    });
    expect(t.closed).toEqual(['shell-1']);
    const lost = setup({ prompted: () => Promise.reject(new Error('gone')) });
    expect((await lost.programs.setUp({ cli: 'claude', step: 'login' }, () => true)).ok).toBe(
      false,
    );
    expect(lost.closed).toEqual(['shell-1']);
    const silent = setup({ prompted: async () => false });
    expect((await silent.programs.setUp({ cli: 'claude', step: 'login' }, () => true)).ok).toBe(
      false,
    );
    expect(silent.typed).toEqual([]);
    expect(silent.closed).toEqual(['shell-1']);
  });

  it('a terminal that couldn’t open is a refusal, not a fault', async () => {
    const t = setup({ openShell: () => Promise.reject(new Error('no')) });
    expect(await t.programs.setUp({ cli: 'claude', step: 'login' }, () => true)).toEqual({
      ok: false,
      error: 'conflict',
    });
  });
});
