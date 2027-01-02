import { describe, expect, it } from 'vitest';
import {
  ACT_RATE_GLOBAL,
  ACT_RATE_PER_CALLER,
  OPEN_RATE_GLOBAL,
  OPEN_RATE_PER_CALLER,
  OTHER_ACT_RATE_PER_CALLER,
  OTHER_ACT_RATE_PER_MACHINE,
  OTHER_SHOW_RATE_PER_CALLER,
  SHOW_RATE_PER_CALLER,
  SHOW_RATE_PER_MACHINE,
} from '../../../packages/workspace/conduit-mcp/rate-limits';
import type { Move } from '../../../packages/workspace/conduit-mcp/tool-policy';
import { type Result, toolError } from '../../../packages/workspace/conduit-mcp/types';
import {
  type ControlCallContext,
  type ControlDeps,
  type ControlHandlers,
  createControlHandlers,
  type McpFileRequest,
  type McpOpenOutcome,
  type McpOpenRequest,
  type PathKind,
  type Prepared,
  type PreparedCall,
} from './control-tools';
import { toolSchemas } from './tool-schemas';
import type { Caller } from './tools';

const HOME = '/home/main';
const leafOf = (c: string) => c.split(/[/]/).pop() ?? '';
const noUi: ControlCallContext['ui'] = async () => {
  throw new Error('the open tools never ask the renderer');
};
const ctxOf = (move?: Move): ControlCallContext => ({
  stillCurrent: () => true,
  move,
  reach: undefined,
  ui: noUi,
  signal: new AbortController().signal,
});

interface Harness {
  deps: ControlDeps;
  opens: McpOpenRequest[];
  files: McpFileRequest[];
  logs: Array<{ message: string; data: Record<string, unknown> }>;
  sent: Array<{ from: string; args: unknown; opts?: unknown }>;
  clock: { t: number };
  kinds: Record<string, PathKind>;
  outcome: (req: McpOpenRequest) => Promise<McpOpenOutcome>;
}

function harness(over: Partial<ControlDeps> = {}): Harness {
  const h = {
    opens: [] as McpOpenRequest[],
    files: [] as McpFileRequest[],
    logs: [] as Array<{ message: string; data: Record<string, unknown> }>,
    sent: [] as Array<{ from: string; args: unknown; opts?: unknown }>,
    clock: { t: 1_000_000 },
    kinds: {
      [HOME]: 'dir',
      '/home/main/../wt/T1': 'dir',
      '/repo': 'dir',
      '/repo/a.ts': 'file',
      '/home/main/src/a.ts': 'file',
      '/dev/null': 'other',
    } as Record<string, PathKind>,
    outcome: async (req: McpOpenRequest): Promise<McpOpenOutcome> => ({
      ok: true,
      sessionId: `new-${h.opens.length}`,
      label: req.label ?? 'T1',
    }),
  } as Harness;
  let n = 0;
  h.deps = {
    selfName: () => 'this machine',
    homeOf: (id) => (id.startsWith('caller') ? HOME : undefined),
    spaceNameOf: () => undefined,
    resolvePath: (home, p) => (p.startsWith('/') ? p : `${home}/${p}`),
    // PATH hits are files unless a test says otherwise.
    kindOf: async (abs) => h.kinds[abs] ?? (abs.startsWith('/usr/bin/') ? 'file' : 'missing'),
    agentIds: () => ['claude', 'codex'],
    resolveCommand: (c) => (c === 'nope' ? undefined : `/usr/bin/${c}`),
    openSession: async (req) => {
      h.opens.push(req);
      const o = await h.outcome(req);
      return o.ok ? { ...o, sessionId: `${o.sessionId}-${n++}` } : o;
    },
    closesItself: () => {},
    closeSession: async () => ({ ok: true }),
    openFile: async (req) => {
      h.files.push(req);
      return { sessionId: req.callerSessionId };
    },
    claimHandle: (id) => `h-${id}`,
    now: () => h.clock.t,
    warn: () => undefined,
    info: (message, data) => h.logs.push({ message, data }),
    // The app-control tools' deps: the open tools never reach them.
    foldersOf: () => {
      throw new Error('foldersOf: not an open tool');
    },
    addRoot: () => {
      throw new Error('addRoot: not an open tool');
    },
    activateSession: () => {
      throw new Error('activateSession: not an open tool');
    },
    git: () => {
      throw new Error('git: not an open tool');
    },
    realPath: async (p) => p,
    readBytes: async () => null,
    targets: () => {
      throw new Error('targets: not an open tool');
    },
    ownerWindowOf: () => {
      throw new Error('ownerWindowOf: not an open tool');
    },
    showWindow: () => {
      throw new Error('showWindow: not an open tool');
    },
    windowReady: () => {
      throw new Error('windowReady: not an open tool');
    },
    modelFlagOf: (id) => (id === 'claude' ? '--model' : id === 'codex' ? '-m' : undefined),
    commandModelFlag: (c) =>
      leafOf(c) === 'codex' ? '-m' : leafOf(c) === 'claude' ? '--model' : undefined,
    registeredIdOf: (n) => (h.deps.agentIds().includes(n) ? n : undefined),
    agents: () => [],
    messageReady: () => true,
    sendMessage: async (who, args, opts) => {
      h.sent.push({ from: who.handle, args, opts });
      return {
        ok: true,
        value: { message_id: `m-${h.sent.length}`, thread_id: 't', recipients: [] },
      };
    },
    ...over,
  };
  return h;
}

const caller = (n = 1): Caller => ({ handle: `claude-${n}`, sessionId: `caller-${n}` });
const code = <T>(r: Result<T>) => (r.ok ? 'ok' : r.error.code);
/** The handlers as a call whose policy is on runs them: prepare, then run (call-flow step 2). */
function whenOn(deps: ControlDeps) {
  const c: ControlHandlers = createControlHandlers(deps);
  const NO_MOVE = ctxOf();
  const run = async <T>(p: Promise<Result<Prepared<T>>>): Promise<Result<T>> => {
    const r = await p;
    if (!r.ok) return r;
    return 'done' in r.value ? r.value.done : r.value.run();
  };
  return {
    openSession: (who: Caller, args: unknown) => run(c.prepareOpenSession(who, args, NO_MOVE)),
    openTerminal: (who: Caller, args: unknown) => run(c.prepareOpenTerminal(who, args, NO_MOVE)),
    openFile: (who: Caller, args: unknown) => run(c.prepareOpenFile(who, args, NO_MOVE)),
  };
}
const sessionArgs = (over: Record<string, unknown> = {}) => ({
  path: '/repo',
  agent: 'claude',
  ...over,
});

const act = (c: ControlHandlers, who: Caller) =>
  c.prepared('send_input', who, async () => ({
    summary: {
      tool: 'send_input',
      target: 'target',
      label: 'Target',
      home: HOME,
      text: 'yes',
      keys: [],
    },
    exec: async (token) => {
      token.keep();
      return { ok: true, value: undefined };
    },
  }));

const remoteCaller = (trust: 'own' | 'other', n = 1): Caller => ({
  handle: `claude-${n}@far`,
  sessionId: null,
  remote: {
    kind: 'remote',
    handle: `claude-${n}`,
    machineId: 'far',
    trust,
    controller: true,
    capabilities: { messaging: true, monitor: true, drive: true },
    granted: true,
  },
});

describe('createControlHandlers', () => {
  it('open_session resolves a relative path against the caller home', async () => {
    const h = harness();
    const r = await whenOn(h.deps).openSession(caller(), sessionArgs({ path: '../wt/T1' }));
    expect(code(r)).toBe('ok');
    expect(h.opens[0].home).toBe('/home/main/../wt/T1');
    expect(h.opens[0].launch).toEqual({ kind: 'agent', agentId: 'claude' });
    expect(h.opens[0].callerSessionId).toBe('caller-1');
  });

  it('missing path → path_missing, file → not_a_directory; openSession never called', async () => {
    const h = harness();
    const c = whenOn(h.deps);
    const missing = await c.openSession(caller(), sessionArgs({ path: '/gone' }));
    expect(code(missing)).toBe('path_missing');
    expect(code(await c.openSession(caller(), sessionArgs({ path: '/repo/a.ts' })))).toBe(
      'not_a_directory',
    );
    expect(code(await c.openTerminal(caller(), { path: '/dev/null', command: 'node' }))).toBe(
      'not_a_directory',
    );
    expect(code(await c.openTerminal(caller(), { path: '/gone', command: 'node' }))).toBe(
      'path_missing',
    );
    expect(h.opens).toEqual([]);
  });

  it('open_file on a dir → not_a_file; missing → path_missing', async () => {
    const h = harness();
    const c = whenOn(h.deps);
    expect(code(await c.openFile(caller(), { path: '/repo' }))).toBe('not_a_file');
    expect(code(await c.openFile(caller(), { path: '/repo/gone.ts' }))).toBe('path_missing');
    expect(h.files).toEqual([]);
  });

  it('open_file resolves relative paths, passes line/column/focus and returns the target session', async () => {
    const h = harness({
      openFile: async (req) => {
        h.files.push(req);
        return { sessionId: 'owner' };
      },
    });
    const r = await whenOn(h.deps).openFile(caller(), {
      path: 'src/a.ts',
      line: 3,
      column: 2,
      focus: false,
    });
    expect(r).toEqual({ ok: true, value: { opened: '/home/main/src/a.ts', session_id: 'owner' } });
    expect(h.files).toEqual([
      {
        callerSessionId: 'caller-1',
        path: '/home/main/src/a.ts',
        line: 3,
        column: 2,
        focus: false,
      },
    ]);
  });

  it('open_file with paths opens each in order and focuses only the last', async () => {
    const h = harness();
    const r = await whenOn(h.deps).openFile(caller(), { paths: ['/repo/a.ts', 'src/a.ts'] });
    expect(r).toEqual({
      ok: true,
      value: {
        results: [
          { path: '/repo/a.ts', opened: true },
          { path: '/home/main/src/a.ts', opened: true },
        ],
      },
    });
    expect(h.files.map((f) => [f.path, f.focus])).toEqual([
      ['/repo/a.ts', false],
      ['/home/main/src/a.ts', true],
    ]);
  });

  it('open_file with paths: a bad path reports its own error and the others still open', async () => {
    const h = harness();
    const r = await whenOn(h.deps).openFile(caller(), {
      paths: ['/repo/a.ts', '/repo/gone.ts', 'src/a.ts'],
    });
    expect(r.ok).toBe(true);
    if (!r.ok || !('results' in r.value)) return;
    const results = r.value.results;
    expect(results).toHaveLength(3);
    expect(results[0]).toEqual({ path: '/repo/a.ts', opened: true });
    expect(results[1]).toMatchObject({
      path: '/repo/gone.ts',
      opened: false,
      error: { code: 'path_missing' },
    });
    expect(results[2]).toEqual({ path: '/home/main/src/a.ts', opened: true });
    expect(h.files.map((f) => [f.path, f.focus])).toEqual([
      ['/repo/a.ts', false],
      ['/home/main/src/a.ts', true],
    ]);
  });

  it('open_file with paths: focus goes to the last file that opened, not the last listed', async () => {
    const h = harness();
    await whenOn(h.deps).openFile(caller(), { paths: ['/repo/a.ts', '/repo/gone.ts'] });
    expect(h.files.map((f) => [f.path, f.focus])).toEqual([['/repo/a.ts', true]]);
  });

  it('open_file with paths where every path is bad opens nothing', async () => {
    const h = harness();
    const r = await whenOn(h.deps).openFile(caller(), { paths: ['/repo/gone.ts', '/repo'] });
    expect(r.ok).toBe(true);
    if (!r.ok || !('results' in r.value)) return;
    expect(r.value.results).toEqual([
      expect.objectContaining({ path: '/repo/gone.ts', opened: false }),
      expect.objectContaining({ path: '/repo', opened: false }),
    ]);
    expect(h.files).toEqual([]);
  });

  it('open_file path+paths, neither, or paths with line/column → invalid_args', async () => {
    const h = harness();
    const c = whenOn(h.deps);
    const bad = async (p: Promise<Result<unknown>>) => expect(code(await p)).toBe('invalid_args');
    await bad(c.openFile(caller(), { path: '/repo/a.ts', paths: ['/repo/a.ts'] }));
    await bad(c.openFile(caller(), {}));
    await bad(c.openFile(caller(), { paths: ['/repo/a.ts'], line: 3 }));
    await bad(c.openFile(caller(), { paths: ['/repo/a.ts'], column: 3 }));
    await bad(c.openFile(caller(), { paths: [] }));
    await bad(c.openFile(caller(), { paths: 'a.ts' }));
    await bad(c.openFile(caller(), { paths: ['/repo/a.ts', ''] }));
    await bad(c.openFile(caller(), { paths: ['/repo/a.ts', 2] }));
    await bad(c.openFile(caller(), { paths: ['/repo/a.ts'], focus: 'yes' }));
    expect(h.files).toEqual([]);
  });

  it('open_file accepts up to 20 paths and rejects 21', async () => {
    const h = harness();
    const c = whenOn(h.deps);
    const twenty = Array.from({ length: 20 }, () => '/repo/a.ts');
    expect(code(await c.openFile(caller(), { paths: twenty }))).toBe('ok');
    expect(code(await c.openFile(caller(), { paths: [...twenty, '/repo/a.ts'] }))).toBe(
      'invalid_args',
    );
  });

  it('unknown agent → unknown_agent listing the registered ids', async () => {
    const h = harness();
    const r = await whenOn(h.deps).openSession(caller(), sessionArgs({ agent: 'nope' }));
    expect(code(r)).toBe('unknown_agent');
    expect(!r.ok && r.error.valid).toEqual(['claude', 'codex']);
    expect(h.opens).toEqual([]);
  });

  it('command not resolving → command_not_found, nothing opened', async () => {
    const h = harness();
    const r = await whenOn(h.deps).openTerminal(caller(), {
      path: '/repo',
      command: 'nope',
    });
    expect(code(r)).toBe('command_not_found');
    expect(h.opens).toEqual([]);
  });

  it('invalid args', async () => {
    const h = harness();
    const c = whenOn(h.deps);
    const bad = async (p: Promise<Result<unknown>>) => expect(code(await p)).toBe('invalid_args');
    await bad(c.openSession(caller(), sessionArgs({ extra: 1 })));
    await bad(c.openSession(caller(), sessionArgs({ label: 'x'.repeat(81) })));
    await bad(c.openSession(caller(), { path: '/repo' }));
    await bad(c.openSession(caller(), sessionArgs({ focus: 'yes' })));
    await bad(c.openSession(caller(), sessionArgs({ path: '' })));
    await bad(c.openSession(caller(), null));
    await bad(c.openSession(caller(), ['/repo', 'claude']));
    await bad(c.openFile(caller(), { path: '/repo/a.ts', line: 0 }));
    await bad(c.openFile(caller(), { path: '/repo/a.ts', line: 1.5 }));
    await bad(c.openFile(caller(), { path: '/repo/a.ts', column: 0 }));
    await bad(c.openTerminal(caller(), { path: '/repo', command: 'n', args: Array(65).fill('a') }));
    await bad(c.openTerminal(caller(), { path: '/repo', command: 'n', args: ['a', 2] }));
    await bad(c.openTerminal(caller(), { path: '/repo', command: 'n'.repeat(1025) }));
    await bad(c.openTerminal(caller(), { path: '/repo', command: '' }));
    await bad(c.openTerminal(caller(), { path: '/repo', command: 'n', args: null }));
    await bad(
      c.openTerminal(caller(), { path: '/repo', command: 'n', args: ['a'.repeat(8 * 1024 + 1)] }),
    );
    expect(h.opens).toEqual([]);
    expect(h.files).toEqual([]);
  });

  it('label of 80 chars is accepted', async () => {
    const h = harness();
    const r = await whenOn(h.deps).openSession(caller(), sessionArgs({ label: 'x'.repeat(80) }));
    expect(code(r)).toBe('ok');
    expect(h.opens[0].label).toBe('x'.repeat(80));
  });

  it('focus defaults to true', async () => {
    const h = harness();
    const c = whenOn(h.deps);
    await c.openSession(caller(), sessionArgs());
    await c.openSession(caller(), sessionArgs({ focus: false }));
    await c.openFile(caller(), { path: '/repo/a.ts' });
    expect(h.opens.map((o) => o.focus)).toEqual([true, false]);
    expect(h.files[0].focus).toBe(true);
    expect(h.opens[0].label).toBeUndefined();
  });

  it('open_terminal passes {kind:"command", command, args} and the default label is the command leaf', async () => {
    const h = harness();
    const c = whenOn(h.deps);
    const r = await c.openTerminal(caller(), {
      path: '/repo',
      command: '/usr/local/bin/cursor-agent',
      args: ['-p', 'x'],
    });
    expect(h.opens[0].launch).toEqual({
      kind: 'command',
      command: { command: '/usr/local/bin/cursor-agent', args: ['-p', 'x'] },
    });
    expect(r.ok && r.value.agent).toBe('cursor-agent');
    expect(h.opens[0].label).toBe('cursor-agent');
    expect(r.ok && r.value.label).toBe('cursor-agent');
    await c.openTerminal(caller(), { path: '/repo', command: 'node' });
    expect(h.opens[1].launch).toEqual({ kind: 'command', command: { command: 'node', args: [] } });
    await c.openTerminal(caller(), { path: '/repo', command: 'node', label: 'Build' });
    expect(h.opens[2].label).toBe('Build');
  });

  it('close_when_done defaults to false and is passed through for both open tools (CON-152)', async () => {
    const h = harness();
    const c = whenOn(h.deps);
    await c.openSession(caller(), sessionArgs());
    await c.openSession(caller(), sessionArgs({ close_when_done: true }));
    await c.openTerminal(caller(), { path: '/repo', command: 'node', close_when_done: true });
    expect(h.opens.map((o) => o.closeWhenDone)).toEqual([false, true, true]);
  });

  it('close_when_done that is not a boolean → invalid_args, nothing opened (CON-152)', async () => {
    const h = harness();
    const c = whenOn(h.deps);
    expect(code(await c.openSession(caller(), sessionArgs({ close_when_done: 'yes' })))).toBe(
      'invalid_args',
    );
    expect(
      code(await c.openTerminal(caller(), { path: '/repo', command: 'node', close_when_done: 1 })),
    ).toBe('invalid_args');
    expect(h.opens).toEqual([]);
  });

  it('success returns {session_id, handle: claimHandle(id), label, agent}', async () => {
    const h = harness();
    const r = await whenOn(h.deps).openSession(caller(), sessionArgs({ label: 'Worker' }));
    expect(r).toEqual({
      ok: true,
      value: { session_id: 'new-1-0', handle: 'h-new-1-0', label: 'Worker', agent: 'claude' },
    });
    expect(h.logs).toEqual([
      {
        message: 'control open',
        data: { tool: 'open_session', caller: 'claude-1', sessionId: 'new-1-0', path: '/repo' },
      },
    ]);
  });

  it('handle null when claimHandle is null', async () => {
    const h = harness({ claimHandle: () => null });
    const r = await whenOn(h.deps).openSession(caller(), sessionArgs());
    expect(r.ok && r.value.handle).toBeNull();
  });

  it('brief_unavailable from openSession maps to the error, rate window not charged', async () => {
    const h = harness();
    h.outcome = async () => ({ ok: false, code: 'brief_unavailable', message: 'brief-io' });
    const c = whenOn(h.deps);
    for (let i = 0; i < OPEN_RATE_PER_CALLER + 2; i++) {
      const r = await c.openSession(caller(), sessionArgs());
      expect(r).toEqual({
        ok: false,
        error: { code: 'brief_unavailable', message: 'brief-io', retryable: false },
      });
    }
    h.outcome = async (req) => ({ ok: true, sessionId: 's', label: req.label ?? 'x' });
    expect(code(await c.openSession(caller(), sessionArgs()))).toBe('ok');
  });

  it('spawn_unconfirmed includes its session id and is not retryable', async () => {
    const h = harness();
    h.outcome = async () => ({
      ok: false,
      code: 'spawn_unconfirmed',
      message: 'launch is unconfirmed',
      sessionId: 'created-1',
    });
    expect(await whenOn(h.deps).openSession(caller(), sessionArgs())).toEqual({
      ok: false,
      error: {
        code: 'spawn_unconfirmed',
        message: 'launch is unconfirmed',
        retryable: false,
        sessionId: 'created-1',
      },
    });
  });

  it.each(['open_failed', 'spawn_unconfirmed'] as const)(
    '%s consumes the existing open budget when a pane was created',
    async (refusal) => {
      const h = harness();
      let count = 0;
      h.outcome = async () => ({
        ok: false,
        code: refusal,
        message: 'launch refused',
        sessionId: `created-${++count}`,
      });
      const c = whenOn(h.deps);
      for (let i = 0; i < OPEN_RATE_PER_CALLER; i++) {
        expect(await c.openSession(caller(), sessionArgs())).toMatchObject({
          ok: false,
          error: { code: refusal, sessionId: `created-${i + 1}` },
        });
      }
      expect(code(await c.openSession(caller(), sessionArgs()))).toBe('rate_limited');
      expect(count).toBe(OPEN_RATE_PER_CALLER);
    },
  );

  it('server_stopping is retryable', async () => {
    const h = harness();
    h.outcome = async () => ({
      ok: false,
      code: 'server_stopping',
      message: 'server is stopping',
    });
    expect(await whenOn(h.deps).openSession(caller(), sessionArgs())).toEqual({
      ok: false,
      error: { code: 'server_stopping', message: 'server is stopping', retryable: true },
    });
  });

  it('openSession throwing → open_failed (logged), the reservation released', async () => {
    const h = harness();
    const c = whenOn(h.deps);
    h.outcome = async () => {
      throw new Error('boom');
    };
    for (let i = 0; i < OPEN_RATE_PER_CALLER; i++) {
      const r = await c.openSession(caller(), sessionArgs());
      expect(r).toEqual({
        ok: false,
        error: { code: 'open_failed', message: 'boom', retryable: false },
      });
    }
    expect(h.logs.at(-1)).toEqual({
      message: 'control call failed',
      data: { tool: 'open_session', caller: 'claude-1', path: '/repo', error: 'boom' },
    });
    h.outcome = async () => ({ ok: true, sessionId: 's', label: 'x' });
    expect(code(await c.openSession(caller(), sessionArgs()))).toBe('ok');
  });

  it('openFile throwing → open_failed (logged)', async () => {
    const h = harness({
      openFile: async () => {
        throw new Error('no window');
      },
    });
    const r = await whenOn(h.deps).openFile(caller(), { path: '/repo/a.ts' });
    expect(r).toEqual({
      ok: false,
      error: { code: 'open_failed', message: 'no window', retryable: false },
    });
    expect(h.logs).toEqual([
      {
        message: 'control call failed',
        data: { tool: 'open_file', caller: 'claude-1', path: '/repo/a.ts', error: 'no window' },
      },
    ]);
  });

  it('the two open tools share a rolling per-caller limit', async () => {
    const h = harness();
    const c = whenOn(h.deps);
    const start = h.clock.t;
    for (let i = 0; i < OPEN_RATE_PER_CALLER; i++) {
      expect(
        code(
          await (i % 2
            ? c.openTerminal(caller(), { path: '/repo', command: 'node' })
            : c.openSession(caller(), sessionArgs())),
        ),
      ).toBe('ok');
      h.clock.t += 1000;
    }
    expect(code(await c.openSession(caller(), sessionArgs()))).toBe('rate_limited');
    expect(code(await c.openTerminal(caller(), { path: '/repo', command: 'node' }))).toBe(
      'rate_limited',
    );
    expect(code(await c.openSession(caller(2), sessionArgs()))).toBe('ok');
    h.clock.t = start + 60_000 + 1;
    expect(code(await c.openSession(caller(), sessionArgs()))).toBe('ok');
  });

  it('failed validations are not charged', async () => {
    const h = harness();
    const c = whenOn(h.deps);
    for (let i = 0; i < ACT_RATE_PER_CALLER + 5; i++) {
      expect(code(await c.openSession(caller(), sessionArgs({ path: '/gone' })))).toBe(
        'path_missing',
      );
      expect(code(await c.openSession(caller(), sessionArgs({ agent: 'nope' })))).toBe(
        'unknown_agent',
      );
    }
    expect(code(await c.openSession(caller(), sessionArgs()))).toBe('ok');
  });

  it('the open limit is shared across callers', async () => {
    const h = harness();
    const c = whenOn(h.deps);
    for (let i = 0; i < OPEN_RATE_GLOBAL; i++)
      expect(code(await c.openSession(caller(i % 4), sessionArgs()))).toBe('ok');
    expect(code(await c.openSession(caller(99), sessionArgs()))).toBe('rate_limited');
  });

  it('in-flight opens count toward the per-caller limit', async () => {
    const h = harness();
    const gates: Array<() => void> = [];
    h.outcome = (req) =>
      new Promise((resolve) =>
        gates.push(() => resolve({ ok: true, sessionId: 's', label: req.label ?? 'x' })),
      );
    const c = whenOn(h.deps);
    const pending = Array.from({ length: OPEN_RATE_PER_CALLER + 1 }, () =>
      c.openSession(caller(), sessionArgs()),
    );
    await new Promise((r) => setTimeout(r, 0));
    for (const g of gates) g();
    const codes = (await Promise.all(pending)).map(code);
    expect(codes.filter((x) => x === 'ok')).toHaveLength(OPEN_RATE_PER_CALLER);
    expect(codes.filter((x) => x === 'rate_limited')).toHaveLength(1);
    expect(h.opens).toHaveLength(OPEN_RATE_PER_CALLER);
  });

  it('concurrent: the global cap holds across callers in flight together', async () => {
    const h = harness();
    const gates: Array<() => void> = [];
    h.outcome = (req) =>
      new Promise((resolve) =>
        gates.push(() => resolve({ ok: true, sessionId: 's', label: req.label ?? 'x' })),
      );
    const c = whenOn(h.deps);
    const pending = Array.from({ length: OPEN_RATE_GLOBAL + 5 }, (_, i) =>
      c.openSession(caller(i % 5), sessionArgs()),
    );
    await new Promise((r) => setTimeout(r, 0));
    for (const g of gates) g();
    const codes = (await Promise.all(pending)).map(code);
    expect(codes.filter((x) => x === 'ok')).toHaveLength(OPEN_RATE_GLOBAL);
    expect(codes.filter((x) => x === 'rate_limited')).toHaveLength(5);
  });

  it('a reservation released by a failure frees the slot while the others are still in flight', async () => {
    const h = harness();
    const gates: Array<(o: McpOpenOutcome) => void> = [];
    h.outcome = () => new Promise((resolve) => gates.push(resolve));
    const c = whenOn(h.deps);
    const pending = Array.from({ length: OPEN_RATE_PER_CALLER }, () =>
      c.openSession(caller(), sessionArgs()),
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(code(await c.openSession(caller(), sessionArgs()))).toBe('rate_limited');
    gates[0]({ ok: false, code: 'brief_unavailable', message: 'x' });
    expect(code(await pending[0])).toBe('brief_unavailable');
    const retry = c.openSession(caller(), sessionArgs());
    await new Promise((r) => setTimeout(r, 0));
    expect(code(await c.openSession(caller(), sessionArgs()))).toBe('rate_limited');
    for (const g of gates.slice(1)) g({ ok: true, sessionId: 's', label: 'x' });
    expect((await Promise.all([...pending.slice(1), retry])).map(code)).toEqual(
      Array(OPEN_RATE_PER_CALLER).fill('ok'),
    );
  });

  it('open_file does not spend the act budget', async () => {
    const h = harness();
    const c = whenOn(h.deps);
    for (let i = 0; i < SHOW_RATE_PER_CALLER; i++)
      expect(code(await c.openFile(caller(), { path: '/repo/a.ts' }))).toBe('ok');
    expect(code(await c.openSession(caller(), sessionArgs()))).toBe('ok');
  });

  it('homeOf undefined → not_in_session', async () => {
    const h = harness();
    const c = whenOn(h.deps);
    const stranger: Caller = { handle: 'x-1', sessionId: 'gone' };
    expect(code(await c.openSession(stranger, sessionArgs()))).toBe('not_in_session');
    expect(code(await c.openTerminal(stranger, { path: '/repo', command: 'node' }))).toBe(
      'not_in_session',
    );
    expect(code(await c.openFile(stranger, { path: '/repo/a.ts' }))).toBe('not_in_session');
    expect(code(await c.openFile({ handle: 'x-1', sessionId: null }, { path: '/repo/a.ts' }))).toBe(
      'not_in_session',
    );
    expect(h.opens).toEqual([]);
  });

  it('openedBy is {handle, sessionId} of the caller', async () => {
    const h = harness();
    await whenOn(h.deps).openTerminal(caller(3), { path: '/repo', command: 'node' });
    expect(h.opens[0].openedBy).toEqual({ handle: 'claude-3', sessionId: 'caller-3' });
  });

  it('check order: invalid_args before rate_limited before not_in_session before path checks', async () => {
    const h = harness();
    const c = whenOn(h.deps);
    for (let i = 0; i < OPEN_RATE_PER_CALLER; i++) await c.openSession(caller(), sessionArgs());
    expect(code(await c.openSession(caller(), sessionArgs({ extra: 1 })))).toBe('invalid_args');
    expect(code(await c.openSession(caller(), sessionArgs({ path: '/gone' })))).toBe(
      'rate_limited',
    );
    const stranger: Caller = { handle: 'x-1', sessionId: 'gone' };
    expect(code(await c.openSession(stranger, sessionArgs({ path: '/gone', agent: 'nope' })))).toBe(
      'not_in_session',
    );
    expect(
      code(await c.openSession(caller(2), sessionArgs({ path: '/repo/a.ts', agent: 'nope' }))),
    ).toBe('not_a_directory');
  });
});

describe('prepare/run (spec 2026-10-30-conduit-mcp-tool-policy §3.3)', () => {
  const ok = <T>(r: Result<T>): T => {
    if (!r.ok) throw new Error(`expected ok, got ${r.error.code}`);
    return r.value;
  };
  const call = <T>(r: Result<Prepared<T>>): PreparedCall<T> => {
    const p = ok(r);
    if ('done' in p) throw new Error('expected a call, got a done answer');
    return p;
  };
  const NO_MOVE = ctxOf();

  it('prepare resolves and summarises', async () => {
    const h = harness({ agentIds: () => ['a'] });
    h.kinds['/home/main/w'] = 'dir';
    const c = createControlHandlers(h.deps);
    const s = call(await c.prepareOpenSession(caller(), { path: 'w', agent: 'a' }, NO_MOVE));
    expect(s.summary).toEqual({
      tool: 'open_session',
      path: '/home/main/w',
      agent: 'a',
      focus: true,
    });
    const s2 = call(await c.prepareOpenSession(caller(), { path: 'w', agent: 'a' }, NO_MOVE));
    expect(h.opens).toEqual([]);
    expect(code(await s2.run())).toBe('ok');
    expect(h.opens).toHaveLength(1);
    const t = call(
      await c.prepareOpenTerminal(
        caller(),
        { path: '/repo', command: 'node', args: ['-e', '1'], focus: false },
        NO_MOVE,
      ),
    );
    expect(t.summary).toEqual({
      tool: 'open_terminal',
      path: '/repo',
      command: 'node -e 1',
      focus: false,
    });
    const f = call(await c.prepareOpenFile(caller(), { path: 'src/a.ts', line: 4 }, NO_MOVE));
    expect(f.summary).toEqual({ tool: 'open_file', path: '/home/main/src/a.ts', line: 4 });
    const f2 = call(await c.prepareOpenFile(caller(), { path: '/repo/a.ts' }, NO_MOVE));
    expect(f2.summary).toEqual({ tool: 'open_file', path: '/repo/a.ts', line: null });
  });

  it('move no forces focus false', async () => {
    const h = harness();
    const c = createControlHandlers(h.deps);
    const s = call(await c.prepareOpenSession(caller(), sessionArgs({ focus: true }), ctxOf('no')));
    const t = call(
      await c.prepareOpenTerminal(caller(), { path: '/repo', command: 'node' }, ctxOf('no')),
    );
    expect(s.summary).toMatchObject({ focus: false });
    expect(t.summary).toMatchObject({ focus: false });
    await s.run();
    await t.run();
    expect(h.opens.map((o) => o.focus)).toEqual([false, false]);
    const y = call(await c.prepareOpenSession(caller(), sessionArgs(), ctxOf('yes')));
    expect(y.summary).toMatchObject({ focus: true });
    await y.run();
    expect(h.opens[2].focus).toBe(true);
  });

  it('opens spend actions, and refused opens leave the rest of the action budget available', async () => {
    const c = createControlHandlers(harness().deps);
    for (let i = 0; i < OPEN_RATE_PER_CALLER; i++)
      expect(
        code(await call(await c.prepareOpenSession(caller(), sessionArgs(), NO_MOVE)).run()),
      ).toBe('ok');
    for (let i = OPEN_RATE_PER_CALLER; i < ACT_RATE_PER_CALLER; i++) {
      expect(await c.prepareOpenSession(caller(), sessionArgs(), NO_MOVE)).toMatchObject({
        error: {
          code: 'rate_limited',
          message: `more than ${OPEN_RATE_PER_CALLER} sessions and terminals opened in a minute; try again in 60 seconds`,
        },
      });
      expect(code(await call(await act(c, caller())).run())).toBe('ok');
    }
    expect(await act(c, caller())).toMatchObject({
      error: {
        code: 'rate_limited',
        message: `more than ${ACT_RATE_PER_CALLER} actions in a minute; try again in 60 seconds`,
      },
    });
  });

  it.each([
    {
      trust: 'own',
      perCaller: ACT_RATE_PER_CALLER,
      perMachine: ACT_RATE_GLOBAL,
      views: SHOW_RATE_PER_CALLER,
    },
    {
      trust: 'other',
      perCaller: OTHER_ACT_RATE_PER_CALLER,
      perMachine: OTHER_ACT_RATE_PER_MACHINE,
      views: OTHER_SHOW_RATE_PER_CALLER,
    },
  ] as const)(
    'enforces the action and view limits for $trust remote agents',
    async ({ trust, perCaller, perMachine, views }) => {
      const c = createControlHandlers(harness().deps);
      for (let i = 0; i < perCaller; i++)
        expect(code(await act(c, remoteCaller(trust)))).toBe('ok');
      expect(code(await act(c, remoteCaller(trust)))).toBe('rate_limited');
      for (let i = perCaller; i < perMachine; i++)
        expect(code(await act(c, remoteCaller(trust, i + 2)))).toBe('ok');
      expect(code(await act(c, remoteCaller(trust, perMachine + 2)))).toBe('rate_limited');
      for (let i = 0; i < views; i++)
        expect(code(await c.prepareListAgents(remoteCaller(trust), {}))).toBe('ok');
      expect(code(await c.prepareListAgents(remoteCaller(trust), {}))).toBe('rate_limited');
      for (let i = views; i < SHOW_RATE_PER_MACHINE; i++)
        expect(code(await c.prepareListAgents(remoteCaller(trust, i + 2), {}))).toBe('ok');
      expect(
        code(await c.prepareListAgents(remoteCaller(trust, SHOW_RATE_PER_MACHINE + 2), {})),
      ).toBe('rate_limited');
    },
  );

  it('opens stop at the shared limit while other actions can still run', async () => {
    const h = harness();
    const c = createControlHandlers(h.deps);
    for (let i = 0; i < OPEN_RATE_PER_CALLER; i++)
      ok(
        await (i % 2
          ? c.prepareOpenTerminal(caller(), { path: '/repo', command: 'node' }, NO_MOVE)
          : c.prepareOpenSession(caller(), sessionArgs(), NO_MOVE)),
      );
    expect(code(await c.prepareOpenSession(caller(), sessionArgs(), NO_MOVE))).toBe('rate_limited');
    for (let i = OPEN_RATE_PER_CALLER; i < OPEN_RATE_GLOBAL; i++)
      call(await c.prepareOpenSession(caller(2 + (i % 3)), sessionArgs(), NO_MOVE));
    const r = await c.prepareOpenSession(caller(99), sessionArgs(), NO_MOVE);
    expect(code(r)).toBe('rate_limited');
    expect(r.ok ? '' : r.error.message).toBe(
      'too many sessions and terminals opened in Conduit this minute; try again in 60 seconds',
    );
    for (let i = OPEN_RATE_GLOBAL; i < ACT_RATE_GLOBAL; i++)
      expect(code(await act(c, caller(2 + (i % 3))))).toBe('ok');
    expect(await act(c, caller(99))).toMatchObject({
      error: { message: 'too many actions in Conduit this minute; try again in 60 seconds' },
    });
  });

  it('show budget', async () => {
    const h = harness();
    const c = createControlHandlers(h.deps);
    for (let i = 0; i < SHOW_RATE_PER_CALLER; i++)
      call(await c.prepareOpenFile(caller(), { path: '/repo/a.ts' }, NO_MOVE));
    expect(code(await c.prepareOpenFile(caller(), { path: '/repo/a.ts' }, NO_MOVE))).toBe(
      'rate_limited',
    );
    expect(code(await c.prepareOpenFile(caller(2), { path: '/repo/a.ts' }, NO_MOVE))).toBe('ok');
    expect(code(await c.prepareOpenSession(caller(), sessionArgs(), NO_MOVE))).toBe('ok');
  });

  it('a refusal after the reservation refunds', async () => {
    const h = harness();
    const c = createControlHandlers(h.deps);
    for (let i = 0; i < ACT_RATE_PER_CALLER + 5; i++) {
      expect(
        code(await c.prepareOpenSession(caller(), sessionArgs({ path: '/gone' }), NO_MOVE)),
      ).toBe('path_missing');
      expect(
        code(await c.prepareOpenTerminal(caller(), { path: '/repo', command: 'nope' }, NO_MOVE)),
      ).toBe('command_not_found');
    }
    for (let i = 0; i < SHOW_RATE_PER_CALLER + 5; i++)
      expect(code(await c.prepareOpenFile(caller(), { path: '/repo' }, NO_MOVE))).toBe(
        'not_a_file',
      );
    expect(code(await c.prepareOpenSession(caller(), sessionArgs(), NO_MOVE))).toBe('ok');
    expect(code(await c.prepareOpenFile(caller(), { path: '/repo/a.ts' }, NO_MOVE))).toBe('ok');
  });

  it('run failure refunds; success keeps', async () => {
    const h = harness();
    h.outcome = async () => ({ ok: false, code: 'brief_unavailable', message: 'x' });
    const c = createControlHandlers(h.deps);
    for (let i = 0; i < ACT_RATE_PER_CALLER + 5; i++) {
      const p = call(await c.prepareOpenSession(caller(), sessionArgs(), NO_MOVE));
      expect(code(await p.run())).toBe('brief_unavailable');
    }
    h.outcome = async (req) => ({ ok: true, sessionId: 's', label: req.label ?? 'x' });
    for (let i = 0; i < OPEN_RATE_PER_CALLER; i++) {
      const p = call(await c.prepareOpenSession(caller(), sessionArgs(), NO_MOVE));
      expect(code(await p.run())).toBe('ok');
      p.release();
    }
    expect(code(await c.prepareOpenSession(caller(), sessionArgs(), NO_MOVE))).toBe('rate_limited');
  });

  it('release is idempotent', async () => {
    const h = harness();
    const c = createControlHandlers(h.deps);
    const held = [];
    for (let i = 0; i < OPEN_RATE_PER_CALLER; i++)
      held.push(call(await c.prepareOpenSession(caller(), sessionArgs(), NO_MOVE)));
    held[0].release();
    held[0].release();
    held[0].release();
    expect(code(await c.prepareOpenSession(caller(), sessionArgs(), NO_MOVE))).toBe('ok');
    expect(code(await c.prepareOpenSession(caller(), sessionArgs(), NO_MOVE))).toBe('rate_limited');
  });
});

describe('open limit retries', () => {
  it('says when the next one is possible, and it is then', async () => {
    const h = harness();
    let now = 1_000_000;
    h.deps.now = () => now;
    const c = createControlHandlers(h.deps);
    const open = async (n = 1) => {
      const r = await c.prepareOpenSession(caller(n), sessionArgs(), ctxOf());
      return r.ok ? 'ok' : r.error.message.replace(/.*; /, '');
    };
    expect(await open()).toBe('ok');
    now += 20_000;
    for (let i = 1; i < OPEN_RATE_PER_CALLER; i++) expect(await open()).toBe('ok');
    now += 100;
    expect(await open()).toBe('try again in 40 seconds');
    now = 1_059_999;
    expect(await open()).toBe('try again in 1 second');
    now = 1_060_000;
    expect(await open()).toBe('ok');
    expect(await open()).toBe('try again in 20 seconds');
  });

  it('says it for the limit of all agents together too', async () => {
    const h = harness();
    let now = 1_000_000;
    h.deps.now = () => now;
    const c = createControlHandlers(h.deps);
    const open = async (n: number) => {
      const r = await c.prepareOpenSession(caller(n), sessionArgs(), ctxOf());
      return r.ok ? 'ok' : r.error.message.replace(/.*; /, '');
    };
    expect(await open(2)).toBe('ok');
    now += 10_000;
    for (let i = 0; i < OPEN_RATE_PER_CALLER; i++) expect(await open(1)).toBe('ok');
    now += 10_000;
    for (let i = OPEN_RATE_PER_CALLER + 1; i < OPEN_RATE_GLOBAL; i++)
      expect(await open(3)).toBe('ok');
    expect(await open(1)).toBe('try again in 50 seconds');
    expect(await open(4)).toBe('try again in 40 seconds');
  });
});

describe('tool schemas (plan B5)', () => {
  // Flat JSON Schema only: no combinators or references a CLI's validator might reject.
  const ALLOWED = new Set([
    'type',
    'properties',
    'required',
    'enum',
    'items',
    'minItems',
    'maxItems',
    'maxLength',
    'minimum',
    'maximum',
    'default',
    'additionalProperties',
    'description',
  ]);
  const walk = (node: unknown, path: string, bad: string[]) => {
    if (typeof node !== 'object' || node === null) return;
    for (const [k, v] of Object.entries(node)) {
      if (!ALLOWED.has(k)) bad.push(`${path}.${k}`);
      if (k === 'properties' && typeof v === 'object' && v !== null) {
        for (const [p, sub] of Object.entries(v)) walk(sub, `${path}.properties.${p}`, bad);
      } else if (k === 'items') walk(v, `${path}.items`, bad);
    }
  };

  it('schemas use only the allowed keywords', () => {
    const bad: string[] = [];
    for (const t of toolSchemas()) walk(t.inputSchema, t.name, bad);
    expect(bad).toEqual([]);
  });

  it('exposes flat read_screen and send_input schemas with their contract descriptions', () => {
    const byName = new Map(toolSchemas().map((tool) => [tool.name, tool]));
    expect(byName.get('read_screen')?.description).toContain(
      "parent sees its subagents' raw screens",
    );
    expect(byName.get('read_screen')?.inputSchema).toMatchObject({
      properties: {
        session: { type: 'string' },
        lines: { type: 'integer', minimum: 1, maximum: 200, default: 60 },
      },
      required: ['session'],
    });
    expect(byName.get('send_input')?.description).toContain('asks the human by default');
    expect(byName.get('send_input')?.description).toContain("subagents that don't speak MCP");
    expect(byName.get('send_input')?.inputSchema).toMatchObject({
      properties: {
        session: { type: 'string' },
        text: { type: 'string', maxLength: 4000 },
        keys: { type: 'array', maxItems: 20 },
        submit: { type: 'boolean', default: false },
      },
      required: ['session'],
    });
  });
});

describe('session tool descriptions', () => {
  it('state that focus:true can end on-screen access', () => {
    const sentence =
      " focus:true (default) moves the human's view to it, which can end your on-screen access; when opening several, pass focus:false for all but the last.";
    const byName = new Map(toolSchemas().map((t) => [t.name, t.description]));
    for (const name of ['open_session', 'open_terminal'])
      expect(byName.get(name)?.endsWith(sentence)).toBe(true);
    expect(byName.get('open_file')).not.toContain('on-screen access');
  });
});

describe('open_session model and message (CON-148)', () => {
  const NO_MOVE = ctxOf();

  it('distinguishes a failed first-message store from an open with no message', async () => {
    const seen: Array<[string | null, boolean]> = [];
    const h = harness({
      observeStartup: async (_id, _handle, _caller, messageId, requested) => {
        seen.push([messageId, requested]);
        return { startup: 'starting' };
      },
      sendMessage: async () => ({ ok: false, error: toolError('open_failed', 'store failed') }),
    });
    await whenOn(h.deps).openSession(caller(), sessionArgs());
    const failed = await whenOn(h.deps).openSession(caller(), sessionArgs({ message: 'task' }));
    expect(seen).toEqual([
      [null, false],
      [null, true],
    ]);
    expect(failed.ok && failed.value).toMatchObject({ startup: 'starting', message: { id: null } });
  });

  it('passes the caller deadline and cancellation to startup observation', async () => {
    const aborter = new AbortController();
    let observed: { signal: AbortSignal; deadlineMs?: number } | undefined;
    const h = harness({
      observeStartup: async (_id, _handle, _caller, _message, _requested, options) => {
        observed = options;
        return { startup: 'waiting_at_prompt', screen_excerpt: 'Trust this folder?' };
      },
    });
    const context = { ...ctxOf(), signal: aborter.signal, deadlineMs: 1234 };
    const prepared = await createControlHandlers(h.deps).prepareOpenSession(
      caller(),
      sessionArgs(),
      context,
    );
    if (!prepared.ok || 'done' in prepared.value) throw new Error('expected prepared call');
    const result = await prepared.value.run();
    expect(observed).toEqual({ signal: aborter.signal, deadlineMs: 1234 });
    expect(result.ok && result.value).toMatchObject({
      startup: 'waiting_at_prompt',
      screen_excerpt: 'Trust this folder?',
    });
  });

  it('passes a valid model through to openSession', async () => {
    const h = harness();
    const r = await whenOn(h.deps).openSession(caller(), sessionArgs({ model: 'gpt-6.1-terra' }));
    expect(code(r)).toBe('ok');
    expect(h.opens[0].model).toBe('gpt-6.1-terra');
  });

  it('a model outside the plain-name shape → invalid_args, nothing opened', async () => {
    const h = harness();
    const c = whenOn(h.deps);
    for (const model of ['gpt 6', 'a&b', '-m', '', 'x'.repeat(65), 7]) {
      expect(code(await c.openSession(caller(), sessionArgs({ model })))).toBe('invalid_args');
    }
    expect(h.opens).toEqual([]);
  });

  it('an agent with no adapter takes no model → invalid_args, nothing opened', async () => {
    const h = harness({ agentIds: () => ['claude', 'sh'] });
    const r = await whenOn(h.deps).openSession(caller(), sessionArgs({ agent: 'sh', model: 'x' }));
    expect(code(r)).toBe('invalid_args');
    expect(!r.ok && r.error.message).toBe("this agent doesn't take a model");
    expect(h.opens).toEqual([]);
  });

  it('the approval summary shows the model', async () => {
    const h = harness();
    h.kinds['/home/main/w'] = 'dir';
    const s = await createControlHandlers(h.deps).prepareOpenSession(
      caller(),
      sessionArgs({ path: 'w', model: 'opus' }),
      NO_MOVE,
    );
    expect(s.ok && 'summary' in s.value && s.value.summary).toEqual({
      tool: 'open_session',
      path: '/home/main/w',
      agent: 'claude',
      focus: true,
      model: 'opus',
    });
  });

  it('the approval summary names the space the new agent opens in', async () => {
    const h = harness({ spaceNameOf: (id) => (id === 'caller-1' ? 'shop' : undefined) });
    h.kinds['/home/main/w'] = 'dir';
    const handlers = createControlHandlers(h.deps);
    const summaryFor = async (n: number) => {
      const s = await handlers.prepareOpenSession(caller(n), sessionArgs({ path: 'w' }), NO_MOVE);
      return s.ok && 'summary' in s.value && s.value.summary;
    };
    expect(await summaryFor(1)).toMatchObject({ tool: 'open_session', space: 'shop' });
    expect(await summaryFor(2)).not.toHaveProperty('space');
  });

  it('the approval summary counts the first message in characters, not bytes', async () => {
    const h = harness();
    h.kinds['/home/main/w'] = 'dir';
    const s = await createControlHandlers(h.deps).prepareOpenSession(
      caller(),
      sessionArgs({ path: 'w', message: '😀😀x' }),
      NO_MOVE,
    );
    expect(s.ok && 'summary' in s.value && s.value.summary).toEqual({
      tool: 'open_session',
      path: '/home/main/w',
      agent: 'claude',
      focus: true,
      message: 3,
    });
  });

  it('a message is stored once from the caller to the new handle, and the result carries message.id', async () => {
    const h = harness();
    const r = await whenOn(h.deps).openSession(caller(), sessionArgs({ message: 'start on T1' }));
    expect(r).toEqual({
      ok: true,
      value: {
        session_id: 'new-1-0',
        handle: 'h-new-1-0',
        label: 'T1',
        agent: 'claude',
        message: { id: 'm-1' },
      },
    });
    expect(h.sent).toEqual([
      {
        from: 'claude-1',
        args: { to: ['h-new-1-0'], body: 'start on T1' },
        opts: { allowUnconnected: true },
      },
    ]);
  });

  it('a message outside 1..16000 chars → invalid_args, nothing opened', async () => {
    const h = harness();
    const c = whenOn(h.deps);
    for (const message of ['', 'x'.repeat(16001)]) {
      expect(code(await c.openSession(caller(), sessionArgs({ message })))).toBe('invalid_args');
    }
    expect(h.opens).toEqual([]);
    expect(
      code(await whenOn(h.deps).openSession(caller(), sessionArgs({ message: 'x'.repeat(16000) }))),
    ).toBe('ok');
  });

  it('a message whose body is over the 32 KB send limit → invalid_args, nothing opened', async () => {
    const h = harness();
    const r = await whenOn(h.deps).openSession(
      caller(),
      sessionArgs({ message: '😀'.repeat(9000) }),
    );
    expect(code(r)).toBe('invalid_args');
    expect(h.opens).toEqual([]);
  });

  it('message while messaging is off → invalid_args before anything opens', async () => {
    const h = harness({ messageReady: () => false });
    const r = await whenOn(h.deps).openSession(caller(), sessionArgs({ message: 'hi' }));
    expect(code(r)).toBe('invalid_args');
    expect(!r.ok && r.error.message).toBe('message needs messaging on');
    expect(h.opens).toEqual([]);
    expect(h.sent).toEqual([]);
  });

  it('the first message goes through the send with allowUnconnected, and its id is reported', async () => {
    const h = harness();
    const r = await whenOn(h.deps).openSession(caller(), sessionArgs({ message: 'start on T1' }));
    expect(r).toMatchObject({
      ok: true,
      value: { handle: 'h-new-1-0', message: { id: 'm-1' } },
    });
    expect(h.sent).toEqual([
      {
        from: 'claude-1',
        args: { to: ['h-new-1-0'], body: 'start on T1' },
        opts: { allowUnconnected: true },
      },
    ]);
  });

  it('a store failure after the open is ok: the session stays, message.id is null with the error', async () => {
    const h = harness({
      sendMessage: async () => ({
        ok: false,
        error: toolError('store_unavailable', 'disk full'),
      }),
    });
    const r = await whenOn(h.deps).openSession(caller(), sessionArgs({ message: 'hi' }));
    expect(r).toMatchObject({
      ok: true,
      value: {
        session_id: 'new-1-0',
        handle: 'h-new-1-0',
        message: { id: null, error: { code: 'store_unavailable', message: 'disk full' } },
      },
    });
    expect(h.opens).toHaveLength(1);
  });

  it('a message with no handle to address is ok with message.id null', async () => {
    const h = harness({ claimHandle: () => null });
    const r = await whenOn(h.deps).openSession(caller(), sessionArgs({ message: 'hi' }));
    expect(r).toMatchObject({
      ok: true,
      value: {
        session_id: 'new-1-0',
        handle: null,
        message: { id: null, error: { code: 'open_failed' } },
      },
    });
    expect(h.sent).toEqual([]);
  });

  it('an unknown agent names the registered ids in valid, with a hint', async () => {
    const ids = Array.from({ length: 35 }, (_, i) => `agent-${i}`);
    const h = harness({ agentIds: () => ids });
    const r = await whenOn(h.deps).openSession(caller(), sessionArgs({ agent: 'nope' }));
    expect(r).toMatchObject({ ok: false, error: { code: 'unknown_agent' } });
    if (r.ok) return;
    expect(r.error.valid).toEqual(ids.slice(0, 30));
    expect(r.error.hint).toEqual(expect.stringContaining('list_agents'));
  });

  it('a model on an agent with no model flag names the ids that take one', async () => {
    const h = harness({ agentIds: () => ['claude', 'sh'] });
    const r = await whenOn(h.deps).openSession(
      caller(),
      sessionArgs({ agent: 'sh', model: 'opus' }),
    );
    expect(r).toMatchObject({ ok: false, error: { code: 'invalid_args' } });
    if (r.ok) return;
    expect(r.error.hint).toEqual(expect.stringContaining('claude'));
    expect(r.error.hint).toEqual(expect.stringContaining('capabilities.model_flag'));
  });

  it('message is not an open_terminal argument', async () => {
    const h = harness();
    const r = await whenOn(h.deps).openTerminal(caller(), {
      path: '/repo',
      command: 'node',
      message: 'hi',
    });
    expect(code(r)).toBe('invalid_args');
    expect(h.opens).toEqual([]);
  });
});

describe('open_session agent resolution (flexible-agent-contracts §3.1, §4.1)', () => {
  const NO_MOVE = ctxOf();

  it('a registered id wins over a PATH command of the same name', async () => {
    const h = harness({ agentIds: () => ['claude', 'kiro'] });
    const r = await whenOn(h.deps).openSession(caller(), sessionArgs({ agent: 'kiro' }));
    expect(r.ok).toBe(true);
    expect(h.opens[0].launch).toEqual({ kind: 'agent', agentId: 'kiro' });
  });

  it('a bare command on PATH opens a command session at its absolute path', async () => {
    const h = harness({ agentIds: () => ['claude'] });
    const r = await whenOn(h.deps).openSession(caller(), sessionArgs({ agent: 'kiro' }));
    expect(r).toMatchObject({ ok: true, value: { agent: 'kiro' } });
    expect(h.opens[0].launch).toEqual({
      kind: 'command',
      command: { command: '/usr/bin/kiro', args: [] },
    });
    expect(h.opens[0].label).toBe('kiro');
  });

  it('the approval summary shows the absolute path of a bare command', async () => {
    const h = harness({ agentIds: () => ['claude'] });
    const p = await createControlHandlers(h.deps).prepareOpenSession(
      caller(),
      sessionArgs({ agent: 'kiro' }),
      NO_MOVE,
    );
    expect(p.ok && 'summary' in p.value ? p.value.summary : null).toMatchObject({
      tool: 'open_session',
      agent: 'kiro',
      command: '/usr/bin/kiro',
    });
  });

  it.each(['powershell', 'node', 'git'])(
    'the refused leaf %s → invalid_args with a hint',
    async (agent) => {
      const h = harness({ agentIds: () => ['claude'] });
      const r = await whenOn(h.deps).openSession(caller(), sessionArgs({ agent }));
      expect(r).toMatchObject({ ok: false, error: { code: 'invalid_args' } });
      expect(!r.ok && r.error.hint).toContain('open_terminal');
      expect(h.opens).toEqual([]);
    },
  );

  it('a path as agent → invalid_args, nothing opened', async () => {
    const h = harness({ agentIds: () => ['claude'] });
    const r = await whenOn(h.deps).openSession(caller(), sessionArgs({ agent: 'C:\\x\\kiro' }));
    expect(code(r)).toBe('invalid_args');
    expect(h.opens).toEqual([]);
  });

  it('a name not on PATH → unknown_agent with a hint and the valid ids', async () => {
    const h = harness({ agentIds: () => ['claude'] });
    const r = await whenOn(h.deps).openSession(caller(), sessionArgs({ agent: 'nope' }));
    expect(r).toMatchObject({
      ok: false,
      error: { code: 'unknown_agent', valid: ['claude'] },
    });
    expect(!r.ok && r.error.hint).toContain('list_agents');
  });

  it('a bare codex gets the codex model flag', async () => {
    const h = harness({ agentIds: () => ['claude'] });
    const r = await whenOn(h.deps).openSession(
      caller(),
      sessionArgs({ agent: 'codex', model: 'gpt-6' }),
    );
    expect(r.ok).toBe(true);
    expect(h.opens[0].model).toBe('gpt-6');
    expect(h.opens[0].launch).toMatchObject({
      kind: 'command',
      command: { command: '/usr/bin/codex' },
    });
  });

  it('a model on a bare command without a model flag → invalid_args naming the ids that take one', async () => {
    const h = harness({ agentIds: () => ['claude', 'kiro'] });
    const r = await whenOn(h.deps).openSession(
      caller(),
      sessionArgs({ agent: 'kiro', model: 'k2' }),
    );
    expect(r).toMatchObject({ ok: false, error: { code: 'invalid_args' } });
    expect(!r.ok && r.error.hint).toEqual(expect.stringContaining('capabilities.model_flag'));
    expect(!r.ok && r.error.hint).toEqual(expect.stringContaining('claude'));
    expect(h.opens).toEqual([]);
  });

  it('a profile with a model_flag takes a model', async () => {
    const h = harness({
      agentIds: () => ['claude', 'kiro'],
      modelFlagOf: (id) => (id === 'kiro' ? '--m' : id === 'claude' ? '--model' : undefined),
    });
    const r = await whenOn(h.deps).openSession(
      caller(),
      sessionArgs({ agent: 'kiro', model: 'k2' }),
    );
    expect(r.ok).toBe(true);
    expect(h.opens[0].model).toBe('k2');
  });
});

describe('open_session bare commands: the ask and the path checks (flexible-agent-contracts §3.1)', () => {
  const NO_MOVE = ctxOf();
  const alwaysAsk = (r: Result<Prepared<unknown>>) =>
    r.ok && 'summary' in r.value ? r.value.alwaysAsk : 'not a call';

  it('a bare command is always asked; a registered id is not', async () => {
    const h = harness({ agentIds: () => ['claude'] });
    const c = createControlHandlers(h.deps);
    expect(
      alwaysAsk(await c.prepareOpenSession(caller(), sessionArgs({ agent: 'kiro' }), NO_MOVE)),
    ).toBe(true);
    expect(
      alwaysAsk(await c.prepareOpenSession(caller(), sessionArgs({ agent: 'claude' }), NO_MOVE)),
    ).toBe(false);
  });

  it('a PATH hit that is a symlink to a shell is refused, and nothing opens', async () => {
    const h = harness({ agentIds: () => ['claude'], realPath: async () => '/bin/bash' });
    const r = await whenOn(h.deps).openSession(caller(), sessionArgs({ agent: 'kiro' }));
    expect(r).toMatchObject({ ok: false, error: { code: 'invalid_args' } });
    expect(!r.ok && r.error.hint).toContain('open_terminal');
    expect(h.opens).toEqual([]);
  });

  it('a PATH hit with an unresolved real path is refused, and nothing opens', async () => {
    const h = harness({ agentIds: () => ['claude'], realPath: async () => null });
    const r = await whenOn(h.deps).openSession(caller(), sessionArgs({ agent: 'kiro' }));
    expect(r).toMatchObject({ ok: false, error: { code: 'invalid_args' } });
    expect(!r.ok && r.error.hint).toContain("couldn't resolve where kiro points");
    expect(h.opens).toEqual([]);
  });

  it('a PATH hit that is not a file is unknown_agent', async () => {
    const h = harness({
      agentIds: () => ['claude'],
      kindOf: async (abs) => (abs === '/repo' || abs === '/usr/bin/kiro' ? 'dir' : 'missing'),
    });
    expect(code(await whenOn(h.deps).openSession(caller(), sessionArgs({ agent: 'kiro' })))).toBe(
      'unknown_agent',
    );
  });
});

describe('list_agents (flexible-agent-contracts §4.2)', () => {
  it('answers through the call flow with the listing in its order', async () => {
    const row = (id: string, source: 'profile' | 'shell') => ({
      id,
      label: id,
      command: id,
      source,
      model: false,
      messaging: 'none' as const,
      notices: false,
      brief: false,
    });
    const h = harness({ agents: () => [row('shell:pwsh', 'shell'), row('zeta', 'profile')] });
    const c = createControlHandlers(h.deps);
    const p = await c.prepareListAgents(caller(), {});
    if (!p.ok || 'done' in p.value) throw new Error('expected a call');
    const r = await p.value.run();
    expect(r).toEqual({
      ok: true,
      value: { agents: [row('zeta', 'profile'), row('shell:pwsh', 'shell')], bare_commands: true },
    });
  });

  it('takes no arguments', async () => {
    const c = createControlHandlers(harness().deps);
    expect(code(await c.prepareListAgents(caller(), { path: '/repo' }))).toBe('invalid_args');
  });
});

it.each(['false', 'throw'] as const)(
  'multi-path file dispatch retains earlier result when current predicate becomes %s',
  async (change) => {
    let current = true;
    let release!: () => void;
    let entered = false;
    const gate = new Promise<void>((done) => {
      release = done;
    });
    const h = harness();
    for (const path of ['/a.ts', '/b.ts', '/c.ts']) h.kinds[path] = 'file';
    h.deps.openFile = async (request) => {
      h.files.push(request);
      if (request.path === '/a.ts') {
        entered = true;
        await gate;
      }
      return { sessionId: 'opened' };
    };
    const ctx = {
      ...ctxOf(),
      stillCurrent: () => {
        if (!current && change === 'throw') throw new Error('authority producer failed');
        return current;
      },
    };
    const control = createControlHandlers(h.deps);
    const preparedResult = await control.prepareOpenFile(
      caller(),
      { paths: ['/a.ts', '/b.ts', '/c.ts'], focus: true },
      ctx,
    );
    if (!preparedResult.ok || 'done' in preparedResult.value)
      throw new Error('expected prepared file batch');
    const prepared = preparedResult.value;
    const result = prepared.run();
    await Promise.resolve();
    expect(entered).toBe(true);
    current = false;
    release();
    expect(await result).toMatchObject({
      ok: true,
      value: {
        results: [
          { path: '/a.ts', opened: true },
          {
            path: '/b.ts',
            opened: false,
            error: { code: change === 'throw' ? 'open_failed' : 'tool_disabled' },
          },
          {
            path: '/c.ts',
            opened: false,
            error: { code: change === 'throw' ? 'open_failed' : 'tool_disabled' },
          },
        ],
      },
    });
    expect(h.files.map((request) => request.path)).toEqual(['/a.ts']);
  },
);
