import { describe, expect, it } from 'vitest';
import {
  ACT_RATE_GLOBAL,
  ACT_RATE_PER_CALLER,
  OTHER_ACT_RATE_PER_MACHINE,
  SHOW_RATE_PER_CALLER,
} from '../../../packages/workspace/conduit-mcp/rate-limits';
import type { Move, Reach } from '../../../packages/workspace/conduit-mcp/tool-policy';
import { type Result, toolError } from '../../../packages/workspace/conduit-mcp/types';
import type { McpUiAction, McpUiResult } from '../../../packages/workspace/conduit-mcp/ui-types';
import { PRETTY_FORMAT } from '../../../packages/workspace/source-control/git-history';
import type { SessionOpResult } from '../sessions/session-ops';
import {
  type AppControlHandlers,
  createAppControlHandlers,
  MAX_CLOSE_PATHS,
  MAX_URL_BYTES,
} from './app-control-tools';
import {
  type ControlCallContext,
  type ControlDeps,
  createControlHandlers,
  type Prepared,
  type PreparedCall,
  type TargetSession,
} from './control-tools';
import type { GitCall, GitRun } from './git-refs';
import type { Caller } from './tools';

const HOME = '/home/main';
const SHA = 'c'.repeat(40);

/** caller-1 and its peers: one it opened and one bystander in window 1, one in window 2. */
const TARGETS: TargetSession[] = [
  { sessionId: 'caller-1', handle: 'claude-1', parentSessionId: null },
  { sessionId: 'opened-1', handle: 'claude-2', parentSessionId: 'caller-1' },
  { sessionId: 'same-1', handle: 'codex-1', parentSessionId: null },
  { sessionId: 'other-1', handle: 'codex-2', parentSessionId: null },
];

function logRecord(sha: string, subject: string): string {
  const fmt = PRETTY_FORMAT.replace(/^format:/, '');
  return `${fmt
    .replace('%H', sha)
    .replace('%P', '')
    .replace('%D', '')
    .replace('%an', 'Ann')
    .replace('%ae', 'a@x')
    .replace('%at', '1700000000')
    .replace('%s', subject)
    .replace('%b', '')}\n`;
}

/** A repo at HOME with main, feature, tag v1 and a commit c1; /w/lib is an attached non-repo. */
const GIT_TABLE: Record<string, Partial<GitRun>> = {
  [`${HOME}|rev-parse --show-toplevel`]: { ok: true, stdout: `${HOME}\n` },
  [`${HOME}|rev-parse --symbolic-full-name v1`]: { ok: true, stdout: 'refs/tags/v1\n' },
  [`${HOME}|rev-parse --verify --quiet v1^{commit}`]: { ok: true, stdout: `${SHA}\n` },
  [`${HOME}|rev-parse --symbolic-full-name feature`]: { ok: true, stdout: 'refs/heads/feature\n' },
  [`${HOME}|rev-parse --verify --quiet feature^{commit}`]: { ok: true, stdout: `${SHA}\n` },
  [`${HOME}|rev-parse --verify --quiet c1^{commit}`]: { ok: true, stdout: `${SHA}\n` },
  // A branch literally named "working": only a range head may mean the working tree.
  [`${HOME}|rev-parse --symbolic-full-name working`]: { ok: true, stdout: 'refs/heads/working\n' },
  [`${HOME}|rev-parse --verify --quiet working^{commit}`]: { ok: true, stdout: `${SHA}\n` },
  [`${HOME}|log -1 --parents --decorate=full --pretty=${PRETTY_FORMAT} --end-of-options ${SHA}`]: {
    ok: true,
    stdout: logRecord(SHA, 'c1 subject'),
  },
};

interface Harness {
  deps: ControlDeps;
  targets: TargetSession[];
  windows: Map<string, number | null>;
  notReady: Set<number>;
  roots: Map<string, string[]>;
  addRoots: Array<{ id: string; path: string }>;
  addResult: (id: string, p: string) => SessionOpResult;
  activations: Array<{ id: string; raise: boolean }>;
  gitCalls: string[];
  closes: string[];
}

function harness(): Harness {
  const h = {
    targets: [...TARGETS],
    windows: new Map<string, number | null>([
      ['caller-1', 1],
      ['opened-1', 1],
      ['same-1', 1],
      ['other-1', 2],
    ]),
    notReady: new Set<number>(),
    roots: new Map<string, string[]>([['caller-1', ['/w/lib']]]),
    addRoots: [],
    addResult: () => ({ ok: true }),
    activations: [],
    gitCalls: [],
    closes: [],
  } as unknown as Harness;
  const git: GitCall = async (cwd, args) => {
    const key = `${cwd}|${args.join(' ')}`;
    h.gitCalls.push(key);
    const hit = GIT_TABLE[key];
    return { ok: hit?.ok ?? false, stdout: hit?.stdout ?? '', stderr: hit?.stderr ?? '' };
  };
  h.deps = {
    selfName: () => 'this machine',
    homeOf: (id) => (h.targets.some((t) => t.sessionId === id) ? HOME : undefined),
    spaceNameOf: () => undefined,
    resolvePath: (home, p) => (p.startsWith('/') ? p : `${home}/${p}`),
    kindOf: async () => 'missing',
    agentIds: () => [],
    registeredIdOf: () => undefined,
    agents: () => [],
    resolveCommand: () => undefined,
    openSession: async () => {
      throw new Error('not used');
    },
    closesItself: () => {},
    closeSession: async (id) => {
      h.closes.push(id);
      return { ok: true };
    },
    openFile: async () => {
      throw new Error('not used');
    },
    claimHandle: () => null,
    modelFlagOf: () => undefined,
    commandModelFlag: () => undefined,
    messageReady: () => false,
    sendMessage: async () => {
      throw new Error('not used');
    },
    now: () => 1_000_000,
    warn: () => undefined,
    info: () => {},
    foldersOf: (id) =>
      h.targets.some((t) => t.sessionId === id)
        ? { home: HOME, roots: [...(h.roots.get(id) ?? [])] }
        : undefined,
    addRoot: async (id, p) => {
      h.addRoots.push({ id, path: p });
      const r = h.addResult(id, p);
      if (r.ok) h.roots.set(id, [...(h.roots.get(id) ?? []), p]);
      return r;
    },
    activateSession: (id, raise) => h.activations.push({ id, raise }),
    git,
    realPath: async (p) => p,
    readBytes: async () => null,
    targets: () => h.targets,
    showWindow: ({ session }) => h.windows.get(session) ?? null,
    ownerWindowOf: (id) => h.windows.get(id) ?? null,
    windowReady: (w) => !h.notReady.has(w),
  };
  return h;
}

interface UiCall {
  w: number;
  routed: string;
  action: McpUiAction;
}
function context(
  o: {
    stillCurrent?: () => boolean;
    reach?: Reach;
    move?: Move;
    below?: readonly string[];
    close?: ControlCallContext['close'];
    answer?: (a: McpUiAction) => Result<McpUiResult>;
  } = {},
) {
  const calls: UiCall[] = [];
  const answer =
    o.answer ??
    ((a: McpUiAction): Result<McpUiResult> => {
      switch (a.kind) {
        case 'closeSession':
          return { ok: true, value: { kind: 'closeSession', ok: true } };
        case 'closeFiles':
          return {
            ok: true,
            value: { kind: 'closeFiles', closed: a.paths === 'all' ? [] : a.paths, skipped: [] },
          };
        default:
          return { ok: true, value: { kind: 'opened' } };
      }
    });
  const ctx: ControlCallContext = {
    stillCurrent: o.stillCurrent ?? (() => true),
    move: o.move,
    reach: o.reach,
    isBelow: (id) => o.below?.includes(id) ?? false,
    ...(o.close ? { close: o.close } : {}),
    signal: new AbortController().signal,
    ui: async (w, routed, action) => {
      calls.push({ w, routed, action });
      return answer(action);
    },
  };
  return { ctx, calls };
}

const caller = (n = 1): Caller => ({ handle: `claude-${n}`, sessionId: `caller-${n}` });
const code = <T>(r: Result<T>) => (r.ok ? 'ok' : r.error.code);
const ok = <T>(r: Result<T>): T => {
  if (!r.ok) throw new Error(`expected ok, got ${r.error.code}: ${r.error.message}`);
  return r.value;
};
const build = (h: Harness): AppControlHandlers =>
  createAppControlHandlers(h.deps, createControlHandlers(h.deps).prepared);
/** A prepare answer that must be a call to ask about and run. */
const call = <T>(r: Result<Prepared<T>>): PreparedCall<T> => {
  const p = ok(r);
  if ('done' in p) throw new Error('expected a call, got a done answer');
  return p;
};
async function runIt<T>(p: Promise<Result<Prepared<T>>>): Promise<Result<T>> {
  const r = await p;
  if (!r.ok) return r;
  return 'done' in r.value ? r.value.done : r.value.run();
}

/** Proves earlier refusals were refunded: `app`'s full budget is still there, then spent. */
async function budgetIntact(app: AppControlHandlers, tool: 'act' | 'show') {
  const { ctx } = context({ reach: 'any' });
  const n = tool === 'act' ? ACT_RATE_PER_CALLER : SHOW_RATE_PER_CALLER;
  const next = (): Promise<Result<Prepared<unknown>>> =>
    tool === 'act'
      ? app.prepareCloseSession(caller(), { session: 'claude-2' }, ctx)
      : app.prepareOpenUrl(caller(), { url: 'http://x/' }, ctx);
  for (let i = 0; i < n; i++) ok(await next());
  expect(code(await next())).toBe('rate_limited');
}

describe('agents of other machines', () => {
  const remote = (machineId: string, n: number): Caller => {
    const capabilities = { messaging: true, monitor: true, drive: true };
    const handle = `made-up-${n}`;
    const who = { kind: 'remote', handle, machineId, trust: 'other', controller: true } as const;
    return {
      handle: `${handle}@${machineId}`,
      sessionId: null,
      remote: { ...who, capabilities, granted: true },
    };
  };
  it("share one limit for each machine, and leave this machine's own alone", async () => {
    const app = build(harness());
    const { ctx } = context({ reach: 'any' });
    const close = async (who: Caller) =>
      code(await app.prepareCloseSession(who, { session: 'claude-2' }, ctx));
    for (let i = 0; i < OTHER_ACT_RATE_PER_MACHINE; i++)
      expect(await close(remote('one', i))).toBe('ok');
    expect(await close(remote('one', 99))).toBe('rate_limited');
    expect(await close(remote('two', 1))).toBe('ok');
    await budgetIntact(app, 'act');
  });
});

describe('targets and reach', () => {
  it('a target on another machine is peer_unsupported, not unknown_session', async () => {
    const app = build(harness());
    const { ctx } = context({ reach: 'any' });
    const r = await app.prepareFocusSession(caller(), { session: 'codex-1@m-0123abcd' }, ctx);
    expect(code(r)).toBe('peer_unsupported');
  });

  it('target by handle, then id; unlisted → unknown_session, token refunded', async () => {
    const h = harness();
    const app = build(h);
    const { ctx, calls } = context({ reach: 'any' });
    ok(await runIt(app.prepareCloseSession(caller(), { session: 'codex-1' }, ctx)));
    ok(await runIt(app.prepareCloseSession(caller(), { session: 'other-1' }, ctx)));
    expect(calls.map((c) => c.action)).toEqual([
      { kind: 'closeSession', target: 'same-1' },
      { kind: 'closeSession', target: 'other-1' },
    ]);
    for (let i = 0; i < ACT_RATE_PER_CALLER + 2; i++) {
      const r = await app.prepareCloseSession(caller(), { session: 'nope-9' }, ctx);
      expect(code(r)).toBe('unknown_session');
      expect(r.ok ? '' : r.error.message).toBe('no session "nope-9" in list_sessions');
    }
    const fresh = harness();
    const fa = build(fresh);
    for (let i = 0; i < ACT_RATE_PER_CALLER + 2; i++)
      expect(code(await fa.prepareCloseSession(caller(), { session: 'nope' }, ctx))).toBe(
        'unknown_session',
      );
    await budgetIntact(fa, 'act');
  });

  it('reach', async () => {
    const who = ['caller-1', 'opened-1', 'same-1', 'other-1'];
    const allowed: Record<Reach, string[]> = {
      self: ['caller-1'],
      opened: ['caller-1', 'opened-1'],
      window: ['caller-1', 'opened-1', 'same-1'],
      any: who,
    };
    for (const reach of ['self', 'opened', 'window', 'any'] as const) {
      for (const target of who) {
        for (const tool of ['close', 'focus'] as const) {
          const h = harness();
          const app = build(h);
          const { ctx } = context({ reach, move: 'yes' });
          const r: Result<unknown> =
            tool === 'close'
              ? await app.prepareCloseSession(caller(), { session: target }, ctx)
              : await app.prepareFocusSession(caller(), { session: target }, ctx);
          const pass = allowed[reach].includes(target);
          expect([reach, target, tool, code(r)]).toEqual([
            reach,
            target,
            tool,
            pass ? 'ok' : 'out_of_reach',
          ]);
          if (!r.ok) {
            for (const t of TARGETS) {
              if (t.sessionId === 'caller-1') continue;
              expect(r.error.message).not.toContain(t.handle);
              expect(r.error.message).not.toContain(t.sessionId);
            }
          }
        }
      }
    }
  });

  it('attach_folder enforces reach on a named session and never takes any', async () => {
    const h = harness();
    const app = build(h);
    const self = context({ reach: 'self' }).ctx;
    expect(
      code(await app.prepareAttachFolder(caller(), { path: 'sub', session: 'claude-2' }, self)),
    ).toBe('out_of_reach');
    call(await app.prepareAttachFolder(caller(), { path: 'sub' }, self));
    call(await app.prepareAttachFolder(caller(), { path: 'sub', session: 'claude-1' }, self));
    const opened = context({ reach: 'opened' }).ctx;
    call(await app.prepareAttachFolder(caller(), { path: 'sub', session: 'claude-2' }, opened));
    expect(
      code(await app.prepareAttachFolder(caller(), { path: 'sub', session: 'codex-1' }, opened)),
    ).toBe('out_of_reach');
    // attach_folder doesn't offer 'any': one reaching here anyway counts as the narrowest reach.
    const any = context({ reach: 'any' }).ctx;
    expect(
      code(await app.prepareAttachFolder(caller(), { path: 'sub', session: 'codex-2' }, any)),
    ).toBe('out_of_reach');
    const none = context({ reach: undefined }).ctx;
    expect(
      code(await app.prepareAttachFolder(caller(), { path: 'sub', session: 'claude-2' }, none)),
    ).toBe('out_of_reach');
  });

  it('a missing reach is the narrowest, never everything', async () => {
    const h = harness();
    const app = build(h);
    const { ctx } = context({ reach: undefined, move: 'yes' });
    expect(code(await app.prepareCloseSession(caller(), { session: 'codex-2' }, ctx))).toBe(
      'out_of_reach',
    );
    call(await app.prepareCloseSession(caller(), { session: 'claude-1' }, ctx));
  });

  it('move no refuses focus_session', async () => {
    const h = harness();
    const app = build(h);
    const { ctx } = context({ reach: 'any', move: 'no' });
    for (let i = 0; i < SHOW_RATE_PER_CALLER + 2; i++) {
      const r = await app.prepareFocusSession(caller(), { session: 'claude-2' }, ctx);
      expect(code(r)).toBe('move_not_allowed');
      expect(r.ok ? '' : r.error.message).toBe(
        "focus_session is set to never switch the human's view",
      );
    }
    expect(h.activations).toEqual([]);
    await budgetIntact(app, 'show');
  });
});

describe('window routing', () => {
  const cases: [
    string,
    (app: AppControlHandlers, ctx: ControlCallContext) => Promise<Result<unknown>>,
    number,
  ][] = [
    ['close_files', (a, c) => a.prepareCloseFiles(caller(), { all: true }, c), 1],
    ['open_review', (a, c) => a.prepareOpenReview(caller(), { source: { kind: 'working' } }, c), 1],
    ['open_git_history', (a, c) => a.prepareOpenGitHistory(caller(), {}, c), 1],
    ['open_url', (a, c) => a.prepareOpenUrl(caller(), { url: 'http://x/' }, c), 1],
    ['focus_session', (a, c) => a.prepareFocusSession(caller(), { session: 'codex-2' }, c), 2],
  ];

  it('every window-only tool refuses a null or unready window with window_not_ready', async () => {
    for (const [name, prep, w] of cases) {
      for (const breakIt of ['null', 'unready'] as const) {
        const h = harness();
        if (breakIt === 'unready') h.notReady.add(w);
        else h.windows.set(w === 2 ? 'other-1' : 'caller-1', null);
        const { ctx, calls } = context({ reach: 'any', move: 'yes' });
        expect([name, breakIt, code(await prep(build(h), ctx))]).toEqual([
          name,
          breakIt,
          'window_not_ready',
        ]);
        expect(calls).toEqual([]);
      }
    }
  });

  it('routesUi is true for the five UI-routed tools only', async () => {
    const h = harness();
    const app = build(h);
    const { ctx } = context({ reach: 'any', move: 'yes' });
    const routes = async (p: Promise<Result<Prepared<unknown>>>) => call(await p).routesUi;
    expect(await routes(app.prepareCloseSession(caller(), { session: 'codex-2' }, ctx))).toBe(true);
    expect(await routes(app.prepareCloseFiles(caller(), { all: true }, ctx))).toBe(true);
    expect(
      await routes(app.prepareOpenReview(caller(), { source: { kind: 'working' } }, ctx)),
    ).toBe(true);
    expect(await routes(app.prepareOpenGitHistory(caller(), {}, ctx))).toBe(true);
    expect(await routes(app.prepareOpenUrl(caller(), { url: 'http://x/' }, ctx))).toBe(true);
    expect(await routes(app.prepareFocusSession(caller(), { session: 'codex-2' }, ctx))).toBe(
      false,
    );
    expect(await routes(app.prepareAttachFolder(caller(), { path: 'sub' }, ctx))).toBe(false);
  });

  it('run re-checks: target unlisted, out of reach, or its window gone between prepare and run', async () => {
    const breaks: [string, (h: Harness) => void, string][] = [
      [
        'unlisted',
        (h) =>
          h.targets.splice(
            h.targets.findIndex((t) => t.sessionId === 'same-1'),
            1,
          ),
        'unknown_session',
      ],
      ['moved away', (h) => h.windows.set('same-1', 2), 'out_of_reach'],
      ['window gone', (h) => h.notReady.add(1), 'window_not_ready'],
    ];
    for (const [label, breakIt, want] of breaks) {
      for (const tool of ['close', 'focus', 'attach'] as const) {
        const h = harness();
        const app = build(h);
        const { ctx, calls } = context({ reach: 'window', move: 'yes' });
        const p = call<unknown>(
          await (tool === 'close'
            ? app.prepareCloseSession(caller(), { session: 'codex-1' }, ctx)
            : tool === 'focus'
              ? app.prepareFocusSession(caller(), { session: 'codex-1' }, ctx)
              : app.prepareAttachFolder(caller(), { path: 'sub', session: 'codex-1' }, ctx)),
        );
        breakIt(h);
        const r = await (p.run() as Promise<Result<unknown>>);
        // attach_folder is host-side: a gone window doesn't stop it.
        const expected =
          (tool === 'attach' || tool === 'close') && want === 'window_not_ready' ? 'ok' : want;
        expect([label, tool, code(r)]).toEqual([label, tool, expected]);
        if (expected !== 'ok') {
          expect(calls).toEqual([]);
          expect(h.activations).toEqual([]);
          expect(h.addRoots).toEqual([]);
          p.release();
        }
      }
    }
    // Refund: a re-check refusal leaves the act budget whole.
    const h = harness();
    const app = build(h);
    const { ctx } = context({ reach: 'window' });
    for (let i = 0; i < ACT_RATE_PER_CALLER + 2; i++) {
      const p = call(await app.prepareCloseSession(caller(), { session: 'codex-1' }, ctx));
      h.windows.set('same-1', 2);
      expect(code(await p.run())).toBe('out_of_reach');
      h.windows.set('same-1', 1);
    }
    await budgetIntact(app, 'act');
  });

  it('the caller-routed tools re-check the caller window at run', async () => {
    const h = harness();
    const app = build(h);
    const { ctx, calls } = context();
    const p = call(await app.prepareOpenUrl(caller(), { url: 'http://x/' }, ctx));
    h.notReady.add(1);
    expect(code(await p.run())).toBe('window_not_ready');
    expect(calls).toEqual([]);
  });
});

describe('close_session', () => {
  it('closes through the domain when the owner window is unavailable', async () => {
    const h = harness();
    h.windows.set('other-1', null);
    const app = build(h);
    const { ctx, calls } = context({ reach: 'any' });
    const p = call(await app.prepareCloseSession(caller(), { session: 'codex-2' }, ctx));
    expect(await p.run()).toStrictEqual({ ok: true, value: { closed: 'other-1' } });
    expect(h.closes).toEqual(['other-1']);
    expect(calls).toEqual([]);
  });

  it('a windowless close the domain no longer knows → unknown_session, token refunded', async () => {
    const h = harness();
    h.windows.set('other-1', null);
    h.deps.closeSession = async () => ({
      ok: false,
      code: 'unknown_session',
      message: 'gone',
    });
    const app = build(h);
    const { ctx } = context({ reach: 'any' });
    const r = await runIt(app.prepareCloseSession(caller(), { session: 'codex-2' }, ctx));
    expect(r).toStrictEqual({
      ok: false,
      error: { code: 'unknown_session', message: 'gone', retryable: false },
    });
    h.deps.closeSession = async () => ({ ok: true });
    await budgetIntact(app, 'act');
  });

  it('to a target in another window routes to that window with routedSessionId = target', async () => {
    const h = harness();
    const app = build(h);
    const { ctx, calls } = context({ reach: 'any' });
    const p = call(await app.prepareCloseSession(caller(), { session: 'codex-2' }, ctx));
    expect(p.summary).toEqual({ tool: 'close_session', target: 'codex-2' });
    expect(await p.run()).toStrictEqual({ ok: true, value: { closed: 'other-1' } });
    expect(calls).toEqual([
      { w: 2, routed: 'other-1', action: { kind: 'closeSession', target: 'other-1' } },
    ]);
  });

  it('unsaved → unsaved_changes listing the paths; unknownSession and errors pass through', async () => {
    const h = harness();
    const app = build(h);
    const unsaved = context({
      reach: 'any',
      answer: () => ({
        ok: true,
        value: { kind: 'closeSession', ok: false, unsaved: ['/w/a.ts', '/w/b.ts'] },
      }),
    }).ctx;
    const r = await runIt(app.prepareCloseSession(caller(), { session: 'codex-2' }, unsaved));
    expect(code(r)).toBe('unsaved_changes');
    expect(r.ok ? '' : r.error.message).toBe('unsaved changes in:\n/w/a.ts\n/w/b.ts');
    const gone = context({
      reach: 'any',
      answer: () => ({ ok: true, value: { kind: 'unknownSession' } }),
    }).ctx;
    expect(code(await runIt(app.prepareCloseSession(caller(), { session: 'codex-2' }, gone)))).toBe(
      'unknown_session',
    );
    const timeout = context({
      reach: 'any',
      answer: () => ({
        ok: false,
        error: { code: 'ui_timeout', message: 't', retryable: false },
      }),
    }).ctx;
    expect(
      code(await runIt(app.prepareCloseSession(caller(), { session: 'codex-2' }, timeout))),
    ).toBe('ui_timeout');
  });

  it('ok → {closed}; a self close names the caller', async () => {
    const h = harness();
    const app = build(h);
    const { ctx, calls } = context({ reach: 'self' });
    expect(
      await runIt(app.prepareCloseSession(caller(), { session: 'claude-1' }, ctx)),
    ).toStrictEqual({
      ok: true,
      value: { closed: 'caller-1' },
    });
    expect(calls[0]).toEqual({
      w: 1,
      routed: 'caller-1',
      action: { kind: 'closeSession', target: 'caller-1' },
    });
  });

  it('invalid session args → invalid_args', async () => {
    const app = build(harness());
    const { ctx } = context({ reach: 'any' });
    for (const a of [
      {},
      { session: '' },
      { session: 7 },
      { session: 'x'.repeat(129) },
      { session: 'a', x: 1 },
      null,
    ])
      expect(code(await app.prepareCloseSession(caller(), a, ctx))).toBe('invalid_args');
  });
});

describe('close_session list forms', () => {
  const outcomes = (r: Result<unknown>) =>
    r.ok
      ? (
          r.value as {
            results: Array<{ session: string; closed: boolean; error?: { code: string } }>;
          }
        ).results.map((x) => [x.session, x.closed, x.error?.code ?? null])
      : r.error.code;

  it('sessions closes each in order and reports each entry', async () => {
    const h = harness();
    const app = build(h);
    const { ctx, calls } = context({ reach: 'any' });
    const r = await runIt(
      app.prepareCloseSession(caller(), { sessions: ['codex-1', 'codex-2'] }, ctx),
    );
    expect(r).toStrictEqual({
      ok: true,
      value: {
        results: [
          { session: 'codex-1', closed: true },
          { session: 'codex-2', closed: true },
        ],
      },
    });
    expect(calls.map((c) => c.routed)).toEqual(['same-1', 'other-1']);
  });

  it('an unknown entry does not stop the others', async () => {
    const h = harness();
    const app = build(h);
    const { ctx, calls } = context({ reach: 'any' });
    const r = await runIt(
      app.prepareCloseSession(caller(), { sessions: ['nope', 'codex-1'] }, ctx),
    );
    expect(outcomes(r)).toEqual([
      ['nope', false, 'unknown_session'],
      ['codex-1', true, null],
    ]);
    expect(calls.map((c) => c.routed)).toEqual(['same-1']);
  });

  it('an out-of-reach entry is reported per entry, not as a call failure', async () => {
    const h = harness();
    const app = build(h);
    const { ctx, calls } = context({ reach: 'self' });
    const r = await runIt(
      app.prepareCloseSession(caller(), { sessions: ['codex-1', 'claude-1'] }, ctx),
    );
    expect(outcomes(r)).toEqual([
      ['codex-1', false, 'out_of_reach'],
      ['claude-1', true, null],
    ]);
    expect(calls.map((c) => c.routed)).toEqual(['caller-1']);
  });

  it('children closes only the caller openees: never the caller or other helpers', async () => {
    const h = harness();
    const app = build(h);
    const { ctx, calls } = context({ reach: 'any' });
    const r = await runIt(app.prepareCloseSession(caller(), { children: true }, ctx));
    expect(r).toStrictEqual({
      ok: true,
      value: { results: [{ session: 'claude-2', closed: true }] },
    });
    expect(calls.map((c) => c.routed)).toEqual(['opened-1']);
  });

  it('children with none → empty results, not an error', async () => {
    const h = harness();
    h.targets = h.targets.filter((t) => t.parentSessionId !== 'caller-1');
    const app = build(h);
    const { ctx, calls } = context({ reach: 'any' });
    expect(await runIt(app.prepareCloseSession(caller(), { children: true }, ctx))).toStrictEqual({
      ok: true,
      value: { results: [] },
    });
    expect(calls).toEqual([]);
  });

  it('exactly one of session, sessions, children; bad shapes → invalid_args', async () => {
    const app = build(harness());
    const { ctx } = context({ reach: 'any' });
    const bad: unknown[] = [
      {},
      { session: 'codex-1', children: true },
      { session: 'codex-1', sessions: ['codex-2'] },
      { sessions: ['codex-1'], children: true },
      { children: false },
      { children: 'yes' },
      { sessions: [] },
      { sessions: 'codex-1' },
      { sessions: ['codex-1', 7] },
      { sessions: ['codex-1', ''] },
      { sessions: Array.from({ length: 31 }, (_, i) => `s${i}`) },
    ];
    for (const a of bad)
      expect([a, code(await app.prepareCloseSession(caller(), a, ctx))]).toEqual([
        a,
        'invalid_args',
      ]);
  });

  it('the ask summary names the handles, eight at most, and the total', async () => {
    const app = build(harness());
    const { ctx } = context({ reach: 'any' });
    const four = call(
      await app.prepareCloseSession(
        caller(),
        { sessions: ['codex-1', 'other-1', 'claude-2', 'claude-1'] },
        ctx,
      ),
    );
    expect(four.summary).toStrictEqual({
      tool: 'close_session',
      targets: ['codex-1', 'codex-2', 'claude-2', 'claude-1'],
      total: 4,
    });
    const nine = Array.from({ length: 9 }, (_, i) => `s${i + 1}`);
    const many = call(await app.prepareCloseSession(caller(), { sessions: nine }, ctx));
    expect(many.summary).toStrictEqual({
      tool: 'close_session',
      targets: nine.slice(0, 8),
      total: 9,
    });
  });

  it('rate budget running out mid-list → the rest report rate_limited', async () => {
    const h = harness();
    const app = build(h);
    const { ctx, calls } = context({ reach: 'any' });
    for (let i = 0; i < ACT_RATE_PER_CALLER - 2; i++)
      ok(await runIt(app.prepareCloseSession(caller(), { session: 'codex-1' }, ctx)));
    const r = await runIt(
      app.prepareCloseSession(
        caller(),
        { sessions: ['codex-1', 'codex-2', 'claude-2', 'claude-1'] },
        ctx,
      ),
    );
    expect(outcomes(r)).toEqual([
      ['codex-1', true, null],
      ['codex-2', true, null],
      ['claude-2', false, 'rate_limited'],
      ['claude-1', false, 'rate_limited'],
    ]);
    expect(calls).toHaveLength(ACT_RATE_PER_CALLER);
  });

  it('a failed close refunds its token: the budget is whole after it', async () => {
    const h = harness();
    const app = build(h);
    const { ctx } = context({
      reach: 'any',
      answer: () => ({
        ok: true,
        value: { kind: 'closeSession', ok: false, unsaved: ['/w/a.ts'] },
      }),
    });
    const r = await runIt(app.prepareCloseSession(caller(), { sessions: ['codex-1'] }, ctx));
    expect(outcomes(r)).toEqual([['codex-1', false, 'unsaved_changes']]);
    await budgetIntact(app, 'act');
  });

  it('a session named twice, by handle and by id, closes once', async () => {
    const h = harness();
    const app = build(h);
    const { ctx, calls } = context({ reach: 'any' });
    const p = call(
      await app.prepareCloseSession(caller(), { sessions: ['codex-1', 'same-1', 'codex-1'] }, ctx),
    );
    expect(p.summary).toStrictEqual({ tool: 'close_session', targets: ['codex-1'], total: 1 });
    expect(await p.run()).toStrictEqual({
      ok: true,
      value: { results: [{ session: 'codex-1', closed: true }] },
    });
    expect(calls.map((c) => c.routed)).toEqual(['same-1']);
  });

  it('children with none is answered at prepare, with no card and no token', async () => {
    const h = harness();
    const app = build(h);
    const { ctx, calls } = context({ reach: 'any' });
    h.targets = h.targets.filter((t) => t.parentSessionId !== 'caller-1');
    const none = await app.prepareCloseSession(caller(), { children: true }, ctx);
    expect(none).toStrictEqual({ ok: true, value: { done: { ok: true, value: { results: [] } } } });
    expect(calls).toEqual([]);
    h.targets = [...TARGETS];
    await budgetIntact(app, 'act');
  });

  it('children with some is a call to ask about', async () => {
    const app = build(harness());
    const { ctx } = context({ reach: 'any' });
    expect(call(await app.prepareCloseSession(caller(), { children: true }, ctx)).summary).toEqual({
      tool: 'close_session',
      targets: ['claude-2'],
      total: 1,
    });
  });

  it('an entry whose close throws is refunded and reported as open_failed', async () => {
    const h = harness();
    const app = build(h);
    const { ctx } = context({
      reach: 'any',
      answer: () => {
        throw new Error('ipc gone');
      },
    });
    const r = await runIt(app.prepareCloseSession(caller(), { sessions: ['codex-1'] }, ctx));
    expect(r).toStrictEqual({
      ok: true,
      value: {
        results: [
          {
            session: 'codex-1',
            closed: false,
            error: { code: 'open_failed', message: 'ipc gone' },
          },
        ],
      },
    });
    await budgetIntact(app, 'act');
  });
});

describe('closing what is below the caller', () => {
  type App = AppControlHandlers;
  const spend = async (app: App, times: number) => {
    const { ctx } = context({ reach: 'any' });
    for (let i = 0; i < times; i++)
      ok(await runIt(app.prepareCloseSession(caller(), { session: 'codex-1' }, ctx)));
  };
  const results = (r: Result<unknown>) =>
    (
      ok(r) as { results: { session: string; closed: boolean; error?: { code: string } }[] }
    ).results.map((x) => [x.session, x.closed, x.error?.code ?? null]);
  const away = (depth: number, close = async () => ({ ok: true as const, value: {} })) => ({
    leads: () => false,
    named: (name: string) =>
      name.includes('@')
        ? { name, depth, below: new Set<string>(), away: { at: 'far', close } }
        : undefined,
    childrenAway: [],
  });

  it.each([
    ['by handle', { session: 'claude-2' }],
    ['by id', { session: 'opened-1' }],
    ['in a list', { sessions: ['claude-2'] }],
    ['as its children', { children: true }],
  ])('is never refused by a limit that is used up, %s', async (_how, args) => {
    const h = harness();
    const app = build(h);
    await spend(app, ACT_RATE_PER_CALLER);
    const { ctx, calls } = context({ reach: 'any', below: ['opened-1'] });
    for (let i = 0; i < 3; i++) ok(await runIt(app.prepareCloseSession(caller(), args, ctx)));
    expect(calls.map((c) => c.routed)).toEqual(['opened-1', 'opened-1', 'opened-1']);
  });

  it('is not counted', async () => {
    const app = build(harness());
    const { ctx } = context({ reach: 'any', below: ['opened-1'] });
    for (let i = 0; i < ACT_RATE_GLOBAL; i++) {
      ok(await runIt(app.prepareCloseSession(caller(), { session: 'claude-2' }, ctx)));
      ok(await runIt(app.prepareCloseSession(caller(), { sessions: ['claude-2'] }, ctx)));
    }
    await budgetIntact(app, 'act');
  });

  it('works for an agent on another machine', async () => {
    const app = build(harness());
    const capabilities = { messaging: true, monitor: true, drive: true };
    const remote = { kind: 'remote', handle: 'lead', machineId: 'far', trust: 'own' } as const;
    const who: Caller = {
      handle: 'lead@far',
      sessionId: null,
      remote: { ...remote, controller: true, capabilities, granted: true },
    };
    const { ctx } = context({ reach: 'any', below: ['opened-1'] });
    const close = async (session: string) =>
      code(await runIt(app.prepareCloseSession(who, { session }, ctx)));
    for (let i = 0; i < ACT_RATE_PER_CALLER; i++) expect(await close('codex-1')).toBe('ok');
    expect(await close('codex-1')).toBe('rate_limited');
    expect(await close('claude-2')).toBe('ok');
  });

  it('in a list, spends the limit only on the others', async () => {
    const app = build(harness());
    await spend(app, ACT_RATE_PER_CALLER - 1);
    const { ctx } = context({ reach: 'any', below: ['opened-1'] });
    const sessions = ['claude-2', 'codex-1', 'codex-2'];
    const close = () => runIt(app.prepareCloseSession(caller(), { sessions }, ctx));
    expect(results(await close())).toEqual([
      ['claude-2', true, null],
      ['codex-1', true, null],
      ['codex-2', false, 'rate_limited'],
    ]);
    expect(results(await close())).toEqual([
      ['claude-2', true, null],
      ['codex-1', false, 'rate_limited'],
      ['codex-2', false, 'rate_limited'],
    ]);
  });

  it('is not counted on another machine either, where any other session is', async () => {
    const app = build(harness());
    await spend(app, ACT_RATE_PER_CALLER);
    const args = { sessions: ['a@far', 'claude-2'] };
    const led = context({ reach: 'any', close: away(2) }).ctx;
    expect(results(await runIt(app.prepareCloseSession(caller(), args, led)))).toEqual([
      ['a@far', true, null],
      ['claude-2', false, 'rate_limited'],
    ]);
    const other = context({ reach: 'any', close: away(0) }).ctx;
    expect(code(await runIt(app.prepareCloseSession(caller(), args, other)))).toBe('rate_limited');
  });

  it('gives no reach', async () => {
    const h = harness();
    const app = build(h);
    const { ctx, calls } = context({ reach: 'self', below: ['opened-1'] });
    expect(code(await runIt(app.prepareCloseSession(caller(), { session: 'claude-2' }, ctx)))).toBe(
      'out_of_reach',
    );
    expect(calls).toEqual([]);
  });
});

describe('focus_session', () => {
  it('raises only when the target window differs from the caller window', async () => {
    const h = harness();
    const app = build(h);
    const { ctx } = context({ reach: 'any', move: 'yes' });
    expect(
      await runIt(app.prepareFocusSession(caller(), { session: 'codex-2' }, ctx)),
    ).toStrictEqual({
      ok: true,
      value: { focused: 'other-1' },
    });
    ok(await runIt(app.prepareFocusSession(caller(), { session: 'codex-1' }, ctx)));
    expect(h.activations).toEqual([
      { id: 'other-1', raise: true },
      { id: 'same-1', raise: false },
    ]);
  });
});

describe('attach_folder', () => {
  it("resolves against the caller's home; is-home and duplicate succeed with roots unchanged", async () => {
    const h = harness();
    const app = build(h);
    const { ctx } = context({ reach: 'self' });
    const p = call(await app.prepareAttachFolder(caller(), { path: 'sub' }, ctx));
    expect(p.summary).toEqual({ tool: 'attach_folder', path: `${HOME}/sub`, target: 'claude-1' });
    expect(await p.run()).toStrictEqual({
      ok: true,
      value: { attached: `${HOME}/sub`, session_id: 'caller-1', roots: ['/w/lib', `${HOME}/sub`] },
    });
    expect(h.addRoots).toEqual([{ id: 'caller-1', path: `${HOME}/sub` }]);
    for (const reason of ['is-home', 'duplicate'] as const) {
      h.addResult = () => ({ ok: false, reason });
      expect(await runIt(app.prepareAttachFolder(caller(), { path: '/w/lib' }, ctx))).toStrictEqual(
        {
          ok: true,
          value: { attached: '/w/lib', session_id: 'caller-1', roots: ['/w/lib', `${HOME}/sub`] },
        },
      );
    }
  });

  it('maps addRoot refusals; overlaps → attach_refused; not-found → path_missing', async () => {
    const want: [SessionOpResult, string][] = [
      [{ ok: false, reason: 'not-found' }, 'path_missing'],
      [{ ok: false, reason: 'not-a-directory' }, 'not_a_directory'],
      [{ ok: false, reason: 'invalid-path' }, 'invalid_args'],
      [{ ok: false, reason: 'unknown-session' }, 'unknown_session'],
      [{ ok: false, reason: 'overlaps' }, 'attach_refused'],
    ];
    for (const [result, c] of want) {
      const h = harness();
      h.addResult = () => result;
      const app = build(h);
      const r = await runIt(app.prepareAttachFolder(caller(), { path: '/x' }, context().ctx));
      expect([result, code(r)]).toEqual([result, c]);
      if (c === 'attach_refused')
        expect(r.ok ? '' : r.error.message).toBe("can't attach /x: overlaps");
    }
  });

  it('run failure refunds; success keeps (act)', async () => {
    const h = harness();
    h.addResult = () => ({ ok: false, reason: 'not-found' });
    const app = build(h);
    const { ctx } = context();
    for (let i = 0; i < ACT_RATE_PER_CALLER + 2; i++)
      expect(code(await runIt(app.prepareAttachFolder(caller(), { path: '/x' }, ctx)))).toBe(
        'path_missing',
      );
    h.addResult = () => ({ ok: true });
    for (let i = 0; i < ACT_RATE_PER_CALLER; i++)
      ok(await runIt(app.prepareAttachFolder(caller(), { path: `/x${i}` }, ctx)));
    expect(code(await app.prepareAttachFolder(caller(), { path: '/y' }, ctx))).toBe('rate_limited');
  });
});

describe('close_files', () => {
  it('needs exactly one of paths/all; 51 paths → invalid_args; relative paths resolved', async () => {
    const h = harness();
    const app = build(h);
    const { ctx, calls } = context();
    const bad = [
      {},
      { paths: ['a'], all: true },
      { all: false },
      { paths: [] },
      { paths: [''] },
      { paths: ['x'.repeat(4097)] },
      { paths: Array.from({ length: MAX_CLOSE_PATHS + 1 }, (_, i) => `f${i}`) },
      { paths: 'a' },
      { paths: ['a'], extra: 1 },
    ];
    for (const a of bad)
      expect([a, code(await app.prepareCloseFiles(caller(), a, ctx))]).toEqual([a, 'invalid_args']);
    const p = call(await app.prepareCloseFiles(caller(), { paths: ['a.ts', '/abs/b.ts'] }, ctx));
    expect(p.summary).toEqual({ tool: 'close_files', count: 2, all: false });
    expect(ok(await p.run())).toStrictEqual({
      closed: [`${HOME}/a.ts`, '/abs/b.ts'],
      skipped: [],
    });
    const all = call(await app.prepareCloseFiles(caller(), { all: true }, ctx));
    expect(all.summary).toEqual({ tool: 'close_files', count: 0, all: true });
    ok(await all.run());
    expect(calls).toEqual([
      {
        w: 1,
        routed: 'caller-1',
        action: { kind: 'closeFiles', paths: [`${HOME}/a.ts`, '/abs/b.ts'] },
      },
      { w: 1, routed: 'caller-1', action: { kind: 'closeFiles', paths: 'all' } },
    ]);
  });

  it('passes skipped and truncated through', async () => {
    const app = build(harness());
    const { ctx } = context({
      answer: () => ({
        ok: true,
        value: {
          kind: 'closeFiles',
          closed: [],
          skipped: [{ path: '/a', reason: 'unsaved' }],
          truncated: true,
        },
      }),
    });
    expect(ok(await runIt(app.prepareCloseFiles(caller(), { all: true }, ctx)))).toStrictEqual({
      closed: [],
      skipped: [{ path: '/a', reason: 'unsaved' }],
      truncated: true,
    });
  });
});

describe('open_review', () => {
  it('working default scope all; commit via lookupCommit; range classifies; working head; result endpoints', async () => {
    const h = harness();
    const app = build(h);
    const { ctx, calls } = context();
    const w = call(await app.prepareOpenReview(caller(), { source: { kind: 'working' } }, ctx));
    expect(w.summary).toEqual({ tool: 'open_review', what: 'working' });
    expect(ok(await w.run())).toStrictEqual({
      opened: 'review',
      source: { kind: 'working', scope: 'all' },
    });
    const staged = ok(
      await runIt(
        app.prepareOpenReview(caller(), { source: { kind: 'working', scope: 'staged' } }, ctx),
      ),
    );
    expect(staged.source).toStrictEqual({ kind: 'working', scope: 'staged' });
    const c = call(
      await app.prepareOpenReview(caller(), { source: { kind: 'commit', ref: 'c1' } }, ctx),
    );
    expect(c.summary).toEqual({ tool: 'open_review', what: SHA.slice(0, 7) });
    expect(ok(await c.run())).toStrictEqual({
      opened: 'review',
      source: { kind: 'commit', sha: SHA },
    });
    const r = call(
      await app.prepareOpenReview(
        caller(),
        { source: { kind: 'range', base: 'v1', head: 'feature' } },
        ctx,
      ),
    );
    expect(r.summary).toEqual({ tool: 'open_review', what: 'v1…feature' });
    expect(ok(await r.run())).toStrictEqual({
      opened: 'review',
      source: {
        kind: 'range',
        base: { kind: 'tag', ref: 'v1' },
        head: { kind: 'branch', ref: 'feature' },
      },
    });
    const rw = ok(
      await runIt(
        app.prepareOpenReview(
          caller(),
          { source: { kind: 'range', base: 'v1', head: 'working' } },
          ctx,
        ),
      ),
    );
    expect(rw.source).toStrictEqual({
      kind: 'range',
      base: { kind: 'tag', ref: 'v1' },
      head: { kind: 'working' },
    });
    expect(calls.map((x) => x.action)).toEqual([
      {
        kind: 'openReview',
        source: { kind: 'working', scope: 'all', repoRoot: HOME },
        focus: true,
      },
      {
        kind: 'openReview',
        source: { kind: 'working', scope: 'staged', repoRoot: HOME },
        focus: true,
      },
      {
        kind: 'openReview',
        source: { kind: 'commit', sha: SHA, subject: 'c1 subject', repoRoot: HOME },
        focus: true,
      },
      {
        kind: 'openReview',
        source: {
          kind: 'range',
          base: { kind: 'tag', ref: 'v1' },
          head: { kind: 'branch', ref: 'feature' },
          repoRoot: HOME,
        },
        focus: true,
      },
      {
        kind: 'openReview',
        source: {
          kind: 'range',
          base: { kind: 'tag', ref: 'v1' },
          head: { kind: 'working' },
          repoRoot: HOME,
        },
        focus: true,
      },
    ]);
  });

  it('bad refs, bad shapes and a repo outside home/roots', async () => {
    const h = harness();
    const app = build(h);
    const { ctx } = context();
    const cases: [unknown, string][] = [
      [{ source: { kind: 'range', base: 'working', head: 'v1' } }, 'bad_ref'],
      [{ source: { kind: 'range', base: '-x', head: 'v1' } }, 'bad_ref'],
      [{ source: { kind: 'commit', ref: 'nope' } }, 'bad_ref'],
      [{ source: { kind: 'commit' } }, 'invalid_args'],
      [{ source: { kind: 'working', ref: 'v1' } }, 'invalid_args'],
      [{ source: { kind: 'working', scope: 'some' } }, 'invalid_args'],
      [{ source: { kind: 'range', base: 'v1' } }, 'invalid_args'],
      [{ source: { kind: 'commit', ref: 'c1', scope: 'all' } }, 'invalid_args'],
      [{ source: { kind: 'tree' } }, 'invalid_args'],
      [{}, 'invalid_args'],
      [{ source: { kind: 'working' }, repo: '..' }, 'not_a_repo'],
      [{ source: { kind: 'working' }, repo: '/w/lib' }, 'not_a_repo'],
    ];
    for (const [a, want] of cases)
      expect([a, code(await app.prepareOpenReview(caller(), a, ctx))]).toEqual([a, want]);
    const outside = await app.prepareOpenReview(
      caller(),
      { source: { kind: 'working' }, repo: '/etc' },
      ctx,
    );
    expect(outside.ok ? '' : outside.error.message).toBe(
      'repo must be your home folder or an attached folder',
    );
    const workingBase = await app.prepareOpenReview(
      caller(),
      { source: { kind: 'range', base: 'working', head: 'v1' } },
      ctx,
    );
    expect(workingBase.ok ? '' : workingBase.error.message).toBe(
      '"working" is only allowed as a range head',
    );
    // /w/lib is attached but not a repo: git was asked, and said no.
    expect(h.gitCalls).toContain('/w/lib|rev-parse --show-toplevel');
  });
});

describe('open_diff', () => {
  const validPatch = `diff --git a/a.txt b/a.txt\nindex 111..222 100644\n--- a/a.txt\n+++ b/a.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+three\n`;

  it('accepts a patch string, parses it and sends a patch review source', async () => {
    const h = harness();
    const app = build(h);
    const { ctx, calls } = context();
    const p = call(await app.prepareOpenDiff(caller(), { patch: validPatch }, ctx));
    expect(p.summary).toEqual({ tool: 'open_diff', title: 'a.txt' });
    expect(ok(await p.run())).toStrictEqual({ opened: 'review', source: { kind: 'patch' } });
    expect(calls).toHaveLength(1);
    expect(calls[0].action.kind).toBe('openReview');
    const action = calls[0].action as {
      kind: 'openReview';
      source: { kind: 'patch'; title?: string; handle?: string; files: unknown[] };
    };
    expect(action.source.kind).toBe('patch');
    expect(action.source.title).toBeUndefined();
    expect(action.source.handle).toBe('claude-1');
    expect(action.source.files).toHaveLength(1);
    expect(action.source.files[0]).toMatchObject({
      path: 'a.txt',
      changeKind: 'M',
      head: 'one\ntwo\n',
      work: 'one\nthree\n',
      counts: { added: 1, removed: 1 },
    });
  });

  it('uses title in summary and source when provided', async () => {
    const h = harness();
    const app = build(h);
    const { ctx, calls } = context();
    const p = call(
      await app.prepareOpenDiff(caller(), { patch: validPatch, title: 'My diff' }, ctx),
    );
    expect(p.summary).toEqual({ tool: 'open_diff', title: 'My diff' });
    expect(ok(await p.run())).toStrictEqual({ opened: 'review', source: { kind: 'patch' } });
    const action = calls[0].action as {
      kind: 'openReview';
      source: { kind: 'patch'; title: string };
    };
    expect(action.source.title).toBe('My diff');
  });

  it('reads patch_file from the home folder and validates the extension', async () => {
    const h = harness();
    const bytes = new TextEncoder().encode(validPatch);
    h.deps.realPath = async (p) => p;
    h.deps.kindOf = async () => 'file';
    h.deps.readBytes = async () => bytes;
    const app = build(h);
    const { ctx, calls } = context();
    const p = call(await app.prepareOpenDiff(caller(), { patch_file: 'changes.diff' }, ctx));
    expect(p.summary).toEqual({
      tool: 'open_diff',
      title: 'a.txt',
      path: '/home/main/changes.diff',
    });
    expect(ok(await p.run())).toStrictEqual({ opened: 'review', source: { kind: 'patch' } });
    expect(calls).toHaveLength(1);
    expect(calls[0].action).toMatchObject({ kind: 'openReview', focus: true });
  });

  it('ask summary includes the resolved patch_file path even when title is set', async () => {
    const h = harness();
    h.deps.realPath = async (p) => p;
    h.deps.kindOf = async () => 'file';
    h.deps.readBytes = async () => new TextEncoder().encode(validPatch);
    const app = build(h);
    const { ctx } = context();
    const p = call(
      await app.prepareOpenDiff(caller(), { patch_file: 'changes.diff', title: 'My diff' }, ctx),
    );
    expect(p.summary).toEqual({
      tool: 'open_diff',
      title: 'My diff',
      path: '/home/main/changes.diff',
    });
  });

  it('reads at most cap+1 bytes and refuses over-cap without a prior stat', async () => {
    const h = harness();
    let maxAsked = 0;
    h.deps.realPath = async (p) => p;
    h.deps.kindOf = async () => 'file';
    h.deps.readBytes = async (_p, max) => {
      maxAsked = max;
      return new Uint8Array(max);
    };
    const app = build(h);
    const { ctx } = context();
    const r = await app.prepareOpenDiff(caller(), { patch_file: 'huge.diff' }, ctx);
    expect(code(r)).toBe('invalid_args');
    expect(r.ok ? '' : r.error.message).toContain('5 MB');
    expect(maxAsked).toBe(5 * 1024 * 1024 + 1);
  });

  it('rejects a non-patch extension without probing the filesystem', async () => {
    const h = harness();
    let probes = 0;
    h.deps.realPath = async () => {
      probes += 1;
      return '/home/main/secret.txt';
    };
    h.deps.readBytes = async () => {
      probes += 1;
      return new Uint8Array();
    };
    h.deps.kindOf = async () => {
      probes += 1;
      return 'file';
    };
    const app = build(h);
    const { ctx } = context();
    expect(code(await app.prepareOpenDiff(caller(), { patch_file: 'secret.txt' }, ctx))).toBe(
      'invalid_args',
    );
    expect(probes).toBe(0);
  });

  it('rejects a .diff that realpaths onto a non-patch extension', async () => {
    const h = harness();
    let reads = 0;
    h.deps.realPath = async () => '/home/main/secret.txt';
    h.deps.readBytes = async () => {
      reads += 1;
      return new TextEncoder().encode(validPatch);
    };
    const app = build(h);
    const { ctx } = context();
    expect(code(await app.prepareOpenDiff(caller(), { patch_file: 'changes.diff' }, ctx))).toBe(
      'invalid_args',
    );
    expect(reads).toBe(0);
  });

  it('decodes a UTF-16 LE BOM from patch_file', async () => {
    const h = harness();
    const body = Buffer.from(validPatch, 'utf16le');
    h.deps.realPath = async (p) => p;
    h.deps.kindOf = async () => 'file';
    h.deps.readBytes = async () =>
      Uint8Array.from(Buffer.concat([Buffer.from([0xff, 0xfe]), body]));
    const app = build(h);
    const { ctx } = context();
    expect(code(await app.prepareOpenDiff(caller(), { patch_file: 'changes.diff' }, ctx))).toBe(
      'ok',
    );
  });

  it('requires exactly one of patch or patch_file', async () => {
    const app = build(harness());
    const { ctx } = context();
    expect(code(await app.prepareOpenDiff(caller(), {}, ctx))).toBe('invalid_args');
    expect(code(await app.prepareOpenDiff(caller(), { patch: 'x', patch_file: 'y' }, ctx))).toBe(
      'invalid_args',
    );
  });

  it('rejects a patch over the 5 MB cap', async () => {
    const app = build(harness());
    const { ctx } = context();
    const big = 'a'.repeat(5 * 1024 * 1024 + 1);
    expect(code(await app.prepareOpenDiff(caller(), { patch: big }, ctx))).toBe('invalid_args');
  });

  it('rejects a non-diff with invalid_args', async () => {
    const app = build(harness());
    const { ctx } = context();
    const r = await app.prepareOpenDiff(caller(), { patch: 'hello world' }, ctx);
    expect(code(r)).toBe('invalid_args');
    expect(r.ok ? '' : r.error.message).toBe('not a unified diff');
  });

  it('rejects a missing or unreadable patch_file', async () => {
    const h = harness();
    h.deps.realPath = async () => null;
    const app = build(h);
    const { ctx } = context();
    expect(code(await app.prepareOpenDiff(caller(), { patch_file: 'gone.diff' }, ctx))).toBe(
      'path_missing',
    );
  });

  it('rejects a patch_file without a .diff or .patch extension', async () => {
    const h = harness();
    h.deps.realPath = async (p) => p;
    h.deps.readBytes = async () => new TextEncoder().encode(validPatch);
    const app = build(h);
    const { ctx } = context();
    expect(code(await app.prepareOpenDiff(caller(), { patch_file: 'changes.txt' }, ctx))).toBe(
      'invalid_args',
    );
  });

  it('rejects an empty or too-long title as invalid_args', async () => {
    const app = build(harness());
    const { ctx } = context();
    expect(code(await app.prepareOpenDiff(caller(), { patch: validPatch, title: '' }, ctx))).toBe(
      'invalid_args',
    );
    expect(
      code(await app.prepareOpenDiff(caller(), { patch: validPatch, title: 'x'.repeat(201) }, ctx)),
    ).toBe('invalid_args');
  });

  it('rejects non-string patch, patch_file and title as invalid_args', async () => {
    const app = build(harness());
    const { ctx } = context();
    expect(code(await app.prepareOpenDiff(caller(), { patch: 1 }, ctx))).toBe('invalid_args');
    expect(code(await app.prepareOpenDiff(caller(), { patch_file: 1 }, ctx))).toBe('invalid_args');
    expect(code(await app.prepareOpenDiff(caller(), { patch: validPatch, title: 1 }, ctx))).toBe(
      'invalid_args',
    );
  });

  it('defaults focus true, honours false, and rejects a non-boolean', async () => {
    const app = build(harness());
    const { ctx, calls } = context();
    ok(await call(await app.prepareOpenDiff(caller(), { patch: validPatch }, ctx)).run());
    expect(calls[0].action).toMatchObject({ kind: 'openReview', focus: true });
    ok(
      await call(
        await app.prepareOpenDiff(caller(), { patch: validPatch, focus: false }, ctx),
      ).run(),
    );
    expect(calls[1].action).toMatchObject({ kind: 'openReview', focus: false });
    expect(
      code(await app.prepareOpenDiff(caller(), { patch: validPatch, focus: 'yes' }, ctx)),
    ).toBe('invalid_args');
  });

  it('move:no leaves focus true unless the caller passed false, as open_url does', async () => {
    const app = build(harness());
    const { ctx, calls } = context({ move: 'no' });
    ok(await call(await app.prepareOpenDiff(caller(), { patch: validPatch }, ctx)).run());
    expect(calls[0].action).toMatchObject({ kind: 'openReview', focus: true });
    ok(
      await call(
        await app.prepareOpenDiff(caller(), { patch: validPatch, focus: false }, ctx),
      ).run(),
    );
    expect(calls[1].action).toMatchObject({ kind: 'openReview', focus: false });
  });

  it('rejects a non-file patch_file without reading', async () => {
    const h = harness();
    let reads = 0;
    h.deps.realPath = async (p) => p;
    h.deps.kindOf = async () => 'other';
    h.deps.readBytes = async () => {
      reads += 1;
      return new TextEncoder().encode(validPatch);
    };
    const app = build(h);
    const { ctx } = context();
    expect(code(await app.prepareOpenDiff(caller(), { patch_file: 'fifo.patch' }, ctx))).toBe(
      'invalid_args',
    );
    expect(reads).toBe(0);
  });
});

describe('open_git_history', () => {
  it('without ref → selected null; with ref → the looked-up sha', async () => {
    const h = harness();
    const app = build(h);
    const { ctx, calls } = context();
    const none = call(await app.prepareOpenGitHistory(caller(), {}, ctx));
    expect(none.summary).toEqual({ tool: 'open_git_history', ref: null });
    expect(ok(await none.run())).toStrictEqual({ opened: 'git-history', selected: null });
    const at = call(await app.prepareOpenGitHistory(caller(), { ref: 'v1' }, ctx));
    expect(at.summary).toEqual({ tool: 'open_git_history', ref: 'v1' });
    expect(ok(await at.run())).toStrictEqual({ opened: 'git-history', selected: SHA });
    expect(calls.map((c) => c.action)).toEqual([
      { kind: 'openGitHistory', repoRoot: HOME, commit: null },
      {
        kind: 'openGitHistory',
        repoRoot: HOME,
        commit: {
          sha: SHA,
          parents: [],
          refs: [],
          author: 'Ann',
          email: 'a@x',
          date: 1700000000,
          subject: 'c1 subject',
        },
      },
    ]);
    expect(code(await app.prepareOpenGitHistory(caller(), { ref: '--all' }, ctx))).toBe('bad_ref');
    expect(code(await app.prepareOpenGitHistory(caller(), { ref: 3 }, ctx))).toBe('invalid_args');
  });

  it('a throwing git (prepare) or a throwing run → open_failed, never a rejection; refunded', async () => {
    const h = harness();
    h.deps.git = async () => {
      throw new Error('spawn EINVAL');
    };
    const app = build(h);
    const { ctx } = context();
    for (let i = 0; i < SHOW_RATE_PER_CALLER + 2; i++) {
      const r = await app.prepareOpenGitHistory(caller(), { ref: 'v1' }, ctx);
      expect(code(r)).toBe('open_failed');
      expect(r.ok ? '' : r.error.message).toContain('spawn EINVAL');
    }
    await budgetIntact(app, 'show');
    const app2 = build(harness());
    const throwing: ControlCallContext = {
      stillCurrent: () => true,
      move: undefined,
      reach: undefined,
      signal: new AbortController().signal,
      ui: async () => {
        throw new Error('send blew up');
      },
    };
    for (let i = 0; i < SHOW_RATE_PER_CALLER + 2; i++) {
      const r = await runIt(app2.prepareOpenGitHistory(caller(), {}, throwing));
      expect(code(r)).toBe('open_failed');
      expect(r.ok ? '' : r.error.message).toContain('send blew up');
    }
    await budgetIntact(app2, 'show');
  });
});

describe('open_url', () => {
  it('javascript:, file:, conduit-preview://t/x → bad_url; > 2048 bytes → invalid_args; localhost:5173 → http://localhost:5173/; focus defaults true', async () => {
    const h = harness();
    const app = build(h);
    const { ctx, calls } = context();
    for (const url of ['javascript:alert(1)', 'file:///c:/x', 'conduit-preview://t/x']) {
      const r = await app.prepareOpenUrl(caller(), { url }, ctx);
      expect([url, code(r)]).toEqual([url, 'bad_url']);
      expect(r.ok ? '' : r.error.message).toBe('only http and https URLs can be opened');
    }
    // 2049 UTF-8 bytes in fewer than 2048 code units.
    const long = `http://x/${'é'.repeat((MAX_URL_BYTES - 8) / 2)}`;
    expect(Buffer.byteLength(long)).toBeGreaterThan(MAX_URL_BYTES);
    expect(code(await app.prepareOpenUrl(caller(), { url: long }, ctx))).toBe('invalid_args');
    // Under the cap as typed; percent-encoding triples each é past it.
    const grows = `http://x/${'é'.repeat(500)}`;
    expect(Buffer.byteLength(grows)).toBeLessThanOrEqual(MAX_URL_BYTES);
    expect(code(await app.prepareOpenUrl(caller(), { url: grows }, ctx))).toBe('invalid_args');
    for (const a of [{}, { url: 1 }, { url: 'http://x/', focus: 'no' }, { url: 'http://x/', y: 1 }])
      expect(code(await app.prepareOpenUrl(caller(), a, ctx))).toBe('invalid_args');
    const p = call(await app.prepareOpenUrl(caller(), { url: 'localhost:5173' }, ctx));
    expect(p.summary).toEqual({ tool: 'open_url', url: 'http://localhost:5173/' });
    expect(ok(await p.run())).toStrictEqual({ opened: 'http://localhost:5173/' });
    ok(await runIt(app.prepareOpenUrl(caller(), { url: 'https://a.b/c', focus: false }, ctx)));
    expect(calls.map((c) => c.action)).toEqual([
      { kind: 'openUrl', url: 'http://localhost:5173/', focus: true },
      { kind: 'openUrl', url: 'https://a.b/c', focus: false },
    ]);
  });

  it('a renderer failed answer → open_failed with its message, for open and close tools', async () => {
    const failed = context({
      reach: 'any',
      answer: () => ({ ok: true, value: { kind: 'failed', message: 'step failed: boom' } }),
    }).ctx;
    const app = build(harness());
    const runs: Promise<Result<unknown>>[] = [
      runIt(app.prepareOpenUrl(caller(), { url: 'http://x/' }, failed)),
      runIt(app.prepareCloseFiles(caller(), { all: true }, failed)),
      runIt(app.prepareCloseSession(caller(), { session: 'claude-2' }, failed)),
    ];
    for (const r of await Promise.all(runs))
      expect(r.ok ? null : r.error).toMatchObject({
        code: 'open_failed',
        message: 'step failed: boom',
      });
  });

  it('run failure refunds; success keeps (show)', async () => {
    const h = harness();
    const app = build(h);
    const failing = context({
      answer: () => ({ ok: false, error: { code: 'ui_timeout', message: 't', retryable: false } }),
    }).ctx;
    for (let i = 0; i < SHOW_RATE_PER_CALLER + 2; i++)
      expect(code(await runIt(app.prepareOpenUrl(caller(), { url: 'http://x/' }, failing)))).toBe(
        'ui_timeout',
      );
    const { ctx } = context();
    for (let i = 0; i < SHOW_RATE_PER_CALLER; i++)
      ok(await runIt(app.prepareOpenUrl(caller(), { url: 'http://x/' }, ctx)));
    expect(code(await app.prepareOpenUrl(caller(), { url: 'http://x/' }, ctx))).toBe(
      'rate_limited',
    );
  });
});

describe('contract S1: unknown_session lists only targets within reach', () => {
  it.each([
    ['self', ['claude-1']],
    ['opened', ['claude-1', 'claude-2']],
    ['window', ['claude-1', 'claude-2', 'codex-1']],
    ['any', ['claude-1', 'claude-2', 'codex-1', 'codex-2']],
  ] as const)('close_session with reach %s → valid %j', async (reach, valid) => {
    const h = harness();
    const app = build(h);
    const { ctx } = context({ reach });
    const r = await app.prepareCloseSession(caller(), { session: 'nope-9' }, ctx);
    expect(r).toMatchObject({ ok: false, error: { code: 'unknown_session' } });
    if (r.ok) return;
    expect(r.error.valid).toEqual(valid);
    expect(r.error.hint).toEqual(expect.stringContaining('valid'));
  });

  it('focus_session with reach window lists the caller window only', async () => {
    const h = harness();
    const app = build(h);
    const { ctx } = context({ reach: 'window' });
    const r = await app.prepareFocusSession(caller(), { session: 'nope-9' }, ctx);
    expect(r.ok ? null : r.error.valid).toEqual(['claude-1', 'claude-2', 'codex-1']);
  });

  it('a target that closes during the ask re-checks to unknown_session with the same hint and valid', async () => {
    const h = harness();
    const app = build(h);
    const { ctx } = context({ reach: 'any' });
    const p = call(await app.prepareFocusSession(caller(), { session: 'codex-1' }, ctx));
    h.targets = h.targets.filter((t) => t.sessionId !== 'same-1');
    const r = await p.run();
    expect(r).toMatchObject({ ok: false, error: { code: 'unknown_session' } });
    if (r.ok) return;
    expect(r.error.valid).toEqual(['claude-1', 'claude-2', 'codex-2']);
    expect(r.error.hint).toEqual(expect.stringContaining('valid'));
  });

  it('a window that no longer knows the close target answers unknown_session with the same hint and valid', async () => {
    const h = harness();
    const app = build(h);
    const { ctx } = context({
      reach: 'any',
      answer: () => ({ ok: true, value: { kind: 'unknownSession' } }),
    });
    const r = await runIt(app.prepareCloseSession(caller(), { session: 'codex-1' }, ctx));
    expect(r).toMatchObject({ ok: false, error: { code: 'unknown_session' } });
    if (r.ok) return;
    expect(r.error.valid).toEqual(['claude-1', 'claude-2', 'codex-1', 'codex-2']);
    expect(r.error.hint).toEqual(expect.stringContaining('valid'));
  });

  it('attach_folder whose session is gone at the add answers unknown_session with the same hint and valid', async () => {
    const h = harness();
    h.addResult = () => ({ ok: false, reason: 'unknown-session' });
    const app = build(h);
    const { ctx } = context({ reach: 'window' });
    const r = await runIt(
      app.prepareAttachFolder(caller(), { path: 'sub', session: 'codex-1' }, ctx),
    );
    expect(r).toMatchObject({ ok: false, error: { code: 'unknown_session' } });
    if (r.ok) return;
    expect(r.error.valid).toEqual(['claude-1', 'claude-2', 'codex-1']);
    expect(r.error.hint).toEqual(expect.stringContaining('valid'));
  });
});

it.each(['open', 'close', 'files'] as const)(
  'refuses stale successful %s UI acknowledgment with honest uncertainty',
  async (kind) => {
    const h = harness();
    const app = build(h);
    let current = true;
    const { ctx, calls } = context({
      reach: 'any',
      stillCurrent: () => current,
      answer: (action) => {
        current = false;
        if (action.kind === 'closeSession')
          return { ok: true, value: { kind: 'closeSession', ok: true } };
        if (action.kind === 'closeFiles')
          return { ok: true, value: { kind: 'closeFiles', closed: [], skipped: [] } };
        return { ok: true, value: { kind: 'opened' } };
      },
    });
    const result =
      kind === 'open'
        ? await runIt(app.prepareOpenUrl(caller(), { url: 'https://example.com' }, ctx))
        : kind === 'close'
          ? await runIt(app.prepareCloseSession(caller(), { session: 'opened-1' }, ctx))
          : await runIt(app.prepareCloseFiles(caller(), { all: true }, ctx));
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'tool_disabled',
        retryable: false,
        message: expect.stringContaining('may already have completed'),
      },
    });
    expect(calls).toHaveLength(1);
  },
);
it('stops batch dispatch and charges after first UI response loses authority', async () => {
  const h = harness();
  let reservations = 0;
  h.deps.now = () => {
    reservations++;
    return 1_000_000;
  };
  const app = build(h);
  let current = true;
  const { ctx, calls } = context({
    reach: 'any',
    stillCurrent: () => current,
    answer: () => {
      current = false;
      return { ok: true, value: { kind: 'closeSession', ok: true } };
    },
  });
  const result = await runIt(
    app.prepareCloseSession(caller(), { sessions: ['opened-1', 'same-1'] }, ctx),
  );
  expect(result).toMatchObject({
    ok: true,
    value: {
      results: [
        {
          closed: false,
          error: {
            code: 'tool_disabled',
            message: expect.stringContaining('may already have completed'),
          },
        },
        { closed: false, error: { code: 'tool_disabled' } },
      ],
    },
  });
  expect(calls).toHaveLength(1);
  expect(h.closes).toEqual([]);
  expect(reservations).toBe(2);
});
it('checks every target before domain dispatch and preserves results when predicate throws', async () => {
  const h = harness();
  const app = build(h);
  let changed = false;
  h.windows.set('opened-1', null);
  h.windows.set('same-1', null);
  h.deps.closeSession = async (id) => {
    h.closes.push(id);
    changed = true;
    return { ok: true };
  };
  const { ctx } = context({
    reach: 'any',
    stillCurrent: () => {
      if (changed) throw new Error('authority producer failed');
      return true;
    },
  });
  const result = await runIt(
    app.prepareCloseSession(caller(), { sessions: ['opened-1', 'same-1'] }, ctx),
  );
  expect(result).toMatchObject({
    ok: true,
    value: {
      results: [
        { closed: true },
        { closed: false, error: { code: 'open_failed', message: 'authority producer failed' } },
      ],
    },
  });
  expect(h.closes).toEqual(['opened-1']);
});
it('stale authority before UI dispatch sends nothing and blocks unknown-session fallback', async () => {
  const h = harness();
  const app = build(h);
  const { ctx, calls } = context({ stillCurrent: () => false });
  expect(
    await runIt(app.prepareOpenUrl(caller(), { url: 'https://example.com' }, ctx)),
  ).toMatchObject({ ok: false, error: { code: 'tool_disabled' } });
  expect(calls).toEqual([]);
  let current = true;
  const fallback = context({
    stillCurrent: () => current,
    answer: () => {
      current = false;
      return { ok: true, value: { kind: 'unknownSession' } };
    },
  });
  expect(await app.closeRouted('opened-1', undefined, fallback.ctx)).toMatchObject({
    ok: false,
    error: { code: 'tool_disabled' },
  });
  expect(h.closes).toEqual([]);
});

it('preserves an original typed UI timeout when authority also becomes stale', async () => {
  const h = harness();
  const app = build(h);
  let current = true;
  const original = {
    ok: false as const,
    error: toolError('approval_timeout', 'the original UI timed out'),
  };
  const { ctx } = context({
    stillCurrent: () => current,
    answer: () => {
      current = false;
      return original;
    },
  });
  expect(await runIt(app.prepareOpenUrl(caller(), { url: 'https://example.com' }, ctx))).toEqual(
    original,
  );
});

it.each([
  { kind: 'closeSession', ok: false, unsaved: ['/private/unsaved'] } as const,
  { kind: 'failed', message: '/private/failure' } as const,
])('does not accept stale successful-transport UI payload $kind', async (payload) => {
  const h = harness();
  const app = build(h);
  let current = true;
  const { ctx } = context({
    reach: 'any',
    stillCurrent: () => current,
    answer: () => {
      current = false;
      return {
        ok: true,
        value:
          payload.kind === 'closeSession' ? { ...payload, unsaved: [...payload.unsaved] } : payload,
      };
    },
  });
  const result = await runIt(app.prepareCloseSession(caller(), { session: 'opened-1' }, ctx));
  expect(result).toMatchObject({ ok: false, error: { code: 'tool_disabled', retryable: false } });
  expect(JSON.stringify(result)).not.toContain('/private/');
});
