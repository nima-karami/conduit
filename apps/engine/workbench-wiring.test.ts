import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PendingAsk } from '@conduit/workspace/contracts/server-protocol';
import { expect, it, vi } from 'vitest';
import { NodeHcClient } from '../../packages/workspace/hc-client';
import { instanceNames } from '../../packages/workspace/runtime/instance-names';
import { testTempDir } from '../../test/helpers/temp-roots';
import type { AttentionEdge } from './contracts/server-ports';
import { FakeHc } from './hc-client/testing/fake-hc';
import { createServices } from './services';

const told = vi.hoisted(() => vi.fn());
const asks = vi.hoisted(() => ({ changed: vi.fn(), closed: vi.fn() }));
type Workbench = typeof import('./workbench/module');
const workbench = vi.hoisted((): { d?: Parameters<Workbench['createWorkbenchModule']>[0] } => ({}));
type Mcp = typeof import('./mcp');
const mcp = vi.hoisted(
  (): {
    emit?: Parameters<Mcp['createMcp']>[0]['emit'];
    made?: ReturnType<Mcp['createMcp']>;
  } => ({}),
);
vi.mock('./mcp', async (original) => {
  const real = await original<Mcp>();
  return {
    ...real,
    createMcp(d: Parameters<Mcp['createMcp']>[0]) {
      mcp.emit = d.emit;
      mcp.made = real.createMcp(d);
      return mcp.made;
    },
  };
});
type Lifecycle = typeof import('./network/session/lifecycle');
const relay = vi.hoisted(() => ({
  d: undefined as Parameters<Lifecycle['createSessionLifecycle']>[0] | undefined,
  asked: vi.fn(),
  changed: vi.fn(),
  registered: vi.fn(),
}));
vi.mock('./network/session/lifecycle', async (original) => {
  const real = await original<Lifecycle>();
  return {
    ...real,
    createSessionLifecycle(d: Parameters<Lifecycle['createSessionLifecycle']>[0]) {
      relay.d = d;
      const lifecycle = real.createSessionLifecycle(d);
      return {
        ...lifecycle,
        changed() {
          relay.changed();
          lifecycle.changed();
        },
        asksChanged: relay.asked,
        register: (...args: Parameters<typeof lifecycle.register>) => {
          relay.registered(...args);
          return lifecycle.register(...args);
        },
      };
    },
  };
});
vi.mock('./workbench/module', async (original) => {
  const real = await original<typeof import('./workbench/module')>();
  return {
    ...real,
    createWorkbenchModule(d: Parameters<typeof real.createWorkbenchModule>[0]) {
      workbench.d = d;
      const module = real.createWorkbenchModule(d);
      return {
        ...module,
        sessionsChanged: () => told(d.shown()),
        asksChanged: asks.changed,
        askClosed: asks.closed,
      };
    },
  };
});

it("tells the owner's other devices about a change to the spaces to the agents and to what they ask", async () => {
  const userData = testTempDir('workbench-wiring-');
  const emitted = vi.fn();
  const fake = new FakeHc();
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const services = createServices({
    userData,
    names: instanceNames(userData, process.platform === 'win32' ? 'win32' : 'posix', tmpdir(), {
      home: userData,
      uid: 1000,
      runtimeDir: '',
    }),
    serverDir: userData,
    platform: process.platform,
    e2e: true,
    appVersion: '9.9.9',
    logPath: join(userData, 'server.log'),
    env: { CONDUIT_CLOUD_ORIGIN: 'http://127.0.0.1:9' },
    homeDir: userData,
    hc: new NodeHcClient({ connect: () => fake.openClient(), log: () => {} }),
    startCore: async () => {},
    shim: { execPath: process.execPath, shimPath: join(userData, 'shim.cjs') },
    emit: emitted,
    emitTo: async () => true,
    stopping: () => false,
    onHealth: () => {},
    log,
    detectShells: () => [],
    detectClis: () => [],
    host: { listen: false },
  });
  const dispatch = (method: string, params: unknown) =>
    services.dispatch({ id: 1, method, params }, { subscribed: true });
  try {
    await services.core.start();
    expect(relay.registered.mock.calls).toEqual([
      ['workbench', { resolve: expect.any(Function), open: expect.any(Function) }],
      ['preview', { resolve: expect.any(Function), open: expect.any(Function) }],
    ]);
    expect(relay.d?.log).toBe(log);
    await dispatch('network.join', { origin: 'http://127.0.0.1:9' });
    expect(log.warn).toHaveBeenCalledWith('network', 'A call to Conduit Cloud failed', {
      route: expect.stringMatching(/^(GET|POST) /),
      result: 'cloud_unreachable',
      durationMs: expect.any(Number),
    });
    told.mockClear();
    await dispatch('projects.create', { name: 'Shop', requestId: 1 });
    expect(told).toHaveBeenLastCalledWith(
      expect.objectContaining({ projects: [expect.objectContaining({ name: 'Shop' })] }),
    );
    told.mockClear();
    await dispatch('launchers.addCustom', {
      label: 'Mine',
      commandLine: `"${process.execPath}"`,
      requestId: 2,
    });
    expect(told).toHaveBeenLastCalledWith(
      expect.objectContaining({
        agents: expect.arrayContaining([expect.objectContaining({ label: 'Mine' })]),
      }),
    );
    const answer = await dispatch('sessions.create', {
      agentId: 'custom:mine',
      home: userData,
      background: true,
    });
    if (!('result' in answer)) throw new Error(JSON.stringify(answer));
    const { sessionId } = answer.result as { sessionId: string };
    const renamed = { op: 'rename', name: 'Rocket' } as const;
    expect(await workbench.d?.editSession(sessionId, renamed)).toEqual({ ok: true });
    expect(workbench.d?.shown().sessions).toMatchObject([{ id: sessionId, name: 'Rocket' }]);
    expect(await workbench.d?.editSession('gone', renamed)).toMatchObject({ ok: false });
    const phone = { person: 'p', device: 'd', via: 'client' } as const;
    expect(await workbench.d?.answerAsk('ended', 'approve', phone)).toBe(false);
    const ask: PendingAsk = {
      askId: 'a',
      callerSessionId: sessionId,
      callerHandle: 'mine-1',
      tool: 'list_agents',
      summary: { tool: 'list_agents' },
      args: {},
      source: 'global',
      grantable: true,
    };
    expect(await dispatch('sessions.start', { sessionId })).toMatchObject({ result: { ok: true } });
    relay.changed.mockClear();
    services.attention.setResumeIssue(sessionId, 'The limit was reached.');
    expect(relay.changed).toHaveBeenCalled();
    services.attention.setResumeIssue(sessionId, null);
    const reported = () => relay.d?.sessions().map(({ state }) => state);
    const before = reported();
    // The first state after a start asks nothing, so there is nothing to tell.
    mcp.emit?.('approvals.changed', { pending: [] });
    expect(relay.asked).not.toHaveBeenCalled();
    mcp.emit?.('approvals.changed', { pending: [ask] });
    expect(asks.changed).toHaveBeenLastCalledWith([ask]);
    expect(reported()).toEqual(['needs_you']);
    expect(relay.asked).toHaveBeenCalledOnce();
    // A second question of the same agent is told too: the other devices count them.
    mcp.emit?.('approvals.changed', { pending: [ask, { ...ask, askId: 'b' }] });
    expect(relay.asked).toHaveBeenCalledTimes(2);
    mcp.emit?.('approvals.changed', { pending: [ask, { ...ask, askId: 'b' }] });
    expect(relay.asked).toHaveBeenCalledTimes(2);
    mcp.emit?.('approvals.changed', { pending: [] });
    expect(asks.changed).toHaveBeenLastCalledWith([]);
    expect(reported()).toEqual(before);
    expect(relay.asked).toHaveBeenCalledTimes(3);
    const { statusOf } = services.attention;
    const attentionIs = (attentionReason: 'bell' | 'blocked') =>
      vi.spyOn(services.attention, 'statusOf').mockImplementation((id) => ({
        ...statusOf.call(services.attention, id),
        busy: false,
        attentionReason,
      }));
    // A ring is news: another machine counts only what needs the person.
    attentionIs('bell');
    expect(reported()).toEqual(['idle']);
    attentionIs('blocked');
    expect(reported()).toEqual(['needs_you']);
    // Nothing is asked, which is what lets another device snooze this need out of sight.
    expect(relay.d?.sessions()[0]?.asks).toBe(0);

    // An agent that rang is still in the middle of its task: moving it asks first.
    const made = await dispatch('sessions.create', {
      agentId: 'custom:mine',
      home: userData,
      background: true,
    });
    if (!('result' in made)) throw new Error(JSON.stringify(made));
    const child = (made.result as { sessionId: string }).sessionId;
    vi.mocked(services.attention.statusOf).mockRestore();
    const move = (parentId: string | null) =>
      dispatch('sessions.reparent', { sessionIds: [child], parentId });
    expect(await move(sessionId)).toMatchObject({ result: { ok: true } });
    expect(await dispatch('sessions.start', { sessionId: child })).toMatchObject({
      result: { ok: true },
    });
    attentionIs('bell');
    expect(await move(null)).toMatchObject({ result: { ok: false, reason: 'busy' } });
    vi.mocked(services.attention.statusOf).mockRestore();

    // Muting silences the sound of a finished run, never of an agent that is blocked.
    const runEnd = () => {
      emitted.mockClear();
      (services.attention as unknown as { edge(e: AttentionEdge): void }).edge({
        sessionId,
        kind: 'run-end',
      });
      return emitted.mock.calls.filter(([type]) => type === 'attention.edge').length;
    };
    expect(runEnd()).toBe(1);
    await dispatch('mcp.fromRenderer', {
      windowId: 1,
      message: { type: 'attention:quiet', target: { sessionId }, until: 'muted' },
    });
    expect(runEnd()).toBe(0);
    attentionIs('blocked');
    expect(runEnd()).toBe(1);
    // A snooze keeps the call back, and the engine is told to make it when the snooze ends.
    if (!mcp.made) throw new Error('no MCP server');
    const silenced = vi.spyOn(mcp.made, 'silenced');
    await dispatch('mcp.fromRenderer', {
      windowId: 1,
      message: { type: 'attention:quiet', target: { sessionId }, until: Date.now() + 60_000 },
    });
    expect(runEnd()).toBe(0);
    expect(silenced).toHaveBeenCalledExactlyOnceWith(sessionId);
    vi.mocked(services.attention.statusOf).mockRestore();

    const ended = {
      type: 'mcp:askClosed',
      askId: 'a',
      callerSessionId: 's',
      outcome: 'expired',
    } as const;
    mcp.emit?.('ui.post', { route: { kind: 'broadcast' }, message: ended });
    expect(asks.closed).toHaveBeenCalledExactlyOnceWith(ended);
  } finally {
    await services.close();
    await fake.close();
  }
});
