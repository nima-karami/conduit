import fs from 'node:fs';
import { createConnection, type Socket } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ServerAttention } from '../../../apps/engine/attention';
import { compose } from '../../../apps/engine/compose';
import {
  disposeHarnesses,
  harness as domainHarness,
} from '../../../apps/engine/domain/testing/fakes';
import { FakeHc } from '../../../apps/engine/hc-client/testing/fake-hc';
import { runServer } from '../../../apps/engine/main';
import { createServices, type Services, type ServicesOptions } from '../../../apps/engine/services';
import { serializeProjects } from '../../../apps/engine/sessions/project-store';
import { type Peer, PipeTransport, type RpcAnswer } from '../../../apps/engine/transport/pipe';
import * as hcCli from '../../../packages/runtime/hc-cli';
import * as atomicWrite from '../../../packages/workspace/atomic-write';
import { CONTROL_CHANNEL, FrameKind } from '../../../packages/workspace/contracts/frames';
import { HC_PINNED_VERSION } from '../../../packages/workspace/contracts/hc';
import type {
  ServerEvent,
  ServerEvents,
  SessionView,
} from '../../../packages/workspace/contracts/server-protocol';
import type { InstanceNames } from '../../../packages/workspace/contracts/session-identity';
import { NodeHcClient } from '../../../packages/workspace/hc-client';
import { serializeSessions } from '../../../packages/workspace/persistence';
import { instanceNames } from '../../../packages/workspace/runtime/instance-names';
import type { AgentDefinition } from '../../../packages/workspace/types';
import { onLines, writeJsonLine } from '../../helpers/line-socket';
import { allowPeerReset } from '../../helpers/peer-socket';
import { testTempDir } from '../../helpers/temp-roots';
import { testEndpoint } from '../../helpers/test-endpoint';

const SHELL: AgentDefinition = {
  id: 'test-shell',
  label: 'Shell',
  command: 'sh',
  args: [],
  icon: 'terminal',
  color: 'green',
  cwdStrategy: 'workspaceFolder',
};
const RETURN_SHELL = { ...SHELL, id: 'shell:sh' };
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
    serverDir: userData,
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
    emitTo: async (peer, type, data) => {
      sent.push({ type, data, peer });
      return true;
    },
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
 * counts the echo's quiet only from the CLI's first output (apps/engine/runtime/output-quiet.ts).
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

describe('compose: sessions return after terminal loss', () => {
  function holder(fake: FakeHc, instance: string) {
    fake.onCall('server.status', () => ({
      version: HC_PINNED_VERSION,
      pid: process.pid,
      live: 0,
      finished: 0,
      holder: { pid: process.pid, instance },
    }));
  }

  const options = { detectShells: () => [RETURN_SHELL] };
  const snapshot = (services: Services, id: string) =>
    services.core.snapshot().sessions.find((s) => s.id === id);
  const spawns = (fake: FakeHc) => fake.calls.filter((call) => call.method === 'terminal.run');
  const waitFor = { timeout: 8_000 };

  async function running() {
    const userData = testTempDir('sessions-return-');
    fs.writeFileSync(
      path.join(userData, 'server-settings.json'),
      JSON.stringify({ version: 1, settings: { autoRelaunchStale: true, restoreSessions: true } }),
    );
    const h = await harness(options, userData);
    holder(h.fake, 'original');
    await h.services.core.start();
    const id = await h.services.openSession(RETURN_SHELL.id, h.userData);
    expect(snapshot(h.services, id)?.status).toBe('running');
    await h.services.domain.persist();
    return { ...h, id };
  }

  const launchAgain = async (previous: Awaited<ReturnType<typeof running>>, instance: string) => {
    await previous.services.close();
    const next = await harness(options, previous.userData);
    if (instance === 'status error') {
      next.fake.onCall('server.status', () => {
        throw new Error('Status unavailable');
      });
    } else if (instance !== 'no holder') {
      holder(next.fake, instance);
    }
    await next.services.core.start();
    return next;
  };

  it.each(['replacement', 'status error'])(
    'restarts a persisted live session missing from the holder (%s)',
    async (instance) => {
      const previous = await running();
      const next = await launchAgain(previous, instance);
      await vi.waitFor(
        () => expect(snapshot(next.services, previous.id)?.status).toBe('running'),
        waitFor,
      );
      expect(spawns(next.fake)).toHaveLength(1);
    },
    10_000,
  );

  it('restarts a session whose holder disappears while the engine stays up', async () => {
    const h = await running();
    h.fake.terminals.splice(0);
    holder(h.fake, 'replacement');
    h.fake.disconnect();
    await vi.waitFor(() => expect(spawns(h.fake)).toHaveLength(2), waitFor);
    await vi.waitFor(() => expect(snapshot(h.services, h.id)?.status).toBe('running'));
  }, 10_000);

  it.each([
    ['exited', 'replacement', 'exited', true],
    ['exited', 'no holder', 'exited', true],
    ['exited', 'original', 'exited', false],
    ['signaled', 'replacement', 'stale', true],
  ] as const)(
    'handles %s before restarting with holder %s',
    async (reason, instance, expectedStatus, returns) => {
      const h = await running();
      const channel = h.fake.channels.at(-1);
      if (channel === undefined) throw new Error('Expected an attached terminal');
      h.fake.end(channel, { reason, exit_code: 0, signal: null });
      await vi.waitFor(() => expect(snapshot(h.services, h.id)?.status).toBe(expectedStatus));
      const next = await launchAgain(h, instance);
      if (returns) {
        await vi.waitFor(
          () => expect(snapshot(next.services, h.id)?.status).toBe('running'),
          waitFor,
        );
        expect(spawns(next.fake)).toHaveLength(1);
      } else {
        expect(spawns(next.fake)).toHaveLength(0);
        await vi.waitFor(() => {
          const state = JSON.parse(
            fs.readFileSync(path.join(h.userData, 'sessions-return.json'), 'utf8'),
          );
          expect(state).toMatchObject({ waiting: [], ended: {} });
        });
      }
    },
    10_000,
  );

  it('keeps an apparent natural exit pending until holder status can be read', async () => {
    const h = await running();
    const channel = h.fake.channels.at(-1);
    if (channel === undefined) throw new Error('Expected an attached terminal');
    h.fake.end(channel, { reason: 'exited', exit_code: 0, signal: null });
    await vi.waitFor(() => expect(snapshot(h.services, h.id)?.status).toBe('exited'));
    const next = await launchAgain(h, 'status error');
    const state = JSON.parse(
      fs.readFileSync(path.join(h.userData, 'sessions-return.json'), 'utf8'),
    );
    expect(state).toMatchObject({
      holder: 'original',
      waiting: [],
      ended: { [h.id]: expect.any(Number) },
    });

    holder(next.fake, 'replacement');
    next.fake.disconnect();
    await vi.waitFor(() => expect(snapshot(next.services, h.id)?.status).toBe('running'), waitFor);
    expect(spawns(next.fake)).toHaveLength(1);
  }, 10_000);

  it.each(['engine', 'direct'] as const)('suppresses recovery after %s stop-all', async (route) => {
    const h = await running();
    if (route === 'engine') {
      await h.services.core.beginStopping('stopAll');
    } else {
      await h.services.close();
      vi.spyOn(hcCli, 'hcClient').mockReturnValue(
        new NodeHcClient({ connect: () => h.fake.openClient(), log: () => {} }),
      );
      vi.spyOn(hcCli, 'stopCore').mockResolvedValue(undefined);
      expect((await runServer(['--user-data', h.userData, '--stop-all'])).code).toBe(0);
      expect(h.fake.calls.filter((call) => call.method === 'terminal.kill')).toHaveLength(1);
    }
    expect(fs.existsSync(path.join(h.userData, 'stopped-all.json'))).toBe(true);
    const next = await launchAgain(h, 'replacement');
    expect(snapshot(next.services, h.id)?.status).not.toBe('running');
    expect(spawns(next.fake)).toHaveLength(0);
    const state = JSON.parse(
      fs.readFileSync(path.join(h.userData, 'sessions-return.json'), 'utf8'),
    );
    expect(state.waiting).toEqual([]);
    expect(fs.existsSync(path.join(h.userData, 'stopped-all.json'))).toBe(false);
  });

  async function stoppedWithWaiting(version = 1) {
    const h = await running();
    await h.services.core.beginStopping('stopAll');
    await h.services.mcp.tokens.revoke({ sessionId: h.id });
    await h.services.close();
    const file = path.join(h.userData, 'sessions-return.json');
    fs.writeFileSync(file, JSON.stringify({ version, waiting: [h.id], holder: 'original' }));
    return { ...h, file, marker: path.join(h.userData, 'stopped-all.json') };
  }

  it('keeps revoked sessions out of recovery across two starts after stop-all', async () => {
    const previous = await stoppedWithWaiting();
    const next = await launchAgain(previous, 'original');
    expect(fs.existsSync(previous.marker)).toBe(false);
    expect(spawns(next.fake)).toHaveLength(0);
    const final = await launchAgain({ ...previous, services: next.services }, 'original');
    expect(snapshot(final.services, previous.id)?.status).toBe('stale');
    expect(JSON.parse(fs.readFileSync(previous.file, 'utf8')).waiting).toEqual([]);
    expect(spawns(final.fake)).toHaveLength(0);
  });

  it('keeps the stop-all note if the cleaned recovery file could not be saved', async () => {
    const previous = await stoppedWithWaiting();
    const write = atomicWrite.atomicWriteFileSync;
    vi.spyOn(atomicWrite, 'atomicWriteFileSync').mockImplementation((file, ...args) => {
      if (file === previous.file) throw new Error('Recovery file is unwritable');
      return write(file, ...args);
    });
    await launchAgain(previous, 'original');
    expect(fs.existsSync(previous.marker)).toBe(true);
    expect(JSON.parse(fs.readFileSync(previous.file, 'utf8')).waiting).toEqual([previous.id]);
  });

  it('consumes the stop-all note when the recovery file belongs to a newer version', async () => {
    const previous = await stoppedWithWaiting(2);
    const before = fs.readFileSync(previous.file, 'utf8');
    await launchAgain(previous, 'original');
    expect(fs.existsSync(previous.marker)).toBe(false);
    expect(fs.readFileSync(previous.file, 'utf8')).toBe(before);
  });

  it('recovers a new live session after a later save clears a retained stop-all note', async () => {
    const previous = await stoppedWithWaiting();
    let unwritable = true;
    const write = atomicWrite.atomicWriteFileSync;
    vi.spyOn(atomicWrite, 'atomicWriteFileSync').mockImplementation((file, ...args) => {
      if (unwritable && file === previous.file) throw new Error('Recovery file is unwritable');
      return write(file, ...args);
    });
    const next = await launchAgain(previous, 'original');
    expect(fs.existsSync(previous.marker)).toBe(true);
    unwritable = false;
    const id = await next.services.openSession(RETURN_SHELL.id, previous.userData);
    expect(fs.existsSync(previous.marker)).toBe(false);
    await next.services.domain.persist();

    const final = await launchAgain({ ...previous, services: next.services }, 'replacement');
    await vi.waitFor(() => expect(snapshot(final.services, id)?.status).toBe('running'), waitFor);
    expect(snapshot(final.services, previous.id)?.status).toBe('stale');
    expect(spawns(final.fake)).toHaveLength(1);
  }, 10_000);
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
    // Until then an echo counts as part of the first paint, and the delivery waits out its longest quiet.
    const painted = new Promise<void>((resolve) => {
      h.services.runtime.on((event) => event.type === 'paint' && resolve());
    });
    const sessionId = await h.services.openSession(SHELL.id, h.userData);
    await painted;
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
    // The next engine may find them gone and must not take them for lost.
    expect(fs.existsSync(path.join(h.userData, 'stopped-all.json'))).toBe(true);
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
    transport.emitTo(peers[2], 'term.show', { sessionId: 'view', data: 'before' });
    observer.send(3, 'ping');
    await vi.waitFor(() => expect(peers).toHaveLength(4));
    expect(events(observer)).toEqual([]);
    observer.send(4, 'events.subscribe');
    observer.send(5, 'ping');
    await vi.waitFor(() => expect(peers).toHaveLength(5));
    transport.emitTo(peers[2], 'term.show', { sessionId: 'view', data: 'after' });
    await vi.waitFor(() =>
      expect(events(observer)).toMatchObject([
        { type: 'term.show', data: { sessionId: 'view', data: 'after' } },
      ]),
    );
    expect(events(a)).not.toContainEqual(expect.objectContaining({ type: 'term.show' }));
    expect(events(b)).not.toContainEqual(expect.objectContaining({ type: 'term.show' }));
    a.socket.destroy();
    await vi.waitFor(() => expect(gone).toHaveLength(1));
    expect(peers).toContain(gone[0]);
  });
});

describe.sequential('compose: space rules and the project book', () => {
  const dirFor = () => testTempDir('compose-space-');
  const rpcResult = async <T>(services: Services, method: string, params: unknown): Promise<T> => {
    const a = await answer(services, method, params);
    if (!('result' in a)) {
      if ('error' in a && a.error instanceof Error) throw a.error;
      throw new Error(`${method} failed: ${JSON.stringify(a)}`);
    }
    return a.result as T;
  };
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

  it.each([false, true])(
    'a deleted space keeps no session, also when Conduit stopped between the two writes (%s)',
    async (betweenWrites) => {
      const dir = dirFor();
      const projectFile = path.join(dir, 'projects.json');
      const sessionsFile = path.join(dir, 'sessions.json');
      const first = await harness({}, dir);
      await first.services.core.start();
      const { id } = await rpcResult<{ id: string }>(first.services, 'projects.create', {
        name: 'Work',
      });
      const { sessionId } = await rpcResult<{ sessionId: string }>(
        first.services,
        'sessions.create',
        { agentId: SHELL.id, home: dir, projectId: id },
      );
      await first.services.core.persist();
      const atCommit = { projects: '', sessions: '' };
      const realWrite = atomicWrite.atomicWriteFileSync;
      const spy = vi
        .spyOn(atomicWrite, 'atomicWriteFileSync')
        .mockImplementation((file, ...args) => {
          if (file === projectFile) {
            atCommit.projects = fs.readFileSync(projectFile, 'utf8');
            atCommit.sessions = fs.readFileSync(sessionsFile, 'utf8');
          }
          return realWrite(file, ...args);
        });
      try {
        await rpcResult(first.services, 'projects.delete', { id });
      } finally {
        spy.mockRestore();
      }
      expect(atCommit.projects).toContain(id);
      expect(atCommit.sessions).toContain(sessionId);
      expect(atCommit.sessions).not.toContain(id);
      await first.services.close();
      if (betweenWrites) {
        fs.writeFileSync(projectFile, atCommit.projects);
        fs.writeFileSync(sessionsFile, atCommit.sessions);
      }
      const restarted = await harness({}, dir);
      await restarted.services.core.start();
      const { sessions, stores } = restarted.services.core.snapshot();
      expect(stores.projects.map((project) => project.id)).toEqual(betweenWrites ? [id] : []);
      const kept = sessions.find((session) => session.id === sessionId);
      expect(kept).toBeDefined();
      expect(kept?.projectId).toBeUndefined();
    },
  );
});

describe('domain space delete', () => {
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
  it('waits for an older coalesced membership write before deleting a space', async () => {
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
      const apply = h.call('projects.delete', { id: 'local' });
      const finished = vi.fn();
      void apply.then(finished);
      await new Promise((resolve) => setImmediate(resolve));
      expect(finished).not.toHaveBeenCalled();
      expect(h.domain.snapshot().stores.projects.map((space) => space.id)).toEqual(['local']);
      release?.();
      await apply;
      expect(h.domain.snapshot().stores.projects).toEqual([]);
    } finally {
      release?.();
      spy.mockRestore();
    }
  });
});
