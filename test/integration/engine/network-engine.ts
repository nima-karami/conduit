import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { createCloudCaller, requestAdmission } from '@conduit/protocol/network/cloud-caller';
import type { NetworkPeer } from '@conduit/protocol/network/peer';
import { createTestCloud } from '@conduit/test-support/network/test-cloud';
import type { Assignment } from '@conduit/workspace/conduit-mcp/policy-types';
import { NodeHcClient } from '@conduit/workspace/hc-client';
import { instanceNames } from '@conduit/workspace/instance-names';
import type { AgentDefinition } from '@conduit/workspace/types';
import { build } from 'esbuild';
import { expect, onTestFinished, vi } from 'vitest';
import { z } from 'zod';
import { FakeHc } from '../../../apps/engine/hc-client/testing/fake-hc';
import { createServices } from '../../../apps/engine/services';

const claude: AgentDefinition = {
  id: 'cli:claude',
  label: 'Claude',
  command: 'claude',
  args: [],
  icon: 'terminal',
  color: 'green',
  cwdStrategy: 'workspaceFolder',
};
const codex: AgentDefinition = {
  ...claude,
  id: 'cli:codex',
  label: 'Codex',
  command: 'codex',
};

type Cloud = Awaited<ReturnType<typeof createTestCloud>>;
/** The Engine services and their terminal fixture can connect to either Cloud fixture. */
export async function startNetworkEngine(
  origin: string,
  {
    listen = false,
    form = 'full',
    includeCodex = false,
    log = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    // Agents may open others without a person at the window.
    policy = { profileId: 'lead', onScreenOnly: false, exceptions: [] },
  }: {
    listen?: boolean;
    form?: 'full' | 'lite';
    includeCodex?: boolean;
    log?: Parameters<typeof createServices>[0]['log'];
    policy?: Assignment;
  } = {},
) {
  const userData = mkdtempSync(join(tmpdir(), 'engine-services-'));
  const serverDir = join(userData, 'server');
  const work = realpathSync(mkdtempSync(join(tmpdir(), 'engine-work-')));
  // Folders are checked in a process of their own, from its bundle.
  await build({
    entryPoints: ['apps/engine/workbench/folders/folder-process.ts'],
    outfile: join(serverDir, 'folder-process.js'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    logLevel: 'silent',
  });
  const fake = new FakeHc();
  const emit = vi.fn();
  const emitTo = vi.fn(async (_peer: object, _type: string, _data: unknown) => true);
  let stopEngine: (() => Promise<void>) | undefined;
  onTestFinished(async () => {
    try {
      await stopEngine?.();
    } finally {
      await fake.close();
      for (const dir of [userData, work]) rmSync(dir, { recursive: true, force: true });
    }
  });
  mkdirSync(join(userData, 'conduit-mcp'), { recursive: true });
  writeFileSync(
    join(userData, 'conduit-mcp', 'policy.json'),
    JSON.stringify({
      version: 1,
      profiles: [],
      overrides: [],
      migratedFrom: null,
      notes: { onScreenOnlyOffered: [] },
      assignments: [{ point: { kind: 'default' }, assignment: policy }],
    }),
  );
  function open() {
    const made = createServices({
      userData,
      names: instanceNames(userData, process.platform === 'win32' ? 'win32' : 'posix', tmpdir(), {
        home: userData,
        uid: 1000,
        runtimeDir: '',
      }),
      serverDir,
      platform: process.platform,
      e2e: true,
      appVersion: '9.9.9',
      logPath: join(userData, 'server.log'),
      form,
      env: { CONDUIT_CLOUD_ORIGIN: origin },
      homeDir: userData,
      hc: new NodeHcClient({ connect: () => fake.openClient(), log: () => {} }),
      startCore: async () => {},
      shim: { execPath: process.execPath, shimPath: join(userData, 'shim.cjs') },
      emit,
      emitTo,
      stopping: () => false,
      onHealth: () => {},
      log,
      detectShells: () => [
        { ...claude, id: 'shell:sh', label: 'sh', command: 'sh', icon: 'terminal' },
      ],
      detectClis: () => (includeCodex ? [claude, codex] : [claude]),
      resolveCommand: () => process.execPath,
      host: { listen },
    });
    return made;
  }
  let services = open();
  const peer = { subscribed: true };
  const call = (method: string, params: unknown) =>
    services.dispatch({ id: 1, method, params }, peer);
  let stopping: Promise<void> | undefined;
  const stop = () => (stopping ??= services.core.persist().finally(() => services.close()));
  stopEngine = stop;
  await services.core.start();

  return {
    work,
    fake,
    emit,
    emitTo,
    peer,
    call,
    stop,
    services: () => services,
    userData,
    async restart(meanwhile: () => unknown = () => {}) {
      await stop();
      await meanwhile();
      services = open();
      stopping = undefined;
      await services.core.start();
    },
  };
}

/** A whole engine with a pretend terminal core, and a test Cloud it can join. */
export async function startEngine({
  listen = false,
  form = 'full',
  beside,
  log,
}: {
  listen?: boolean;
  form?: 'full' | 'lite';
  beside?: { cloud: Cloud; owner: ReturnType<Cloud['person']> };
  log?: Parameters<typeof createServices>[0]['log'];
} = {}) {
  const cloud = beside?.cloud ?? (await createTestCloud());
  if (!beside) onTestFinished(() => cloud.close());
  const { origin } = cloud;
  const owner = beside?.owner ?? cloud.person('Owner');
  const runtime = await startNetworkEngine(origin, { listen, form, log });
  const { call } = runtime;
  /** An app or browser of its own, another device each time. */
  async function signIn(person = owner.id) {
    const client = await cloud.device(person, 'client');
    const publicCloud = createCloudCaller({ origin, token: async () => null });
    const admission = await requestAdmission(publicCloud, origin, client.keys);
    if (!admission.ok) throw Error(admission.error);
    const api = createCloudCaller({ origin, token: async () => admission.value.token });
    const directory = async () => {
      const answer = await api.call('GET directory');
      if (!answer.ok) throw Error(answer.error);
      return answer.value;
    };
    return { client, api, directory };
  }
  /** Signs the engine in for its owner and waits until the Cloud lists it. */
  async function join_(person?: string) {
    const { client, api, directory } = await signIn(person);
    const asked = z
      .object({ result: z.object({ value: z.object({ code: z.string() }) }) })
      .parse(await call('network.join', { origin }));
    const { code } = asked.result.value;
    const joined = await api.call('POST join/:code/connect', { params: { code }, body: {} });
    if (!joined.ok) throw Error(joined.error);
    const { machine } = joined.value;
    await vi.waitFor(
      async () => {
        const { machines } = await directory();
        if (!machines.some((m) => m.id === machine && 'online' in m && m.online))
          throw Error('The engine is not online yet');
      },
      { timeout: 15000, interval: 100 },
    );
    return { client, machine, directory };
  }
  return { ...runtime, cloud, owner, signIn, join: join_ };
}

export type Engine = Awaited<ReturnType<typeof startEngine>>;
export type NetworkEngine = Awaited<ReturnType<typeof startNetworkEngine>>;
export const soon = { timeout: 15000, interval: 50 };

export async function workbench(peer: NetworkPeer, machine: string) {
  await vi.waitFor(() => expect(peer.state()).toBe('online'), soon);
  const channel = await vi.waitFor(() => peer.open(machine, 'rpc', 'workbench'), soon);
  const messages: Record<string, unknown>[] = [];
  const replies: Record<string, unknown>[] = [];
  channel.onMessage((body) => {
    const received = JSON.parse(body);
    if (received.message) messages.push(received.message);
    else replies.push(received);
  });
  const closed = vi.fn();
  channel.onClose(closed);
  let last = 0;
  return {
    closed,
    messages,
    async ask(call: string, ...args: unknown[]) {
      const id = randomUUID();
      await channel.send(JSON.stringify({ id, call, args }));
      return vi.waitFor(() => {
        const reply = replies.find((r) => r.id === id);
        if (!reply) throw Error('No answer yet');
        return reply;
      }, soon);
    },
    post: (message: object) => channel.send(JSON.stringify({ post: message })),
    async start(message: object) {
      const requestId = ++last;
      await channel.send(JSON.stringify({ post: { type: 'openRepo', requestId, ...message } }));
      return vi.waitFor(() => {
        const answer = messages.find((m) => m.requestId === requestId);
        if (!answer) throw Error('No answer yet');
        return answer;
      }, soon);
    },
  };
}
/** An agent's own connection to the Conduit tools, with the token its terminal was given. */
export async function agentOf(e: NetworkEngine, agentId = claude.id) {
  const { result } = z
    .object({ result: z.object({ sessionId: z.string() }) })
    .parse(await e.call('sessions.create', { agentId, home: e.work }));
  await e.call('sessions.start', result);
  return connectAgent(e, result.sessionId);
}
/** Connects as the agent in this session, including after an Engine restart. */
export async function connectAgent(e: NetworkEngine, session: string) {
  const labels = z.object({ labels: z.object({ 'conduit.session': z.literal(session) }) });
  const env = await vi.waitFor(() => {
    const run = e.fake.calls.findLast(
      (c) => c.method === 'terminal.run' && labels.safeParse(c.params).success,
    );
    return z
      .object({
        env: z.object({ CONDUIT_SESSION_TOKEN: z.string(), CONDUIT_MCP_ENDPOINT: z.string() }),
      })
      .parse(run?.params).env;
  }, soon);
  const socket = connect(env.CONDUIT_MCP_ENDPOINT);
  onTestFinished(() => void socket.destroy());
  const lines: Record<string, unknown>[] = [];
  createInterface({ input: socket }).on('line', (line) => lines.push(JSON.parse(line)));
  const send = (value: object) => socket.write(`${JSON.stringify(value)}\n`);
  send({ conduit: 1, token: env.CONDUIT_SESSION_TOKEN });
  let last = 0;
  async function request(method: string, params: object = {}) {
    const id = ++last;
    send({ jsonrpc: '2.0', id, method, params });
    const { result } = await vi.waitFor(() => {
      const line = lines.find((l) => l.id === id);
      if (!line) throw Error('No answer yet');
      return line;
    }, soon);
    return result;
  }
  await request('initialize', { protocolVersion: '2025-06-18' });
  return {
    session,
    async tools() {
      const listed = z.object({ tools: z.array(z.object({ name: z.string() })) });
      return listed.parse(await request('tools/list')).tools.map((tool) => tool.name);
    },
    call: (name: string, args: object) => request('tools/call', { name, arguments: args }),
    told: () => lines.filter((l) => l.method === 'notifications/tools/list_changed').length,
  };
}
export const sessionsOf = (e: NetworkEngine) => e.services().core.snapshot().sessions;
export const runsOf = (e: NetworkEngine) =>
  e.fake.terminals.filter((t) => t.labels['conduit.session']).length;
