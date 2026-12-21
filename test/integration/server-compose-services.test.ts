import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createConnection, type Socket } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ServerAttention } from '../../server/attention';
import { compose } from '../../server/compose';
import { disposeHarnesses, harness as domainHarness } from '../../server/domain/testing/fakes';
import { loadIdentity } from '../../server/network/identity';
import { openLinkStore } from '../../server/network/link-store';
import * as monitorPublisher from '../../server/network/monitor-publisher';
import { createServices, type Services, type ServicesOptions } from '../../server/services';
import { type Peer, PipeTransport, type RpcAnswer } from '../../server/transport/pipe';
import * as atomicWrite from '../../src/atomic-write';
import { CONTROL_CHANNEL, FrameKind } from '../../src/contracts/frames';
import { HC_PINNED_VERSION } from '../../src/contracts/hc';
import {
  type InviteAddress,
  LINKS_MOVE_UNAVAILABLE_MESSAGE,
  type NetworkState,
} from '../../src/contracts/network-state';
import type { ServerEvent, ServerEvents, SessionView } from '../../src/contracts/server-protocol';
import type { InstanceNames } from '../../src/contracts/session-identity';
import { folderKey } from '../../src/folder-key';
import { NodeHcClient } from '../../src/hc-client';
import { FakeHc } from '../../src/hc-client/testing/fake-hc';
import { instanceNames } from '../../src/instance-names';
import { serializeSessions } from '../../src/persistence';
import { serializeProjects } from '../../src/project-store';
import type { AgentDefinition } from '../../src/types';
import { guestLinkRecord } from '../helpers/guest-link-record';
import { onLines, writeJsonLine } from '../helpers/line-socket';
import { allowPeerReset } from '../helpers/peer-socket';
import { testTempDir } from '../helpers/temp-roots';
import { testEndpoint } from '../helpers/test-endpoint';

const SHELL: AgentDefinition = {
  id: 'test-shell',
  label: 'Shell',
  command: 'sh',
  args: [],
  icon: 'terminal',
  color: 'green',
  cwdStrategy: 'workspaceFolder',
};
const SECRET = 'services-test-secret'.padEnd(43, 'x');
const noLog = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
type Sent = { type: ServerEvent; data: unknown; peer?: object };

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
  vi.restoreAllMocks();
});

async function harness(options: Partial<ServicesOptions> = {}, userDataOf?: string) {
  const fake = new FakeHc();
  const hc = new NodeHcClient({
    connect: () => fake.openClient(),
    reconnectDelayMs: 10,
    log: () => {},
  });
  const userData = userDataOf ?? testTempDir('compose-');
  const names: InstanceNames = {
    ...instanceNames(userData, process.platform === 'win32' ? 'win32' : 'posix', os.tmpdir(), {
      home: '/home/conduit-test',
      uid: 1000,
      runtimeDir: '',
    }),
    mcpEndpoint: testEndpoint(),
  };
  const sent: Sent[] = [];
  const health: unknown[] = [];
  const startCore = vi.fn(async () => {});
  const services = createServices({
    userData,
    names,
    secret: () => SECRET,
    selfRuntime: {
      local: { version: '9.9.9', linkMajor: 1, platform: 'linux', arch: 'x64' },
      runtime: { nodeExe: null, serverDir: userData, hcExe: userData, shimFile: userData },
    },
    platform: process.platform,
    e2e: true,
    appVersion: '9.9.9',
    logPath: path.join(userData, 'server.log'),
    env: {},
    homeDir: userData,
    hc,
    startCore,
    shim: { execPath: process.execPath, shimPath: path.join(userData, 'shim.cjs') },
    emit: (type, data) => sent.push({ type, data }),
    emitTo: (peer, type, data) => sent.push({ type, data, peer }),
    stopping: () => false,
    onHealth: (h) => health.push(h),
    log: noLog,
    detectShells: () => [SHELL],
    detectClis: () => [],
    resolveCommand: (c) => c,
    host: { listen: false },
    ...options,
  });
  cleanups.push(async () => {
    await services.close();
    await fake.close();
  });
  return { fake, services, sent, health, startCore, userData, names };
}

/**
 * Echo the input frame that carries `text` back on its stream, as a PTY does. A Scheduler delivery
 * counts the echo's quiet only from the CLI's first output (server/runtime/output-quiet.ts).
 */
async function echoInput(fake: FakeHc, text: string): Promise<void> {
  const frame = await vi.waitFor(() => {
    const found = fake.frames.find(
      (f) =>
        f.channel !== CONTROL_CHANNEL &&
        f.kind === FrameKind.Data &&
        Buffer.from(f.payload).toString('utf8').includes(text),
    );
    if (!found) throw new Error(`no input frame carries ${JSON.stringify(text)}`);
    return found;
  });
  fake.send(frame.channel, frame.payload);
}

const of = <E extends ServerEvent>(sent: Sent[], type: E) =>
  sent.filter((s) => s.type === type).map((s) => s.data as ServerEvents[E]);

async function answer(
  services: Services,
  method: string,
  params: unknown,
  peer: Peer = { subscribed: true },
) {
  const a: RpcAnswer = await services.dispatch({ id: 1, method, params }, peer);
  return a;
}

describe('compose: startup order (F1.4)', () => {
  it('keeps the server available to report an endpoint configuration failure', async () => {
    const h = await harness();
    h.names.hcEndpointError = 'Malformed hc socket configuration';
    expect(await h.services.core.start()).toEqual({
      state: 'unavailable',
      reason: 'Malformed hc socket configuration',
      logPath: path.join(h.userData, 'server.log'),
    });
    expect(h.startCore).not.toHaveBeenCalled();
  });
  it('runs the packaged install pass once, persists its gate result, and reuses it after restart', async () => {
    const previousShims = [
      { execPath: '/install/Conduit.exe', shimPath: '/install/resources/shim.cjs' },
    ];
    const h = await harness({ packaged: true, e2e: false, previousShims });
    const startup = vi.spyOn(h.services.mcp, 'installStartup').mockReturnValue({
      gateMigrated: true,
      rows: [],
    });
    const adopted = vi.spyOn(h.services.domain, 'adopted');
    await h.services.core.start();
    await h.services.core.start();
    expect(startup).toHaveBeenCalledExactlyOnceWith({
      previous: previousShims,
      gateMigrated: false,
    });
    expect(startup.mock.invocationCallOrder[0]).toBeLessThan(adopted.mock.invocationCallOrder[0]);
    expect(h.services.domain.settings().mcpGateMigrated).toBe(true);
    expect(
      JSON.parse(fs.readFileSync(path.join(h.userData, 'server-settings.json'), 'utf8')),
    ).toMatchObject({ version: 1, settings: { mcpGateMigrated: true } });

    await h.services.close();
    const next = await harness({ packaged: true, e2e: false, previousShims }, h.userData);
    const nextStartup = vi.spyOn(next.services.mcp, 'installStartup').mockReturnValue({
      gateMigrated: true,
      rows: [],
    });
    await next.services.core.start();
    expect(nextStartup).toHaveBeenCalledExactlyOnceWith({
      previous: previousShims,
      gateMigrated: true,
    });
  });

  it.each([
    { packaged: false, e2e: false },
    { packaged: true, e2e: true },
  ])('skips startup install for $packaged packaged / $e2e e2e', async (options) => {
    const h = await harness(options);
    const startup = vi.spyOn(h.services.mcp, 'installStartup');
    await h.services.core.start();
    expect(startup).not.toHaveBeenCalled();
  });

  it('the ssh bridge endpoint admits only the secret the services were built with', async () => {
    const h = await harness();
    await h.services.core.start();
    const bridgeSocket = (preamble: { t: 'bridge'; v: 1; secret: string }) =>
      new Promise<{ closed: boolean; bytes: number }>((resolve, reject) => {
        const sock = createConnection(h.names.linkEndpoint);
        let bytes = 0;
        let closed = false;
        sock.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
        });
        sock.once('close', () => {
          closed = true;
        });
        sock.once('connect', () => {
          const body = Buffer.from(JSON.stringify(preamble), 'utf8');
          const prefix = Buffer.alloc(4);
          prefix.writeUInt32BE(body.length, 0);
          sock.write(Buffer.concat([prefix, body]));
        });
        sock.once('error', reject);
        // An admitted bridge gets the hello frame and stays open; a refused one is closed with no bytes.
        setTimeout(() => {
          resolve({ closed, bytes });
          sock.destroy();
        }, 300);
      });
    const good = await bridgeSocket({ t: 'bridge', v: 1, secret: SECRET });
    expect(good.bytes).toBeGreaterThan(0);
    const bad = await bridgeSocket({ t: 'bridge', v: 1, secret: 'x'.repeat(SECRET.length) });
    expect(bad).toEqual({ closed: true, bytes: 0 });
  });

  it('subscribes, reconciles, adopts, then starts MCP, and only then reports health', async () => {
    const h = await harness();
    const order: string[] = [];
    const { runtime, domain, mcp } = h.services;
    const sub = runtime.subscribe.bind(runtime);
    vi.spyOn(runtime, 'subscribe').mockImplementation(async () => {
      order.push('subscribe');
      await sub();
    });
    const rec = runtime.reconcile.bind(runtime);
    vi.spyOn(runtime, 'reconcile').mockImplementation(async () => {
      order.push('reconcile');
      return rec();
    });
    const adopted = domain.adopted;
    domain.adopted = (t) => {
      order.push('adopted');
      adopted(t);
    };
    const start = mcp.start;
    mcp.start = async () => {
      order.push('mcp.start');
      expect(h.health).toEqual([]);
      await start();
    };
    const result = await h.services.core.start();
    expect(order).toEqual(['subscribe', 'reconcile', 'adopted', 'mcp.start']);
    expect(result.state).toBe('ready');
    // A second start (the shell's retry after a later failure) never re-adopts or re-listens.
    await h.services.core.start();
    expect(order).toHaveLength(4);
  });

  it('a failed reconcile still ends the cold-start wait with adopted([])', async () => {
    const h = await harness();
    vi.spyOn(h.services.runtime, 'reconcile').mockRejectedValue(new Error('boom'));
    const adopted = vi.spyOn(h.services.domain, 'adopted');
    await h.services.core.start();
    expect(adopted).toHaveBeenCalledWith([]);
  });

  it('an unreachable core is started, and the start rejects so the shell retries', async () => {
    const h = await harness();
    await h.fake.close();
    await expect(h.services.core.start()).rejects.toThrow();
    expect(h.startCore).toHaveBeenCalled();
  });
});

describe('compose: sessions.changed carries attention', () => {
  it('merges statusOf into every sessions.changed and the snapshot, and re-sends on a change', async () => {
    // Registered while the services are built, so the listener is caught on the prototype.
    const onChange = vi.spyOn(ServerAttention.prototype, 'onChange');
    const h = await harness();
    await h.services.core.start();
    const created = await answer(h.services, 'sessions.create', {
      agentId: SHELL.id,
      home: h.userData,
    });
    expect(created).toHaveProperty('result.sessionId');
    const id = 'result' in created ? (created.result as { sessionId: string }).sessionId : '';
    vi.spyOn(h.services.attention, 'statusOf').mockReturnValue({
      busy: true,
      needsAttention: true,
      completedRun: false,
      attentionReason: 'blocked',
      completions: 3,
    });
    await vi.waitFor(() =>
      expect(
        of(h.sent, 'sessions.changed')
          .at(-1)
          ?.sessions.some((s) => s.id === id),
      ).toBe(true),
    );
    const last = (): SessionView | undefined =>
      of(h.sent, 'sessions.changed')
        .at(-1)
        ?.sessions.find((s) => s.id === id);
    expect(last()).toMatchObject({
      busy: true,
      needsAttention: true,
      attentionReason: 'blocked',
      completions: 3,
    });
    expect(h.services.core.snapshot().sessions.find((s) => s.id === id)).toMatchObject({
      busy: true,
      attentionReason: 'blocked',
      completions: 3,
    });
    // The domain's neutral pre-decoration facts never reach the wire in place of the producer's.
    expect(h.services.domain.snapshot().sessions.find((s) => s.id === id)).toMatchObject({
      attentionReason: null,
      completions: 0,
    });
    const before = of(h.sent, 'sessions.changed').length;
    // Every subscriber (the domain's Limit monitor reads busy edges too, spec R3).
    const listeners = onChange.mock.calls.map(([l]) => l);
    expect(listeners.length).toBeGreaterThan(0);
    const changed = () => {
      for (const l of listeners) l();
    };
    changed();
    changed();
    // Coalesced: two flips within the window are one re-send.
    await vi.waitFor(() => expect(of(h.sent, 'sessions.changed').length).toBe(before + 1));
  });

  it('a counter-only change re-sends, and the coalesced event carries the final count', async () => {
    const onChange = vi.spyOn(ServerAttention.prototype, 'onChange');
    const h = await harness();
    await h.services.core.start();
    const created = await answer(h.services, 'sessions.create', {
      agentId: SHELL.id,
      home: h.userData,
    });
    const id = 'result' in created ? (created.result as { sessionId: string }).sessionId : '';
    const status = vi.spyOn(h.services.attention, 'statusOf');
    const facts = (completions: number) => ({
      busy: false,
      needsAttention: false,
      completedRun: true,
      attentionReason: null,
      completions,
    });
    await vi.waitFor(() => expect(of(h.sent, 'sessions.changed').length).toBeGreaterThan(0));
    const before = of(h.sent, 'sessions.changed').length;
    const listeners = onChange.mock.calls.map(([l]) => l);
    const changed = () => {
      for (const l of listeners) l();
    };
    status.mockReturnValue(facts(1));
    changed();
    status.mockReturnValue(facts(2));
    changed();
    await vi.waitFor(() => expect(of(h.sent, 'sessions.changed').length).toBe(before + 1));
    expect(
      of(h.sent, 'sessions.changed')
        .at(-1)
        ?.sessions.find((s) => s.id === id),
    ).toMatchObject({ completions: 2 });
  });
});

describe('compose: dispatch routing', () => {
  // see spec 2026-11-13-scheduler-auto-resume R4.
  it('term.input counts as human input only when delivered and not a terminal reply', async () => {
    const h = await harness();
    const { domain, mcp } = h.services;
    const peer: Peer = { subscribed: true };
    const human = vi.spyOn(domain, 'humanInput');
    const termInput = vi.spyOn(mcp, 'termInput');
    termInput.mockReturnValue(true);
    await answer(h.services, 'term.input', { sessionId: 's', generation: 1, data: '\x1b[I' }, peer);
    await answer(
      h.services,
      'term.input',
      { sessionId: 's', generation: 1, data: '\x1b[?1;2c' },
      peer,
    );
    expect(human).not.toHaveBeenCalled();
    await answer(h.services, 'term.input', { sessionId: 's', generation: 1, data: 'y' }, peer);
    expect(human).toHaveBeenCalledWith('s');
    human.mockClear();
    termInput.mockReturnValue(false);
    await answer(h.services, 'term.input', { sessionId: 's', generation: 9, data: 'y' }, peer);
    expect(human).not.toHaveBeenCalled();
  });

  it('applyHumanInput with a null generation writes at the live generation', async () => {
    const h = await harness();
    const { services } = h;
    const termInput = vi.spyOn(services.mcp, 'termInput').mockReturnValue(true);
    const live = vi
      .spyOn(services.runtime, 'get')
      .mockReturnValue({ generation: 4 } as unknown as ReturnType<typeof services.runtime.get>);
    expect(services.applyHumanInput('s', 'y', null)).toBe(true);
    expect(termInput).toHaveBeenLastCalledWith({ sessionId: 's', generation: 4, data: 'y' });
    expect(services.applyHumanInput('s', 'y', 2)).toBe(true);
    expect(termInput).toHaveBeenLastCalledWith({ sessionId: 's', generation: 2, data: 'y' });
    live.mockReturnValue(undefined);
    termInput.mockClear();
    expect(services.applyHumanInput('gone', 'y', null)).toBe(false);
    expect(termInput).not.toHaveBeenCalled();
  });

  it('releases the app owner and keeps the PTY grid when its only connection disconnects', async () => {
    const { fake, services, sent, userData } = await harness();
    fake.paint = Buffer.from('ready\r\n');
    await services.core.start();
    const sessionId = await services.openSession(SHELL.id, userData);
    const peer = { subscribed: true };
    const size = { cols: 100, rows: 35 };
    await answer(services, 'term.resize', { sessionId, ...size }, peer);
    await vi.waitFor(() => expect(services.runtime.get(sessionId)?.size).toEqual(size));
    services.disconnected(peer);
    expect(of(sent, 'term.size').at(-1)).toEqual({
      sessionId,
      size,
      owner: { owner: 'none', name: null },
    });
    expect(services.runtime.get(sessionId)?.size).toEqual(size);
  });

  it('a scheduler delivery leaves terminal size ownership alone', async () => {
    const h = await harness();
    await h.services.core.start();
    const sessionId = await h.services.openSession(SHELL.id, h.userData);
    await answer(h.services, 'timers.set', {
      schedule: { sessionId, message: 'scheduled input', trigger: { kind: 'in', delayMs: 1 } },
    });
    await answer(h.services, 'timers.test', { op: 'advance', ms: 10_000 });
    await echoInput(h.fake, 'scheduled input');
    await vi.waitFor(() => expect(of(h.sent, 'timers.fired')).toHaveLength(1), { timeout: 5000 });
    expect(of(h.sent, 'term.size')).toEqual([]);
  });

  it('routes term, ui and mcp traffic to the right service, and refuses the rest', async () => {
    const h = await harness();
    const { runtime, domain, mcp } = h.services;
    const peer: Peer = { subscribed: true };
    const termInput = vi.spyOn(mcp, 'termInput');
    await answer(h.services, 'term.input', { sessionId: 's', generation: 1, data: 'x' }, peer);
    expect(termInput).toHaveBeenCalledWith({ sessionId: 's', generation: 1, data: 'x' });

    const resize = vi.spyOn(runtime, 'resize');
    const resized = vi.spyOn(domain, 'resized');
    await answer(h.services, 'term.resize', { sessionId: 's', cols: 80, rows: 24 });
    expect(resize).toHaveBeenCalledWith('s', { cols: 80, rows: 24 });
    expect(resized).toHaveBeenCalledWith('s', { cols: 80, rows: 24 });

    const facts = vi.spyOn(runtime, 'facts');
    await answer(h.services, 'term.facts', { sessionId: 's', facts: { fg: '#fff' } });
    expect(facts).toHaveBeenCalledWith('s', { fg: '#fff' });

    const windows = [
      { windowId: 1, focused: true, ready: true, visibleSessionIds: [], ownedSessionIds: [] },
    ];
    const domainPresence = vi.spyOn(domain, 'presence');
    const mcpPresence = vi.spyOn(mcp, 'presence');
    await answer(h.services, 'ui.presence', { windows }, peer);
    expect(domainPresence).toHaveBeenCalledWith(windows);
    expect(mcpPresence).toHaveBeenCalledWith(peer, windows);

    const reload = vi.spyOn(domain, 'reloadAgents');
    h.services.connected();
    expect(reload).toHaveBeenCalledOnce();

    const appDisconnected = vi.spyOn(mcp, 'appDisconnected');
    h.services.disconnected(peer);
    expect(appDisconnected).toHaveBeenCalledWith(peer);

    expect(await answer(h.services, 'sessions.reorder', { order: [] })).toHaveProperty('result');
    await expect(answer(h.services, 'nope', {})).rejects.toMatchObject({ code: -32601 });
    await expect(
      answer(h.services, 'term.resize', { sessionId: 's', cols: 'x' }),
    ).rejects.toMatchObject({ kind: 'invalid' });
  });
});

describe('compose: persist and stop reach every service', () => {
  it('persist, beginStopping, killSessions, idleState and close', async () => {
    const h = await harness();
    await h.services.core.start();
    const { runtime, domain, mcp, scrollback, attention } = h.services;
    const persist = vi.spyOn(domain, 'persist');
    const flush = vi.spyOn(scrollback, 'flushPending');
    await h.services.core.persist();
    expect(persist).toHaveBeenCalled();
    expect(flush).toHaveBeenCalled();

    const begin = vi.spyOn(runtime, 'beginStopping');
    await h.services.core.beginStopping('stopAll');
    expect(begin).toHaveBeenCalledWith('stopAll');
    const kill = vi.spyOn(runtime, 'killSessions');
    await h.services.core.killSessions();
    expect(kill).toHaveBeenCalled();

    expect(await h.services.core.idleState()).toEqual({
      liveTerminals: 1,
      pendingTimers: false,
      busyTokens: false,
    });

    const stop = vi.spyOn(mcp, 'stop');
    const dispose = vi.spyOn(domain, 'dispose');
    const attentionDispose = vi.spyOn(attention, 'dispose');
    const close = vi.spyOn(runtime, 'close');
    await Promise.all([h.services.close(), h.services.close()]);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(attentionDispose).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });
});

// Purpose is the real socket (emitTo isolation); unique endpoint, not a contended port.
describe.sequential('compose: per-peer events', () => {
  function client(endpoint: string) {
    const lines: Array<{ method?: string; params?: { type: string } }> = [];
    const socket: Socket = allowPeerReset(createConnection(endpoint));
    onLines(socket, (line) => lines.push(JSON.parse(line)));
    const send = (id: number, method: string, params: unknown = {}) =>
      writeJsonLine(socket, { jsonrpc: '2.0', id, method, params });
    return { socket, lines, send };
  }

  it('emitTo reaches only that subscribed peer, and compose hands the peer to disconnected', async () => {
    const transport = new PipeTransport(
      testEndpoint(),
      process.platform === 'win32' ? 'win32' : 'posix',
    );
    const peers: Peer[] = [];
    const gone: Peer[] = [];
    const joined: Peer[] = [];
    const shell = compose({
      transport,
      core: {
        start: async () => ({ state: 'ready', hcVersion: HC_PINNED_VERSION }),
        beginStopping: async () => {},
        killSessions: async () => 0,
        persist: async () => {},
        idleState: async () => ({ liveTerminals: 1, pendingTimers: false, busyTokens: false }),
        snapshot: () => ({
          sessions: [],
          settings: {} as never,
          stores: { agents: [], launchers: [], projects: [] },
          timers: { schedules: [], offer: null },
          mcp: {} as never,
          pendingAsks: [],
        }),
      },
      version: '9.9.9',
      instance: 'i',
      logPath: 'server.log',
      exit: () => {},
      dispatch: async (_r, peer) => {
        peers.push(peer);
        return { result: {} };
      },
      connected: (peer) => joined.push(peer),
      disconnected: (peer) => gone.push(peer),
      secret: SECRET,
    });
    await transport.listen(shell.handle);
    cleanups.push(async () => {
      shell.lifecycle.dispose();
      await transport.close();
    });
    const a = client(transport.endpoint);
    const b = client(transport.endpoint);
    for (const c of [a, b]) {
      c.send(1, 'hello', { appVersion: '9.9.9', generation: 1, auth: SECRET });
      c.send(2, 'events.subscribe');
      c.send(3, 'ping');
    }
    await vi.waitFor(() => expect(peers).toHaveLength(2));
    expect(joined).toHaveLength(2);
    transport.emitTo(peers[0], 'attention.flash', { sessionId: 's' });
    transport.emit('attention.flash', { sessionId: 'all' });
    await vi.waitFor(() => expect(b.lines.filter((l) => l.method === 'event')).toHaveLength(1));
    const events = (c: typeof a) =>
      c.lines.filter((l) => l.method === 'event').map((l) => l.params);
    await vi.waitFor(() => expect(events(a).length + events(b).length).toBe(3));
    const aGot = events(a).map(
      (e) => (e as unknown as { data: { sessionId: string } }).data.sessionId,
    );
    const bGot = events(b).map(
      (e) => (e as unknown as { data: { sessionId: string } }).data.sessionId,
    );
    // Which socket became peers[0] is arrival order, so check the split, not the names.
    expect([aGot, bGot].sort((x, y) => x.length - y.length)).toEqual([['all'], ['s', 'all']]);
    const observer = client(transport.endpoint);
    cleanups.push(() => {
      observer.socket.destroy();
    });
    observer.send(1, 'hello', { appVersion: '9.9.9', generation: 1, auth: SECRET });
    observer.send(2, 'ping');
    await vi.waitFor(() => expect(peers).toHaveLength(3));
    transport.emitTo(peers[2], 'remote.data', { viewId: 'view', data: 'before' });
    observer.send(3, 'ping');
    await vi.waitFor(() => expect(peers).toHaveLength(4));
    expect(events(observer)).toEqual([]);
    observer.send(4, 'events.subscribe');
    observer.send(5, 'ping');
    await vi.waitFor(() => expect(peers).toHaveLength(5));
    transport.emitTo(peers[2], 'remote.data', { viewId: 'view', data: 'after' });
    await vi.waitFor(() =>
      expect(events(observer)).toMatchObject([
        { type: 'remote.data', data: { viewId: 'view', data: 'after' } },
      ]),
    );
    expect(events(a)).not.toContainEqual(expect.objectContaining({ type: 'remote.data' }));
    expect(events(b)).not.toContainEqual(expect.objectContaining({ type: 'remote.data' }));
    a.socket.destroy();
    await vi.waitFor(() => expect(gone).toHaveLength(1));
    expect(peers).toContain(gone[0]);
  });
});

describe.sequential('compose: NET audit and link revoke reach the MCP side', () => {
  /** Loopback with an ephemeral port: the default settings bind the fixed pairing port on the LAN. */
  const dirFor = () => {
    const dir = testTempDir('compose-net-');
    fs.writeFileSync(
      path.join(dir, 'settings.json'),
      JSON.stringify({
        version: 1,
        settings: { networkBindHost: '127.0.0.1', networkPort: 0 },
      }),
    );
    return dir;
  };
  const rpcResult = async <T>(services: Services, method: string, params: unknown): Promise<T> => {
    const a = await answer(services, method, params);
    if (!('result' in a)) {
      if ('error' in a && a.error instanceof Error) throw a.error;
      throw new Error(`${method} failed: ${JSON.stringify(a)}`);
    }
    return a.result as T;
  };
  const jsonlFile = (file: string): Array<Record<string, unknown>> => {
    if (!fs.existsSync(file)) return [];
    return fs
      .readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .filter((l) => l !== '')
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  };
  const auditLines = (userData: string) => jsonlFile(path.join(userData, 'network', 'audit.jsonl'));
  const activityLines = (userData: string) => {
    const dir = path.join(userData, 'conduit-mcp', 'activity');
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.jsonl'))
      .flatMap((f) => jsonlFile(path.join(dir, f)));
  };
  const eventually = async (check: () => boolean, ms = 10_000) => {
    const end = Date.now() + ms;
    while (!check()) {
      if (Date.now() > end) throw new Error('timed out');
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  const lastNetState = (sent: Sent[]) => {
    const states = of(sent, 'network.changed');
    return states.at(-1);
  };

  it('confirms moves against current guest gains, including requests from a stale window', async () => {
    const dir = dirFor();
    const store = openLinkStore(path.join(dir, 'network', 'links.json'), {
      now: Date.now,
      log: noLog,
    });
    store.put(guestLinkRecord({ guestRole: 'joiner', linkId: 'first', name: 'Sam' }));
    store.put(
      guestLinkRecord({
        guestRole: 'joiner',
        machineId: 'm-11223344',
        serverKey: 'second',
        linkId: 'second',
        name: 'Lee',
      }),
    );
    const h = await harness({}, dir);
    await h.services.core.start();
    const { id: projectId } = await rpcResult<{ id: string }>(h.services, 'projects.create', {
      name: 'Work',
    });
    const { sessionId } = await rpcResult<{ sessionId: string }>(h.services, 'sessions.create', {
      agentId: SHELL.id,
      home: dir,
    });
    const move = (confirmedGains: string[]) =>
      rpcResult(h.services, 'sessions.mutate', {
        sessionId,
        mutation: { op: 'setProject', projectId, confirmedGains },
      });
    const linkState = () => rpcResult<NetworkState>(h.services, 'link.list', {});
    const grant = (linkId: string) =>
      rpcResult(h.services, 'shares.setSpaceLevel', {
        linkId,
        spaceId: projectId,
        level: 'message',
        confirmed: true,
      });
    const stale = await linkState();
    expect(stale).not.toHaveProperty('moveAccessGains');
    await grant('first');
    expect(await move([])).toMatchObject({
      ok: false,
      reason: 'needs_confirmation',
      gains: [{ linkId: 'first', name: 'Sam' }],
    });
    await grant('second');
    expect(await move(['first'])).toMatchObject({
      ok: false,
      reason: 'needs_confirmation',
      gains: expect.arrayContaining([
        { linkId: 'first', name: 'Sam' },
        { linkId: 'second', name: 'Lee' },
      ]),
    });
    const current = h.services.core.snapshot();
    expect(current.sessions.find(({ id }) => id === sessionId)?.projectId).toBeUndefined();
    expect(await move(['second', 'first'])).toEqual({ ok: true });
  });

  it('asks for whole-space confirmation against the current grant from another window', async () => {
    const dir = dirFor();
    openLinkStore(path.join(dir, 'network', 'links.json'), { now: Date.now, log: noLog }).put(
      guestLinkRecord({ guestRole: 'joiner' }),
    );
    const h = await harness({}, dir);
    await h.services.core.start();
    const { id: spaceId } = await rpcResult<{ id: string }>(h.services, 'projects.create', {
      name: 'Work',
    });
    const set = (level: string, confirmed: boolean) =>
      rpcResult(h.services, 'shares.setSpaceLevel', {
        linkId: 'guest-fixture',
        spaceId,
        level,
        confirmed,
      });
    const state = () => rpcResult<NetworkState>(h.services, 'link.list', {});
    await set('tasks', true);
    expect((await state()).links[0]).toMatchObject({
      access: { spaceLevels: { [spaceId]: 'tasks' } },
    });
    await set('none', false);
    await expect(set('message', false)).rejects.toMatchObject({ kind: 'needs_confirmation' });
    expect((await state()).links[0]).toMatchObject({ access: { spaceLevels: {} } });
    await set('message', true);
    expect((await state()).links[0]).toMatchObject({
      access: { spaceLevels: { [spaceId]: 'message' } },
    });
  });

  it('requires consent before a shared-space start and gives a legacy caller an RPC error', async () => {
    const dir = dirFor();
    openLinkStore(path.join(dir, 'network', 'links.json'), { now: Date.now, log: noLog }).put(
      guestLinkRecord({ guestRole: 'joiner' }),
    );
    const h = await harness({}, dir);
    await h.services.core.start();
    const { id: projectId } = await rpcResult<{ id: string }>(h.services, 'projects.create', {
      name: 'Work',
    });
    await rpcResult(h.services, 'shares.setSpaceLevel', {
      linkId: 'guest-fixture',
      spaceId: projectId,
      level: 'message',
      confirmed: true,
    });
    const params = { agentId: SHELL.id, home: dir, projectId };
    await expect(rpcResult(h.services, 'sessions.create', params)).rejects.toMatchObject({
      kind: 'needs_confirmation',
    });
    const refused = await rpcResult(h.services, 'sessions.create', {
      ...params,
      confirm: { guests: [], rules: [] },
    });
    expect(refused).toMatchObject({
      refusal: {
        reason: 'needs_confirmation',
        gains: [{ linkId: 'guest-fixture' }],
        rules: [],
      },
    });
    expect(h.services.core.snapshot().sessions).toHaveLength(0);
    await expect(
      rpcResult(h.services, 'sessions.create', {
        ...params,
        confirm: { guests: ['guest-fixture'], rules: [] },
      }),
    ).resolves.toMatchObject({ sessionId: expect.any(String) });
    expect(h.services.core.snapshot().sessions[0]?.projectId).toBe(projectId);
    await expect(
      rpcResult(h.services, 'sessions.create', { ...params, projectId: 'missing' }),
    ).resolves.toMatchObject({ sessionId: expect.any(String) });
    expect(h.services.core.snapshot().sessions.find((session) => !session.projectId)).toBeDefined();
  });

  it('previews a space limit and requires its exact key before moving to No space', async () => {
    const dir = dirFor();
    fs.writeFileSync(
      path.join(dir, 'projects.json'),
      JSON.stringify({
        version: 1,
        projects: [{ id: 'work', name: 'Work', order: 0 }],
      }),
    );
    const mcpDir = path.join(dir, 'conduit-mcp');
    fs.mkdirSync(mcpDir, { recursive: true });
    fs.writeFileSync(
      path.join(mcpDir, 'policy.json'),
      JSON.stringify({
        version: 1,
        profiles: [],
        overrides: [],
        migratedFrom: null,
        notes: { onScreenOnlyOffered: [] },
        assignments: [
          {
            point: { kind: 'default' },
            assignment: {
              profileId: 'worker',
              onScreenOnly: false,
              exceptions: [
                {
                  tool: 'close_session',
                  scope: { kind: 'space', projectId: 'work' },
                  rule: { decision: 'deny' },
                },
              ],
            },
          },
        ],
      }),
    );
    const h = await harness({}, dir);
    await h.services.core.start();
    const { sessionId } = await rpcResult<{ sessionId: string }>(h.services, 'sessions.create', {
      agentId: SHELL.id,
      home: dir,
      projectId: 'work',
    });
    const preview = await rpcResult<{ rules: { key: string }[] }>(
      h.services,
      'projects.deletePreview',
      { id: 'work' },
    );
    expect(preview.rules).toMatchObject([{ tool: 'close_session', effect: 'limit_stops' }]);
    const move = (confirmedRules?: string[]) =>
      rpcResult(h.services, 'sessions.mutate', {
        sessionId,
        mutation: { op: 'setProject', projectId: null, confirmedGains: [], confirmedRules },
      });
    await expect(move()).resolves.toMatchObject({
      ok: false,
      reason: 'needs_confirmation',
      rules: preview.rules,
    });
    await expect(move(['stale'])).resolves.toMatchObject({
      ok: false,
      reason: 'needs_confirmation',
    });
    await expect(move(preview.rules.map((rule) => rule.key))).resolves.toEqual({ ok: true });
    expect(h.services.core.snapshot().sessions[0]?.projectId).toBeUndefined();
  });

  it.each(['newer', 'unreadable'])(
    'pauses moves into spaces while the saved guest rules are %s',
    async (condition) => {
      const dir = dirFor();
      fs.mkdirSync(path.join(dir, 'network'), { recursive: true });
      const guestFile = path.join(dir, 'network', 'guest-links.json');
      if (condition === 'unreadable') fs.mkdirSync(guestFile);
      else fs.writeFileSync(guestFile, '{"version":999,"links":[],"tombstones":[]}');
      const h = await harness({}, dir);
      await h.services.core.start();
      const { id: projectId } = await rpcResult<{ id: string }>(h.services, 'projects.create', {
        name: 'Work',
      });
      const { sessionId } = await rpcResult<{ sessionId: string }>(h.services, 'sessions.create', {
        agentId: SHELL.id,
        home: dir,
      });
      expect(
        await rpcResult(h.services, 'sessions.mutate', {
          sessionId,
          mutation: { op: 'setProject', projectId, confirmedGains: [] },
        }),
      ).toMatchObject({
        ok: false,
        reason: 'links-unavailable',
        message: LINKS_MOVE_UNAVAILABLE_MESSAGE,
      });
      expect(
        h.services.core.snapshot().sessions.find(({ id }) => id === sessionId)?.projectId,
      ).toBeUndefined();
    },
  );

  it.each([false, true])(
    'only pauses moves when a corrupt guest file could not be backed up (%s)',
    async (backupExists) => {
      const dir = dirFor();
      const networkDir = path.join(dir, 'network');
      fs.mkdirSync(networkDir, { recursive: true });
      fs.writeFileSync(path.join(networkDir, 'guest-links.json'), '{broken');
      if (backupExists)
        fs.writeFileSync(path.join(networkDir, 'guest-links.corrupt.json'), '{older');
      const h = await harness({}, dir);
      await h.services.core.start();
      const { id: projectId } = await rpcResult<{ id: string }>(h.services, 'projects.create', {
        name: 'Work',
      });
      const { sessionId } = await rpcResult<{ sessionId: string }>(h.services, 'sessions.create', {
        agentId: SHELL.id,
        home: dir,
      });
      const result = await rpcResult(h.services, 'sessions.mutate', {
        sessionId,
        mutation: { op: 'setProject', projectId, confirmedGains: [] },
      });
      if (backupExists)
        expect(result).toMatchObject({
          ok: false,
          reason: 'links-unavailable',
          message: `${LINKS_MOVE_UNAVAILABLE_MESSAGE} Check guest-links.json and its corrupt backup.`,
        });
      else expect(result).toEqual({ ok: true });
    },
  );

  it.each(['present', 'absent', 'permission error'])(
    'checks saved guest rules with networking off and file %s',
    async (condition) => {
      const dir = dirFor();
      const networkDir = path.join(dir, 'network');
      const identity = path.join(networkDir, 'identity.json');
      loadIdentity(networkDir);
      const readOnlyIdentity = JSON.parse(fs.readFileSync(identity, 'utf8'));
      fs.writeFileSync(identity, JSON.stringify({ ...readOnlyIdentity, version: 999 }));
      const guestFile = path.join(networkDir, 'guest-links.json');
      if (condition === 'present')
        fs.writeFileSync(guestFile, '{"version":999,"links":[],"tombstones":[]}');
      const h = await harness({}, dir);
      await h.services.core.start();
      const { id: projectId } = await rpcResult<{ id: string }>(h.services, 'projects.create', {
        name: 'Work',
      });
      const { sessionId } = await rpcResult<{ sessionId: string }>(h.services, 'sessions.create', {
        agentId: SHELL.id,
        home: dir,
      });
      const realStat = fs.statSync;
      const spy = vi.spyOn(fs, 'statSync').mockImplementation((...args) => {
        if (args[0] === guestFile && condition === 'permission error')
          throw Object.assign(new Error('permission denied'), {
            code: 'EACCES',
          });
        return realStat(...args);
      });
      try {
        const result = await rpcResult(h.services, 'sessions.mutate', {
          sessionId,
          mutation: { op: 'setProject', projectId, confirmedGains: [] },
        });
        if (condition === 'absent') expect(result).toEqual({ ok: true });
        else
          expect(result).toMatchObject({
            ok: false,
            reason: 'links-unavailable',
          });
      } finally {
        spy.mockRestore();
      }
    },
  );

  it.each([false, true])(
    'reports the correct state after project persistence fails (rollback fails: %s)',
    async (rollbackFails) => {
      const dir = dirFor();
      const projectsFile = path.join(dir, 'projects.json');
      const sessionsFile = path.join(dir, 'sessions.json');
      const h = await harness({}, dir);
      await h.services.core.start();
      const { id } = await rpcResult<{ id: string }>(h.services, 'projects.create', {
        name: 'Work',
      });
      const { sessionId: workerId } = await rpcResult<{ sessionId: string }>(
        h.services,
        'sessions.create',
        { agentId: SHELL.id, home: dir, projectId: id },
      );
      fs.writeFileSync(
        projectsFile,
        serializeProjects({
          spaces: [
            {
              id,
              name: 'Work',
              order: 0,
              sharedIds: ['shared'],
              stamp: { n: 0, by: 'fixture' },
              fresh: true,
            },
          ],
          tombstones: [],
          peers: [],
        }),
      );
      fs.writeFileSync(sessionsFile, serializeSessions(h.services.core.snapshot().sessions));
      const realWrite = atomicWrite.atomicWriteFileSync;
      let projectWriteFailed = false;
      const spy = vi
        .spyOn(atomicWrite, 'atomicWriteFileSync')
        .mockImplementation((file, data, ...options) => {
          if (file === projectsFile) {
            projectWriteFailed = true;
            throw new Error('project disk unavailable');
          }
          if (projectWriteFailed && rollbackFails && file === sessionsFile)
            throw new Error('rollback unavailable');
          return realWrite(file, data, ...options);
        });
      try {
        const reply = await answer(h.services, 'projects.delete', { id });
        expect(reply).toMatchObject({
          error: {
            kind: 'unavailable',
            message: rollbackFails
              ? 'Space deletion partly completed. Its sessions left the space. The space still exists.'
              : 'Could not delete the space. Its sessions stayed in the space.',
          },
        });
        expect(h.services.core.snapshot().stores.projects).toMatchObject([{ id }]);
        const expectedMembership = rollbackFails ? undefined : id;
        expect(
          h.services.core.snapshot().sessions.find(({ id }) => id === workerId)?.projectId,
        ).toBe(expectedMembership);
        expect(fs.readFileSync(sessionsFile, 'utf8').includes(id)).toBe(!rollbackFails);
        expect(fs.readFileSync(projectsFile, 'utf8')).toContain(id);
      } finally {
        spy.mockRestore();
      }
    },
  );

  it('keeps a space when clearing sessions cannot be committed', async () => {
    const dir = dirFor();
    const h = await harness({}, dir);
    await h.services.core.start();
    const { id } = await rpcResult<{ id: string }>(h.services, 'projects.create', { name: 'Work' });
    const sessionsFile = path.join(dir, 'sessions.json');
    fs.rmSync(sessionsFile, { force: true });
    fs.mkdirSync(sessionsFile);
    await expect(rpcResult(h.services, 'projects.delete', { id })).rejects.toMatchObject({
      kind: 'unavailable',
    });
    expect(h.services.core.snapshot().stores.projects).toMatchObject([{ id }]);
  });

  it('grants a space created after loading a corrupt projects file', async () => {
    const dir = dirFor();
    fs.writeFileSync(path.join(dir, 'projects.json'), '{corrupt');
    openLinkStore(path.join(dir, 'network', 'links.json'), { now: Date.now, log: noLog }).put(
      guestLinkRecord({ guestRole: 'joiner' }),
    );
    const h = await harness({}, dir);
    await h.services.core.start();
    const { id } = await rpcResult<{ id: string }>(h.services, 'projects.create', { name: 'New' });
    await expect(
      rpcResult(h.services, 'shares.setSpaceLevel', {
        linkId: 'guest-fixture',
        spaceId: id,
        level: 'message',
        confirmed: true,
      }),
    ).resolves.toEqual({});
  });

  it('retains the legacy projects file when its migration backup cannot be written', async () => {
    const dir = dirFor();
    const file = path.join(dir, 'projects.json');
    const legacy = JSON.stringify({
      version: 1,
      projects: [{ id: 'local', name: 'Work', order: 0 }],
    });
    fs.writeFileSync(file, legacy);
    const write = atomicWrite.atomicWriteFileSync;
    vi.spyOn(atomicWrite, 'atomicWriteFileSync').mockImplementation((target, ...args) => {
      if (target === path.join(dir, 'projects.pre-ids.bak.json'))
        throw new Error('backup unavailable');
      return write(target, ...args);
    });
    const h = await harness({}, dir);
    await h.services.core.start();
    expect(fs.readFileSync(file, 'utf8')).toBe(legacy);
    await expect(
      rpcResult(h.services, 'projects.rename', { id: 'local', name: 'Home' }),
    ).rejects.toMatchObject({
      kind: 'unavailable',
    });
    expect(fs.readFileSync(file, 'utf8')).toBe(legacy);
  });

  it('fills and backs up a legacy project book when a blocked file becomes readable', async () => {
    const dir = dirFor();
    const file = path.join(dir, 'projects.json');
    fs.writeFileSync(file, JSON.stringify({ version: 999, projects: [] }));
    const h = await harness({}, dir);
    await h.services.core.start();
    const legacy = JSON.stringify({
      version: 1,
      projects: [{ id: 'local', name: 'Work', order: 0 }],
    });
    fs.writeFileSync(file, legacy);
    await rpcResult(h.services, 'projects.reorder', { ids: ['local'] });
    expect(fs.readFileSync(path.join(dir, 'projects.pre-ids.bak.json'), 'utf8')).toBe(legacy);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({
      projects: [{ id: 'local', name: 'Work', fresh: true, sharedIds: [expect.any(String)] }],
    });
  });

  it.each([1, 999, 'unreadable'])(
    'only prunes a missing space when projects version %s is known',
    async (version) => {
      const dir = dirFor();
      const projectFile = path.join(dir, 'projects.json');
      if (version === 'unreadable') fs.mkdirSync(projectFile);
      else fs.writeFileSync(projectFile, JSON.stringify({ version, projects: [] }));
      openLinkStore(path.join(dir, 'network', 'links.json'), { now: Date.now, log: noLog }).put(
        guestLinkRecord({
          guestRole: 'joiner',
          spaceGrants: [{ spaceId: 'missing', tasks: false, createdAt: new Date().toISOString() }],
        }),
      );
      const h = await harness({}, dir);
      await h.services.core.start();
      const state = await rpcResult<NetworkState>(h.services, 'link.list', {});
      const link = state.links[0];
      expect(link?.trust === 'guest' && link.access?.spaceLevels).toEqual(
        version === 1 ? {} : { missing: 'message' },
      );
    },
  );

  it.each([false, true])(
    'restarts safely with committed memberships and a stale guest file (crash between writes: %s)',
    async (betweenWrites) => {
      const dir = dirFor();
      const id = `p-${createHash('sha1').update(folderKey(dir)).digest('hex').slice(0, 12)}`;
      const projectFile = path.join(dir, 'projects.json');
      const sessionsFile = path.join(dir, 'sessions.json');
      const linksFile = path.join(dir, 'network', 'links.json');
      const guestFile = path.join(dir, 'network', 'guest-links.json');
      const preDeleteProjects = serializeProjects({
        spaces: [
          {
            id,
            name: 'Work',
            order: 0,
            sharedIds: ['shared'],
            stamp: { n: 0, by: 'fixture' },
            fresh: true,
          },
        ],
        tombstones: [],
        peers: [],
      });
      fs.writeFileSync(projectFile, preDeleteProjects);
      const staleSessions = serializeSessions([
        {
          id: 'worker',
          name: 'Worker',
          agentId: SHELL.id,
          home: dir,
          roots: [],
          projectId: id,
          status: 'stale',
          createdAt: 1,
          lastActiveAt: 1,
        },
      ]);
      fs.writeFileSync(sessionsFile, staleSessions);
      const store = openLinkStore(linksFile, { now: Date.now, log: noLog });
      store.put(
        guestLinkRecord({
          guestRole: 'joiner',
          spaceGrants: [{ spaceId: id, tasks: false, createdAt: new Date().toISOString() }],
          guestEffectiveSessionIds: ['worker'],
        }),
      );
      const staleGuestFile = fs.readFileSync(guestFile, 'utf8');
      const first = await harness({}, dir);
      await first.services.core.start();
      const realWrite = atomicWrite.atomicWriteFileSync;
      const beforeProjectCommit: { projects?: string; sessions?: string } = {};
      const spy = vi
        .spyOn(atomicWrite, 'atomicWriteFileSync')
        .mockImplementation((file, ...args) => {
          if (file === projectFile) {
            beforeProjectCommit.projects = fs.readFileSync(projectFile, 'utf8');
            beforeProjectCommit.sessions = fs.readFileSync(sessionsFile, 'utf8');
          }
          return realWrite(file, ...args);
        });
      try {
        await rpcResult(first.services, 'projects.delete', { id });
      } finally {
        spy.mockRestore();
      }
      expect(JSON.parse(fs.readFileSync(projectFile, 'utf8'))).toMatchObject({
        projects: [],
      });
      expect(beforeProjectCommit.projects).toBe(preDeleteProjects);
      const { sessions: sessionsAtCommit } = beforeProjectCommit;
      if (sessionsAtCommit === undefined) throw new Error('Project commit was not observed');
      expect(sessionsAtCommit).not.toContain(id);
      await first.services.close();
      if (betweenWrites) {
        fs.writeFileSync(projectFile, preDeleteProjects);
        fs.writeFileSync(sessionsFile, sessionsAtCommit);
      }
      fs.writeFileSync(guestFile, staleGuestFile);
      const restarted = await harness({}, dir);
      await restarted.services.core.start();
      expect(
        restarted.services.core.snapshot().stores.projects.map((project) => project.id),
      ).toEqual(betweenWrites ? [id] : []);
      expect(
        restarted.services.core.snapshot().sessions.find(({ id }) => id === 'worker')?.projectId,
      ).toBeUndefined();
      const guest = openLinkStore(linksFile, { now: Date.now, log: noLog }).get('m-aabbccdd');
      expect(guest).toMatchObject({
        guestEffectiveSessionIds: [],
        guestShareGeneration: { worker: 1 },
        spaceGrants: betweenWrites ? [expect.objectContaining({ spaceId: id })] : [],
      });
    },
  );

  it('a NET audit event reaches audit.jsonl and an Activity note', async () => {
    const h = await harness({}, dirFor());
    await h.services.core.start();
    const started = await rpcResult<{ addresses: string[] }>(h.services, 'pairing.start', {});
    const address = started.addresses[0] ?? '';
    const cut = address.lastIndexOf(':');
    const sock = createConnection({
      host: address.slice(0, cut),
      port: Number(address.slice(cut + 1)),
    });
    await new Promise<void>((resolve, reject) => {
      sock.once('connect', () => resolve());
      sock.once('error', reject);
    });
    sock.destroy();
    await eventually(() => auditLines(h.userData).some((r) => r.kind === 'pairing.failed'));
    await eventually(() =>
      activityLines(h.userData).some((r) => r.lane === 'note' && r.action === 'pairing.failed'),
    );
  });

  async function linkedSizeOwner(
    agentId = SHELL.id,
    options: Partial<ServicesOptions> = {},
    startTarget?: (app: Awaited<ReturnType<typeof harness>>) => Promise<string>,
    claim = true,
  ) {
    const app = await harness(options, dirFor());
    const controller = await harness({}, dirFor());
    await app.services.core.start();
    await controller.services.core.start();
    const invitation = await rpcResult<{
      pairingId: string;
      code: string[];
      inviteAddresses: InviteAddress[];
    }>(app.services, 'pairing.start', {});
    const joined = await rpcResult<{ pairingId: string }>(controller.services, 'pairing.join', {
      code: invitation.code.join(' '),
      addresses: invitation.inviteAddresses,
    });
    const state = (h: typeof app) => rpcResult<NetworkState>(h.services, 'link.list', {});
    await eventually(() => lastNetState(app.sent)?.pairing?.state === 'confirm');
    await rpcResult(app.services, 'pairing.confirm', { pairingId: invitation.pairingId });
    await rpcResult(controller.services, 'pairing.confirm', { pairingId: joined.pairingId });
    const appId = (await state(app)).machineId;
    const controllerId = (await state(controller)).machineId;
    await eventually(
      () =>
        lastNetState(app.sent)?.links.some(
          (l) => l.machineId === controllerId && l.state === 'up',
        ) === true,
    );
    const link = (await state(app)).links.find((l) => l.machineId === controllerId);
    if (!link) throw new Error('paired controller missing');
    await rpcResult(app.services, 'link.setCapability', {
      machineId: controllerId,
      capability: 'drive',
      on: true,
      expectedToken: link.editToken,
    });
    await eventually(
      () =>
        lastNetState(controller.sent)?.links.some(
          (l) => l.machineId === appId && l.peerCapabilities?.drive,
        ) === true,
    );
    const sessionId = startTarget
      ? await startTarget(app)
      : await app.services.openSession(agentId, app.userData);
    const { viewId } = await rpcResult<{ viewId: string }>(controller.services, 'remote.attach', {
      machineId: appId,
      sessionId,
    });
    const large = { cols: 120, rows: 40 };
    const firstOwner = () =>
      of(controller.sent, 'remote.owner').find((e) => e.viewId === viewId)?.owner;
    if (claim)
      await answer(controller.services, 'remote.resize', {
        machineId: appId,
        sessionId,
        viewId,
        ...large,
        claim: true,
      });
    if (claim)
      await eventually(() => app.services.runtime.lastSizeOf(sessionId)?.cols === large.cols);
    const expected = { sessionId, size: large, owner: { owner: 'other', name: link.name } };
    if (claim) expect(of(app.sent, 'term.size').at(-1)).toEqual(expected);
    const checkSizeOwner = async () => {
      expect(app.services.runtime.get(sessionId)?.size).toEqual(large);
      expect(app.services.runtime.lastSizeOf(sessionId)).toEqual(large);
      await answer(app.services, 'term.resize', { sessionId, cols: 80, rows: 24 });
      expect(of(app.sent, 'term.size').at(-1)).toEqual(expected);
      expect(app.services.runtime.get(sessionId)?.size).toEqual(large);
      expect(app.services.runtime.lastSizeOf(sessionId)).toEqual(large);
    };
    const writes = () =>
      app.fake.frames
        .filter((frame) => frame.channel !== CONTROL_CHANNEL && frame.kind === FrameKind.Data)
        .map((frame) => Buffer.from(frame.payload).toString('utf8'));
    const resizeCount = () =>
      app.fake.frames.filter((frame) => frame.kind === FrameKind.Resize).length;
    app.sent.length = 0;
    return { app, sessionId, checkSizeOwner, writes, resizeCount, firstOwner };
  }

  it('a plain term.resize from the app does not change a size a link owns', async () => {
    const h = await linkedSizeOwner();
    await h.checkSizeOwner();
  });

  it('a reconnecting mirror gets its grid and owner before it sends any resize', async () => {
    const { app, sessionId, resizeCount } = await linkedSizeOwner();
    const peer = { subscribed: true };
    const before = resizeCount();
    await answer(app.services, 'term.facts', { sessionId, facts: { fg: '#fff' } }, peer);
    expect(app.sent).toContainEqual({
      peer,
      type: 'term.size',
      data: {
        sessionId,
        size: { cols: 120, rows: 40 },
        owner: { owner: 'other', name: expect.any(String) },
      },
    });
    expect(resizeCount()).toBe(before);
  });

  it('the first writable view adopts a session started without a pane', async () => {
    const h = await linkedSizeOwner(SHELL.id, {}, undefined, false);
    await vi.waitFor(() => expect(h.firstOwner()).toEqual({ owner: 'you', name: null }));
  });

  it('MCP send_input delivers bytes without claiming a linked terminal size', async () => {
    const agent = { ...SHELL, id: 'e2e-fake-mcp', label: 'Fake MCP' };
    let callerId = '';
    let token = '';
    const { app, sessionId, checkSizeOwner, writes, resizeCount } = await linkedSizeOwner(
      agent.id,
      {
        host: {},
        detectClis: () => [agent],
      },
      async (h) => {
        callerId = await h.services.openSession(agent.id, h.userData);
        const launch = h.fake.calls.findLast((call) => call.method === 'terminal.run');
        const env: unknown = launch?.params.env;
        if (
          typeof env !== 'object' ||
          env === null ||
          !('CONDUIT_SESSION_TOKEN' in env) ||
          typeof env.CONDUIT_SESSION_TOKEN !== 'string'
        )
          throw new Error('fake agent launch did not receive an MCP token');
        token = env.CONDUIT_SESSION_TOKEN;
        const handle = h.services.domain.sessions.list().find((s) => s.id === callerId)?.mcpHandle;
        if (!handle) throw new Error('fake agent has no MCP handle');
        const target = await rpcResult<{ sessionId: string }>(h.services, 'sessions.create', {
          agentId: agent.id,
          home: h.userData,
          openedBy: { sessionId: callerId, handle },
        });
        await answer(h.services, 'sessions.start', { sessionId: target.sessionId });
        return target.sessionId;
      },
    );
    const peer = { subscribed: true };
    const windows = [
      {
        windowId: 1,
        focused: true,
        ready: true,
        visibleSessionIds: [callerId, sessionId],
        ownedSessionIds: [callerId, sessionId],
      },
    ];
    await answer(app.services, 'ui.presence', { windows }, peer);
    const socket = allowPeerReset(createConnection(app.names.mcpEndpoint));
    cleanups.push(() => {
      socket.destroy();
    });
    const replies: Record<string, unknown>[] = [];
    onLines(socket, (line) => replies.push(JSON.parse(line)));
    writeJsonLine(socket, { conduit: 2, token, shim: 'test', resume: null });
    await vi.waitFor(() => expect(replies[0]).toEqual({ conduit: 2, ok: true }));
    writeJsonLine(socket, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'fake', version: '1' },
      },
    });
    await vi.waitFor(() =>
      expect(replies.find((entry) => entry.id === 1)).toHaveProperty('result'),
    );
    writeJsonLine(socket, { jsonrpc: '2.0', method: 'notifications/initialized' });
    app.sent.length = 0;
    const before = resizeCount();
    writeJsonLine(socket, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'send_input',
        arguments: { session: sessionId, text: 'agent input', submit: false },
      },
    });
    await vi.waitFor(() =>
      expect(
        app.services.mcp.pendingAsks()[0] ?? replies.find((entry) => entry.id === 2),
      ).toBeDefined(),
    );
    const ask = app.services.mcp.pendingAsks()[0];
    if (ask)
      await answer(
        app.services,
        'mcp.fromRenderer',
        {
          windowId: 1,
          message: { type: 'mcp:askAnswer', askId: ask.askId, answer: 'approve' },
        },
        peer,
      );
    await vi.waitFor(
      () => {
        const reply = replies.find((entry) => entry.id === 2);
        expect(reply).toHaveProperty('result');
        expect(reply?.result, JSON.stringify(reply)).not.toMatchObject({ isError: true });
      },
      { timeout: 5000 },
    );
    expect(writes()).toContain('agent input');
    expect(resizeCount()).toBe(before);
    expect(of(app.sent, 'term.size')).toEqual([]);
    await checkSizeOwner();
  });

  it('auto-resume delivers bytes without claiming a linked terminal size', async () => {
    const claude = { ...SHELL, id: 'claude', label: 'Claude' };
    const { app, sessionId, checkSizeOwner, writes, resizeCount } = await linkedSizeOwner(
      claude.id,
      {
        detectClis: () => [claude],
      },
    );
    const reset = Math.floor(Date.now() / 1000) + 60;
    app.services.domain.hookPost(sessionId, {
      conduitHook: 1,
      token: 'fixture',
      event: 'StatusLine',
      payload: { rate_limits: { five_hour: { used_percentage: 100, resets_at: reset } } },
    });
    app.services.domain.hookPost(sessionId, {
      conduitHook: 1,
      token: 'fixture',
      event: 'StopFailure',
      payload: { hook_event_name: 'StopFailure', error: 'rate_limit' },
    });
    expect(app.services.domain.snapshot().timers.jobs).toContainEqual(
      expect.objectContaining({
        sessionId,
        trigger: expect.objectContaining({ kind: 'limit-reset' }),
      }),
    );
    const before = resizeCount();
    await answer(app.services, 'timers.test', { op: 'advance', ms: 200_000 });
    await vi.waitFor(() => expect(writes()).toContain('Continue'), { timeout: 5000 });
    await echoInput(app.fake, 'Continue');
    await vi.waitFor(() => expect(of(app.sent, 'timers.fired')).toHaveLength(1), { timeout: 5000 });
    expect(resizeCount()).toBe(before);
    expect(of(app.sent, 'term.size')).toEqual([]);
    await checkSizeOwner();
  });

  const pairOwn = async (
    a: Awaited<ReturnType<typeof harness>>,
    b: Awaited<ReturnType<typeof harness>>,
  ) => {
    const started = await rpcResult<{
      pairingId: string;
      code: string[];
      inviteAddresses: InviteAddress[];
    }>(a.services, 'pairing.start', {});
    const joined = await rpcResult<{ pairingId: string }>(b.services, 'pairing.join', {
      code: started.code.join(' '),
      addresses: started.inviteAddresses,
    });
    await eventually(() => lastNetState(a.sent)?.pairing?.state === 'confirm');
    await rpcResult(a.services, 'pairing.confirm', { pairingId: started.pairingId });
    await rpcResult(b.services, 'pairing.confirm', { pairingId: joined.pairingId });
    // link.list reads the state directly; B's coalesced network.changed may not have gone out yet.
    const bId = (await rpcResult<{ machineId: string }>(b.services, 'link.list', {})).machineId;
    await eventually(() =>
      Boolean(lastNetState(a.sent)?.links.some((l) => l.machineId === bId && l.state === 'up')),
    );
    return bId;
  };

  it('publishes an attention-only completion to a linked machine', async () => {
    const a = await harness({}, dirFor());
    const onChange = vi.spyOn(ServerAttention.prototype, 'onChange');
    const createPublisher = monitorPublisher.createMonitorPublisher;
    const schedule = vi.fn();
    vi.spyOn(monitorPublisher, 'createMonitorPublisher').mockImplementationOnce((deps) => {
      const publisher = createPublisher(deps);
      return {
        ...publisher,
        changed() {
          schedule();
          publisher.changed();
        },
      };
    });
    const b = await harness({}, dirFor());
    await a.services.core.start();
    await b.services.core.start();
    const { sessionId } = await rpcResult<{ sessionId: string }>(b.services, 'sessions.create', {
      agentId: SHELL.id,
      home: b.userData,
    });
    const bId = await pairOwn(a, b);
    const remoteCompletion = () =>
      lastNetState(a.sent)
        ?.links.find((link) => link.machineId === bId)
        ?.snapshot?.sessions.find((session) => session.sessionId === sessionId)?.completions;
    await vi.waitFor(() => expect(remoteCompletion()).toBe(0), { timeout: 3000 });

    vi.spyOn(b.services.attention, 'statusOf').mockReturnValue({
      busy: false,
      needsAttention: false,
      completedRun: true,
      attentionReason: null,
      completions: 1,
    });
    schedule.mockClear();
    for (const [listener] of onChange.mock.calls) listener();
    expect(schedule).toHaveBeenCalledTimes(1);
    await vi.waitFor(() =>
      expect(of(b.sent, 'sessions.changed').at(-1)?.sessions).toContainEqual(
        expect.objectContaining({ id: sessionId, completions: 1 }),
      ),
    );
    await vi.waitFor(() => expect(remoteCompletion()).toBe(1), { timeout: 3000 });
  });

  it('a link revoke on this server reaches the MCP side with the peer machine', async () => {
    const a = await harness({}, dirFor());
    const b = await harness({}, dirFor());
    await a.services.core.start();
    await b.services.core.start();
    const peerRevoked = vi.spyOn(a.services.mcp, 'peerRevoked');
    const bId = await pairOwn(a, b);
    await rpcResult(a.services, 'link.revoke', { machineId: bId });
    expect(peerRevoked).toHaveBeenCalledWith(bId);
  });
});

describe('domain space sync', () => {
  afterEach(disposeHarnesses);
  const initial = JSON.stringify({
    version: 1,
    projects: [
      {
        id: 'local',
        name: 'Work',
        order: 0,
        sharedIds: ['x'],
        fresh: false,
        stamp: { n: 1, by: 'self' },
      },
    ],
    tombstones: [],
    peers: [],
  });
  const deleted = {
    first: false,
    records: [{ ids: ['x'], name: '', deleted: true, fresh: false, stamp: { n: 2, by: 'peer' } }],
  };

  it('backs up the source, deletes the space, clears membership and announces share removal', async () => {
    const h = domainHarness({ files: { 'projects.json': initial } });
    const removed: string[] = [];
    h.deps.projectDeleted = (id) => removed.push(id);
    const sessionId = await h.create({ projectId: 'local' });
    const started = await h.call('sessions.start', { sessionId });
    expect(started).toMatchObject({ ok: true, generation: expect.any(Number) });
    const before = h.domain.snapshot().sessions.find((session) => session.id === sessionId);
    expect(h.domain.spaces.sharedOf('local')).toEqual({ sharedId: 'x', name: 'Work' });
    expect(await h.domain.spaces.apply('peer', deleted)).toMatchObject({
      ok: true,
      changes: [{ kind: 'deleted', localId: 'local', name: 'Work' }],
    });
    expect(fs.readFileSync(path.join(h.userData, 'projects.pre-sync.bak.json'), 'utf8')).toBe(
      initial,
    );
    expect(
      h.domain.snapshot().sessions.find((session) => session.id === sessionId)?.projectId,
    ).toBeUndefined();
    const after = h.domain.snapshot().sessions.find((session) => session.id === sessionId);
    expect(after?.status).toBe('running');
    expect(after?.runtime).toEqual(before?.runtime);
    expect(h.runtime.spawns).toHaveLength(1);
    expect(h.domain.snapshot().stores.projects).toEqual([]);
    expect(removed).toEqual(['local']);
  });

  it('holds the space and its membership when an occupied space still has a limit', async () => {
    const h = domainHarness({ files: { 'projects.json': initial } });
    h.deps.spaceRuleChanges = () => [{ key: 'deny', tool: 'close_session', effect: 'limit_stops' }];
    const sessionId = await h.create({ projectId: 'local' });
    expect(await h.domain.spaces.apply('peer', deleted)).toMatchObject({
      ok: true,
      changes: [{ kind: 'held', localId: 'local', name: 'Work' }],
    });
    expect(
      h.domain.snapshot().sessions.find((session) => session.id === sessionId)?.projectId,
    ).toBe('local');
    expect(h.domain.spaces.sharedOf('local')).toBeNull();
  });

  it('keeps an uncovered space and its session on a partial delete', async () => {
    const input = initial.replace('"sharedIds":["x"]', '"sharedIds":["x","y"]');
    const h = domainHarness({ files: { 'projects.json': input } });
    const remove = vi.fn();
    h.deps.projectDeleted = remove;
    const sessionId = await h.create({ projectId: 'local' });
    expect(await h.domain.spaces.apply('peer', deleted)).toMatchObject({ ok: true, changes: [] });
    expect(h.domain.spaces.localOf('y')).toBe('local');
    expect(
      h.domain.snapshot().sessions.find((session) => session.id === sessionId)?.projectId,
    ).toBe('local');
    expect(remove).not.toHaveBeenCalled();
  });

  it('reports capacity once to the sender for each peer', async () => {
    const projects = Array.from({ length: 500 }, (_, order) => ({
      id: `local-${order}`,
      name: 'Work',
      order,
    }));
    const h = domainHarness({
      files: { 'projects.json': JSON.stringify({ version: 1, projects }) },
    });
    const frame = {
      first: false,
      records: [
        {
          ids: ['remote'],
          name: 'Different',
          deleted: false,
          fresh: false,
          stamp: { n: 1, by: 'peer' },
        },
      ],
    };
    expect(await h.domain.spaces.apply('one', frame)).toMatchObject({
      ok: true,
      refused: [{ reason: 'capacity' }],
    });
    expect(await h.domain.spaces.apply('one', frame)).toMatchObject({ ok: true, refused: [] });
    expect(await h.domain.spaces.apply('two', frame)).toMatchObject({
      ok: true,
      refused: [{ reason: 'capacity' }],
    });
  });

  it('waits for an older coalesced membership write before applying a remote delete', async () => {
    const h = domainHarness({ files: { 'projects.json': initial } });
    const write = atomicWrite.atomicWriteFile;
    let release: (() => void) | undefined;
    let heldWrite = false;
    const spy = vi.spyOn(atomicWrite, 'atomicWriteFile').mockImplementation((file, ...args) => {
      if (file === path.join(h.userData, 'sessions.json') && !heldWrite) {
        heldWrite = true;
        release = () => {
          release = undefined;
          write(file, ...args);
        };
        return;
      }
      return write(file, ...args);
    });
    try {
      await h.create({ projectId: 'local' });
      await vi.waitFor(() => expect(release).toBeDefined());
      const apply = h.domain.spaces.apply('peer', deleted);
      const finished = vi.fn();
      void apply.then(finished);
      await new Promise((resolve) => setImmediate(resolve));
      expect(finished).not.toHaveBeenCalled();
      expect(h.domain.snapshot().stores.projects.map((space) => space.id)).toEqual(['local']);
      release?.();
      await expect(apply).resolves.toMatchObject({ ok: true });
    } finally {
      release?.();
      spy.mockRestore();
    }
  });

  it('warns once while the local book exceeds the wire space cap', async () => {
    const projects = Array.from({ length: 501 }, (_, order) => ({
      id: `local-${order}`,
      name: 'Work',
      order,
    }));
    const h = domainHarness({
      files: { 'projects.json': JSON.stringify({ version: 1, projects }) },
    });
    expect(h.domain.spaces.frame('one')?.records).toHaveLength(500);
    expect(h.domain.spaces.frame('two')?.records).toHaveLength(500);
    expect(
      h.logs.filter((line) => line.includes('Only the first 500 spaces are shared')),
    ).toHaveLength(1);
    await h.call('projects.rename', { id: 'local-0', name: 'Renamed above the cap' });
    expect(h.domain.snapshot().stores.projects[0]?.name).toBe('Renamed above the cap');
    expect(
      h.logs.filter((line) => line.includes('Only the first 500 spaces are shared')),
    ).toHaveLength(1);
    await h.call('projects.delete', { id: 'local-500' });
    await h.call('projects.create', { name: 'Over the cap again' });
    expect(
      h.logs.filter((line) => line.includes('Only the first 500 spaces are shared')),
    ).toHaveLength(2);
  });

  it.each(['{corrupt', '{"version":999,"projects":[]}'])(
    'refuses a blocked project file %s',
    async (text) => {
      const h = domainHarness({ files: { 'projects.json': text } });
      expect(h.domain.spaces.frame('peer')).toBeNull();
      expect(await h.domain.spaces.apply('peer', deleted)).toEqual({ ok: false });
      expect(fs.readFileSync(path.join(h.userData, 'projects.json'), 'utf8')).toBe(text);
    },
  );

  it.each(['projects.json', 'projects.pre-sync.bak.json'])(
    'keeps the book and membership on a failed %s write',
    async (fail) => {
      const h = domainHarness({ files: { 'projects.json': initial } });
      const sessionId = await h.create({ projectId: 'local' });
      const write = atomicWrite.atomicWriteFileSync;
      const spy = vi
        .spyOn(atomicWrite, 'atomicWriteFileSync')
        .mockImplementation((file, ...args) => {
          if (file === path.join(h.userData, fail)) throw new Error('write unavailable');
          return write(file, ...args);
        });
      try {
        expect(await h.domain.spaces.apply('peer', deleted)).toEqual({ ok: false });
        expect(
          h.domain.snapshot().sessions.find((session) => session.id === sessionId)?.projectId,
        ).toBe('local');
        expect(h.domain.spaces.sharedOf('local')).toEqual({ sharedId: 'x', name: 'Work' });
        expect(fs.readFileSync(path.join(h.userData, 'projects.json'), 'utf8')).toBe(initial);
      } finally {
        spy.mockRestore();
      }
    },
  );
});
