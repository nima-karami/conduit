import { generateKeyPairSync, randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createConnection } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Duplex, PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { watchDir } from '../../electron/watch-dir';
import { disposeHarnesses, harness as domainHarness } from '../../server/domain/testing/fakes';
import { createLibraryServer } from '../../server/library/service';
import { writeServerSecret } from '../../server/lifecycle/server-secret';
import type { AuditEvent } from '../../server/network/audit-log';
import { handleMachineCall } from '../../server/network/c2';
import {
  type Identity,
  loadIdentity,
  setOwnerKey,
  signProof,
  verifyProof,
} from '../../server/network/identity';
import { createNetwork, type NetworkDeps, type NetworkService } from '../../server/network/index';
import * as linkConnections from '../../server/network/link-connection';
import * as linkManager from '../../server/network/link-manager';
import { openLinkStore } from '../../server/network/link-store';
import type { Machines } from '../../server/network/machines';
import { type LocalMonitorSession, snapshotFor } from '../../server/network/monitor-publisher';
import * as remoteAttention from '../../server/network/remote-attention';
import * as sshDialer from '../../server/network/ssh-dialer';
import { RpcFault } from '../../server/transport/pipe';
import { CONNECT_BUDGET_MS } from '../../src/conduit-mcp/machine-tools';
import { createRemotePolicy } from '../../src/conduit-mcp/remote-policy';
import type { McpNetworkPort, RemoteEntry } from '../../src/conduit-mcp/remote-routing';
import type { MessageRecord } from '../../src/conduit-mcp/types';
import {
  GUEST_CAPABILITIES,
  type HelloFrame,
  LINK_FEATURES,
  LINK_PROTOCOL,
  type LinkFrame,
  type LinkState,
  OWN_DEFAULT_CAPABILITIES,
  ROUTED_TOOLS,
} from '../../src/contracts/link-protocol';
import type { InviteAddress, NetworkState } from '../../src/contracts/network-state';
import type { ServerEventSink } from '../../src/contracts/server-ports';
import type { ServerEvents } from '../../src/contracts/server-protocol';
import type { TerminalRuntime } from '../../src/contracts/terminal-runtime';
import { controlDir, controlPathIn, personSshArgv } from '../../src/network/ssh-argv';
import {
  LINK_ENDPOINT_FILE,
  readServerVersion,
  SERVER_VERSION_FILE,
} from '../../src/server-secret';
import type { SessionCommand } from '../../src/types';
import { guestLinkRecord } from '../helpers/guest-link-record';
import { testTempDir } from '../helpers/temp-roots';

const quiet = { debug: () => undefined, warn: () => undefined, error: () => undefined };
const TEST_APP_VERSION = '9.8.7';
const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c();
});

/** What a test server's ports answer with: its ssh config, its sessions, and its observer and events. */
interface ServerOpts {
  config?: NetworkDeps['config'];
  emitConfigChanged?: NetworkDeps['emitConfigChanged'];
  applyHumanInput?: (sessionId: string, data: string) => boolean;
  now?: () => number;
  identity?: Identity;
  seedSsh?: boolean;
  seedOwner?: boolean;
  futureGuestStore?: boolean;
  beforeCreate?(dir: string): void;
  policySink?: () => ReturnType<typeof createRemotePolicy> | null;
  policySnapshot?: ReturnType<NetworkDeps['policyPorts']['b']['policyDoc']>;
  sshConfig?: () => string | null;
  sessions?: LocalMonitorSession[];
  ownerPresence?: NetworkDeps['monitor']['ownerPresence'];
  requests?: NetworkDeps['monitor']['requests'];
  log?: NetworkDeps['log'];
  spaceIds?: Set<string>;
  spaces?: NetworkDeps['spaces'];
  agents?: NetworkDeps['agents'];
  acceptedMinor?: number;
  dialedMinor?: number;
  observe?: TerminalRuntime['observe'];
  emitAttention?: (event: ServerEvents['remote.attention']) => void;
  sizeViewing?: NetworkDeps['sizeOwner']['viewing'];
  sizeLeft?: NetworkDeps['sizeOwner']['left'];
  sizeLeftEverywhere?: NetworkDeps['sizeOwner']['leftEverywhere'];
  emitTo?: (peer: object, ...event: Parameters<ServerEventSink>) => void;
}

it.each([
  { raw: '{corrupt', file: 'guest-links.corrupt.json' },
  { raw: '{"version":999,"links":[],"tombstones":[]}', file: 'guest-links.json' },
])('preserves unreadable guest partition bytes in $file', async ({ raw, file }) => {
  const { net, dir } = server('Ann', undefined, {
    beforeCreate(networkDir) {
      writeFileSync(join(networkDir, 'guest-links.json'), raw);
    },
  });
  await net.start();
  expect(readFileSync(join(dir, file), 'utf8')).toBe(raw);
});

it('refuses guest pairing when the corrupt guest partition could not be backed up', async () => {
  const opener = server('Ann', undefined, {
    beforeCreate(dir) {
      writeFileSync(join(dir, 'guest-links.json'), '{broken');
      writeFileSync(join(dir, 'guest-links.corrupt.json'), '{older');
    },
  });
  const joiner = server('Sam');
  await Promise.all([opener.net.start(), joiner.net.start()]);
  const invite = await call<{
    code: string[];
    inviteAddresses: InviteAddress[];
  }>(opener.net, 'pairing.start', { trust: 'guest' });
  await call(joiner.net, 'pairing.join', {
    code: invite.code.join(' '),
    addresses: invite.inviteAddresses,
    expectedTrust: 'guest',
  });
  await until(() => {
    const state = opener.net.state().pairing?.state;
    return state === 'confirm' || state === 'guest-store-unavailable';
  });
  expect(opener.net.state().pairing?.state).toBe('guest-store-unavailable');
  await until(() => joiner.net.state().pairing?.state === 'peer-guest-store-unavailable');
  expect(joiner.net.state().pairing?.state).toBe('peer-guest-store-unavailable');
  expect(readFileSync(join(opener.dir, 'guest-links.json'), 'utf8')).toBe('{broken');
  expect(readFileSync(join(opener.dir, 'guest-links.corrupt.json'), 'utf8')).toBe('{older');
});

function monitoredSession(sessionId: string, home: string): LocalMonitorSession {
  return {
    sessionId,
    spaceId: null,
    handle: sessionId,
    label: sessionId,
    agent: 'claude',
    presence: 'idle',
    messaging: 'connected',
    messageable: true,
    notices: 'typed',
    home,
    roots: [],
    attention: { attentionReason: null, completions: 0 },
    completions: 0,
    limit: null,
    status: 'running',
  };
}

it('reports the same OS-home restriction as the guest attachment sender', async () => {
  const homeSession = monitoredSession('home-session', homedir());
  const sessions = [homeSession];
  const { net, dir } = server('Ann', undefined, {
    sessions,
    beforeCreate(networkDir) {
      openLinkStore(join(networkDir, 'links.json'), { now: Date.now, log: quiet }).put(
        guestLinkRecord({ guestRole: 'joiner' }),
      );
    },
  });
  sessions.push(monitoredSession('project-session', dir));
  await net.start();
  expect(net.state().links[0]).toMatchObject({
    access: {
      guestAttachmentsBlockedAtHome: { 'home-session': true, 'project-session': false },
    },
  });
  const { linkId } = net.state().links[0];
  await expect(
    call(net, 'shares.setLabel', {
      linkId,
      sessionId: homeSession.sessionId,
      label: '\nUnprintable label',
    }),
  ).rejects.toMatchObject({ kind: 'invalid' });
});

it('preserves legacy guest rows while limiting new session rows to 64', async () => {
  const sessions = Array.from({ length: 101 }, (_, i) =>
    monitoredSession(`session-${i}`, homedir()),
  );
  const {
    spaceGrants: _spaceGrants,
    guestEffectiveSessionIds: _effective,
    ...legacy
  } = guestLinkRecord({ guestRole: 'joiner' });
  const { linkId } = legacy;
  const shares = sessions.slice(0, 100).map(({ sessionId }) => ({
    linkId,
    sessionId,
    createdAt: legacy.createdAt,
    label: sessionId,
    tasks: false,
  }));
  const { net, dir } = server('Ann', undefined, {
    sessions,
    beforeCreate(networkDir) {
      writeFileSync(
        join(networkDir, 'guest-links.json'),
        JSON.stringify({
          version: 2,
          links: [{ ...legacy, shares }],
          tombstones: [],
        }),
      );
    },
  });
  await net.start();
  expect(net.state().links[0]).toMatchObject({ trust: 'guest' });
  const rows = () => {
    const link = net.state().links[0];
    return link?.trust === 'guest' ? (link.access?.sessionRows ?? []) : [];
  };
  expect(rows()).toHaveLength(100);
  const setLevel = (sessionId: string) =>
    call(net, 'shares.setSessionLevel', { linkId, sessionId, level: 'tasks' });
  await setLevel('session-0');
  const reopened = openLinkStore(join(dir, 'links.json'), { now: Date.now, log: quiet }).get(
    legacy.machineId,
  );
  expect(reopened?.trust === 'guest' && reopened.shares).toHaveLength(100);
  await expect(setLevel('session-100')).rejects.toMatchObject({ kind: 'unavailable' });
  const turnOff = async (sessionId: string) => {
    await call(net, 'shares.setLabel', { linkId, sessionId, label: null });
    await call(net, 'shares.setSessionLevel', { linkId, level: 'none', sessionId });
  };
  await turnOff('session-0');
  await expect(setLevel('session-100')).rejects.toMatchObject({ kind: 'unavailable' });
  for (const { sessionId } of shares.slice(1, 36)) await turnOff(sessionId);
  expect(rows().filter(({ level }) => level === 'tasks' || level === 'message')).toHaveLength(64);
  await expect(setLevel('session-100')).rejects.toMatchObject({ kind: 'unavailable' });
  await turnOff('session-36');
  await setLevel('session-100');
  expect(rows().filter(({ level }) => level === 'tasks' || level === 'message')).toHaveLength(64);
});

it('refuses persisted guest return paths when startup reconciliation throws', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  cleanup.push(() => {
    vi.useRealTimers();
  });
  let reads = 0;
  const { net } = server('Ann', undefined, {
    get sessions() {
      if (reads++ === 0) throw new Error('monitor unavailable at startup');
      return [];
    },
    beforeCreate(dir) {
      openLinkStore(join(dir, 'links.json'), { now: Date.now, log: quiet }).put(
        guestLinkRecord({
          guestRole: 'joiner',
          shares: [{ sessionId: 'worker', level: 'message', label: null }],
          guestEffectiveSessionIds: ['worker'],
        }),
      );
    },
  });
  await net.start();
  expect(net.port().guestGeneration('m-aabbccdd', 'guest-fixture', 'worker')).toBeUndefined();
  net.localChanged();
  expect(net.port().guestGeneration('m-aabbccdd', 'guest-fixture', 'worker')).toBeUndefined();
  await vi.advanceTimersByTimeAsync(1000);
  expect(net.port().guestGeneration('m-aabbccdd', 'guest-fixture', 'worker')).toBe(1);
});

function seedSnapshotPeer(dir: string, machineId: string): void {
  openLinkStore(join(dir, 'links.json'), { now: Date.now, log: quiet }).addSsh({
    machineId,
    serverKey: 'fixture-key',
    name: 'Peer',
    ownerKey: null,
    ssh: { target: 'peer', node: 'node', mainJs: 'main', userData: 'data' },
  });
}

it('discards a queued snapshot from a closed connection and accepts the restarted peer sequence', async () => {
  const create = linkManager.createLinkManager;
  const machineId = 'm-00000001';
  let wire: Parameters<typeof create>[0] | undefined;
  let state: LinkState = 'up';
  const spy = vi.spyOn(linkManager, 'createLinkManager').mockImplementation((deps) => {
    wire = deps;
    const manager = create(deps);
    const views: typeof manager.views = () => [
      {
        machineId,
        linkId: 'link',
        trust: 'own',
        transport: 'ssh',
        state,
        name: 'Peer',
        since: '',
        revokedBy: null,
        editToken: '',
        addresses: [],
        capabilities: OWN_DEFAULT_CAPABILITIES,
        peerCapabilities: OWN_DEFAULT_CAPABILITIES,
        unsupported: [],
        fingerprint: '',
        lastActivity: null,
      },
    ];
    return { ...manager, views, messagingView: () => ({ ...views()[0], state: 'up' }) };
  });
  vi.useFakeTimers();
  try {
    const { net, states } = server('Local', undefined, {
      beforeCreate: (dir) => seedSnapshotPeer(dir, machineId),
    });
    if (!wire) throw new Error('Network did not create a link manager');
    const frame = (seq: number, youUnread = 0) => ({
      t: 'snapshot' as const,
      snapshot: {
        seq,
        sessions: [],
        requests: [],
        agents: [],
        ownerPresence: 'here' as const,
        youUnread,
      },
    });
    const seq = () => net.state().links[0]?.snapshot?.seq;
    wire.changed();
    wire.onFrame(machineId, frame(20), 'dialed');
    expect(seq()).toBe(20);
    wire.onFrame(machineId, frame(21), 'dialed');
    expect(seq()).toBe(20);

    state = 'down';
    wire.changed();
    expect(seq()).toBe(20);
    state = 'up';
    wire.changed();
    expect(seq()).toBe(20);
    await vi.advanceTimersByTimeAsync(250);
    expect(seq()).toBe(20);
    wire.onFrame(machineId, frame(1), 'dialed');
    await vi.advanceTimersByTimeAsync(250);
    expect(seq()).toBe(1);

    await vi.advanceTimersByTimeAsync(50);
    const onMcpDirectoryChange = vi.fn();
    net.port().onChange(onMcpDirectoryChange);
    states.length = 0;
    wire.onFrame(machineId, frame(4), 'dialed');
    await vi.advanceTimersByTimeAsync(300);
    expect(onMcpDirectoryChange).not.toHaveBeenCalled();
    expect(states).toHaveLength(0);

    wire.onFrame(machineId, frame(3, 1), 'dialed');
    await vi.advanceTimersByTimeAsync(300);
    expect(onMcpDirectoryChange).not.toHaveBeenCalled();
    expect(states).toHaveLength(0);

    wire.onFrame(machineId, frame(5, 1), 'dialed');
    await vi.advanceTimersByTimeAsync(300);
    expect(onMcpDirectoryChange).toHaveBeenCalledTimes(1);
    expect(states).toHaveLength(1);
    expect(states[0].links[0]?.snapshot).toMatchObject({ seq: 5, youUnread: 1 });
  } finally {
    vi.useRealTimers();
    spy.mockRestore();
  }
});

it('resets attention on down, up and replacement, cancels mute work, and forgets removed peers', async () => {
  const create = linkManager.createLinkManager;
  const machineId = 'm-00000001';
  const attention = { snapshot: vi.fn(), linkChanged: vi.fn(), forget: vi.fn(), muted: vi.fn() };
  const attentionSpy = vi
    .spyOn(remoteAttention, 'createRemoteAttention')
    .mockReturnValue(attention);
  let wire: Parameters<typeof create>[0] | undefined;
  let state: LinkState = 'up';
  let muted = false;
  let linked = true;
  const managerSpy = vi.spyOn(linkManager, 'createLinkManager').mockImplementation((deps) => {
    wire = deps;
    return {
      ...create(deps),
      views: () =>
        linked
          ? [
              {
                machineId,
                linkId: 'link',
                trust: 'own',
                transport: 'ssh',
                state,
                name: 'Peer',
                since: '',
                revokedBy: null,
                editToken: '',
                addresses: [],
                capabilities: OWN_DEFAULT_CAPABILITIES,
                peerCapabilities: { ...OWN_DEFAULT_CAPABILITIES, monitor: false },
                unsupported: [],
                fingerprint: '',
                lastActivity: null,
                ...(muted ? { alertsMuted: true as const } : {}),
              },
            ]
          : [],
    };
  });
  try {
    const { net } = server('Local', undefined, {
      beforeCreate: (dir) => seedSnapshotPeer(dir, machineId),
    });
    if (!wire) throw new Error('Network did not create a link manager');
    wire.changed();
    expect(attention.linkChanged).toHaveBeenCalledExactlyOnceWith(machineId);
    wire.onFrame(
      machineId,
      {
        t: 'snapshot',
        snapshot: {
          seq: 20,
          sessions: [],
          requests: [],
          agents: [],
          ownerPresence: 'here',
          youUnread: 0,
        },
      },
      'dialed',
    );
    state = 'down';
    wire.changed();
    expect(attention.linkChanged).toHaveBeenCalledTimes(2);
    state = 'up';
    wire.changed();
    expect(attention.linkChanged).toHaveBeenCalledTimes(3);
    expect(net.state().links[0]?.snapshot?.seq).toBe(20);
    wire.connectionReplaced(machineId, 'dialed', 'replacement');
    expect(attention.linkChanged).toHaveBeenCalledTimes(4);
    wire.connectionReplaced(machineId, 'accepted', 'replacement');
    expect(attention.linkChanged).toHaveBeenCalledTimes(4);
    wire.connectionReplaced(machineId, 'dialed', 'fallback');
    expect(attention.linkChanged).toHaveBeenCalledTimes(5);
    muted = true;
    wire.changed();
    expect(attention.muted).toHaveBeenCalledExactlyOnceWith(machineId);
    expect(attention.snapshot).not.toHaveBeenCalled();
    linked = false;
    wire.changed();
    expect(attention.forget).toHaveBeenCalledExactlyOnceWith(machineId);
  } finally {
    managerSpy.mockRestore();
    attentionSpy.mockRestore();
  }
});

it('reconciles persisted generations before starting link admission', async () => {
  const order: number[] = [];
  const create = linkManager.createLinkManager;
  let beforeAdmission: () => void = () => {};
  const spy = vi.spyOn(linkManager, 'createLinkManager').mockImplementation((deps) => {
    const manager = create(deps);
    return {
      ...manager,
      start() {
        beforeAdmission();
        manager.start();
      },
    };
  });
  try {
    const { net } = server('Ann', undefined, {
      beforeCreate(dir) {
        openLinkStore(join(dir, 'links.json'), { now: Date.now, log: quiet }).put(
          guestLinkRecord({
            guestRole: 'joiner',
            shares: [{ sessionId: 'worker', level: 'message', label: null }],
            guestEffectiveSessionIds: ['worker'],
          }),
        );
      },
    });
    beforeAdmission = () => {
      order.push(net.port().guestGeneration('m-aabbccdd', 'guest-fixture', 'worker') ?? -1);
    };
    await net.start();
    expect(order).toEqual([1]);
  } finally {
    spy.mockRestore();
  }
});

it('backs off guest reconciliation failures and logs only the first failure and recovery', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const error = vi.fn();
  const info = vi.fn();
  let broken = true;
  let reads = 0;
  try {
    const { net } = server('Ann', undefined, {
      log: { ...quiet, error, info },
      get sessions() {
        if (broken) {
          reads++;
          throw new Error('monitor unavailable');
        }
        return [];
      },
    });
    await net.start();
    expect(reads).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(reads).toBe(2);
    await vi.advanceTimersByTimeAsync(1999);
    expect(reads).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads).toBe(3);
    expect(
      error.mock.calls.filter(([text]) => text === 'Guest access could not be reconciled'),
    ).toHaveLength(1);
    broken = false;
    await vi.advanceTimersByTimeAsync(4000);
    expect(info).toHaveBeenCalledWith('Guest access changes saved after retry');
  } finally {
    vi.useRealTimers();
  }
});

it('restores a sleeping guest’s last directory on server startup', async () => {
  const machineId = 'm-aabbccdd';
  const { net } = server('Ann', undefined, {
    beforeCreate(dir) {
      openLinkStore(join(dir, 'links.json'), { now: Date.now, log: quiet }).put(
        guestLinkRecord({
          machineId,
          linkId: 'guest-restart',
          guestRole: 'joiner',
          guestDirectory: [{ handle: 'agent-1', label: 'Image maker', tasks: false }],
        }),
      );
    },
  });
  await net.start();
  expect(net.port().resolve(`you@${machineId}`)).toMatchObject({
    kind: 'remote',
    entry: { link: 'down' },
  });
  expect(net.port().resolve(`agent-1@${machineId}`)).toMatchObject({
    kind: 'remote',
    entry: { label: 'Image maker', link: 'down' },
  });
});

/**
 * The control dir the service picks for a test server, from the same inputs index.ts passes. On a
 * Mac the test's tmpdir userData is too long, so it is a /tmp fallback, not <userData>/ssh.
 */
function serviceControlDir(userData: string): string {
  const dir = controlDir({
    platform: process.platform,
    userData,
    tmpdir: tmpdir(),
    xdgRuntimeDir: process.env.XDG_RUNTIME_DIR,
    uid: process.getuid?.() ?? 0,
    instance: 'service-test',
    join,
  });
  if (dir === null) throw new Error(`no control dir fits for ${userData}`);
  return dir;
}

function server(name: string, endpointIn?: (root: string) => string, opts: ServerOpts = {}) {
  const root = testTempDir('conduit-net-');
  const dir = join(root, 'network');
  const loaded = loadIdentity(dir);
  if (loaded.kind === 'newer') throw new Error('unexpected');
  const identity = opts.seedOwner
    ? setOwnerKey(dir, loaded.identity, generateKeyPairSync('ed25519'))
    : (opts.identity ?? loaded.identity);
  if (opts.seedSsh) {
    openLinkStore(join(dir, 'links.json'), { now: Date.now, log: quiet }).addSsh({
      machineId: 'm-deadbeef',
      serverKey: 'ssh-peer-key',
      ownerKey: null,
      name: 'ssh-peer',
      ssh: null,
    });
  }
  if (opts.futureGuestStore)
    writeFileSync(join(dir, 'guest-links.json'), '{"version":999,"links":[],"tombstones":[]}');
  opts.beforeCreate?.(dir);
  const secret = writeServerSecret(root);
  const states: NetworkState[] = [];
  const opened: Array<{ command: SessionCommand; folder: string }> = [];
  const net = createNetwork({
    now: opts.now,
    config: opts.config,
    emitConfigChanged: opts.emitConfigChanged,
    dir,
    userData: root,
    instance: 'service-test',
    linkEndpoint: endpointIn ? endpointIn(root) : join(root, 'conduit-link.sock'),
    appVersion: TEST_APP_VERSION,
    secret: () => secret,
    identity,
    spaces: opts.spaces,
    agents: opts.agents,
    settings: () => ({ networkBindHost: '127.0.0.1', networkPort: 0, networkSelfName: name }),
    readSshConfig: opts.sshConfig ?? (() => null),
    sessionRoots: () => null,
    emit: (s) => states.push(s),
    log: opts.log ?? { ...quiet, info: () => undefined },
    observe: opts.observe ?? (async () => null),
    emitAttention: opts.emitAttention ?? (() => {}),
    emitTo: opts.emitTo ?? (() => {}),
    openCommandSession: async (command, folder) => {
      opened.push({ command, folder });
      return 'sess-needs-person';
    },
    bootstrap: {
      local: { version: TEST_APP_VERSION, linkMajor: 1, platform: 'linux', arch: 'x64' },
      runtime: { nodeExe: null, serverDir: root, hcExe: root, shimFile: root },
      noDownload: false,
    },
    sizeOwner: {
      viewing: opts.sizeViewing ?? (() => {}),
      left: opts.sizeLeft ?? (() => {}),
      leftEverywhere: opts.sizeLeftEverywhere ?? (() => {}),
      ownerOf: () => null,
    },
    drive: {
      applyHumanInput: opts.applyHumanInput ?? (() => false),
      reportSize: () => {},
      liveSession: () => opts.applyHumanInput !== undefined,
      agentExists: () => false,
      isDirectory: async () => false,
      openSession: async () => {
        throw new Error('drive is not exercised by this test');
      },
      closeSession: async () => {},
    },
    requestPorts: {
      b: {
        mirrorOf: () => [],
        hasEnded: () => false,
        onMirrorChange: () => () => {},
        applyRemoteAnswer: async () => ({
          ok: false,
          error: { code: 'refused', message: 'not wired in this fixture', retryable: false },
        }),
      },
      a: { apply: () => {}, setLinkState: () => {} },
    },
    policyPorts: {
      b: {
        policyDoc: () => opts.policySnapshot ?? null,
        onPolicyDocChange: () => () => {},
        applyRemotePolicy: () => ({
          ok: false,
          code: 'policy_unavailable',
          message: 'not wired in this fixture',
        }),
        revokeRemoteGrant: () => ({
          ok: false,
          code: 'policy_unavailable',
          message: 'not wired in this fixture',
        }),
      },
      a: opts.policySink ?? (() => null),
    },
    monitor: {
      sessions: () => opts.sessions ?? [],
      spaceIds: () => ({ ids: opts.spaceIds ?? new Set(), complete: true }),
      requests: opts.requests ?? (() => []),
      youUnread: () => 0,
      ownerPresence: opts.ownerPresence ?? (() => 'here'),
      agents: () => [],
    },
  });
  cleanup.push(() => net.stop());
  return { net, dir, states, opened };
}

async function call<T>(net: NetworkService, method: string, params: unknown = {}): Promise<T> {
  if (
    method === 'link.setCapability' &&
    typeof params === 'object' &&
    params !== null &&
    'machineId' in params &&
    !('expectedToken' in params)
  ) {
    const id = params.machineId;
    const token = net.state().links.find((link) => link.machineId === id)?.editToken;
    if (token) params = { ...params, expectedToken: token };
  }
  const answer = net.handle(method, params);
  if (answer === null) throw new Error(`not a network method: ${method}`);
  return (await answer) as T;
}

/**
 * Two services, A added over fake-ssh (A dials B; B's record for A is the inbound controller), with
 * the link up. The bridge is a stand-in: it writes the real preamble and pipes the same bytes.
 */
async function linkedOverSsh(
  bDelivered: string[],
  cleanup: Array<() => Promise<void> | void>,
  servers: {
    a?: ServerOpts;
    b?: ServerOpts;
    aDirectory?: McpNetworkPort['localDirectory'];
    bCall?: McpNetworkPort['callAsRemote'];
  } = {},
): Promise<{
  a: ReturnType<typeof server>;
  b: ReturnType<typeof server>;
  bId: string;
  bridge: string;
}> {
  const work = mkdtempSync(join(tmpdir(), 'ssh-add-'));
  cleanup.push(() => rmSync(work, { recursive: true, force: true }));
  const fakeSsh = join(process.cwd(), 'test', 'e2e', 'fixtures', 'fake-ssh.cjs');
  const wrapper = join(work, 'ssh');
  writeFileSync(wrapper, `#!/bin/sh\nexec '${process.execPath}' '${fakeSsh}' "$@"\n`);
  chmodSync(wrapper, 0o755);
  const bridge = join(work, 'bridge.cjs');
  writeFileSync(
    bridge,
    [
      "const fs = require('node:fs'); const net = require('node:net'); const path = require('node:path');",
      "const userData = process.argv[process.argv.indexOf('--user-data') + 1];",
      "const secret = fs.readFileSync(path.join(userData, 'server-secret'), 'utf8').trim();",
      "const body = Buffer.from(JSON.stringify({ t: 'bridge', v: 1, secret }));",
      'const pre = Buffer.alloc(4 + body.length); pre.writeUInt32BE(body.length, 0); body.copy(pre, 4);',
      "const sock = net.createConnection(path.join(userData, 'conduit-link.sock'), () => {",
      '  sock.write(pre); process.stdin.pipe(sock); sock.pipe(process.stdout);',
      '});',
      "sock.on('close', () => process.exit(0));",
      '',
    ].join('\n'),
  );
  vi.stubEnv('CONDUIT_SSH_PATH', wrapper);
  cleanup.push(() => {
    vi.unstubAllEnvs();
  });

  const a = server('net-a', undefined, servers.a);
  const b = server('net-b', undefined, servers.b);
  const mcp = (sink: string[]): McpNetworkPort => ({
    spaceRuleChanges: () => [],
    localDirectory: () => [],
    hasMessage: () => false,
    messageGuestLink: () => undefined,
    storedRecipients: vi.fn(() => undefined),
    readBlob: async () => undefined,
    threadExportedTo: () => false,
    wireThreadFor: (threadId: string) => threadId,
    deliverInbound: async (msg) => {
      sink.push(msg.body);
      return {
        appended: true,
        outcomes: msg.to.map((handle) => ({ handle, status: 'delivered' as const, reason: null })),
        attachments: [],
      };
    },
    setRemoteStatus: async () => {},
    onLocalStatus: () => () => {},
    youUnread: () => 0,
    ownerPresence: () => 'here',
    requestsSummary: () => [],
    callAsRemote: () => Promise.reject(new Error('not used by this test')),
    remoteRequests: () => ({ apply: () => false, setLinkState: () => {} }),
    mirrorOf: () => [],
    applyRemoteAnswer: async () => ({
      ok: false,
      reason: 'not_found',
      message: 'not used by this test',
    }),
    requestsHasEnded: () => false,
    onRequestsMirrorChange: () => () => {},
    policyDoc: () => ({ rev: 0, doc: { profiles: [], assignments: [] }, grants: [] }),
    onPolicyDocChange: () => () => {},
    applyRemotePolicy: () => ({
      ok: false,
      code: 'policy_unavailable',
      message: 'not used by this test',
    }),
    revokeRemoteGrant: () => ({ ok: false, code: 'not_found', message: 'not used by this test' }),
    remotePolicySink: () => ({
      apply: () => undefined,
      setLinkState: () => undefined,
      connectionReplaced: () => undefined,
    }),
  });
  a.net.setMcp({ ...mcp([]), ...(servers.aDirectory && { localDirectory: servers.aDirectory }) });
  b.net.setMcp({ ...mcp(bDelivered), ...(servers.bCall && { callAsRemote: servers.bCall }) });
  await a.net.start();
  await b.net.start();

  const added = await call<{ ok: boolean; machineId?: string }>(a.net, 'link.sshAdd', {
    ssh: {
      target: 'fake-target',
      node: process.execPath,
      mainJs: bridge,
      userData: join(b.dir, '..'),
    },
  });
  const bId = b.net.state().machineId;
  expect(added).toEqual({ ok: true, machineId: bId });
  await until(() => a.net.state().links.some((l) => l.machineId === bId && l.state === 'up'));
  return { a, b, bId, bridge };
}

async function until(check: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 20));
  }
}

const auditKinds = (dir: string) =>
  readFileSync(join(dir, 'audit.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l).kind);

function testStreamPair(): [Duplex, Duplex] {
  const a = new PassThrough();
  const b = new PassThrough();
  const end = (readable: PassThrough, writable: PassThrough) => {
    const stream = new Duplex({
      read() {
        readable.resume();
      },
      write(chunk: Buffer, _encoding, callback) {
        writable.write(chunk, callback);
      },
      final(callback) {
        writable.end(callback);
      },
      destroy(error, callback) {
        readable.destroy();
        writable.destroy();
        callback(error);
      },
    });
    readable.on('data', (chunk: Buffer) => {
      if (!stream.push(chunk)) readable.pause();
    });
    readable.on('end', () => stream.push(null));
    return stream;
  };
  return [end(a, b), end(b, a)];
}

function testHello(id: Identity): HelloFrame {
  return {
    t: 'hello',
    protocol: LINK_PROTOCOL,
    machineId: id.machineId,
    serverKey: id.serverKeyRaw.toString('base64'),
    ownerKey: null,
    selfName: 'peer',
    features: [...LINK_FEATURES],
    capabilities: { ...OWN_DEFAULT_CAPABILITIES },
    nonce: randomBytes(32).toString('base64'),
  };
}

async function signedPeer(
  stream: Duplex,
  id: Identity,
  frames: LinkFrame[],
  minor: number = LINK_PROTOCOL.minor,
) {
  const hello = { ...testHello(id), protocol: { major: LINK_PROTOCOL.major, minor } };
  if (!hello.nonce) throw new Error('missing nonce');
  const nonce = hello.nonce;
  const result = await linkConnections.openConnection(stream, {
    hello,
    now: Date.now,
    log: quiet,
    proof: {
      sign: (nonce, peer) => signProof(id, nonce, peer),
      verify: (peer, signature) =>
        verifyProof(peer.serverKey, signature, nonce, peer.machineId, id.machineId),
    },
  });
  if ('error' in result) throw new Error(`peer handshake: ${result.error}`);
  result.start({
    onMalformedMessage: () => undefined,
    onFrame: (frame) => frames.push(frame),
    onClose: () => undefined,
  });
  return result;
}

async function acceptedPeer(
  dir: string,
  peerIdentity: Identity,
  frames: LinkFrame[],
  minor?: number,
) {
  const socket = createConnection(join(dirname(dir), 'conduit-link.sock'));
  cleanup.push(() => {
    socket.destroy();
  });
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('error', reject);
  });
  const secret = readFileSync(join(dirname(dir), 'server-secret'), 'utf8').trim();
  const body = Buffer.from(JSON.stringify({ t: 'bridge', v: 1, secret }));
  const preamble = Buffer.alloc(4 + body.length);
  preamble.writeUInt32BE(body.length, 0);
  body.copy(preamble, 4);
  socket.write(preamble);
  return signedPeer(socket, peerIdentity, frames, minor);
}

async function mutualViewPeer(opts: ServerOpts = {}) {
  const peer = loadIdentity(testTempDir('mutual-view-peer-'));
  if (peer.kind === 'newer') throw new Error('unexpected peer identity');
  const id = peer.identity.machineId;
  const dials: Array<{ frames: LinkFrame[]; connection: ReturnType<typeof signedPeer> }> = [];
  const spy = vi.spyOn(sshDialer, 'createSshDial').mockImplementation(() => () => {
    const [near, far] = testStreamPair();
    const frames: LinkFrame[] = [];
    dials.push({ frames, connection: signedPeer(far, peer.identity, frames, opts.dialedMinor) });
    return { stream: near, failure: async () => null };
  });
  cleanup.push(() => spy.mockRestore());
  const local = server('local', undefined, opts);
  await local.net.start();
  const endpoint = { target: 'peer', node: 'node', mainJs: 'main', userData: 'data' };
  const dial = async () => {
    expect(await local.net.addSshPeer(endpoint)).toEqual({ ok: true, machineId: id });
    const current = dials.at(-1);
    if (!current) throw new Error('missing dialed fixture');
    return { frames: current.frames, connection: await current.connection };
  };
  const accept = async () => {
    const frames: LinkFrame[] = [];
    const connection = await acceptedPeer(local.dir, peer.identity, frames, opts.acceptedMinor);
    return { connection, frames };
  };
  const dialed = await dial();
  const accepted = await accept();
  // The controller's grant is visible only once the local manager has installed the accepted stream.
  await until(() =>
    local.net.state().links.some((link) => link.machineId === id && link.capabilities.drive),
  );
  return { local, id, dial, accept, dialed, accepted };
}

function configPorts(): NonNullable<NetworkDeps['config']> {
  return {
    settings: { remoteView: vi.fn(), setChecked: vi.fn() },
    files: { read: vi.fn(), write: vi.fn() },
    reloadAgents: vi.fn(),
    launchers: {
      list: vi.fn(() => ({ launchers: [], agents: [] })),
      addCustom: vi.fn(),
      removeCustom: vi.fn(),
      rescan: vi.fn(),
    },
    setup: { status: vi.fn(), plan: vi.fn(), apply: vi.fn() },
    rules: { view: vi.fn(), review: vi.fn(), saveAssignment: vi.fn() },
    activity: vi.fn(() => ({ rows: [], next: null, writable: true, error: null })),
  };
}

describe('network service over C2 calls', { timeout: 60_000 }, () => {
  it('reports the negotiated minor of an own link to C2', async () => {
    const { local, id } = await mutualViewPeer({ dialedMinor: 13 });
    expect(local.net.state().links.find((link) => link.machineId === id)).toMatchObject({
      trust: 'own',
      protocolMinor: 13,
    });
  });

  it('sends configuration over the dialed channel and serves it on the accepted channel', async () => {
    const config = configPorts();
    const emitConfigChanged = vi.fn();
    const { a, b, bId } = await linkedOverSsh([], cleanup, {
      a: { emitConfigChanged },
      b: { config },
    });
    const reply = await call(a.net, 'remote.config', {
      machineId: bId,
      op: { op: 'activity.get', query: {} },
    });
    expect(reply).toEqual({
      ok: true,
      result: {
        op: 'activity',
        page: { rows: [], next: null, writable: true, error: null },
      },
    });
    expect(config.activity).toHaveBeenCalledExactlyOnceWith({ limit: 100 });
    b.net.configChanged('launchers');
    b.net.configChanged('launchers');
    await until(() => emitConfigChanged.mock.calls.length > 0);
    expect(emitConfigChanged).toHaveBeenCalledExactlyOnceWith({
      machineId: bId,
      revs: { launchers: expect.any(String) },
    });
    expect(a.net.port()).not.toHaveProperty('config');
    expect(a.net.port()).not.toHaveProperty('configPort');
    await expect(
      call(b.net, 'remote.config', {
        machineId: a.net.state().machineId,
        op: { op: 'activity.get', query: {} },
      }),
    ).resolves.toMatchObject({ error: 'peer_unreachable' });
  });

  it('excludes a controller below the config minor even with a current dialed channel', async () => {
    const config = configPorts();
    const { local, accepted, id } = await mutualViewPeer({ config, acceptedMinor: 14 });
    expect(local.net.configControllers()).toEqual([]);
    const audit: AuditEvent[] = [];
    local.net.setAuditTap({ record: (event) => audit.push(event) });
    accepted.connection.send({ t: 'config.req', id: 'old', op: { op: 'activity.get', query: {} } });
    await until(() => audit.some((event) => event.kind === 'config.refused' && event.peer === id));
    expect(config.activity).not.toHaveBeenCalled();
    expect(accepted.frames.some(({ t }) => t === 'config.res' || t === 'config.changed')).toBe(
      false,
    );
  });

  it('refuses configuration arriving on a real own link’s dialed channel', async () => {
    const config = configPorts();
    const { local, id, dialed, accepted } = await mutualViewPeer({ config });
    const audit: AuditEvent[] = [];
    local.net.setAuditTap({ record: (event) => audit.push(event) });
    const req = {
      t: 'config.req' as const,
      id: 'wrong-channel',
      op: { op: 'activity.get' as const, query: {} },
    };
    dialed.connection.send(req);
    await until(() =>
      accepted.frames.some((frame) => frame.t === 'config.res' && frame.id === req.id),
    );
    expect(accepted.frames).toContainEqual(
      expect.objectContaining({
        t: 'config.res',
        id: req.id,
        ok: false,
        error: 'refused',
      }),
    );
    expect(config.activity).not.toHaveBeenCalled();
    expect(audit).toContainEqual(expect.objectContaining({ kind: 'config.refused', peer: id }));
    accepted.connection.send({ ...req, id: 'right-channel' });
    await until(() =>
      accepted.frames.some((frame) => frame.t === 'config.res' && frame.id === 'right-channel'),
    );
    expect(config.activity).toHaveBeenCalledExactlyOnceWith({ limit: 100 });
  });

  it('audits authenticated guest requests and sends change notifications only to the own controller', async () => {
    const config = configPorts();
    const recorded: { machineId: string; frame: LinkFrame }[] = [];
    const createManager = linkManager.createLinkManager;
    const managers: Parameters<typeof createManager>[0][] = [];
    let guestId: string;
    const managerSpy = vi.spyOn(linkManager, 'createLinkManager').mockImplementation((deps) => {
      managers.push(deps);
      const manager = createManager(deps);
      return {
        ...manager,
        channelState: (id, channel) =>
          id === guestId && channel === 'accepted' ? 'up' : manager.channelState(id, channel),
        peerMinor: (id, channel) =>
          id === guestId && channel === 'accepted'
            ? LINK_PROTOCOL.minor
            : manager.peerMinor(id, channel),
        send: (machineId, frame) => {
          recorded.push({ machineId, frame });
          return manager.send(machineId, frame);
        },
      };
    });
    cleanup.push(() => managerSpy.mockRestore());
    const fixture = await mutualViewPeer({ config, seedOwner: true });
    const a = fixture.local;
    const b = server('guest', undefined, { seedOwner: true });
    guestId = b.net.state().machineId;
    const open = linkConnections.openConnection;
    const guestConnections: Array<Exclude<Awaited<ReturnType<typeof open>>, { error: unknown }>> =
      [];
    const wireSpy = vi
      .spyOn(linkConnections, 'openConnection')
      .mockImplementation(async (stream, opts) => {
        const result = await open(stream, opts);
        if (!('error' in result) && opts.guest && opts.hello.machineId === guestId)
          guestConnections.push(result);
        return result;
      });
    cleanup.push(() => wireSpy.mockRestore());
    const audit: AuditEvent[] = [];
    a.net.setAuditTap({ record: (event) => audit.push(event) });
    await b.net.start();
    const invite = await call<{
      code: string[];
      pairingId: string;
      inviteAddresses: InviteAddress[];
    }>(a.net, 'pairing.start', { trust: 'guest' });
    const joined = await call<{ pairingId: string }>(b.net, 'pairing.join', {
      code: invite.code.join(' '),
      addresses: invite.inviteAddresses,
      expectedTrust: 'guest',
    });
    await until(() => [a, b].every(({ net }) => net.state().pairing?.state === 'confirm'));
    await call(a.net, 'pairing.confirm', { pairingId: invite.pairingId, peerName: 'Sam' });
    await call(b.net, 'pairing.confirm', { pairingId: joined.pairingId, peerName: 'Ann' });
    await until(
      () =>
        a.net.state().links.some((link) => link.machineId === guestId && link.state === 'up') &&
        b.net.state().links.some((link) => link.state === 'up'),
    );
    const wire = guestConnections.at(-1);
    if (!wire) throw new Error('Missing guest link');
    const req = {
      t: 'config.req' as const,
      id: 'guest-wire',
      op: { op: 'activity.get' as const, query: {} },
    };
    wire.send(req);
    await until(() =>
      audit.some((event) => event.kind === 'config.refused' && event.peer === guestId),
    );

    // Keep accepted-channel eligibility true at dispatch to test trust independently of direction.
    managers[0].onFrame(guestId, { ...req, id: 'guest-accepted' }, 'accepted');
    expect(recorded).toContainEqual({
      machineId: guestId,
      frame: expect.objectContaining({ t: 'config.res', id: 'guest-accepted', error: 'refused' }),
    });
    expect(config.activity).not.toHaveBeenCalled();
    expect(config.rules.view).not.toHaveBeenCalled();
    expect(
      audit.filter((event) => event.kind === 'config.refused' && event.peer === guestId),
    ).toHaveLength(1);

    a.net.configChanged('launchers');
    await until(() => fixture.accepted.frames.some((frame) => frame.t === 'config.changed'));
    expect(recorded.filter(({ frame }) => frame.t === 'config.changed')).toEqual([
      { machineId: fixture.id, frame: expect.objectContaining({ t: 'config.changed' }) },
    ]);
  });

  it('sends agent management only over the C2 control path and matches its reply', async () => {
    const { local, id, dialed, accepted } = await mutualViewPeer();
    for (const tool of ROUTED_TOOLS) {
      const before = dialed.frames.length;
      const pending = local.net.port().call(id, tool, {}, 'claude-1', new AbortController().signal);
      await until(() => dialed.frames.slice(before).some((frame) => frame.t === 'call'));
      const frame = dialed.frames.slice(before).find((item) => item.t === 'call');
      expect(frame).toMatchObject({ tool });
      if (frame?.t !== 'call') throw new Error('Missing routed tool call');
      dialed.connection.send({ t: 'call.result', id: frame.id, ok: true, result: {} });
      await expect(pending).resolves.toMatchObject({ ok: true });
    }
    expect([...dialed.frames, ...accepted.frames].some((frame) => frame.t === 'agent.req')).toBe(
      false,
    );
    const op = { op: 'rename', sessionId: 'agent-1', name: 'New name' };
    const reply = local.net.handle(
      'remote.agent',
      { machineId: id, requestId: 'attempt-1', op },
      {},
    );
    await until(() => dialed.frames.some((frame) => frame.t === 'agent.req'));
    expect(dialed.frames.find((frame) => frame.t === 'agent.req')).toEqual({
      t: 'agent.req',
      id: 'attempt-1',
      op,
    });
    expect(accepted.frames.some((frame) => frame.t === 'agent.req')).toBe(false);
    dialed.connection.send({ t: 'agent.res', id: 'attempt-1', ok: true, result: { op: 'rename' } });
    await expect(reply).resolves.toEqual({ ok: true, result: { op: 'rename' } });
  });

  it('rejects a dialed agent.req at the network dispatcher before running an operation', async () => {
    const create = linkManager.createLinkManager;
    let incoming: Parameters<typeof create>[0]['onFrame'] | undefined;
    const spy = vi.spyOn(linkManager, 'createLinkManager').mockImplementation((deps) => {
      incoming = deps.onFrame;
      return create(deps);
    });
    cleanup.push(() => spy.mockRestore());
    const domain = domainHarness();
    cleanup.push(disposeHarnesses);
    const sessionId = await domain.create({ name: 'Original' });
    const rename = vi.spyOn(domain.domain.agents, 'rename');
    const { local, id } = await mutualViewPeer({ agents: domain.domain.agents });
    const audit: AuditEvent[] = [];
    local.net.setAuditTap({ record: (event) => audit.push(event) });
    if (!incoming) throw new Error('Missing network dispatcher');
    incoming(
      id,
      { t: 'agent.req', id: 'wrong-lane', op: { op: 'rename', sessionId, name: 'Changed' } },
      'dialed',
    );
    expect(rename).not.toHaveBeenCalled();
    expect(audit).toContainEqual(expect.objectContaining({ kind: 'agent.refused', peer: id }));
  });

  it('answers a linked start refusal without creating a session, then starts once after confirmation', async () => {
    const domain = domainHarness({
      files: {
        'projects.json': JSON.stringify({
          version: 1,
          projects: [
            {
              id: 'local-work',
              name: 'Work',
              order: 0,
              sharedIds: ['shared-work'],
              stamp: { by: 'fixture', n: 1 },
              fresh: false,
            },
          ],
        }),
      },
    });
    cleanup.push(disposeHarnesses);
    domain.deps.placementRefusal = (_id, space, confirm) => {
      if (
        space !== 'local-work' ||
        (confirm.guests.join() === 'guest-1' && confirm.rules.join() === 'rule-1')
      )
        return null;
      return {
        reason: 'needs_confirmation',
        gains: [{ linkId: 'guest-1', name: 'Guest' }],
        rules: [{ key: 'rule-1', tool: 'close_session', effect: 'allow_starts' }],
      };
    };
    const { local, accepted, dialed } = await mutualViewPeer({
      agents: domain.domain.agents,
      spaces: domain.domain.spaces,
    });
    const audit: AuditEvent[] = [];
    local.net.setAuditTap({ record: (event) => audit.push(event) });
    const request = (guests: string[], rules: string[]) => ({
      t: 'agent.req' as const,
      id: 'start-1',
      op: {
        op: 'start' as const,
        agentId: 'sh',
        folder: domain.home,
        roots: [],
        name: 'Linked start',
        space: 'shared-work',
        brief: { kind: 'none' as const },
        confirm: { guests, rules },
      },
    });
    const replies = () => accepted.frames.filter((frame) => frame.t === 'agent.res');
    dialed.connection.send(request([], []));
    accepted.connection.send(request([], []));
    await until(() => replies().length === 1);
    expect(replies()[0]).toMatchObject({
      ok: false,
      error: 'needs_confirmation',
      confirm: { guests: ['Guest'], guestIds: ['guest-1'], rules: [{ key: 'rule-1' }] },
    });
    expect(domain.domain.snapshot().sessions).toEqual([]);
    expect(domain.calls).toEqual([]);
    accepted.connection.send(request(['guest-1'], ['rule-1']));
    await until(() => replies().length === 2);
    expect(replies()[1]).toMatchObject({ ok: true, result: { op: 'start' } });
    accepted.connection.send(request(['guest-1'], ['rule-1']));
    await until(() => replies().length === 3);
    expect(replies()[2]).toEqual(replies()[1]);
    expect(domain.domain.snapshot().sessions).toMatchObject([
      { name: 'Linked start', projectId: 'local-work', status: 'running' },
    ]);
    expect(audit.filter((event) => event.kind === 'agent.manage')).toHaveLength(1);
    expect(dialed.frames.some((frame) => frame.t === 'agent.res')).toBe(false);
  });

  it('uses one wire for space sync across both up channels of a mutual SSH link', async () => {
    const apply = vi.fn(async () => ({ ok: true as const, changes: [], refused: [] }));
    const fixture = await mutualViewPeer({
      spaces: {
        frame: () => ({ first: false, records: [] }),
        apply,
        sharedOf: () => null,
        localOf: () => null,
        onChange: () => () => {},
      },
    });
    await until(() => fixture.dialed.frames.some((frame) => frame.t === 'space.sync'));
    fixture.accepted.connection.send({
      t: 'space.sync',
      first: false,
      records: [
        {
          name: 'Remote',
          ids: ['remote'],
          stamp: { n: 1, by: 'peer' },
          fresh: false,
          deleted: false,
        },
      ],
    });
    await until(() => apply.mock.calls.length === 1);
    expect(
      [...fixture.dialed.frames, ...fixture.accepted.frames].filter(
        (frame) => frame.t === 'space.sync',
      ),
    ).toHaveLength(1);
  });

  it('checks the specific inbound channel minor even with a supported outbound channel', async () => {
    const apply = vi.fn(async () => ({ ok: true as const, changes: [], refused: [] }));
    const fixture = await mutualViewPeer({
      acceptedMinor: 13,
      spaces: {
        frame: () => ({ first: false, records: [] }),
        apply,
        sharedOf: () => null,
        localOf: () => null,
        onChange: () => () => {},
      },
    });
    const audit: AuditEvent[] = [];
    fixture.local.net.setAuditTap({ record: (event) => audit.push(event) });
    fixture.accepted.connection.send({ t: 'space.sync', first: true, records: [] });
    await until(() => audit.some((event) => event.kind === 'space.refused'));
    expect(audit.find((event) => event.kind === 'space.refused')).toMatchObject({
      detail: { reason: 'link-ineligible' },
    });
    expect(apply).not.toHaveBeenCalled();
  });

  it('audits a malformed authenticated space frame once per peer without applying it', async () => {
    const apply = vi.fn(async () => ({ ok: true as const, changes: [], refused: [] }));
    const fixture = await mutualViewPeer({
      spaces: {
        frame: () => ({ first: false, records: [] }),
        apply,
        sharedOf: () => null,
        localOf: () => null,
        onChange: () => () => {},
      },
    });
    const audit: AuditEvent[] = [];
    fixture.local.net.setAuditTap({ record: (event) => audit.push(event) });
    const malformed: LinkFrame = {
      t: 'space.sync',
      first: false,
      records: [
        { ids: [], name: 'Bad', stamp: { n: 1, by: 'peer' }, fresh: false, deleted: false },
      ],
    };
    fixture.accepted.connection.send(malformed);
    fixture.accepted.connection.send(malformed);
    fixture.accepted.connection.send({ t: 'space.sync', first: false, records: [] });
    await until(() => apply.mock.calls.length === 1);
    expect(audit.filter((event) => event.kind === 'space.refused')).toEqual([
      { kind: 'space.refused', peer: fixture.id, detail: { reason: 'malformed' } },
    ]);
  });

  it('resends the policy snapshot when a one-way controller replaces its accepted stream', async () => {
    const local = server('served', undefined, {
      policySnapshot: { rev: 7, doc: { profiles: [], assignments: [] }, grants: [] },
    });
    const peer = loadIdentity(testTempDir('replacement-controller-'));
    if (peer.kind === 'newer') throw new Error('unexpected peer identity');
    await local.net.start();
    const first: LinkFrame[] = [];
    const second: LinkFrame[] = [];
    await acceptedPeer(local.dir, peer.identity, first);
    await until(() => first.some((frame) => frame.t === 'policy.changed'));
    await acceptedPeer(local.dir, peer.identity, second);
    await until(() => second.some((frame) => frame.t === 'policy.changed'), 2_500);
    expect(second.filter((frame) => frame.t === 'policy.changed')).toEqual([
      { t: 'policy.changed', rev: 7, doc: { profiles: [], assignments: [] }, grants: [] },
    ]);
  });

  it('an accepted replacement releases old size ownership and can reopen the same view', async () => {
    const size = { cols: 90, rows: 25 };
    const sizeViewing = vi.fn();
    const sizeLeft = vi.fn();
    const sizeLeftEverywhere = vi.fn<NetworkDeps['sizeOwner']['leftEverywhere']>();
    const close = vi.fn();
    const sessionId = 'accepted-session';
    const fixture = await mutualViewPeer({
      sizeViewing,
      sizeLeft,
      sizeLeftEverywhere,
      observe: async () => ({ firstPaint: 'local paint', size, close }),
      sessions: [
        {
          sessionId,
          spaceId: null,
          handle: null,
          label: 'local',
          agent: 'echo',
          presence: 'idle',
          messaging: 'unavailable',
          messageable: false,
          notices: 'pull',
          home: '/work',
          roots: [],
          attention: { attentionReason: null, completions: 0 },
          completions: 0,
          limit: null,
          status: 'running',
        },
      ],
    });
    const open = { t: 'view.open', viewId: 'v_replacement', sessionId } as const;
    fixture.accepted.connection.send(open);
    await until(() => fixture.accepted.frames.some((frame) => frame.t === 'view.opened'));
    expect(sizeViewing).toHaveBeenCalledTimes(1);
    sizeLeftEverywhere.mockClear();

    const replacement = await fixture.accept();
    replacement.connection.send(open);
    await until(() =>
      replacement.frames.some((frame) => frame.t === 'view.opened' || frame.t === 'view.end'),
    );
    expect(replacement.frames).toContainEqual(
      expect.objectContaining({
        t: 'view.opened',
        viewId: open.viewId,
        size,
      }),
    );
    await vi.waitFor(() =>
      expect(fixture.accepted.frames).toContainEqual({ t: 'bye', reason: 'duplicate' }),
    );
    expect(close).toHaveBeenCalledTimes(1);
    expect(sizeLeft).toHaveBeenCalledWith(sessionId, {
      kind: 'link',
      machineId: fixture.id,
      viewId: open.viewId,
    });
    expect(sizeLeftEverywhere).toHaveBeenCalledTimes(1);
    expect(
      sizeLeftEverywhere.mock.calls[0]?.[0]({
        kind: 'link',
        machineId: fixture.id,
        viewId: null,
      }),
    ).toBe(true);
    expect(sizeViewing).toHaveBeenCalledTimes(2);
  });

  it('a dialed replacement reopens my views while the accepted connection remains up', async () => {
    const emitted = vi.fn();
    const fixture = await mutualViewPeer({ emitTo: emitted });
    const sessionId = 'dialed-session';
    const viewed = fixture.local.net.handle(
      'remote.attach',
      { machineId: fixture.id, sessionId },
      {},
    );
    if (!viewed) throw new Error('remote.attach missing');
    await until(() => fixture.dialed.frames.some((frame) => frame.t === 'view.open'));
    const open = fixture.dialed.frames.find((frame) => frame.t === 'view.open');
    if (open?.t !== 'view.open') throw new Error('missing view.open');
    fixture.dialed.connection.send({
      t: 'view.opened',
      viewId: open.viewId,
      firstPaint: '',
      size: { cols: 80, rows: 24 },
      windowsPty: null,
    });
    await viewed;
    const replacement = await fixture.dial();
    await vi.waitFor(() => expect(replacement.frames).toContainEqual(open), { timeout: 2_500 });
    expect(emitted).toHaveBeenCalledWith(
      expect.anything(),
      'remote.state',
      expect.objectContaining({
        viewId: open.viewId,
        state: 'resyncing',
      }),
    );
    expect(fixture.accepted.frames).not.toContainEqual(open);
  });

  it('invalidates native review on an authenticated same-state SSH replacement', async () => {
    let owner: ReturnType<typeof createRemotePolicy> | null = null;
    const dials: Array<{ peer: ReturnType<typeof signedPeer>; frames: LinkFrame[] }> = [];
    const peerDir = mkdtempSync(join(tmpdir(), 'conduit-peer-'));
    cleanup.push(() => rmSync(peerDir, { recursive: true, force: true }));
    const firstIdentity = loadIdentity(join(peerDir, 'first'));
    const secondIdentity = loadIdentity(join(peerDir, 'second'));
    if (firstIdentity.kind === 'newer' || secondIdentity.kind === 'newer')
      throw new Error('unexpected identity');
    const [peerIdentity, localIdentity] = [firstIdentity.identity, secondIdentity.identity].sort(
      (a, b) => a.machineId.localeCompare(b.machineId),
    );
    if (peerIdentity.machineId === localIdentity.machineId) throw new Error('duplicate identity');
    const spy = vi.spyOn(sshDialer, 'createSshDial').mockImplementation(() => () => {
      const [near, far] = testStreamPair();
      const frames: LinkFrame[] = [];
      dials.push({ peer: signedPeer(far, peerIdentity, frames), frames });
      return { stream: near, failure: async () => null };
    });
    cleanup.push(() => spy.mockRestore());
    const a = server('controller', undefined, {
      identity: localIdentity,
      policySink: () => owner,
      policySnapshot: { rev: 7, doc: { profiles: [], assignments: [] }, grants: [] },
    });
    let nextId = 0;
    const controller = createRemotePolicy({
      network: () => a.net.port(),
      draftsIo: { read: () => null, writeSync: () => true },
      now: Date.now,
      newId: () => `test-${++nextId}`,
      setTimer: () => null,
      clearTimer: () => undefined,
      warn: () => undefined,
    });
    owner = controller;
    await a.net.start();
    const endpoint = { target: 'test', node: 'node', mainJs: 'main', userData: 'data' };
    const added = await a.net.addSshPeer(endpoint);
    expect(added).toEqual({ ok: true, machineId: peerIdentity.machineId });
    const initial = dials[0];
    if (!initial) throw new Error('missing initial stream');
    const first = await initial.peer;
    const empty = { profiles: [], assignments: [] };
    first.send({ t: 'policy.changed', rev: 3, doc: empty, grants: [] });
    const id = peerIdentity.machineId;
    const ui = () => controller.ui((machine) => machine)[0];
    await until(() => ui()?.policy != null);
    const edit = {
      kind: 'assignment' as const,
      point: { kind: 'default' as const },
      assignment: {
        profileId: 'observer' as const,
        exceptions: [],
        onScreenOnly: false,
        applyNative: true,
      },
    };
    expect(owner.editFull(id, ui().policy.editToken, edit, true)).toEqual({
      ok: true,
    });
    await until(() => initial.frames.some((frame) => frame.t === 'policy.push'));
    const push = initial.frames.find((frame) => frame.t === 'policy.push');
    if (push?.t !== 'policy.push') throw new Error('missing push');
    const oldToken = ui().policy.editToken;
    const accepted = await acceptedPeer(a.dir, peerIdentity, []);
    const changed = {
      profiles: [],
      assignments: [
        {
          point: { kind: 'default' as const },
          assignment: {
            profileId: 'lead' as const,
            exceptions: [],
            onScreenOnly: false,
            applyNative: true,
          },
        },
      ],
    };
    accepted.send({ t: 'policy.changed', rev: 3, doc: changed, grants: [] });
    accepted.send({ t: 'policy.pushed', id: push.id, ok: true, rev: 4 });
    const directionRefusals = (): AuditEvent[] =>
      readFileSync(join(a.dir, 'audit.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as AuditEvent)
        .filter((event) => event.kind === 'link.refused' && event.detail?.reason === 'direction');
    await until(() => directionRefusals().length === 1);
    expect(directionRefusals()[0]?.peer).toBe(id);
    expect(ui().policy.editToken).toBe(oldToken);
    expect(ui().nativeReviewRequired).toBe(false);
    expect(ui().rev).toBe(3);

    const pendingFs = call(a.net, 'remote.fs.stat', {
      machineId: id,
      sessionId: 's1',
      path: '/work/item',
    }).catch((error: Error) => ({ error: error.message }));
    const pendingGit = call(a.net, 'remote.git', {
      machineId: id,
      sessionId: 's1',
      root: '/work',
      op: 'status',
      args: {},
    }).catch((error: Error) => ({ error: error.message }));
    await until(
      () =>
        initial.frames.some((frame) => frame.t === 'fs.req') &&
        initial.frames.some((frame) => frame.t === 'git.req'),
    );
    const fs = initial.frames.find((frame) => frame.t === 'fs.req');
    const git = initial.frames.find((frame) => frame.t === 'git.req');
    if (fs?.t !== 'fs.req' || git?.t !== 'git.req') throw new Error('missing outgoing requests');
    const acceptedFrames: LinkFrame[] = [];
    await acceptedPeer(a.dir, peerIdentity, acceptedFrames);
    await until(() => acceptedFrames.some((frame) => frame.t === 'policy.changed'));
    first.send({
      t: 'fs.res',
      id: fs.id,
      ok: true,
      result: { op: 'stat', kind: 'file', size: 4, mtimeMs: 5 },
    });
    first.send({
      t: 'git.res',
      id: git.id,
      ok: true,
      result: { op: 'status', root: '/work', snapshot: null },
    });
    expect(await pendingFs).toEqual({ kind: 'file', size: 4, mtimeMs: 5 });
    expect(await pendingGit).toMatchObject({ op: 'status', root: '/work', snapshot: null });

    expect(await a.net.addSshPeer(endpoint)).toEqual(added);
    const second = dials[1];
    if (!second) throw new Error('missing replacement stream');
    const replacement = await second.peer;
    replacement.send({ t: 'policy.changed', rev: 3, doc: changed, grants: [] });
    replacement.send({ t: 'policy.pushed', id: push.id, ok: true, rev: 4 });
    await until(() => ui().nativeReviewRequired);
    expect(ui().policy.editToken).not.toBe(oldToken);
    expect(owner.reapply(id, oldToken, true)).toEqual({
      ok: false,
      error: 'conflict',
    });
    expect(ui().rev).toBe(3);
    expect(ui().conflict?.assignments).toEqual(changed.assignments);
    expect(ui().status).not.toBe('applied');
    expect(second.frames.filter((frame) => frame.t === 'policy.push')).toHaveLength(0);
  });

  it('does not start a TLS listener for a persisted SSH-only link', async () => {
    const a = server('net-a', undefined, { seedSsh: true });
    await a.net.start();
    expect(a.net.state().links).toMatchObject([{ transport: 'ssh' }]);
    expect(a.net.state().listening).toEqual([]);
  });

  it('closes TLS when the only guest invite is cancelled', async () => {
    const { net } = server('net-a');
    await net.start();
    const invite = await call<{ pairingId: string }>(net, 'pairing.start', { trust: 'guest' });
    expect(net.state().listening).not.toHaveLength(0);
    expect(net.state().pendingInvite).toEqual(net.state().pairing);
    const inviteView = net.state().pendingInvite;
    await expect(
      call(net, 'pairing.join', {
        code: inviteView?.code?.join(' '),
        addresses: inviteView?.inviteAddresses,
        expectedTrust: 'guest',
      }),
    ).rejects.toMatchObject({
      kind: 'unavailable',
      message: 'You have an invite waiting. Cancel it first.',
    });
    expect(net.state().pendingInvite?.pairingId).toBe(invite.pairingId);
    expect(await call(net, 'pairing.start', { trust: 'guest' })).toMatchObject({
      pairingId: invite.pairingId,
    });
    await call(net, 'pairing.cancel', { pairingId: invite.pairingId });
    expect(net.state().listening).toEqual([]);
    expect(net.state().pendingInvite).toBeNull();
  });

  it.each([
    { offered: 'own', expected: 'guest' },
    { offered: 'guest', expected: undefined },
  ])(
    'refuses an invite with mismatched trust ($offered invite, $expected expectation)',
    async ({ offered, expected }) => {
      const { net: opener } = server('opener');
      const { net: joiner } = server('joiner');
      await Promise.all([opener.start(), joiner.start()]);
      const invite = await call<{ code: string[]; inviteAddresses: InviteAddress[] }>(
        opener,
        'pairing.start',
        {
          trust: offered,
        },
      );
      const { pairingId } = await call<{ pairingId: string }>(joiner, 'pairing.join', {
        code: invite.code.join(' '),
        addresses: invite.inviteAddresses,
        expectedTrust: expected,
      });
      await until(() => joiner.state().pairing?.state !== 'connecting');
      expect(joiner.state().pairing?.state).toBe(
        expected === 'guest' ? 'wrong-trust' : 'trust-conflict',
      );
      await call(joiner, 'pairing.confirm', { pairingId });
      expect(joiner.state().links).toEqual([]);
      expect(opener.state().links).toEqual([]);
    },
  );

  it('pairs separately owned guests, keeps the joiner dial-only, and refuses privileged operations', async () => {
    const a = server('net-a', undefined, { seedOwner: true });
    const b = server('net-b', undefined, { seedOwner: true });
    const identities = [a, b].map((s) => readFileSync(join(s.dir, 'identity.json'), 'utf8'));
    await Promise.all([a.net.start(), b.net.start()]);
    const start = () =>
      call<{ code: string[]; pairingId: string; inviteAddresses: InviteAddress[] }>(
        a.net,
        'pairing.start',
        { trust: 'guest' },
      );
    const joinInvite = (invite: Awaited<ReturnType<typeof start>>) =>
      call<{ pairingId: string }>(b.net, 'pairing.join', {
        code: invite.code.join(' '),
        addresses: [
          { pairingAddress: '127.0.0.1:1', linkAddress: '127.0.0.1:2' },
          ...invite.inviteAddresses,
        ],
        expectedTrust: 'guest',
      });
    const invite = await start();
    expect(a.net.state().pairing?.inviteAddresses).toEqual(invite.inviteAddresses);
    const joined = await joinInvite(invite);
    await until(() => [a, b].every((s) => s.net.state().pairing?.state === 'confirm'));
    const pa = a.net.state().pairing;
    const pb = b.net.state().pairing;
    expect(pa?.trust).toBe('guest');
    expect(pb?.trust).toBe('guest');
    expect(pa?.fingerprintWords).toEqual(pb?.fingerprintWords);
    expect(pa?.fingerprintWords).toHaveLength(3);
    expect(b.net.state().listening).toEqual([]);
    await expect(
      call(a.net, 'pairing.confirm', { pairingId: invite.pairingId }),
    ).rejects.toMatchObject({ kind: 'invalid' });
    for (const peerName of [' you ', 'Lead', 'Sam@home', 'Sam\nAnn'])
      await expect(
        call(a.net, 'pairing.confirm', { pairingId: invite.pairingId, peerName }),
      ).rejects.toMatchObject({ kind: 'invalid' });
    await call(a.net, 'pairing.confirm', { pairingId: invite.pairingId, peerName: 'Sam' });
    await call(b.net, 'pairing.confirm', { pairingId: joined.pairingId, peerName: 'Ann' });
    await until(() => [a, b].every((side) => side.net.state().links[0]?.state === 'up'));
    expect(a.net.state().links[0]).toMatchObject({ trust: 'guest', name: 'Sam' });
    expect(a.net.state().links[0]).not.toHaveProperty('protocolMinor');
    expect(b.net.state().links[0]).toMatchObject({
      trust: 'guest',
      name: 'Ann',
      addresses: [invite.inviteAddresses[0]?.linkAddress],
    });
    expect(b.net.state().listening).toEqual([]);
    const bId = b.net.state().machineId;
    expect(a.net.port().grantPeerEligible(bId)).toBe(false);
    for (const [i, side] of [a, b].entries()) {
      expect(readFileSync(join(side.dir, 'identity.json'), 'utf8')).toBe(identities[i]);
      const persisted = openLinkStore(join(side.dir, 'links.json'), { now: Date.now, log: quiet });
      expect(persisted.links()).toMatchObject([{ trust: 'guest', ownerTransfer: null }]);
      expect(side.net.state().links[0]).toMatchObject({
        capabilities: GUEST_CAPABILITIES,
        peerCapabilities: GUEST_CAPABILITIES,
        snapshot: null,
      });
    }
    await expect(
      call(a.net, 'link.setCapability', { machineId: bId, capability: 'monitor', on: true }),
    ).rejects.toMatchObject({ kind: 'refused' });
    await expect(
      call(a.net, 'remote.open', { machineId: bId, agentId: 'agent', folder: '/tmp' }),
    ).rejects.toMatchObject({ kind: 'capability_off' });

    await joinInvite(await start());
    await until(() => [a, b].every((side) => side.net.state().pairing?.state === 'already-linked'));
    expect(a.net.state().links[0]?.name).toBe('Sam');
    const firstLinkId = a.net.state().links[0]?.linkId;
    for (const name of ['you', 'Sam@home', 'Lead', '\u200b']) {
      await expect(
        call(a.net, 'link.renameGuest', { linkId: firstLinkId, name }),
      ).rejects.toMatchObject({ kind: 'invalid' });
    }
    await call(a.net, 'link.renameGuest', { linkId: firstLinkId, name: ' Ｓａｍ Ｔｗｏ ' });
    expect(a.net.state().links[0]?.name).toBe('Sam Two');
    expect(b.net.state().links[0]?.name).toBe('Ann');
    await call(a.net, 'link.remove', { linkId: firstLinkId });
    await until(() => b.net.state().links[0]?.revokedBy === 'peer');
    await call(b.net, 'link.remove', { linkId: firstLinkId });
    expect(b.net.state().links).toEqual([]);
    expect(readFileSync(join(b.dir, 'guest-links.json'), 'utf8')).toContain(String(firstLinkId));
    expect(readFileSync(join(a.dir, 'guest-links.json'), 'utf8')).toContain(String(firstLinkId));
    expect(a.net.state().listening).toEqual([]);
    const secondInvite = await start();
    const secondJoin = await joinInvite(secondInvite);
    await until(() => [a, b].every((side) => side.net.state().pairing?.state === 'confirm'));
    await call(a.net, 'pairing.confirm', { pairingId: secondInvite.pairingId, peerName: 'Sam' });
    await call(b.net, 'pairing.confirm', { pairingId: secondJoin.pairingId, peerName: 'Ann' });
    await until(() => [a, b].every((side) => side.net.state().links[0]?.state === 'up'));
    const secondLinkId = a.net.state().links[0]?.linkId;
    expect(secondLinkId).toBe(b.net.state().links[0]?.linkId);
    expect(secondLinkId).not.toBe(firstLinkId);
  });

  it('pairs two servers, links them own and up with a future guest file, then a revoke reaches the peer', async () => {
    const a = server('net-a', undefined, { futureGuestStore: true });
    const b = server('net-b');
    await a.net.start();
    const tapped: AuditEvent[] = [];
    b.net.setAuditTap({ record: (e) => tapped.push(e) });
    await b.net.start();
    const started = await call<{
      pairingId: string;
      code: string[];
      inviteAddresses: InviteAddress[];
    }>(a.net, 'pairing.start');
    const joined = await call<{ pairingId: string }>(b.net, 'pairing.join', {
      code: started.code.join(' '),
      addresses: started.inviteAddresses,
    });
    await until(() => a.net.state().pairing?.state === 'confirm');
    await until(() => b.net.state().pairing?.state === 'confirm');
    expect(a.net.state().pairing?.fingerprint).toBe(b.net.state().pairing?.fingerprint);
    await call(a.net, 'pairing.confirm', { pairingId: started.pairingId });
    await call(b.net, 'pairing.confirm', { pairingId: joined.pairingId });
    const linkTo = (s: NetworkService, id: string) =>
      s.state().links.find((l) => l.machineId === id);
    const aId = a.net.state().machineId;
    const bId = b.net.state().machineId;
    await until(() => linkTo(a.net, bId)?.state === 'up' && linkTo(b.net, aId)?.state === 'up');
    expect(linkTo(a.net, bId)?.name).toBe('net-b');
    expect(a.net.port().hasPeer(bId)).toBe(true);
    expect(a.net.port().grantPeerEligible(bId)).toBe(true);
    expect(a.net.port().grantPeerEligible('m-deadbeef')).toBe(false);
    let eligibilityChanges = 0;
    const stopEligibility = a.net.port().onGrantPeerEligibilityChange(() => {
      eligibilityChanges++;
    });
    expect(a.net.port().hasPeer('m-deadbeef')).toBe(false);
    expect(linkTo(b.net, aId)?.capabilities).toEqual({
      messaging: true,
      monitor: true,
      drive: false,
    });
    expect(b.net.state().listening.length).toBeGreaterThan(0);
    // The snapshot b pushed on up is the baseline; a capability change must push a fresh one.
    await until(() => linkTo(a.net, bId)?.snapshot != null);
    const seqBefore = linkTo(a.net, bId)?.snapshot?.seq ?? 0;
    const staleToken = linkTo(b.net, aId)?.editToken ?? '';
    await call(b.net, 'link.setCapability', { machineId: aId, capability: 'drive', on: true });
    await expect(
      call(b.net, 'link.setCapability', {
        machineId: aId,
        capability: 'drive',
        on: false,
        expectedToken: staleToken,
      }),
    ).rejects.toMatchObject({ kind: 'conflict' });
    expect(linkTo(b.net, aId)?.capabilities.drive).toBe(true);
    expect(() =>
      b.net.handle('link.setCapability', { machineId: aId, capability: 'drive', on: true }),
    ).toThrow('Expected expectedToken');
    await until(() => a.net.port().peerCapabilitiesOf(bId)?.drive === true);
    await until(() => (linkTo(a.net, bId)?.snapshot?.seq ?? 0) > seqBefore);
    expect(linkTo(a.net, bId)?.capabilities.monitor).toBe(true);
    await call(b.net, 'link.setCapability', { machineId: aId, capability: 'monitor', on: true });
    await until(() => a.net.port().peerCapabilitiesOf(bId)?.monitor === true);

    expect(eligibilityChanges).toBe(0);
    await call(b.net, 'link.revoke', { machineId: aId });
    await until(() => linkTo(a.net, bId)?.state === 'revoked');
    expect(linkTo(a.net, bId)?.revokedBy).toBe('peer');
    expect(a.net.port().hasPeer(bId)).toBe(false);
    expect(a.net.port().grantPeerEligible(bId)).toBe(false);
    expect(eligibilityChanges).toBe(1);
    stopEligibility();
    expect(auditKinds(b.dir)).toEqual(expect.arrayContaining(['pairing.linked', 'link.revoked']));
    expect(tapped.map((e) => e.kind)).toEqual(auditKinds(b.dir));
    expect(a.states.length).toBeGreaterThan(0);
  });

  it('refuses a link.sshBootstrap target that ssh would read as an option or a shell', async () => {
    // Checked at C2 with the same allowlist sshArgv uses, before any bootstrap or ssh runs.
    const a = server('net-a');
    for (const target of ['-oProxyCommand=x', 'a;rm -rf x', 'a b']) {
      await expect(call(a.net, 'link.sshBootstrap', { target })).rejects.toThrow(
        'Expected an ssh target',
      );
    }
    await expect(call(a.net, 'link.sshBootstrap', { target: '' })).rejects.toThrow(
      'Expected target',
    );
  });

  it('machines.openNeedsPerson refuses a non-target, then opens the pane on the dialer control dir', async () => {
    const a = server('net-a');
    await expect(
      call(a.net, 'machines.openNeedsPerson', { target: '-oProxyCommand=x' }),
    ).rejects.toThrow('Expected an ssh target');
    expect(a.opened).toEqual([]);

    const answer = await call<{ sessionId: string }>(a.net, 'machines.openNeedsPerson', {
      target: 'fake',
    });
    expect(answer).toEqual({ sessionId: 'sess-needs-person' });
    expect(a.opened).toHaveLength(1);
    const [{ command, folder }] = a.opened;
    // The pane must share the dialer's control dir, or its master is not reused.
    const controlPath = controlPathIn(serviceControlDir(dirname(a.dir)), join);
    const argv = personSshArgv({ target: 'fake', controlPath });
    if (!Array.isArray(argv)) throw new Error('expected an argv');
    expect(command).toEqual({ command: process.env.CONDUIT_SSH_PATH || 'ssh', args: argv });
    expect(folder).toBe(homedir());
  });

  it('rejects bad parameters at the boundary', async () => {
    const a = server('net-a');
    await expect(
      call(a.net, 'pairing.join', {
        code: 'x',
        addresses: [{ pairingAddress: 'nope', linkAddress: 'nope' }],
      }),
    ).rejects.toThrow('Expected host:port');
    await expect(
      call(a.net, 'pairing.join', {
        code: 'not three words',
        addresses: [{ pairingAddress: '127.0.0.1:1', linkAddress: '127.0.0.1:2' }],
      }),
    ).rejects.toThrow('three pairing words');
    await expect(call(a.net, 'link.revoke', { machineId: 'm-00000000' })).rejects.toThrow(
      'No link',
    );
    await expect(
      call(a.net, 'link.setCapability', {
        machineId: 'm-00000000',
        capability: 'orchestrate',
        on: true,
      }),
    ).rejects.toThrow('Expected capability');
    // Every ssh field must be a non-empty string: a missing one never reaches the dialer.
    await expect(
      call(a.net, 'link.sshAdd', { ssh: { target: 'fake', node: '', mainJs: 'm', userData: 'u' } }),
    ).rejects.toThrow('Expected node');
    await expect(call(a.net, 'link.sshAdd', { ssh: { target: 'fake' } })).rejects.toThrow(
      'Expected node',
    );
    expect(a.net.handle('sessions.list', {})).toBeNull();
  });

  it('owner key: the first-ever link generates one and both servers persist it', async () => {
    const a = server('net-a');
    const b = server('net-b');
    await a.net.start();
    await b.net.start();
    const started = await call<{
      pairingId: string;
      code: string[];
      inviteAddresses: InviteAddress[];
    }>(a.net, 'pairing.start');
    const joined = await call<{ pairingId: string }>(b.net, 'pairing.join', {
      code: started.code.join(' '),
      addresses: started.inviteAddresses,
    });
    await until(() => [a, b].every(({ net }) => net.state().pairing?.state === 'confirm'));
    await call(a.net, 'pairing.confirm', { pairingId: started.pairingId });
    await call(b.net, 'pairing.confirm', { pairingId: joined.pairingId });
    await until(
      () => a.net.state().pairing?.state === 'done' && b.net.state().pairing?.state === 'done',
    );
    const ownerOf = (dir: string) => {
      const r = loadIdentity(dir);
      if (r.kind === 'newer') throw new Error('unexpected');
      return r.identity.ownerKey?.publicKey
        .export({ type: 'spki', format: 'der' })
        .toString('base64');
    };
    expect(ownerOf(a.dir)).toBeDefined();
    // The joiner gets the private key over the first verified link, not during pairing.
    await until(() => ownerOf(b.dir) !== undefined);
    expect(ownerOf(b.dir)).toBe(ownerOf(a.dir));
  });

  // The composer's dialer is the real one: CONDUIT_SSH_PATH is read at construction, so the wrapper
  // is set before the server is built. The remote "bridge" is a script that refuses, which proves
  // the whole chain (env, spawn, fake-ssh, remote command, classification) without a real sshd.
  it.skipIf(process.platform === 'win32')('createNetwork wires a working sshDial', async () => {
    const work = mkdtempSync(join(tmpdir(), 'ssh-wire-'));
    cleanup.push(() => rmSync(work, { recursive: true, force: true }));
    const fakeSsh = join(process.cwd(), 'test', 'e2e', 'fixtures', 'fake-ssh.cjs');
    const wrapper = join(work, 'ssh');
    writeFileSync(wrapper, `#!/bin/sh\nexec '${process.execPath}' '${fakeSsh}' "$@"\n`);
    chmodSync(wrapper, 0o755);
    const remoteMain = join(work, 'bridge.cjs');
    writeFileSync(
      remoteMain,
      "process.stderr.write('conduit-bridge: no_server\\n'); process.exit(3);\n",
    );
    vi.stubEnv('CONDUIT_SSH_PATH', wrapper);
    cleanup.push(() => {
      vi.unstubAllEnvs();
    });

    const a = server('net-a');
    await a.net.start();
    const userData = join(a.dir, '..');
    const result = await a.net.addSshPeer({
      target: 'fake-target',
      node: process.execPath,
      mainJs: remoteMain,
      userData,
    });
    expect(result).toEqual({ ok: false, error: { code: 'bridge_no_server' } });
    // The dial created the control dir controlDir() chose.
    expect(existsSync(serviceControlDir(userData))).toBe(true);
  });

  it('a stale record from a crashed run is dropped before the endpoint listens', async () => {
    // The endpoint sits in a missing directory, so its listen fails and the record must not survive.
    const a = server('net-a', (root) => join(root, 'missing-dir', 'conduit-link.sock'));
    const userData = join(a.dir, '..');
    writeFileSync(join(userData, LINK_ENDPOINT_FILE), join(userData, 'squatter.sock'));
    await a.net.start();
    expect(existsSync(join(userData, LINK_ENDPOINT_FILE))).toBe(false);
  });

  it.skipIf(process.platform === 'win32')(
    'records the server version and link major on start, 0600, and removes it on stop',
    async () => {
      const a = server('net-a');
      const userData = join(a.dir, '..');
      await a.net.start();
      const file = join(userData, SERVER_VERSION_FILE);
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(readServerVersion(userData)).toEqual({
        version: TEST_APP_VERSION,
        linkMajor: LINK_PROTOCOL.major,
      });
      await a.net.stop();
      expect(existsSync(file)).toBe(false);
    },
  );

  it('records the link endpoint on start and removes the record on stop', async () => {
    const a = server('net-a');
    const userData = join(a.dir, '..');
    await a.net.start();
    // The bridge reads this record; a name it derived itself could differ under sshd's environment.
    expect(readFileSync(join(userData, LINK_ENDPOINT_FILE), 'utf8')).toBe(
      join(userData, 'conduit-link.sock'),
    );
    await a.net.stop();
    expect(existsSync(join(userData, LINK_ENDPOINT_FILE))).toBe(false);
  });

  // The bridge is a stand-in here: the real --link-stdio path is the e2e's, and this test can't run TS.
  // It writes the same preamble and pipes the same bytes, so the composed ssh path is what's proven.
  it.skipIf(process.platform === 'win32')(
    'link.sshAdd links two services over fake-ssh and delivers a message',
    async () => {
      const delivered: string[] = [];
      const { a, bId } = await linkedOverSsh(delivered, cleanup);
      const linkA = (await call<NetworkState>(a.net, 'link.list')).links.find(
        (l) => l.machineId === bId,
      );
      expect(linkA?.transport).toBe('ssh');

      const message: MessageRecord = {
        messageId: 'm_abcdefghijklmnop',
        threadId: 't_abcdefghijklmnop',
        from: 'agent-1',
        to: ['agent-2'],
        subject: 'hi',
        kind: 'inform',
        priority: 'normal',
        sentAt: '2026-01-01T00:00:00Z',
        body: 'over ssh',
        attachments: [],
      };
      const recipient = { handle: 'agent-2', address: `agent-2@${bId}`, machineId: bId };
      a.net.port().enqueue(message, [recipient as RemoteEntry]);
      await until(() => delivered.includes('over ssh'));
      expect(delivered).toEqual(['over ssh']);
    },
  );
});

describe('machines C2 methods', () => {
  /** Stub Machines: every method records its arguments and answers as the real one would. */
  /** A pane opener no test here may reach: a call that opens one fails the test loudly. */
  const noSetupPane = async (): Promise<string> => {
    throw new Error('no setup pane expected');
  };

  function stubMachines(connect: Machines['connect'] = () => new Promise(() => undefined)) {
    const seen: string[] = [];
    const machines: Machines = {
      list: () => [],
      connect,
      disconnect: async (machine) => {
        seen.push(`disconnect ${machine}`);
        return { ok: true, value: { machine, state: 'down' } };
      },
      rename: (machineId, name) => {
        seen.push(`rename ${machineId} ${name}`);
      },
      remove: (machineId) => {
        seen.push(`remove ${machineId}`);
      },
      setMode: (machineId, mode) => {
        seen.push(`setMode ${machineId} ${mode}`);
      },
      probeAgents: async (machineId) => {
        seen.push(`probeAgents ${machineId}`);
        return { agents: ['claude'] };
      },
    };
    return { machines, seen };
  }

  it('machines.sshHosts lists the Host aliases of the ssh config, and no config means none', async () => {
    const withConfig = server('net-a', undefined, {
      sshConfig: () => 'Host build\nHost *\nhost=staging\n',
    });
    expect(await call(withConfig.net, 'machines.sshHosts', {})).toEqual({
      hosts: ['build', 'staging'],
    });
    const without = server('net-b');
    expect(await call(without.net, 'machines.sshHosts', {})).toEqual({ hosts: [] });
  });

  it('every machines.* method refuses a bad parameter as invalid, before any work', async () => {
    const { machines, seen } = stubMachines();
    const d = { machines, sshHosts: () => [], openSetupPane: noSetupPane };
    const bad: Array<[string, unknown]> = [
      ['machines.connect', { machine: 3 }],
      ['machines.connect', {}],
      ['machines.disconnect', { machine: '' }],
      ['machines.rename', { machineId: 'm-1', name: 5 }],
      ['machines.rename', { machineId: 1, name: 'x' }],
      ['machines.remove', { machineId: null }],
    ];
    for (const [method, params] of bad) {
      expect(() => handleMachineCall(method, params, d)).toThrow(RpcFault);
    }
    expect(seen).toEqual([]);
  });

  it('machines.connect gives the connect a signal that aborts at the MCP connect budget', async () => {
    vi.useFakeTimers();
    try {
      const signals: AbortSignal[] = [];
      const { machines } = stubMachines((_machine, signal) => {
        signals.push(signal);
        return new Promise(() => undefined);
      });
      void handleMachineCall(
        'machines.connect',
        { machine: 'build' },
        { machines, sshHosts: () => [], openSetupPane: noSetupPane },
      );
      expect(signals).toHaveLength(1);
      const [signal] = signals;
      vi.advanceTimersByTime(CONNECT_BUDGET_MS - 1);
      expect(signal?.aborted).toBe(false);
      vi.advanceTimersByTime(1);
      expect(signal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('machines.setMode, machines.openSetupPane and machines.probeAgents pass their parameters on', async () => {
    const { machines, seen } = stubMachines();
    const panes: string[] = [];
    const d = {
      machines,
      sshHosts: () => [],
      openSetupPane: async (machineId: string, cli: string, step: string) => {
        panes.push(`${machineId} ${cli} ${step}`);
        return 'sess-setup';
      },
    };
    expect(
      await handleMachineCall('machines.setMode', { machineId: 'm-1', mode: 'light' }, d),
    ).toEqual({});
    expect(
      await handleMachineCall(
        'machines.openSetupPane',
        { machineId: 'm-1', cli: 'codex', step: 'login' },
        d,
      ),
    ).toEqual({ sessionId: 'sess-setup' });
    expect(await handleMachineCall('machines.probeAgents', { machineId: 'm-1' }, d)).toEqual({
      agents: ['claude'],
    });
    expect(seen).toEqual(['setMode m-1 light', 'probeAgents m-1']);
    expect(panes).toEqual(['m-1 codex login']);
  });

  it('machines.setMode, machines.openSetupPane and machines.probeAgents refuse a bad parameter as invalid, before any work', () => {
    const { machines, seen } = stubMachines();
    const opened: string[] = [];
    const d = {
      machines,
      sshHosts: () => [],
      openSetupPane: async () => {
        opened.push('pane');
        return 'x';
      },
    };
    const bad: Array<[string, unknown]> = [
      ['machines.setMode', { machineId: 'm-1', mode: 'offline' }],
      ['machines.setMode', { machineId: 'm-1' }],
      ['machines.setMode', { machineId: 1, mode: 'full' }],
      ['machines.openSetupPane', { machineId: 'm-1', cli: 'vim', step: 'install' }],
      ['machines.openSetupPane', { machineId: 'm-1', cli: 'claude', step: 'uninstall' }],
      ['machines.openSetupPane', { machineId: 'm-1', cli: 'claude' }],
      ['machines.probeAgents', {}],
      ['machines.probeAgents', { machineId: '' }],
    ];
    for (const [method, params] of bad) {
      expect(() => handleMachineCall(method, params, d), method).toThrow(RpcFault);
    }
    expect(seen).toEqual([]);
    expect(opened).toEqual([]);
  });

  it('machines.setMode, machines.openSetupPane and machines.probeAgents on an unknown machine are not_found over the wire', async () => {
    const a = server('net-a');
    await expect(
      call(a.net, 'machines.setMode', { machineId: 'm-0000ffff', mode: 'light' }),
    ).rejects.toThrow('No machine');
    await expect(
      call(a.net, 'machines.openSetupPane', {
        machineId: 'm-0000ffff',
        cli: 'claude',
        step: 'install',
      }),
    ).rejects.toThrow('No machine');
    await expect(call(a.net, 'machines.probeAgents', { machineId: 'm-0000ffff' })).rejects.toThrow(
      'No machine',
    );
    expect(a.opened).toEqual([]);
  });

  it('machines.rename and machines.remove pass their arguments to the machines service', async () => {
    const { machines, seen } = stubMachines();
    const d = { machines, sshHosts: () => [], openSetupPane: noSetupPane };
    await handleMachineCall('machines.rename', { machineId: 'm-1', name: 'box' }, d);
    await handleMachineCall('machines.remove', { machineId: 'm-1' }, d);
    expect(seen).toEqual(['rename m-1 box', 'remove m-1']);
  });
});

function legacyMonitorWire() {
  const open = linkConnections.openConnection;
  let peer: { takeOver(): void; send: linkConnections.LinkConnection['send'] } | undefined;
  const spy = vi
    .spyOn(linkConnections, 'openConnection')
    .mockImplementation(async (stream, opts) => {
      const connection = await open(stream, opts);
      if (!('error' in connection) && opts.proof && opts.hello.selfName === 'net-b') {
        const send = connection.send.bind(connection);
        let legacy = false;
        connection.send = (frame) =>
          legacy && (frame.t === 'snapshot' || frame.t === 'caps') ? true : send(frame);
        peer = {
          takeOver() {
            legacy = true;
          },
          send,
        };
      }
      return connection;
    });
  cleanup.push(() => spy.mockRestore());
  return (
    monitor: boolean,
    sessions: LocalMonitorSession[],
    requests: ReturnType<NetworkDeps['monitor']['requests']>,
    seq: number,
  ) => {
    if (!peer) throw new Error('Missing legacy peer’s authenticated link');
    // The legacy fixture becomes the sole publisher on this wire when it advertises its caps.
    // A real buffered snapshot otherwise can replace the fixture snapshot in the coalescer.
    peer.takeOver();
    const capabilities = { ...OWN_DEFAULT_CAPABILITIES, monitor };
    const snapshot = snapshotFor(
      capabilities,
      {
        sessions: () => sessions,
        requests: () => requests,
        spaceIds: () => ({ ids: new Set(), complete: true }),
        youUnread: () => 0,
        ownerPresence: () => 'here',
        agents: () => [],
      },
      seq,
    );
    if (!snapshot) throw new Error('Expected a legacy monitor snapshot');
    expect(peer.send({ t: 'caps', capabilities })).toBe(true);
    expect(peer.send({ t: 'snapshot', snapshot })).toBe(true);
  };
}

describe('a linked machine seen from the owner side', () => {
  it.skipIf(process.platform === 'win32')(
    'uses local Away for remote request notices and ignores messaging-only snapshots for attention',
    async () => {
      const createAttention = remoteAttention.createRemoteAttention;
      const received = vi.fn();
      const spy = vi
        .spyOn(remoteAttention, 'createRemoteAttention')
        .mockImplementationOnce((deps) => {
          const attention = createAttention(deps);
          const snapshot = attention.snapshot;
          attention.snapshot = (...args) => {
            received(...args);
            snapshot(...args);
          };
          return attention;
        });
      cleanup.push(() => spy.mockRestore());

      const advertise = legacyMonitorWire();
      const emitAttention = vi.fn();
      const session = monitoredSession('remote-build', '/work');
      const requests: ReturnType<NetworkDeps['monitor']['requests']> = [];
      const { a, b, bId } = await linkedOverSsh([], cleanup, {
        a: { emitAttention, ownerPresence: () => 'away' },
        b: { requests: () => requests, sessions: [session] },
      });
      const view = () => a.net.state().links.find(({ machineId }) => machineId === bId);
      await until(() => view()?.snapshot?.sessions.length === 1);

      requests.push({
        requestId: 'normal',
        sessionHandle: session.handle,
        type: 'confirm',
        summary: 'Build',
        createdAt: 'now',
      });
      b.net.localChanged();
      await until(() => view()?.snapshot?.requests.length === 1);
      expect(emitAttention).not.toHaveBeenCalled();

      requests.push({ ...requests[0], requestId: 'urgent', priority: 'urgent' });
      b.net.localChanged();
      await until(() => view()?.snapshot?.requests.length === 2);
      expect(emitAttention).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          kind: 'needs-you',
          requestKind: 'confirm',
        }),
      );

      received.mockClear();
      advertise(false, [session], requests, (view()?.snapshot?.seq ?? 0) + 100);
      await until(
        () =>
          view()?.peerCapabilities?.monitor === false && view()?.snapshot?.requests.length === 0,
      );
      expect(received).not.toHaveBeenCalled();
    },
  );

  it.skipIf(process.platform === 'win32')(
    'baselines completions after a disconnected interval and when monitoring resumes',
    async () => {
      const advertise = legacyMonitorWire();
      const emitAttention = vi.fn();
      const session = monitoredSession('remote-build', '/work');
      const { a, b, bId } = await linkedOverSsh([], cleanup, {
        a: { emitAttention },
        b: { sessions: [session] },
      });
      const current = () => a.net.state().links.find((link) => link.machineId === bId);
      const completions = () => current()?.snapshot?.sessions[0]?.completions;
      await until(() => completions() === 0);

      expect(await call(a.net, 'machines.disconnect', { machine: bId })).toMatchObject({
        ok: true,
      });
      await until(() => current()?.state === 'down');
      session.completions = 3;
      b.net.localChanged();
      expect(await call(a.net, 'machines.connect', { machine: bId })).toMatchObject({ ok: true });
      await until(() => completions() === 3);
      expect(emitAttention).not.toHaveBeenCalled();

      const seq = (current()?.snapshot?.seq ?? 0) + 100;
      advertise(false, [session], [], seq + 1);
      await until(() => current()?.peerCapabilities?.monitor === false && completions() === 0);
      session.completions = 7;
      advertise(true, [session], [], seq + 2);
      await until(() => completions() === 7);
      expect(emitAttention).not.toHaveBeenCalled();
      session.completions = 8;
      advertise(true, [session], [], seq + 3);
      await until(() => completions() === 8);
      expect(emitAttention).toHaveBeenCalledTimes(1);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'publishes a dialed peer completion and tracks later completions while muted',
    async () => {
      const emitAttention = vi.fn();
      const session = monitoredSession('remote-build', '/work');
      session.completions = 3;
      const { a, b, bId } = await linkedOverSsh([], cleanup, {
        a: { emitAttention },
        b: { sessions: [session] },
      });
      const remoteSession = () =>
        a.net.state().links.find((link) => link.machineId === bId)?.snapshot?.sessions[0];
      await until(() => remoteSession()?.completions === 3);
      expect(emitAttention).not.toHaveBeenCalled();

      session.completions = 4;
      b.net.localChanged();
      await until(() => remoteSession()?.completions === 4);
      expect(emitAttention).toHaveBeenCalledExactlyOnceWith({
        machineId: bId,
        sessionId: session.sessionId,
        machineName: 'fake-target',
        label: session.label,
        kind: 'run-end',
      });
      await call(a.net, 'link.setAlertsMuted', { machineId: bId, muted: true });
      session.completions = 5;
      b.net.localChanged();
      await until(() => remoteSession()?.completions === 5);
      await call(a.net, 'link.setAlertsMuted', { machineId: bId, muted: false });
      session.label = 'Updated build';
      b.net.localChanged();
      await until(() => remoteSession()?.label === 'Updated build');
      expect(emitAttention).toHaveBeenCalledTimes(1);
      await expect(
        call(a.net, 'link.setAlertsMuted', { machineId: 'm-00000000', muted: true }),
      ).rejects.toMatchObject({ kind: 'not_found' });
      await expect(
        call(a.net, 'link.setAlertsMuted', { machineId: bId, muted: 'yes' }),
      ).rejects.toMatchObject({ kind: 'invalid' });
      await expect(
        call(b.net, 'link.setAlertsMuted', { machineId: a.net.state().machineId, muted: true }),
      ).rejects.toMatchObject({ kind: 'invalid' });
    },
  );

  it.skipIf(process.platform === 'win32')(
    "a linked machine's sessions all reach the network state, opened by an agent or not",
    async () => {
      const ids = ['r-1', 'r-2', 'r-3'];
      const sessions = ids.map(
        (sessionId): LocalMonitorSession => ({
          spaceId: null,
          sessionId,
          handle: null,
          label: sessionId,
          agent: 'shell',
          presence: 'idle',
          messaging: 'unavailable',
          messageable: false,
          notices: 'pull',
          home: '/work',
          roots: ['/work'],
          attention: { attentionReason: null, completions: 0 },
          completions: 0,
          limit: null,
          status: 'running',
          openedBy: null,
        }),
      );
      const { a, bId } = await linkedOverSsh([], cleanup, { b: { sessions } });
      const rows = () =>
        a.net.state().links.find((l) => l.machineId === bId)?.snapshot?.sessions ?? [];
      await until(() => rows().length === ids.length);
      expect(rows().map((r) => r.sessionId)).toEqual(ids);
      expect(rows().every((r) => r.openedBy === null)).toBe(true);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'removing the dialed channel hides its rows and keeps inbound terminal drive',
    async () => {
      const messages: string[] = [];
      const viewer = {};
      const geometry = { cols: 80, rows: 24 };
      const sizeViewing = vi.fn();
      const sizeLeft = vi.fn();
      const sizeLeftEverywhere = vi.fn();
      const close = vi.fn();
      const observe = vi.fn(async () => ({ firstPaint: 'studio terminal', size: geometry, close }));
      const pidLog = join(testTempDir('mutual-bridge-pids-'), 'pids.log');
      vi.stubEnv('FAKE_SSH_STDERR_LOG', pidLog);
      const session: LocalMonitorSession = {
        spaceId: null,
        sessionId: 'remote-row',
        handle: 'echo-1',
        label: 'remote row',
        agent: 'echo',
        presence: 'idle',
        messaging: 'connected',
        messageable: true,
        notices: 'pull',
        home: '/work',
        roots: [],
        attention: { attentionReason: null, completions: 0 },
        completions: 0,
        limit: null,
        status: 'running',
      };
      const aSessions: LocalMonitorSession[] = [];
      const { a, b, bId, bridge } = await linkedOverSsh([], cleanup, {
        a: {
          sessions: aSessions,
          observe,
          sizeViewing,
          sizeLeft,
          sizeLeftEverywhere,
          applyHumanInput: (_sessionId, data) => {
            messages.push(data);
            return true;
          },
        },
        b: { sessions: [session] },
      });
      const aId = a.net.state().machineId;
      await call(a.net, 'link.setCapability', { machineId: bId, capability: 'drive', on: true });
      aSessions.push({ ...session, sessionId: 'studio-session', handle: 'echo-2' });
      expect(
        await call(b.net, 'link.sshAdd', {
          ssh: {
            target: 'reverse',
            node: process.execPath,
            mainJs: bridge,
            userData: dirname(a.dir),
          },
        }),
      ).toEqual({ ok: true, machineId: aId });
      await until(
        () =>
          b.net
            .state()
            .links.find((link) => link.machineId === aId)
            ?.snapshot?.sessions.some((row) => row.sessionId === 'studio-session') === true,
        2_500,
      );
      const aView = () => a.net.state().links.find((link) => link.machineId === bId);
      await until(
        () => aView()?.snapshot?.sessions.some((row) => row.sessionId === 'remote-row') === true,
      );
      const [forwardBridge, reverseBridge] = [
        ...readFileSync(pidLog, 'utf8').matchAll(/fake-ssh: pid (\d+)/g),
      ].map((entry) => Number(entry[1]));
      if (!forwardBridge || !reverseBridge) throw new Error('missing fixture bridge PIDs');
      sizeLeftEverywhere.mockClear();
      process.kill(forwardBridge, 'SIGKILL');
      await until(() => aView()?.state === 'down');
      expect(a.net.state().machines.find((machine) => machine.machine_id === bId)?.state).toBe(
        'down',
      );
      expect(a.net.port().remoteEntries()).toEqual([
        expect.objectContaining({ machineId: bId, handle: 'echo-1', link: 'up' }),
      ]);
      await call(b.net, 'remote.input', {
        machineId: aId,
        sessionId: 'sid-on-b',
        data: 'during-outage',
      });
      await until(() => messages.includes('during-outage'));
      const attached = await b.net.handle(
        'remote.attach',
        { machineId: aId, sessionId: 'studio-session' },
        viewer,
      );
      expect(attached).toMatchObject({ firstPaint: 'studio terminal', drive: true });
      expect(observe).toHaveBeenCalledTimes(1);
      expect(sizeViewing).toHaveBeenCalledWith(
        'studio-session',
        expect.objectContaining({ kind: 'link', machineId: bId }),
        geometry,
      );
      expect(sizeLeftEverywhere).not.toHaveBeenCalled();
      expect(aView()?.state).toBe('down');
      const offlineSeq = aView()?.snapshot?.seq ?? 0;
      await until(
        () =>
          (aView()?.snapshot?.seq ?? 0) > offlineSeq &&
          a.net.state().machines.find((machine) => machine.machine_id === bId)?.state === 'up',
      );
      process.kill(reverseBridge, 'SIGKILL');
      await until(() => close.mock.calls.length === 1);
      expect(sizeLeft).toHaveBeenCalledWith(
        'studio-session',
        expect.objectContaining({ machineId: bId }),
      );
      expect(sizeLeftEverywhere).toHaveBeenCalled();
      expect(aView()?.state).toBe('up');
      await until(() => observe.mock.calls.length === 2 && sizeViewing.mock.calls.length === 2);
      await expect(
        call(a.net, 'link.setCapability', { machineId: bId, capability: 'drive', on: false }),
      ).rejects.toThrow();
      await call(a.net, 'machines.remove', { machineId: bId });
      expect(a.net.state().machines).toEqual([]);
      expect(aView()).toMatchObject({ state: 'up', snapshot: null });
      expect(a.net.port().remoteEntries()).toEqual([
        expect.objectContaining({ machineId: bId, handle: 'echo-1', link: 'up' }),
      ]);
      await call(b.net, 'remote.input', { machineId: aId, sessionId: 'sid-on-b', data: 'kept' });
      await until(() => messages.includes('kept'));
      const saved = readFileSync(join(a.dir, 'links.json'), 'utf8');
      expect(JSON.parse(saved).links).toEqual([
        expect.objectContaining({
          machineId: bId,
          controller: true,
          ssh: null,
          machine: null,
        }),
      ]);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'link.list carries the same machines as the state, and the linked machine is listed',
    async () => {
      const { a, bId } = await linkedOverSsh([], cleanup);
      const listed = await call<NetworkState>(a.net, 'link.list');
      expect(listed.machines).toEqual(a.net.state().machines);
      expect(listed.machines.map((m) => m.machine_id)).toEqual([bId]);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'machines.remove ends a routed call still waiting on that machine as peer_revoked',
    async () => {
      const { a, bId } = await linkedOverSsh([], cleanup);
      // The call registers as pending before any reply can come back, so the removal lands on it.
      const pending = a.net
        .port()
        .call(bId, 'list_agents', { x: 1 }, 'claude-3', new AbortController().signal);
      await call(a.net, 'machines.remove', { machineId: bId });
      expect(await pending).toMatchObject({ ok: false, error: { code: 'peer_revoked' } });
      expect(a.net.state().machines).toEqual([]);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'looks up an inbound-only controller by its stored name without listing it as dialable',
    async () => {
      const { a, b } = await linkedOverSsh([], cleanup);
      const aId = a.net.state().machineId;
      await until(() => b.net.state().links.some((l) => l.machineId === aId && l.state === 'up'));
      expect(b.net.port().listMachines()).toEqual([]);
      expect(b.net.port().ownLinkName(aId)).toBe('net-a');
      expect(b.net.port().ownLinkName('m-unknown')).toBeUndefined();
    },
  );

  it.skipIf(process.platform === 'win32')(
    'a drive toggle on an inbound ssh controller is refused as invalid',
    async () => {
      const { a, b } = await linkedOverSsh([], cleanup);
      const aId = a.net.state().machineId;
      // B's record for A is the inbound controller only once B has accepted A's stream.
      await until(() => b.net.state().links.some((l) => l.machineId === aId && l.state === 'up'));
      const refused = call(b.net, 'link.setCapability', {
        machineId: aId,
        capability: 'drive',
        on: false,
      });
      await expect(refused).rejects.toBeInstanceOf(RpcFault);
      await expect(refused).rejects.toMatchObject({ kind: 'invalid' });
    },
  );

  it.skipIf(process.platform === 'win32')(
    'a drive toggle on the dialed ssh record for B is applied and shown',
    async () => {
      const { a, bId } = await linkedOverSsh([], cleanup);
      const driveOf = () =>
        a.net.state().links.find((l) => l.machineId === bId)?.capabilities.drive;
      expect(driveOf()).toBe(false);
      await call(a.net, 'link.setCapability', { machineId: bId, capability: 'drive', on: true });
      expect(driveOf()).toBe(true);
      await call(a.net, 'link.setCapability', { machineId: bId, capability: 'drive', on: false });
      expect(driveOf()).toBe(false);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'a dialed SSH peer gets no drive with the toggle on and viewing never contends for size',
    async () => {
      const sizeViewing = vi.fn();
      const applyHumanInput = vi.fn(() => true);
      const session: LocalMonitorSession = {
        spaceId: null,
        sessionId: 'local-session',
        handle: 'claude-a',
        label: 'Claude A',
        agent: 'claude',
        presence: 'idle',
        messaging: 'connected',
        messageable: true,
        notices: 'typed',
        home: '/home/x',
        roots: [],
        limit: null,
        status: 'running',
        attention: { attentionReason: null, completions: 0 },
        completions: 0,
      };
      const { a, b, bId } = await linkedOverSsh([], cleanup, {
        a: {
          sessions: [session],
          sizeViewing,
          applyHumanInput,
          observe: async () => ({
            firstPaint: 'local paint',
            size: { cols: 80, rows: 24 },
            close() {},
          }),
        },
      });
      const aId = a.net.state().machineId;
      await call(a.net, 'link.setCapability', { machineId: bId, capability: 'drive', on: true });
      await until(() =>
        b.net
          .state()
          .links.some(
            (link) =>
              link.machineId === aId &&
              link.state === 'up' &&
              link.peerCapabilities?.drive === false,
          ),
      );
      const attached = b.net.handle(
        'remote.attach',
        { machineId: aId, sessionId: session.sessionId },
        {},
      );
      if (!attached) throw new Error('remote.attach missing');
      await expect(attached).resolves.toMatchObject({ firstPaint: 'local paint', drive: false });
      await expect(
        call(b.net, 'remote.input', {
          machineId: aId,
          sessionId: session.sessionId,
          data: 'blocked',
        }),
      ).rejects.toMatchObject({ kind: 'capability_off' });
      expect(applyHumanInput).not.toHaveBeenCalled();
      expect(sizeViewing).not.toHaveBeenCalled();
    },
  );

  it.skipIf(process.platform === 'win32')(
    'removing a linked machine ends a remote view it had open, as exited',
    async () => {
      const emitted: Array<{ type: string; data: unknown; peer: object }> = [];
      const session: LocalMonitorSession = {
        spaceId: null,
        sessionId: 'sid-on-b',
        handle: 'claude-b',
        label: 'claude-b',
        agent: 'claude',
        presence: 'idle',
        messaging: 'connected',
        messageable: true,
        notices: 'typed',
        home: '/home/x',
        roots: [],
        attention: { attentionReason: null, completions: 0 },
        completions: 0,
        limit: null,
        status: 'running',
      };
      const { a, bId } = await linkedOverSsh([], cleanup, {
        a: {
          emitTo: (peer, ...event) => emitted.push({ type: event[0], data: event[1], peer }),
        },
        b: {
          sessions: [session],
          observe: async () => ({
            firstPaint: 'paint',
            size: { cols: 80, rows: 24 },
            close: () => undefined,
          }),
        },
      });
      const peer = {};
      const answer = a.net.handle('remote.attach', { machineId: bId, sessionId: 'sid-on-b' }, peer);
      if (answer === null) throw new Error('remote.attach is not a network method');
      const { viewId } = (await answer) as { viewId: string };

      await call(a.net, 'machines.remove', { machineId: bId });

      expect(emitted).toContainEqual({
        type: 'remote.state',
        data: expect.objectContaining({ viewId, state: 'exited' }),
        peer,
      });
    },
  );
});

describe('Library across a dialed SSH link', () => {
  function withLibrary(a: ReturnType<typeof server>) {
    const userData = join(a.dir, '..');
    const library = createLibraryServer({
      userData,
      home: userData,
      now: Date.now,
      watchDir,
      record: vi.fn(),
      roleOf: () => 'worker',
    });
    cleanup.push(() => library.stop());
    a.net.setLibrary(library);
    expect(
      library.save({
        rev: 0,
        collections: [{ id: 'c-00000001', name: 'Team', sources: [] }],
        roleCollections: { worker: ['c-00000001'] },
      }),
    ).toMatchObject({ ok: true });
    return library;
  }

  it.skipIf(process.platform === 'win32').each(['machines.remove', 'link.revoke'])(
    'prunes a dropped session, then remaining sessions on %s',
    async (method) => {
      const sessions = [monitoredSession('gone', '/work'), monitoredSession('kept', '/work')];
      const { a, b, bId } = await linkedOverSsh([], cleanup, { b: { sessions } });
      const library = withLibrary(a);
      const gone = vi.spyOn(library, 'sessionGone');
      const remoteSessions = () =>
        a.net.state().links.find((link) => link.machineId === bId)?.snapshot?.sessions;
      await until(() => remoteSessions()?.length === 2);
      sessions.shift();
      b.net.localChanged();
      await until(() => remoteSessions()?.length === 1);
      expect(gone.mock.calls).toEqual([[{ machine: bId, sessionId: 'gone' }]]);

      await call(a.net, method, { machineId: bId });
      expect(gone.mock.calls).toEqual([
        [{ machine: bId, sessionId: 'gone' }],
        [{ machine: bId, sessionId: 'kept' }],
      ]);
    },
  );
});
