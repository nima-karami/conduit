import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ASK_TIMEOUT_MS } from '../../../apps/engine/conduit-mcp/call-flow';
import type { McpOpenRequest } from '../../../apps/engine/conduit-mcp/control-tools';
import { MIDTURN_DEBOUNCE_MS } from '../../../apps/engine/conduit-mcp/notifier';
import type { McpHostDeps } from '../../../apps/engine/contracts/server-ports';
import { createMcp, type ServerMcp } from '../../../apps/engine/mcp';
import type { SubmitHooks } from '../../../apps/engine/sessions/pty-writer';
import {
  DEFAULT_TOOL_POLICY,
  type GlobalPolicy,
} from '../../../packages/workspace/conduit-mcp/tool-policy';
import type {
  ServerEvents,
  WindowPresence,
} from '../../../packages/workspace/contracts/server-protocol';
import type {
  LaunchIds,
  RuntimeEvent,
  RuntimeTerminal,
} from '../../../packages/workspace/contracts/terminal-runtime';
import { compileLimitRules, DEFAULT_LIMIT_RULES } from '../../../packages/workspace/limit-rules';
import type { HostToWebview } from '../../../packages/workspace/protocol';
import type { AgentDefinition, Session, SpawnSpec } from '../../../packages/workspace/types';
import { onLines, writeJsonLine } from '../../helpers/line-socket';
import { allowPeerReset } from '../../helpers/peer-socket';
import { testEndpoint } from '../../helpers/test-endpoint';

const FAKE: AgentDefinition = {
  id: 'e2e-fake-mcp',
  label: 'Fake MCP',
  command: '/usr/bin/node',
  args: ['fake.mjs'],
  icon: 'terminal',
  color: 'green',
  cwdStrategy: 'workspaceFolder',
};
const SHELL: AgentDefinition = { ...FAKE, id: 'pwsh', command: 'pwsh' };
const ALWAYS_OPEN: GlobalPolicy = {
  ...DEFAULT_TOOL_POLICY,
  open_session: { access: 'ask', when: 'always' },
};
const spec = (): SpawnSpec => ({
  command: '/usr/bin/node',
  args: ['fake.mjs'],
  cwd: '/w',
  env: {},
});
const noLog = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

const dirs: string[] = [];
const mcps: ServerMcp[] = [];
const sockets: net.Socket[] = [];
afterEach(async () => {
  for (const s of sockets.splice(0)) s.destroy();
  for (const m of mcps.splice(0)) await m.stop();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function harness(
  opts: {
    manualTimers?: boolean;
    policy?: GlobalPolicy;
    controller?: { person: string; device: string };
  } = {},
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w5-wiring-'));
  dirs.push(dir);
  const ep = testEndpoint();
  const clock = { t: 1_000_000 };
  const sessions = new Map<string, Session>();
  const terminals = new Map<string, RuntimeTerminal>();
  const screens = new Map<string, string>();
  const listeners = new Set<(e: RuntimeEvent) => void>();
  /** `conn`: the one app connection an emitTo went to; absent for a broadcast emit. */
  const events: Array<{ type: string; data: unknown; conn?: object }> = [];
  const log: string[] = [];
  const submits: Array<{ sessionId: string; text: string; hooks: SubmitHooks | undefined }> = [];
  const opens: McpOpenRequest[] = [];
  const timers = new Map<number, { fn: () => void; at: number }>();
  let timerN = 0;
  const advance = (ms: number) => {
    clock.t += ms;
    for (const [id, t] of [...timers])
      if (t.at <= clock.t) {
        timers.delete(id);
        t.fn();
      }
  };
  const manual = opts.manualTimers
    ? {
        setTimer: (fn: () => void, ms: number) => {
          timers.set(++timerN, { fn, at: clock.t + ms });
          return timerN;
        },
        clearTimer: (h: unknown) => {
          timers.delete(h as number);
        },
      }
    : {};
  let launchN = 0;
  const gens = new Map<string, number>();
  const allocateLaunch = (id: string): LaunchIds => {
    const generation = (gens.get(id) ?? 0) + 1;
    gens.set(id, generation);
    return { generation, launchId: (++launchN).toString(16).padStart(32, '0') };
  };
  const deps = {
    sessions: {
      get: (id: string) => sessions.get(id),
      list: () => [...sessions.values()],
      setMcp: (id: string, patch: Partial<Session>) => {
        const s = sessions.get(id);
        if (s) Object.assign(s, patch);
        return s !== undefined;
      },
      touch: (id: string, minIntervalMs?: number) => {
        log.push(`touch ${id} ${minIntervalMs}`);
        return true;
      },
      setStatus: () => true,
      onChange: () => ({ dispose: () => [] }),
      nativeLaunchOf: () => null,
    } as McpHostDeps['sessions'],
    domain: {
      sessionPolicyGeneration: (id: string) => (sessions.has(id) ? 0 : null),
      codexPosture: { link: () => false, get: () => null },
      bracketedPaste: () => false,
      limitRules: () => compileLimitRules(DEFAULT_LIMIT_RULES),
      homeOf: (id: string) => sessions.get(id)?.home,
      spaceNameOf: () => undefined,
      resolvePath: (h: string, rel: string) => (rel.startsWith('/') ? rel : `${h}/${rel}`),
      kindOf: async (p: string) => (p.endsWith('.txt') ? ('file' as const) : ('dir' as const)),
      agentIds: () => [FAKE.id],
      agentCatalog: () => [{ def: FAKE, source: 'profile' as const }],
      resolveCommand: (c: string) => `/usr/bin/${c}`,
      openSession: async (req: McpOpenRequest) => {
        opens.push(req);
        return { ok: true as const, sessionId: 'n1', label: 'N1' };
      },
      closeSession: async () => ({ ok: true as const }),
      foldersOf: (id: string) => {
        const s = sessions.get(id);
        return s ? { home: s.home, roots: [...s.roots] } : undefined;
      },
      addRoot: async () => ({ ok: true as const }),
      git: async () => ({ ok: false as const, stdout: '', stderr: '' }),
      defOf: (id: string) => (sessions.get(id)?.agentId === SHELL.id ? SHELL : FAKE),
      agentDef: (id: string) => [FAKE, SHELL].find((d) => d.id === id),
      projectName: () => null,
      installState: () => 'not-installed' as const,
      messagingOn: () => true,
      toolPolicy: () => ({ global: opts.policy ?? DEFAULT_TOOL_POLICY, byCli: {} }),
      limit: {
        resumeNow: async () => false,
        autoResumeOn: () => true,
        dismissIssue: () => undefined,
      },
    },
    attention: {
      statusOf: () => ({
        busy: false,
        needsAttention: false,
        completedRun: false,
        attentionReason: null,
        completions: 0,
      }),
      lastOutputAt: () => undefined,
      setStuck: () => undefined,
      seen: () => undefined,
      setResumeIssue: () => undefined,
      needsYouFacts: () => [],
      setVisible: (w: number, ids: readonly string[]) => {
        log.push(`visible ${w} ${ids.join(',')}`);
        return false;
      },
      dropWindow: (w: number) => {
        log.push(`drop ${w}`);
      },
      recordInput: (id: string, at: number) => {
        log.push(`input ${id} ${at}`);
      },
      clearAll: () => {
        log.push('clearAll');
      },
      onEdge: () => () => undefined,
      onChange: () => () => undefined,
    },
    typing: {
      submit: async (sessionId: string, text: string, hooks?: SubmitHooks) => {
        submits.push({ sessionId, text, hooks });
        // Held at the queue: the test plays the writer and runs the hooks at the slot itself.
        return new Promise<'withheld'>(() => undefined);
      },
      submitEnter: async () => 'submitted' as const,
      sequence: async (_id: string, write: () => boolean) =>
        write() ? ('submitted' as const) : ('write-failed' as const),
      write: (id: string, data: string, opts?: { generation?: number }) => {
        log.push(`write ${id} ${JSON.stringify(data)} g${opts?.generation}`);
        return true;
      },
      forget: () => undefined,
    },
    screens: { ensure: () => undefined, keepTail: () => undefined, release: () => undefined },
    runtime: {
      get: (id: string) => terminals.get(id),
      screen: async (id: string) => {
        const line = screens.get(id);
        return line === undefined
          ? null
          : {
              lines: [line],
              cursorY: 0,
              cursorX: line.length,
              cursorRowStyles: '.'.repeat(line.length),
            };
      },
      on: (l: (e: RuntimeEvent) => void) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
    },
    emit: <E extends keyof ServerEvents>(type: E, data: ServerEvents[E]) => {
      events.push({ type, data });
    },
    emitTo: <E extends keyof ServerEvents>(conn: object, type: E, data: ServerEvents[E]) => {
      events.push({ type, data, conn });
    },
  };
  const make = () =>
    createMcp({
      ...deps,
      machineId: 'm-00000000',
      dir,
      endpointPath: ep,
      shim: { execPath: '/rt/shim/node', shimPath: '/rt/shim/conduit-mcp-shim.cjs' },
      hookClientPath: null,
      gitBashPath: () => undefined,
      controller: () => opts.controller ?? null,
      onHook: () => undefined,
      homeDir: dir,
      platform: 'linux',
      e2e: true,
      log: noLog,
      install: {
        env: {},
        userDataDir: dir,
        onPath: () => false,
        knownHome: () => null,
      },
      host: { now: () => clock.t, tickMs: 0, sleep: async () => undefined, ...manual },
    });
  let mcp = make();
  mcps.push(mcp);
  /**
   * A server restart: the same userData, terminals and app, a fresh process. Reconcile's adopts
   * come before the MCP endpoint listens, as compose orders them.
   */
  const restart = async (adopted: string[] = []) => {
    await mcp.stop();
    mcp = make();
    mcps.push(mcp);
    for (const id of adopted) adopt(id);
    await mcp.start();
  };
  /** C1 `spawned` for a terminal the new server adopted: no prepareLaunch in this run. */
  const adopt = (id: string) => {
    const t = terminals.get(id);
    if (!t) throw new Error(`no terminal ${id}`);
    for (const l of listeners)
      l({ type: 'spawned', sessionId: id, generation: t.generation, size: t.size });
  };
  /** C1 `exit` of a given generation, without touching the live terminal record. */
  const exit = (id: string, generation: number) => {
    for (const l of listeners)
      l({ type: 'exit', sessionId: id, generation, code: 0, reason: 'exited' });
  };
  const spawn = (id: string, generation: number) => {
    terminals.set(id, {
      sessionId: id,
      generation,
      launchId: 'x'.repeat(32),
      state: 'live',
      size: { cols: 40, rows: 24 },
      target: { hcSession: 'hc', terminal: id },
    });
    for (const l of listeners)
      l({ type: 'spawned', sessionId: id, generation, size: { cols: 40, rows: 24 } });
  };
  const addSession = (id: string, def = FAKE) =>
    sessions.set(id, {
      id,
      name: `S ${id}`,
      agentId: def.id,
      home: '/w',
      roots: [],
      status: 'running',
      createdAt: 0,
      lastActiveAt: 0,
    });
  const launch = async (id: string, def = FAKE) => {
    if (!sessions.has(id)) addSession(id, def);
    const ids = allocateLaunch(id);
    const out = await mcp.launch.prepareLaunch(id, def, spec(), ids);
    spawn(id, ids.generation);
    return { out, ids, token: out.env?.CONDUIT_SESSION_TOKEN ?? null };
  };
  return {
    get mcp() {
      return mcp;
    },
    restart,
    adopt,
    exit,
    advance,
    dir,
    ep,
    clock,
    sessions,
    screens,
    events,
    log,
    submits,
    opens,
    launch,
    of: <E extends keyof ServerEvents>(type: E) =>
      events.filter((e) => e.type === type).map((e) => e.data as ServerEvents[E]),
  };
}

/** A gen-2 shim's side of the wire, by hand. */
async function client(
  ep: string,
  token: string | null,
  opts: { name?: string; resume?: boolean } = {},
) {
  const params = {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: opts.name ?? 'fake' },
  };
  const sock = allowPeerReset(net.connect(ep));
  sockets.push(sock);
  const lines: Array<Record<string, unknown>> = [];
  onLines(sock, (line) => lines.push(JSON.parse(line)));
  const resume = opts.resume ? { initialize: params, initialized: true } : null;
  writeJsonLine(sock, { conduit: 2, token, shim: 'test', resume });
  await expect.poll(() => lines[0]).toEqual({ conduit: 2, ok: true });
  const send = (m: Record<string, unknown>) => writeJsonLine(sock, { jsonrpc: '2.0', ...m });
  if (resume) {
    await expect
      .poll(() => lines.some((l) => l.method === 'notifications/tools/list_changed'))
      .toBe(true);
    return { lines, send, sock };
  }
  send({ id: 0, method: 'initialize', params });
  await expect.poll(() => lines.some((l) => l.id === 0)).toBe(true);
  send({ method: 'notifications/initialized' });
  return { lines, send, sock };
}

const win = (windowId: number, over: Partial<WindowPresence> = {}): WindowPresence => ({
  windowId,
  focused: true,
  ready: true,
  visibleSessionIds: [],
  ownedSessionIds: [],
  ...over,
});

describe('LaunchPort', () => {
  it('reserves a persisted token row and injects the MCP env and argv', async () => {
    const h = harness();
    await h.mcp.start();
    await h.mcp.launch.whenLaunchReady();
    const { out, ids, token } = await h.launch('s1');
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(out.env?.CONDUIT_MCP_ENDPOINT).toBe(h.ep);
    expect(out.args.length).toBeGreaterThan(spec().args.length);
    const disk = JSON.parse(fs.readFileSync(path.join(h.dir, 'tokens.json'), 'utf8'));
    expect(disk.rows).toEqual([
      expect.objectContaining({ sessionId: 's1', launchId: ids.launchId, state: 'reserved' }),
    ]);
    expect(JSON.stringify(disk)).not.toContain(token);
    expect(h.mcp.tokens.rows()).toMatchObject({ state: 'loaded' });
  });

  it('a new launch resets the session: the earlier token stops resolving', async () => {
    const h = harness();
    await h.mcp.start();
    const first = await h.launch('s1');
    const second = await h.launch('s1');
    expect(second.token).not.toBe(first.token);
    const rows = h.mcp.tokens.rows();
    expect(rows.state === 'loaded' && rows.rows.map((r) => r.launchId)).toEqual([
      second.ids.launchId,
    ]);
    const sock = allowPeerReset(net.connect(h.ep));
    sockets.push(sock);
    const got: string[] = [];
    sock.setEncoding('utf8');
    sock.on('data', (d: string) => got.push(d));
    sock.write(`${JSON.stringify({ conduit: 2, token: first.token, shim: 't', resume: null })}\n`);
    await expect.poll(() => got.join('')).toContain('unknown_token');
  });

  it('onSessionDeleted revokes every row of the session', async () => {
    const h = harness();
    await h.mcp.start();
    await h.launch('s1');
    await h.mcp.launch.onSessionDeleted('s1');
    expect(h.mcp.tokens.rows()).toEqual({ state: 'loaded', rows: [] });
  });
});

describe('term.input', () => {
  it('does the host bookkeeping, reports input and touches, then writes through TypingPort', async () => {
    const h = harness();
    await h.mcp.start();
    const { ids } = await h.launch('s1');
    h.log.length = 0;
    h.mcp.termInput({ sessionId: 's1', generation: ids.generation, data: 'x' });
    expect(h.log).toEqual([
      `input s1 ${h.clock.t}`,
      'touch s1 30000',
      `write s1 "x" g${ids.generation}`,
    ]);
  });

  it('a stale generation is neither written nor counted', async () => {
    const h = harness();
    await h.mcp.start();
    const { ids } = await h.launch('s1');
    h.log.length = 0;
    h.mcp.termInput({ sessionId: 's1', generation: ids.generation - 1, data: 'x' });
    expect(h.log).toEqual([]);
  });
});

describe('notices through TypingPort', () => {
  it('submitNotice gates at the queue slot: input typed after the enqueue closes it', async () => {
    const h = harness();
    await h.mcp.start();
    const { token, ids } = await h.launch('s1');
    await client(h.ep, token);
    h.screens.set('s1', 'fake❯ ');
    h.clock.t += 10_000;
    const handle = h.sessions.get('s1')?.mcpHandle;
    expect(handle).toBeTruthy();
    await h.mcp.fromRenderer(
      {},
      {
        windowId: 1,
        message: {
          type: 'mcp:compose',
          requestId: 1,
          to: [handle ?? ''],
          body: 'hello',
          priority: 'normal',
          kind: 'inform',
        },
      },
    );
    void h.mcp.tick();
    await expect.poll(() => h.submits.length).toBe(1);
    const hooks = h.submits[0]?.hooks;
    expect(hooks?.beforeText && hooks.beforeEnter).toBeTruthy();
    expect(await hooks?.beforeText?.()).toBe(true);
    h.mcp.termInput({ sessionId: 's1', generation: ids.generation, data: 'd' });
    expect(await hooks?.beforeText?.()).toBe(false);
  });
});

describe('approvals', () => {
  const OPEN = { path: '/w', agent: FAKE.id };

  async function asking() {
    const h = harness();
    await h.mcp.start();
    const { token } = await h.launch('s1');
    const app = {};
    h.mcp.presence(app, [win(1, { ownedSessionIds: ['s1'], visibleSessionIds: ['s1'] })]);
    const c = await client(h.ep, token);
    c.send({ id: 5, method: 'tools/call', params: { name: 'open_session', arguments: OPEN } });
    await expect.poll(() => h.mcp.pendingAsks().length).toBe(1);
    return { h, c, app };
  }

  it('an open ask is in the pending list and approvals.changed', async () => {
    const { h } = await asking();
    const ask = h.mcp.pendingAsks()[0];
    expect(ask).toMatchObject({ callerSessionId: 's1', tool: 'open_session' });
    expect(h.of('approvals.changed').at(-1)?.pending).toEqual([ask]);
  });

  it('an app disconnect keeps the ask; the reconnected window answers it from the snapshot', async () => {
    const { h, c, app } = await asking();
    h.mcp.appDisconnected(app);
    expect(h.mcp.pendingAsks()).toHaveLength(1);
    const back = {};
    h.mcp.presence(back, [win(1, { ownedSessionIds: ['s1'], visibleSessionIds: ['s1'] })]);
    const askId = h.mcp.pendingAsks()[0]?.askId ?? '';
    await h.mcp.fromRenderer(back, {
      windowId: 1,
      message: { type: 'mcp:askAnswer', askId, answer: 'approve' },
    });
    await expect.poll(() => h.opens.length).toBe(1);
    await expect.poll(() => c.lines.some((l) => l.id === 5)).toBe(true);
    expect(h.mcp.pendingAsks()).toEqual([]);
    expect(h.of('approvals.changed').at(-1)?.pending).toEqual([]);
  });

  it('a window that does not own the session cannot answer', async () => {
    const { h, app } = await asking();
    h.mcp.presence(app, [win(1, { ownedSessionIds: ['s1'], visibleSessionIds: ['s1'] }), win(2)]);
    const askId = h.mcp.pendingAsks()[0]?.askId ?? '';
    await h.mcp.fromRenderer(app, {
      windowId: 2,
      message: { type: 'mcp:askAnswer', askId, answer: 'approve' },
    });
    expect(h.opens).toEqual([]);
    expect(h.mcp.pendingAsks()).toHaveLength(1);
  });

  it('takes the first answer from another device, closes the card on Desktop, and says who came too late', async () => {
    const { h, c, app } = await asking();
    const askId = h.mcp.pendingAsks()[0]?.askId ?? '';
    expect(h.mcp.askTargets(askId)).toMatchObject([{ sessionId: null, path: expect.any(String) }]);
    expect(h.mcp.askTargets('none')).toBeNull();
    const answers = [
      h.mcp.answerAsk(askId, 'approve', 'phone'),
      h.mcp.answerAsk(askId, 'deny', 'tablet'),
    ];
    expect(await Promise.all(answers)).toEqual([true, false]);
    await expect.poll(() => h.opens.length).toBe(1);
    await expect.poll(() => c.lines.some((l) => l.id === 5)).toBe(true);
    expect(h.mcp.pendingAsks()).toEqual([]);
    expect(h.of('ui.post').map((e) => e.message)).toContainEqual({
      type: 'mcp:askClosed',
      askId,
      callerSessionId: 's1',
      outcome: 'answered',
    });
    expect(await h.mcp.answerAsk(askId, 'approve', 'phone')).toBe(false);
    const history = { type: 'mcp:ownerPermissions:get', requestId: 1, state: 'closed' } as const;
    expect(await h.mcp.fromRenderer(app, { windowId: 1, message: history })).toMatchObject({
      reply: { page: { permissions: [{ answeredOn: 'another device' }] } },
    });
  });

  it('keeps "always" from another device for the next call', async () => {
    const { h, c } = await asking();
    const askId = h.mcp.pendingAsks()[0]?.askId ?? '';
    expect(h.mcp.uiState().policy.grants).toEqual([]);
    expect(await h.mcp.answerAsk(askId, 'always', 'phone')).toBe(true);
    await expect.poll(() => c.lines.some((l) => l.id === 5)).toBe(true);
    expect(h.mcp.uiState().policy.grants).toHaveLength(1);
  });

  it('says that an answer did not count when its request ended meanwhile', async () => {
    const { h, app } = await asking();
    const askId = h.mcp.pendingAsks()[0]?.askId ?? '';
    const answered = expect(h.mcp.answerAsk(askId, 'approve', 'phone')).rejects.toMatchObject({
      kind: 'unavailable',
    });
    h.mcp.presence(app, [win(1), win(2, { ownedSessionIds: ['s1'], visibleSessionIds: ['s1'] })]);
    await answered;
    expect(h.opens).toEqual([]);
  });

  it('lets another device turn a request down', async () => {
    const { h, c } = await asking();
    const askId = h.mcp.pendingAsks()[0]?.askId ?? '';
    expect(await h.mcp.answerAsk(askId, 'deny', 'phone')).toBe(true);
    await expect.poll(() => c.lines.some((l) => l.id === 5)).toBe(true);
    expect(h.opens).toEqual([]);
  });

  it('the owning window going not-ready resets its asks (F7 step 3)', async () => {
    const { h, c, app } = await asking();
    h.mcp.presence(app, [win(1, { ready: false, ownedSessionIds: ['s1'] })]);
    await expect.poll(() => c.lines.some((l) => l.id === 5)).toBe(true);
    expect(h.mcp.pendingAsks()).toEqual([]);
    expect(h.opens).toEqual([]);
  });

  it('a session moving to another window cancels its asks', async () => {
    const { h, c, app } = await asking();
    h.mcp.presence(app, [win(1), win(2, { ownedSessionIds: ['s1'], visibleSessionIds: ['s1'] })]);
    await expect.poll(() => c.lines.some((l) => l.id === 5)).toBe(true);
    expect(h.mcp.pendingAsks()).toEqual([]);
  });

  it('routes a window message under the app’s own window id', async () => {
    const h = harness();
    await h.mcp.start();
    const { token } = await h.launch('s1');
    const app = {};
    h.mcp.presence({}, [win(1)]);
    h.mcp.presence(app, [win(7, { ownedSessionIds: ['s1'], visibleSessionIds: ['s1'] })]);
    const c = await client(h.ep, token);
    c.send({
      id: 9,
      method: 'tools/call',
      params: { name: 'open_url', arguments: { url: 'https://example.com' } },
    });
    const uiStep = () => h.of('ui.post').find((p) => p.message.type === 'mcp:ui');
    await expect.poll(() => h.mcp.pendingAsks().length > 0 || uiStep() !== undefined).toBe(true);
    const askId = h.mcp.pendingAsks()[0]?.askId;
    if (askId)
      await h.mcp.fromRenderer(app, {
        windowId: 7,
        message: { type: 'mcp:askAnswer', askId, answer: 'approve' },
      });
    await expect.poll(uiStep).toBeDefined();
    const step = uiStep();
    expect(step?.route).toEqual({ kind: 'window', windowId: 7 });
    // To that window's own app connection, not broadcast to every app.
    expect(h.events.find((e) => e.data === step)?.conn).toBe(app);
    if (step?.message.type !== 'mcp:ui') throw new Error('no ui step');
    await h.mcp.fromRenderer(app, {
      windowId: 7,
      message: {
        type: 'mcp:uiResult',
        requestId: step.message.requestId,
        result: { kind: 'opened' },
      },
    });
    await expect.poll(() => c.lines.find((l) => l.id === 9)).toBeDefined();
    const result = c.lines.find((l) => l.id === 9)?.result as { isError?: boolean } | undefined;
    expect(result?.isError).not.toBe(true);
  });
});

describe('a window on another device', () => {
  const tab = (person: string, onScreen = true) => {
    const sent: HostToWebview[] = [];
    return {
      sent,
      viewer: {
        person,
        device: `${person}-phone`,
        owner: () => person === 'owner',
        may: () => true,
        shows: () => onScreen,
        send: (message: HostToWebview) => void sent.push(message),
      },
    };
  };
  const call = (c: Awaited<ReturnType<typeof client>>, id: number, name: string, args: object) =>
    c.send({ id, method: 'tools/call', params: { name, arguments: args } });
  const stepIn = (sent: readonly HostToWebview[]) => sent.find((m) => m.type === 'mcp:ui');

  async function open(h: ReturnType<typeof harness>) {
    await h.mcp.start();
    const { token } = await h.launch('s1');
    return client(h.ep, token);
  }
  /** `open_url` may be asked about first; the card is the local app's, as the test's harness has it. */
  const url = { url: 'https://example.com' };

  it('is shown what an agent opens when the engine has no window, and only it answers', async () => {
    const h = harness();
    const c = await open(h);
    const owner = tab('owner');
    const other = tab('owner');
    const window = h.mcp.viewers.add(owner.viewer);
    const beside = h.mcp.viewers.add(other.viewer);
    beside.focus(false);
    window.focus(true);
    call(c, 9, 'open_url', url);
    await expect.poll(() => stepIn(owner.sent)).toBeDefined();
    expect(other.sent).toEqual([]);
    expect(h.of('ui.post').filter((p) => p.message.type === 'mcp:ui')).toEqual([]);
    const step = stepIn(owner.sent);
    if (step?.type !== 'mcp:ui') throw new Error('no ui step');
    const answer = {
      type: 'mcp:uiResult',
      requestId: step.requestId,
      result: { kind: 'opened' },
    } as const;
    // Neither another tab nor this computer's app answers for it.
    await beside.answer(answer);
    const app = {};
    h.mcp.presence(app, [win(1)]);
    await h.mcp.fromRenderer(app, { windowId: 1, message: answer });
    expect(c.lines.find((l) => l.id === 9)).toBeUndefined();
    await window.answer(answer);
    await expect.poll(() => c.lines.find((l) => l.id === 9)).toBeDefined();
    expect(c.lines.find((l) => l.id === 9)?.result).not.toMatchObject({ isError: true });
  });

  it('takes no answer from an app window that has since come to own the agent', async () => {
    const h = harness();
    const c = await open(h);
    const owner = tab('owner');
    h.mcp.viewers.add(owner.viewer).focus(true);
    call(c, 9, 'open_url', url);
    await expect.poll(() => stepIn(owner.sent)).toBeDefined();
    const step = stepIn(owner.sent);
    if (step?.type !== 'mcp:ui') throw new Error('no ui step');
    const app = {};
    h.mcp.presence(app, [win(1, { ownedSessionIds: ['s1'] })]);
    await h.mcp.fromRenderer(app, {
      windowId: 1,
      message: { type: 'mcp:uiResult', requestId: step.requestId, result: { kind: 'opened' } },
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(c.lines.find((l) => l.id === 9)).toBeUndefined();
  });

  it('is what open_file reaches, and its going leaves no window', async () => {
    const h = harness();
    const c = await open(h);
    const owner = tab('owner');
    const window = h.mcp.viewers.add(owner.viewer);
    window.focus(true);
    call(c, 9, 'open_file', { path: path.join(h.dir, 'a.txt') });
    await expect.poll(() => owner.sent.map((m) => m.type)).toEqual(['openFileInEditor']);
    window.remove();
    call(c, 10, 'open_file', { path: path.join(h.dir, 'a.txt') });
    call(c, 11, 'open_url', url);
    for (const id of [10, 11]) {
      await expect.poll(() => c.lines.find((l) => l.id === id)).toBeDefined();
      expect(JSON.stringify(c.lines.find((l) => l.id === id))).toContain('window_not_ready');
    }
  });

  it('keeps the rule that the agent is on screen, for the window that would show it', async () => {
    const h = harness();
    const c = await open(h);
    const owner = tab('owner', false);
    h.mcp.viewers.add(owner.viewer).focus(true);
    call(c, 9, 'open_url', url);
    await expect.poll(() => c.lines.find((l) => l.id === 9)).toBeDefined();
    expect(JSON.stringify(c.lines.find((l) => l.id === 9))).toContain('caller_not_visible');
    expect(owner.sent).toEqual([]);
  });

  it.each([
    { viewing: 'only the guest holding Control', ownerSees: false },
    { viewing: 'its owner', ownerSees: true },
  ])('ends an agent only while viewing, as its owner does: $viewing', async ({ ownerSees }) => {
    const h = harness({
      controller: { person: 'sam', device: 'sam-phone' },
      policy: {
        ...DEFAULT_TOOL_POLICY,
        close_session: { access: 'on', when: 'viewing', reach: 'opened' },
      },
    });
    const c = await open(h);
    const owner = tab('owner', ownerSees);
    const guest = tab('sam');
    h.mcp.viewers.add(owner.viewer).focus(true);
    h.mcp.viewers.add(guest.viewer).focus(true);
    call(c, 9, 'close_session', { session: 's1' });
    // Allowed, the call goes on to ask the owner's window to close it; refused, it answers at once.
    const refusal = () => JSON.stringify(c.lines.find((l) => l.id === 9) ?? '');
    await expect.poll(() => stepIn(owner.sent) !== undefined || refusal() !== '""').toBe(true);
    if (ownerSees) expect(stepIn(owner.sent)).toMatchObject({ action: { kind: 'closeSession' } });
    else {
      expect(refusal()).toContain('caller_not_visible');
      expect(owner.sent).toEqual([]);
    }
    expect(guest.sent).toEqual([]);
  });

  it('leaves this computer’s own window first while nobody else holds Control', async () => {
    const h = harness();
    const c = await open(h);
    const app = {};
    h.mcp.presence(app, [win(7, { ownedSessionIds: ['s1'], visibleSessionIds: ['s1'] })]);
    const owner = tab('owner');
    h.mcp.viewers.add(owner.viewer).focus(true);
    call(c, 9, 'open_url', url);
    await expect.poll(() => h.of('ui.post').find((p) => p.message.type === 'mcp:ui')).toBeDefined();
    expect(h.of('ui.post').find((p) => p.message.type === 'mcp:ui')?.route).toEqual({
      kind: 'window',
      windowId: 7,
    });
    expect(owner.sent).toEqual([]);
  });
});

describe('D28 bindings across a server restart', () => {
  const bindingsOf = (h: { dir: string }) => {
    const f = path.join(h.dir, 'bindings.json');
    return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')).bindings : undefined;
  };
  /** A shell where the person typed \`codex\` and Codex connected, then a server restart. */
  async function typedCodexThenRestart() {
    const h = harness();
    await h.mcp.start();
    const { token, ids } = await h.launch('s1', SHELL);
    h.mcp.termInput({ sessionId: 's1', generation: ids.generation, data: 'codex\r' });
    await client(h.ep, token, { name: 'codex-mcp-client' });
    await expect
      .poll(() => bindingsOf(h))
      .toEqual([
        {
          sessionId: 's1',
          generation: ids.generation,
          cli: 'codex',
          clientInfoName: 'codex-mcp-client',
        },
      ]);
    // The stopping server closes the connection itself; the binding must outlive that.
    await h.restart(['s1']);
    expect(bindingsOf(h)).toHaveLength(1);
    return { h, token };
  }
  const notice = async (h: ReturnType<typeof harness>) => {
    h.screens.set('s1', '›');
    h.clock.t += 10_000;
    const handle = h.sessions.get('s1')?.mcpHandle ?? '';
    const sent = await h.mcp.fromRenderer(
      {},
      {
        windowId: 1,
        message: {
          type: 'mcp:compose',
          requestId: 1,
          to: [handle],
          body: 'hi',
          priority: 'normal',
          kind: 'inform',
        },
      },
    );
    expect(sent.reply).toMatchObject({ result: { ok: true } });
    // Codex queues mid-turn, so its notices wait out the burst debounce before the next tick.
    h.clock.t += MIDTURN_DEBOUNCE_MS;
  };

  it('bindings rebind on resume: the matching client gets the typed CLI’s notices', async () => {
    const { h, token } = await typedCodexThenRestart();
    await client(h.ep, token, { name: 'codex-mcp-client', resume: true });
    await notice(h);
    void h.mcp.tick();
    await expect.poll(() => h.submits.map((x) => x.sessionId)).toEqual(['s1']);
  });

  it('a typed CLI still gets notices after a server restart; another client of the token stays secondary', async () => {
    const { h, token } = await typedCodexThenRestart();
    await client(h.ep, token, { name: 'some-other-client', resume: true });
    await notice(h);
    await h.mcp.tick();
    expect(h.submits).toEqual([]);
    // The rebind still waits for its own client, which takes it even after another one connected.
    await client(h.ep, token, { name: 'codex-mcp-client', resume: true });
    void h.mcp.tick();
    await expect.poll(() => h.submits.map((x) => x.sessionId)).toEqual(['s1']);
  });

  it('an adopted shell still detects a newly typed CLI (detectTyped on term.input)', async () => {
    const { h, token } = await typedCodexThenRestart();
    h.mcp.termInput({ sessionId: 's1', generation: 1, data: 'opencode\r' });
    await client(h.ep, token, { name: 'opencode' });
    await expect
      .poll(() => bindingsOf(h))
      .toEqual([{ sessionId: 's1', generation: 1, cli: 'opencode', clientInfoName: 'opencode' }]);
  });

  it('pins the order: an adopt after the endpoint already took the resume comes too late', async () => {
    const h = harness();
    await h.mcp.start();
    const { token, ids } = await h.launch('s1', SHELL);
    h.mcp.termInput({ sessionId: 's1', generation: ids.generation, data: 'codex\r' });
    await client(h.ep, token, { name: 'codex-mcp-client' });
    await expect.poll(() => bindingsOf(h)?.length).toBe(1);
    await h.restart();
    await client(h.ep, token, { name: 'codex-mcp-client', resume: true });
    h.adopt('s1');
    await notice(h);
    await h.mcp.tick();
    expect(h.submits).toEqual([]);
  });

  it('a stale exit of an older generation leaves the live launch alone', async () => {
    const h = harness();
    await h.mcp.start();
    await h.launch('s1', SHELL);
    const { token, ids } = await h.launch('s1', SHELL);
    h.mcp.termInput({ sessionId: 's1', generation: ids.generation, data: 'codex\r' });
    await client(h.ep, token, { name: 'codex-mcp-client' });
    await expect.poll(() => bindingsOf(h)?.length).toBe(1);
    h.exit('s1', ids.generation - 1);
    // A repeated `spawned` of the live generation (a re-attach) is not an adopt either.
    h.adopt('s1');
    expect(bindingsOf(h)).toHaveLength(1);
    const rows = h.mcp.tokens.rows();
    expect(rows.state === 'loaded' && rows.rows.map((r) => r.generation)).toEqual([ids.generation]);
    await notice(h);
    void h.mcp.tick();
    await expect.poll(() => h.submits.map((x) => x.sessionId)).toEqual(['s1']);
  });

  it('a new launch drops the binding', async () => {
    const { h } = await typedCodexThenRestart();
    await h.launch('s1', SHELL);
    expect(bindingsOf(h)).toEqual([]);
  });
});

describe('REQ-D21c: an ask outlives the app connection', () => {
  const OPEN_CALL = {
    id: 5,
    method: 'tools/call',
    params: { name: 'open_session', arguments: { path: '/w', agent: FAKE.id } },
  };
  const errorOf = (l: Record<string, unknown> | undefined) => {
    const r = l?.result as { content: Array<{ text: string }> } | undefined;
    return r ? JSON.parse(r.content[0]?.text ?? '{}').error?.code : undefined;
  };

  async function askingManual() {
    const h = harness({ manualTimers: true });
    await h.mcp.start();
    const { token } = await h.launch('s1');
    const app = {};
    h.mcp.presence(app, [win(1, { ownedSessionIds: ['s1'], visibleSessionIds: ['s1'] })]);
    const c = await client(h.ep, token);
    c.send(OPEN_CALL);
    await expect.poll(() => h.mcp.pendingAsks().length).toBe(1);
    return { h, c, app };
  }

  async function callingWithNoOwner(policy?: GlobalPolicy, windows: WindowPresence[] = []) {
    const h = harness({ manualTimers: true, policy });
    await h.mcp.start();
    const { token } = await h.launch('s1');
    const c = await client(h.ep, token);
    const app = {};
    if (windows.length) h.mcp.presence(app, windows);
    c.send(OPEN_CALL);
    return { h, c, app };
  }

  it('a waiting ask survives the app disconnecting until its budget ends', async () => {
    const { h, c, app } = await askingManual();
    h.mcp.appDisconnected(app);
    h.advance(5_100);
    expect(h.mcp.pendingAsks()).toHaveLength(1);
    expect(errorOf(c.lines.find((l) => l.id === 5))).toBeUndefined();
    h.advance(ASK_TIMEOUT_MS.agent - 5_100 - 1);
    expect(h.mcp.pendingAsks()).toHaveLength(1);
    h.advance(1);
    await expect.poll(() => errorOf(c.lines.find((l) => l.id === 5))).toBe('approval_timeout');
    expect(h.mcp.pendingAsks()).toEqual([]);
    expect(h.opens).toEqual([]);
  });

  /** What the approval card and the Needs you list send. */
  const cardSays = (requestId: string) =>
    ({ type: 'mcp:permissionAnswer', requestId, answer: { outcome: 'allowed' } }) as const;
  const refused = (requestId: string) => ({
    reply: expect.objectContaining({ type: 'mcp:permissionResult', requestId, ok: false }),
  });

  it('an ask with when always started with no app becomes answerable from the reconnected owner window', async () => {
    const { h, c } = await callingWithNoOwner(ALWAYS_OPEN);
    await expect.poll(() => h.mcp.pendingAsks().length).toBe(1);
    const askId = h.mcp.pendingAsks()[0]?.askId ?? '';
    const back = {};
    h.mcp.presence(back, [win(1, { ownedSessionIds: ['s1'], visibleSessionIds: ['s1'] })]);
    await h.mcp.fromRenderer(back, {
      windowId: 1,
      message: cardSays(askId),
    });
    await expect.poll(() => h.opens.length).toBe(1);
    await expect.poll(() => c.lines.some((l) => l.id === 5)).toBe(true);
    expect(h.mcp.pendingAsks()).toEqual([]);
    expect(h.of('approvals.changed').at(-1)?.pending).toEqual([]);
  });

  it.each([
    ['belongs to none of its windows', {}],
    ['has a window that is still loading', { ownedSessionIds: ['s1'], ready: false }],
  ])(
    'waits while the app is open and the session %s, and then goes to its window',
    async (_, before) => {
      const { h, app } = await callingWithNoOwner(ALWAYS_OPEN, [win(1, before)]);
      await expect.poll(() => h.mcp.pendingAsks().length).toBe(1);
      const askId = h.mcp.pendingAsks()[0]?.askId ?? '';
      const answer = () =>
        h.mcp.fromRenderer(app, {
          windowId: 1,
          message: cardSays(askId),
        });
      expect(await answer()).toEqual(refused(askId));
      expect(h.mcp.pendingAsks()).toHaveLength(1);
      const told = () => h.of('approvals.changed').length;
      const first = told();
      const shown = win(1, { ownedSessionIds: ['s1'], visibleSessionIds: ['s1'] });
      h.mcp.presence(app, [shown]);
      // The app finds the window for a question only when it is told of the questions.
      expect(told()).toBe(first + 1);
      expect(h.of('approvals.changed').at(-1)?.pending).toMatchObject([{ askId }]);
      h.mcp.presence(app, [shown]);
      expect(told()).toBe(first + 1);
      await answer();
      await expect.poll(() => h.opens.length).toBe(1);
      expect(h.mcp.pendingAsks()).toEqual([]);
    },
  );

  it.each([
    ['reloads', [win(1, { ownedSessionIds: ['s1'], ready: false })], 1],
    ['closes', [], 1],
    ['gives the session to another', [win(1), win(2, { ownedSessionIds: ['s1'] })], 2],
  ])('an open question goes on when its window %s', async (_, meanwhile, next) => {
    const owned = { ownedSessionIds: ['s1'], visibleSessionIds: ['s1'] };
    const { h, c, app } = await callingWithNoOwner(ALWAYS_OPEN, [win(1, owned)]);
    await expect.poll(() => h.mcp.pendingAsks().length).toBe(1);
    const askId = h.mcp.pendingAsks()[0]?.askId ?? '';
    const answer = (windowId: number) =>
      h.mcp.fromRenderer(app, {
        windowId,
        message: cardSays(askId),
      });
    const told = h.of('approvals.changed').length;
    h.mcp.presence(app, meanwhile);
    expect(await answer(1)).toEqual(refused(askId));
    expect(h.mcp.pendingAsks()).toMatchObject([{ askId }]);
    h.mcp.presence(app, [win(next, owned)]);
    expect(h.of('approvals.changed')).toHaveLength(told + 1);
    expect(await answer(next)).toEqual({
      reply: { type: 'mcp:permissionResult', requestId: askId, ok: true },
    });
    await expect.poll(() => h.opens.length).toBe(1);
    await expect.poll(() => c.lines.some((l) => l.id === 5)).toBe(true);
    expect(h.mcp.pendingAsks()).toEqual([]);
  });

  it.each([
    ['the card', 1],
    ['another device', 0],
  ])('of two answers at once the first counts: %s', async (_, opened) => {
    const { h, c, app } = await callingWithNoOwner(ALWAYS_OPEN);
    await expect.poll(() => h.mcp.pendingAsks().length).toBe(1);
    const askId = h.mcp.pendingAsks()[0]?.askId ?? '';
    h.mcp.presence(app, [win(1, { ownedSessionIds: ['s1'], visibleSessionIds: ['s1'] })]);
    const card = () => h.mcp.fromRenderer(app, { windowId: 1, message: cardSays(askId) });
    const phone = () => h.mcp.answerAsk(askId, 'deny', 'phone');
    if (opened) {
      const [first, second] = await Promise.all([card(), phone()]);
      expect([first.reply, second]).toMatchObject([{ ok: true }, false]);
    } else {
      const [first, second] = await Promise.all([phone(), card()]);
      expect([first, second]).toEqual([true, refused(askId)]);
    }
    await expect.poll(() => c.lines.some((l) => l.id === 5)).toBe(true);
    expect(h.opens).toHaveLength(opened);
    expect(h.mcp.pendingAsks()).toEqual([]);
  });

  it('when viewing with no app is still window_not_ready', async () => {
    const { h, c } = await callingWithNoOwner();
    await expect.poll(() => errorOf(c.lines.find((l) => l.id === 5))).toBe('window_not_ready');
    expect(h.mcp.pendingAsks()).toEqual([]);
    expect(h.opens).toEqual([]);
  });

  it('a window no presence named cannot answer an ask no window owns', async () => {
    const { h, c } = await callingWithNoOwner(ALWAYS_OPEN);
    await expect.poll(() => h.mcp.pendingAsks().length).toBe(1);
    const askId = h.mcp.pendingAsks()[0]?.askId ?? '';
    await h.mcp.fromRenderer(
      {},
      { windowId: 1, message: { type: 'mcp:askAnswer', askId, answer: 'approve' } },
    );
    expect(h.opens).toEqual([]);
    expect(h.mcp.pendingAsks()).toHaveLength(1);
    expect(c.lines.some((l) => l.id === 5)).toBe(false);
  });
});

describe('NET wiring through the server', () => {
  it('recordNote lands in the Activity log as a note row', async () => {
    const h = harness();
    await h.mcp.start();
    h.mcp.recordNote({ action: 'message.in', machineId: 'm-1', handle: 'alpha@m-1' });
    const rows = fs
      .readdirSync(path.join(h.dir, 'activity'))
      .flatMap((f) =>
        fs
          .readFileSync(path.join(h.dir, 'activity', f), 'utf8')
          .trim()
          .split('\n'),
      )
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(rows).toEqual([
      expect.objectContaining({
        lane: 'note',
        action: 'message.in',
        principal: { handle: 'alpha@m-1', sessionId: null, machineId: 'm-1' },
      }),
    ]);
  });

  it('recordObserved lands in the Activity log as an observed row for the session', async () => {
    const h = harness();
    h.sessions.set('s-obs', {
      id: 's-obs',
      name: 'S s-obs',
      agentId: FAKE.id,
      home: '/w',
      roots: [],
      status: 'running',
      createdAt: 0,
      lastActiveAt: 0,
    });
    await h.mcp.start();
    h.mcp.recordObserved('s-obs', 'codex', {
      action: { kind: 'command', command: 'ls', cwd: '/w', exitCode: 0, durationMs: null },
    });
    const rows = fs
      .readdirSync(path.join(h.dir, 'activity'))
      .flatMap((f) =>
        fs
          .readFileSync(path.join(h.dir, 'activity', f), 'utf8')
          .trim()
          .split('\n'),
      )
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(rows).toEqual([
      expect.objectContaining({
        lane: 'observed',
        cli: 'codex',
        action: 'command',
        summary: 'ls',
        principal: { handle: null, sessionId: 's-obs', machineId: null },
        decidedBy: 'observed: decided by Codex, not Conduit',
      }),
    ]);
  });
});
