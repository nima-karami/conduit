import { randomBytes, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Duplex, PassThrough } from 'node:stream';
import type tls from 'node:tls';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuditEvent } from '../../server/network/audit-log';
import { type Identity, loadIdentity, signProof } from '../../server/network/identity';
import { type HelloProof, openConnection } from '../../server/network/link-connection';
import { createLinkManager, type LinkManager } from '../../server/network/link-manager';
import { type LinkStore, openLinkStore } from '../../server/network/link-store';
import { dial, type LinkListener, listenLinks } from '../../server/network/listener';
import { createMachines } from '../../server/network/machines';
import { createMessaging, type Messaging } from '../../server/network/messaging';
import { snapshotFor } from '../../server/network/monitor-publisher';
import { createSpaceSync } from '../../server/network/space-sync';
import type { McpNetworkPort, RemoteEntry } from '../../src/conduit-mcp/remote-routing';
import type { MessageRecord } from '../../src/conduit-mcp/types';
import type { MonitorSession } from '../../src/contracts/link-protocol';
import {
  GUEST_FRAME_BUDGET_BYTES,
  type HelloFrame,
  LINK_FEATURES,
  LINK_FRAME_MAX_BYTES,
  LINK_PROTOCOL,
  type LinkFrame,
  type LinkState,
  OWN_DEFAULT_CAPABILITIES,
  parseLinkFrame,
  type WireMessage,
} from '../../src/contracts/link-protocol';
import type { SshDial, SshEndpoint } from '../../src/contracts/ssh-link';
import { MAX_NAME_CHARS } from '../../src/network/addresses';
import { encodeFrame, FrameDecoder } from '../../src/network/frame-codec';
import type { LinkChannel } from '../../src/network/link-channel';
import type { LinkRecord, OwnLinkRecord } from '../../src/network/link-file';
import { parseOutboxFile } from '../../src/network/outbox';
import { linkIdFor } from '../../src/network/pairing-transcript';
import { createRemoteDirectory } from '../../src/network/remote-directory';
import { selfSignedCert } from '../../src/network/self-signed-cert';
import { guestLinkRecord } from '../helpers/guest-link-record';
import { testTempDir } from '../helpers/temp-roots';

const quiet = { debug: () => undefined, warn: () => undefined, error: () => undefined };
const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c();
});

function memIo() {
  const files = new Map<string, string>();
  return {
    read: (p: string) => files.get(p) ?? null,
    write: (p: string, t: string) => {
      files.set(p, t);
    },
    rename: (a: string, b: string) => {
      const t = files.get(a);
      if (t !== undefined) files.set(b, t);
      files.delete(a);
    },
  };
}

function identity(owner?: Identity['ownerKey']): Identity {
  const r = loadIdentity('/net', memIo());
  if (r.kind === 'newer') throw new Error('unexpected');
  return { ...r.identity, ownerKey: owner ?? null };
}

const ownerPub = (id: Identity) =>
  id.ownerKey?.publicKey.export({ type: 'spki', format: 'der' }).toString('base64') ?? '';

interface Node {
  id: Identity;
  cert: string;
  manager: LinkManager;
  store: LinkStore;
  /** Warnings the manager logged, by message. */
  warns: string[];
  /** Where frames that aren't link control go; messaging wires itself in here. */
  setFrameSink(
    fn: (machineId: string, frame: LinkFrame, channel: LinkChannel | null) => void,
  ): void;
  setStateSink(fn: () => void): void;
  setReplacementSink(fn: (machineId: string) => void): void;
  /** add() the way the composer does it: store the record, then trust its certificate. */
  link(r: LinkRecord): void;
  ownerKeys: Array<{ publicKey: string; privateKey: string }>;
  listener: LinkListener;
  address: string;
  audit: AuditEvent[];
  changes: number;
  reconnects: string[];
  scheduledDelays: number[];
}

const refuseSsh: SshDial = () => {
  throw new Error('this node has no ssh dial');
};

async function node(
  id: Identity,
  name: string,
  port = 0,
  sshDial: SshDial = refuseSsh,
): Promise<Node> {
  const store = openLinkStore('/net/links.json', { now: Date.now, log: quiet, io: memIo() });
  const cert = selfSignedCert(
    { publicKey: id.serverPublicKey, privateKey: id.serverPrivateKey },
    id.machineId,
  );
  const key = id.serverPrivateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const audit: AuditEvent[] = [];
  const ownerKeys: Array<{ publicKey: string; privateKey: string }> = [];
  const warns: string[] = [];
  let frameSink: (machineId: string, frame: LinkFrame, channel: LinkChannel | null) => void = () =>
    undefined;
  let stateSink = () => {};
  let replacementSink: (machineId: string) => void = () => undefined;
  const n = {
    audit,
    changes: 0,
    ownerKeys,
    reconnects: [] as string[],
    scheduledDelays: [] as number[],
    store,
    warns,
    setFrameSink: (
      fn: (machineId: string, frame: LinkFrame, channel: LinkChannel | null) => void,
    ) => {
      frameSink = fn;
    },
    setStateSink: (fn: () => void) => {
      stateSink = fn;
    },
    setReplacementSink: (fn: (machineId: string) => void) => {
      replacementSink = fn;
    },
  };
  const manager = createLinkManager({
    identity: () => id,
    selfName: () => name,
    appVersion: '9.9.9',
    tls: () => ({ cert, key }),
    store,
    audit: { record: (e) => audit.push(e) },
    sshDial,
    log: {
      debug: () => undefined,
      warn: (msg) => {
        warns.push(msg);
      },
    },
    now: Date.now,
    rand: () => 0.5,
    after: (fn, ms) => {
      n.scheduledDelays.push(ms);
      const h = setTimeout(fn, ms);
      return () => clearTimeout(h);
    },
    onMalformedMessage: () => undefined,
    onFrame: (machineId, frame, channel) => frameSink(machineId, frame, channel),
    changed: () => {
      n.changes += 1;
      stateSink();
    },
    dialTimeoutMs: 2_000,
    onOwnerKey: (pair) => {
      n.ownerKeys.push(pair);
      return true;
    },
    connectionReplaced: (machineId) => replacementSink(machineId),
    reconnected: (machineId) => {
      n.reconnects.push(machineId);
    },
  });
  const listener = await listenLinks({
    hosts: ['127.0.0.1'],
    port,
    cert,
    key,
    trustedCerts: () => store.trustedCerts(),
    knows: (k) => manager.knows(k),
    onLink: (s, k) => manager.accept(s, k),
    log: quiet,
  });
  cleanup.push(async () => {
    await manager.stop();
    await listener.close();
  });
  const link = (r: LinkRecord) => {
    manager.add(r);
    listener.refreshTrust();
  };
  return Object.assign(n, {
    id,
    cert,
    manager,
    link,
    listener,
    address: listener.addresses()[0] ?? '',
  });
}

function record(of: Node, name: string, overrides: Partial<OwnLinkRecord> = {}): LinkRecord {
  return {
    linkId: linkIdFor(of.id.serverKeyRaw, Buffer.alloc(32, 1)),
    machineId: of.id.machineId,
    serverKey: of.id.serverKeyRaw.toString('base64'),
    ownerKey: ownerPub(of.id),
    name,
    trust: 'own',
    addresses: [of.address],
    capabilities: { ...OWN_DEFAULT_CAPABILITIES },
    fingerprint: 'ABCD-1234',
    createdAt: new Date().toISOString(),
    cert: of.cert,
    ownerTransfer: null,
    transport: 'tls',
    ssh: null,
    machine: null,
    ...overrides,
  };
}

// Generous: the full unit run loads the machine, and these wait on real sockets.
async function until(check: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 20));
  }
}

async function linkedPair() {
  // Any Ed25519 pair serves as the shared owner key in these tests.
  const owner = identity();
  const ownerKey = { publicKey: owner.serverPublicKey, privateKey: owner.serverPrivateKey };
  const a = await node(identity(ownerKey), 'linux-box');
  const b = await node(identity(ownerKey), 'win-box');
  a.link(record(b, 'win-box'));
  b.link(record(a, 'linux-box'));
  a.manager.start();
  b.manager.start();
  const state = (n: Node, of: Node) => n.manager.view(of.id.machineId)?.state;
  await until(() => state(a, b) === 'up' && state(b, a) === 'up');
  return { a, b, state };
}

describe('link manager', { timeout: 60_000 }, () => {
  it('two linked servers come up, each seeing the other name and capabilities', async () => {
    const { a, b } = await linkedPair();
    const view = a.manager.view(b.id.machineId);
    expect(view?.name).toBe('win-box');
    expect(view?.peerCapabilities).toEqual(OWN_DEFAULT_CAPABILITIES);
    expect(view?.unsupported).toEqual([]);
  });

  it('restricts both directions on authenticated guest connections', async () => {
    const owner = identity();
    const ownerKey = { publicKey: owner.serverPublicKey, privateKey: owner.serverPrivateKey };
    const a = await node(identity(ownerKey), 'Ann');
    const b = await node(identity(), 'Sam');
    a.link(
      guestLinkRecord({
        machineId: b.id.machineId,
        serverKey: b.id.serverKeyRaw.toString('base64'),
        cert: b.cert,
      }),
    );
    a.manager.start();
    const { sock } = await dial({
      address: a.address,
      cert: b.cert,
      key: b.id.serverPrivateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      peerCert: a.cert,
      peerMachineId: a.id.machineId,
      expectKeyRaw: a.id.serverKeyRaw,
      timeoutMs: 5000,
    });
    cleanup.push(() => {
      sock.destroy();
    });
    const conn = await openConnection(sock, {
      hello: { ...helloOf(b), ownerKey: ownerPub(a.id) },
      now: Date.now,
      log: quiet,
    });
    if ('error' in conn) throw new Error(conn.error);
    expect(conn.peerHello.ownerKey).toBeNull();
    expect(conn.peerHello.capabilities).toEqual({ messaging: true, monitor: false, drive: false });
    const sent: LinkFrame[] = [];
    conn.start({
      onMalformedMessage: () => undefined,
      onFrame: (frame) => sent.push(frame),
      onClose: () => {},
    });
    const inbound: LinkFrame[] = [];
    a.setFrameSink((_machine, frame) => inbound.push(frame));
    const snapshot: LinkFrame = {
      t: 'snapshot',
      snapshot: {
        seq: 1,
        sessions: [],
        requests: [],
        youUnread: 0,
        ownerPresence: 'here',
        agents: [],
      },
    };
    const directory: LinkFrame = { t: 'guest.directory', sessions: [] };
    conn.send({
      t: 'call',
      id: 'guest-call',
      tool: 'list_agents',
      args: {},
      principal: { handle: 'guest' },
    });
    conn.send({ t: 'drive.open', requestId: 'guest-drive', agentId: 'test', folder: '/tmp' });
    conn.send(snapshot);
    await until(() => a.manager.view(b.id.machineId)?.state === 'up');
    const token = a.manager.view(b.id.machineId)?.editToken ?? '';
    for (const capability of ['drive', 'monitor', 'messaging'] as const) {
      expect(a.manager.setCapability(b.id.machineId, capability, true, token)).toBe('refused');
    }
    expect(a.audit.some(({ kind }) => kind === 'link.capability')).toBe(false);
    const changesBeforeCaps = a.changes;
    for (let i = 0; i < 10; i++) {
      conn.send({ t: 'caps', capabilities: { messaging: false, monitor: true, drive: true } });
    }
    conn.send(directory);
    await until(() => inbound.some((frame) => frame.t === 'guest.directory'));
    expect(inbound).toEqual([directory]);
    expect(a.changes).toBe(changesBeforeCaps);
    expect(a.manager.view(b.id.machineId)?.peerCapabilities?.messaging).toBe(true);
    expect(
      a.manager.send(b.id.machineId, {
        t: 'call.result',
        id: 'guest-call',
        ok: false,
        error: { code: 'refused', message: 'Denied', retryable: false },
      }),
    ).toBeNull();
    expect(a.manager.send(b.id.machineId, snapshot)).toBeNull();
    expect(a.manager.send(b.id.machineId, directory)).toBe(true);
    await until(() => sent.some((frame) => frame.t === 'guest.directory'));
    expect(sent).toEqual([directory]);
  });

  it('restores stored own messaging and monitoring once before the next hello', async () => {
    const owner = identity();
    const ownerKey = { publicKey: owner.serverPublicKey, privateKey: owner.serverPrivateKey };
    const a = await node(identity(ownerKey), 'linux-box');
    const b = await node(identity(ownerKey), 'win-box');
    a.link(
      record(b, 'win-box', { capabilities: { messaging: false, monitor: false, drive: false } }),
    );
    b.link(record(a, 'linux-box'));
    a.manager.start();
    b.manager.start();
    expect(a.store.get(b.id.machineId)?.capabilities).toEqual(OWN_DEFAULT_CAPABILITIES);
    await until(() => b.manager.view(a.id.machineId)?.state === 'up');
    expect(b.manager.view(a.id.machineId)?.peerCapabilities).toEqual(OWN_DEFAULT_CAPABILITIES);
    await a.manager.stop();
    a.manager.start();
    expect(a.audit.filter((event) => event.kind === 'link.capability')).toEqual([
      expect.objectContaining({
        peer: b.id.machineId,
        detail: expect.objectContaining({ reason: 'always-on' }),
      }),
    ]);
  });

  it('exposes the required own capabilities even when the startup restore cannot be saved', async () => {
    const owner = identity();
    const sharedKey = { publicKey: owner.serverPublicKey, privateKey: owner.serverPrivateKey };
    const a = await node(identity(sharedKey), 'linux-box');
    const b = await node(identity(sharedKey), 'win-box');
    const stored = { messaging: false, monitor: false, drive: false };
    a.link(record(b, 'win-box', { addresses: [], capabilities: stored }));
    vi.spyOn(a.store, 'update').mockImplementationOnce(() => {
      throw new Error('disk unavailable');
    });
    a.manager.start();
    expect(a.store.get(b.id.machineId)?.capabilities).toEqual(stored);
    expect(a.manager.view(b.id.machineId)?.capabilities).toEqual(OWN_DEFAULT_CAPABILITIES);
    const { sock } = await dial({
      address: a.address,
      cert: b.cert,
      key: b.id.serverPrivateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      peerCert: a.cert,
      peerMachineId: a.id.machineId,
      expectKeyRaw: a.id.serverKeyRaw,
      timeoutMs: 5000,
    });
    cleanup.push(() => {
      sock.destroy();
    });
    const connection = await openConnection(sock, {
      hello: { ...helloOf(b), ownerKey: ownerPub(b.id) },
      now: Date.now,
      log: quiet,
    });
    if ('error' in connection) throw new Error(connection.error);
    expect(connection.peerHello.capabilities).toEqual(a.manager.view(b.id.machineId)?.capabilities);
    expect(a.audit.filter(({ kind }) => kind === 'link.capability')).toEqual([]);
  });

  it.each(['messaging', 'monitor'] as const)('refuses turning own %s off', async (capability) => {
    const { a, b } = await linkedPair();
    const id = a.id.machineId;
    expect(
      b.manager.setCapability(id, capability, false, b.manager.view(id)?.editToken ?? ''),
    ).toBe('refused');
    expect(b.store.get(id)?.capabilities[capability]).toBe(true);
  });

  it('keeps capability flags advertised by a legacy own peer', async () => {
    const owner = identity();
    const sharedKey = { publicKey: owner.serverPublicKey, privateKey: owner.serverPrivateKey };
    const a = await node(identity(sharedKey), 'linux-box');
    const b = await node(identity(sharedKey), 'win-box');
    a.link(record(b, 'win-box', { addresses: [] }));
    a.manager.start();
    const { sock } = await dial({
      address: a.address,
      cert: b.cert,
      key: b.id.serverPrivateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      peerCert: a.cert,
      peerMachineId: a.id.machineId,
      expectKeyRaw: a.id.serverKeyRaw,
      timeoutMs: 5000,
    });
    cleanup.push(() => {
      sock.destroy();
    });
    const connection = await openConnection(sock, {
      hello: helloOf(b),
      now: Date.now,
      log: quiet,
    });
    if ('error' in connection) throw new Error(connection.error);
    expect(
      connection.send({
        t: 'caps',
        capabilities: { messaging: false, monitor: false, drive: false },
      }),
    ).toBe(true);
    await until(() => a.manager.view(b.id.machineId)?.peerCapabilities?.monitor === false);
    expect(a.manager.view(b.id.machineId)?.peerCapabilities).toEqual({
      messaging: false,
      monitor: false,
      drive: false,
    });
    expect(a.manager.view(b.id.machineId)?.capabilities).toEqual(OWN_DEFAULT_CAPABILITIES);
  });

  it('a capability change reaches the peer', async () => {
    const { a, b } = await linkedPair();
    expect(
      b.manager.setCapability(
        a.id.machineId,
        'drive',
        true,
        b.manager.view(a.id.machineId)?.editToken ?? '',
      ),
    ).toBe('ok');
    await until(() => a.manager.view(b.id.machineId)?.peerCapabilities?.drive === true);
    expect(b.audit.some((e) => e.kind === 'link.capability')).toBe(true);
  });

  it('rejects a stale capability edit, even after a change is reversed', async () => {
    const { a, b } = await linkedPair();
    const id = a.id.machineId;
    const stale = b.manager.view(id)?.editToken ?? '';
    expect(b.manager.setCapability(id, 'drive', true, stale)).toBe('ok');
    const next = b.manager.view(id)?.editToken ?? '';
    expect(b.manager.setCapability(id, 'drive', false, next)).toBe('ok');
    expect(b.manager.setCapability(id, 'drive', true, stale)).toBe('conflict');
    expect(b.manager.view(id)?.capabilities.drive).toBe(false);
  });

  it('a peer enabling drive on its side never enables drive on mine', async () => {
    const { a, b } = await linkedPair();
    expect(
      a.manager.setCapability(
        b.id.machineId,
        'drive',
        true,
        a.manager.view(b.id.machineId)?.editToken ?? '',
      ),
    ).toBe('ok');
    await until(() => b.manager.view(a.id.machineId)?.peerCapabilities?.drive === true);
    expect(b.manager.view(a.id.machineId)?.capabilities.drive).toBe(false);
  });

  it('a capability change made after its hello went out still reaches the peer', async () => {
    const owner = identity();
    const ownerKey = { publicKey: owner.serverPublicKey, privateKey: owner.serverPrivateKey };
    const a = await node(identity(ownerKey), 'linux-box');
    const b = await node(identity(ownerKey), 'win-box');
    // B never dials; A's side is driven by hand so the change lands mid-handshake.
    b.link(record(a, 'linux-box', { addresses: [] }));
    b.manager.start();
    const { sock } = await dial({
      address: b.address,
      cert: a.cert,
      key: a.id.serverPrivateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      peerCert: b.cert,
      peerMachineId: b.id.machineId,
      expectKeyRaw: b.id.serverKeyRaw,
      timeoutMs: 5000,
    });
    cleanup.push(async () => {
      sock.destroy();
    });
    const frames: Array<{ t: string; capabilities?: { drive: boolean } }> = [];
    const decoder = new FrameDecoder(LINK_FRAME_MAX_BYTES);
    sock.on('data', (d: Buffer) => {
      frames.push(...(decoder.push(d).frames as typeof frames));
    });
    sock.resume();
    await until(() => frames.some((f) => f.t === 'hello'));
    expect(frames.find((f) => f.t === 'hello')?.capabilities?.drive).toBe(false);
    expect(
      b.manager.setCapability(
        a.id.machineId,
        'drive',
        true,
        b.manager.view(a.id.machineId)?.editToken ?? '',
      ),
    ).toBe('ok');
    sock.write(
      encodeFrame({
        t: 'hello',
        protocol: { major: LINK_PROTOCOL.major, minor: LINK_PROTOCOL.minor },
        machineId: a.id.machineId,
        serverKey: a.id.serverKeyRaw.toString('base64'),
        ownerKey: ownerPub(a.id),
        selfName: 'linux-box',
        features: [...LINK_FEATURES],
        capabilities: { ...OWN_DEFAULT_CAPABILITIES },
      }),
    );
    await until(() => frames.some((f) => f.t === 'caps' && f.capabilities?.drive === true), 4000);
  });

  it('a stopped peer goes down, and a new address brings it back up', async () => {
    const { a, b, state } = await linkedPair();
    await b.manager.stop();
    await b.listener.close();
    await until(() => state(a, b) === 'down' || state(a, b) === 'connecting');
    const b2 = await node(b.id, 'win-box');
    b2.link(record(a, 'linux-box'));
    b2.manager.start();
    a.manager.setAddresses(b.id.machineId, [b2.address]);
    await until(() => state(a, b) === 'up');
  });

  it('revoke stops the link on both sides and a later dial only learns it was revoked', async () => {
    const { a, b, state } = await linkedPair();
    expect(a.manager.revoke(b.id.machineId)).toBe(true);
    expect(state(a, b)).toBe('revoked');
    await until(() => state(b, a) === 'revoked');
    expect(b.manager.view(a.id.machineId)?.revokedBy).toBe('peer');
    expect(a.manager.view(b.id.machineId)?.revokedBy).toBe('me');
    expect(a.audit.some((e) => e.kind === 'link.revoked')).toBe(true);
    // A's tombstone still lets B's key finish TLS, but only to hear it was revoked.
    expect(a.manager.knows(b.id.serverKeyRaw)).toBe(true);
    const b2 = await node(b.id, 'win-box');
    b2.link(record(a, 'linux-box'));
    b2.manager.start();
    await until(() => b2.manager.view(a.id.machineId)?.state === 'revoked');
    expect(b2.manager.view(a.id.machineId)?.revokedBy).toBe('peer');
  });

  it('the owner private key crosses the first link once, and both sides clear the transfer', async () => {
    const owner = identity();
    const ownerKey = { publicKey: owner.serverPublicKey, privateKey: owner.serverPrivateKey };
    const a = await node(identity(ownerKey), 'linux-box');
    const b = await node(identity(), 'win-box');
    const ownerPublic = ownerPub(a.id);
    a.link(record(b, 'win-box', { ownerKey: ownerPublic, ownerTransfer: 'send' }));
    b.link(record(a, 'linux-box', { ownerKey: ownerPublic, ownerTransfer: 'receive' }));
    a.manager.start();
    b.manager.start();
    await until(() => b.ownerKeys.length === 1);
    expect(b.ownerKeys[0]?.publicKey).toBe(ownerPublic);
    expect(a.manager.view(b.id.machineId)?.state).toBe('up');
  });

  it('a hello name longer than pairing allows is not stored, and the link still comes up', async () => {
    const owner = identity();
    const ownerKey = { publicKey: owner.serverPublicKey, privateKey: owner.serverPrivateKey };
    const a = await node(identity(ownerKey), 'linux-box');
    const b = await node(identity(ownerKey), 'x'.repeat(65));
    a.link(record(b, 'win-box'));
    b.link(record(a, 'linux-box'));
    a.manager.start();
    b.manager.start();
    await until(() => a.manager.view(b.id.machineId)?.state === 'up');
    expect(a.manager.view(b.id.machineId)?.name).toBe('win-box');
  });

  // CON-27 R3: a control character in a name would reach every surface that prints it.
  it('a hello name with a control character is not stored, and the link still comes up', async () => {
    const owner = identity();
    const ownerKey = { publicKey: owner.serverPublicKey, privateKey: owner.serverPrivateKey };
    const a = await node(identity(ownerKey), 'linux-box');
    const b = await node(identity(ownerKey), 'bad\nname');
    a.link(record(b, 'win-box'));
    b.link(record(a, 'linux-box'));
    a.manager.start();
    b.manager.start();
    await until(() => a.manager.view(b.id.machineId)?.state === 'up');
    expect(a.manager.view(b.id.machineId)?.name).toBe('win-box');
  });

  it('a peer whose owner key changed is identity-changed and never up', async () => {
    const owner = identity();
    const ownerKey = { publicKey: owner.serverPublicKey, privateKey: owner.serverPrivateKey };
    const a = await node(identity(ownerKey), 'linux-box');
    const b = await node(identity(ownerKey), 'win-box');
    a.link(record(b, 'win-box', { ownerKey: 'stale-owner-key' }));
    b.link(record(a, 'linux-box'));
    a.manager.start();
    b.manager.start();
    await until(() => a.manager.view(b.id.machineId)?.state === 'identity-changed');
    expect(a.manager.send(b.id.machineId, { t: 'revoked' })).toBeNull();
  });
});

const pemOf = (id: Identity): string =>
  id.serverPrivateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

/** A hello as an ssh node of `id` sends it: the current minor, a fresh nonce, the key it names. */
function helloFor(id: Identity): HelloFrame {
  return {
    t: 'hello',
    protocol: { major: LINK_PROTOCOL.major, minor: LINK_PROTOCOL.minor },
    machineId: id.machineId,
    serverKey: id.serverKeyRaw.toString('base64'),
    ownerKey: ownerPub(id),
    selfName: 'peer',
    features: [...LINK_FEATURES],
    capabilities: { ...OWN_DEFAULT_CAPABILITIES },
    nonce: randomBytes(32).toString('base64'),
  };
}

function helloOf(of: Node): HelloFrame {
  return helloFor(of.id);
}

async function orderedPair(): Promise<[Identity, Identity]> {
  const owner = identity();
  const ownerKey = { publicKey: owner.serverPublicKey, privateKey: owner.serverPrivateKey };
  const x = identity(ownerKey);
  const y = identity(ownerKey);
  return x.machineId < y.machineId ? [x, y] : [y, x];
}

/**
 * `gated` dials `peer` at a stand-in listener that holds its hello. The peer connects in
 * first and `gated` adopts it; opening the gate then lets `gated`'s own dial finish, so that
 * adoption finds a live connection.
 */
async function gatedDuplicate(
  gatedId: Identity,
  peerId: Identity,
  oldFeatures?: HelloFrame['features'],
) {
  const gated = await node(gatedId, 'gated');
  const peer = await node(peerId, 'peer');
  const gateSocks: tls.TLSSocket[] = [];
  const gate = await listenLinks({
    hosts: ['127.0.0.1'],
    port: 0,
    cert: peer.cert,
    key: pemOf(peer.id),
    trustedCerts: () => [gated.cert],
    knows: () => true,
    onLink: (s) => {
      s.resume();
      gateSocks.push(s);
    },
    log: quiet,
  });
  cleanup.push(async () => {
    for (const s of gateSocks) s.destroy();
    await gate.close();
  });
  gated.link(record(peer, 'peer', { addresses: [gate.addresses()[0] ?? ''] }));
  gated.manager.start();
  await until(() => gateSocks.length === 1);
  const gateSock = gateSocks[0];
  if (!gateSock) throw new Error('gate socket missing');
  let gateClosed = false;
  gateSock.once('close', () => {
    gateClosed = true;
  });

  const { sock } = await dial({
    address: gated.address,
    cert: peer.cert,
    key: pemOf(peer.id),
    peerCert: gated.cert,
    peerMachineId: gated.id.machineId,
    expectKeyRaw: gated.id.serverKeyRaw,
    timeoutMs: 5000,
  });
  cleanup.push(async () => {
    sock.destroy();
  });
  let oldClosed = false;
  sock.resume();
  sock.once('close', () => {
    oldClosed = true;
  });
  const oldHello = helloOf(peer);
  sock.write(encodeFrame({ ...oldHello, features: oldFeatures ?? oldHello.features }));
  await until(() => gated.manager.view(peer.id.machineId)?.state === 'up');

  return {
    gated,
    peer,
    isGateClosed: () => gateClosed,
    isOldClosed: () => oldClosed,
    openGate: (...queued: LinkFrame[]) => {
      gateSock.write(Buffer.concat([encodeFrame(helloOf(peer)), ...queued.map(encodeFrame)]));
    },
  };
}

describe('a connection swapped while up', { timeout: 60_000 }, () => {
  it('a first connection coming up does not re-send to the peer', async () => {
    const [lo, hi] = await orderedPair();
    const { gated } = await gatedDuplicate(lo, hi);
    expect(gated.reconnects).toEqual([]);
  });

  it('a duplicate the manager rejects does not re-send to the peer', async () => {
    const [lo, hi] = await orderedPair();
    const { gated, peer, openGate, isGateClosed } = await gatedDuplicate(hi, lo);
    openGate();
    await until(isGateClosed);
    expect(gated.reconnects).toEqual([]);
    expect(gated.manager.view(peer.id.machineId)?.state).toBe('up');
  });

  it('publishes an authenticated replacement and its new feature set before queued policy frames', async () => {
    const [lo, hi] = await orderedPair();
    const { gated, peer, openGate } = await gatedDuplicate(lo, hi, ['messaging']);
    const before = gated.manager.view(peer.id.machineId);
    expect(before?.state).toBe('up');
    expect(gated.manager.peerHasFeature(peer.id.machineId, 'native-profile-v1')).toBe(false);
    const seen: string[] = [];
    gated.setReplacementSink((machineId) => {
      expect(machineId).toBe(peer.id.machineId);
      expect(gated.manager.view(machineId)?.state).toBe('up');
      expect(gated.manager.peerHasFeature(machineId, 'native-profile-v1')).toBe(true);
      seen.push('replacement');
    });
    gated.setFrameSink((machineId, frame) => {
      expect(machineId).toBe(peer.id.machineId);
      if (frame.t === 'policy.changed' || frame.t === 'policy.pushed') seen.push(frame.t);
    });
    openGate(
      { t: 'policy.changed', rev: 3, doc: { profiles: [], assignments: [] }, grants: [] },
      { t: 'policy.pushed', id: 'retired', ok: true, rev: 4 },
    );
    await until(() => seen.length === 3);
    expect(seen).toEqual(['replacement', 'policy.changed', 'policy.pushed']);
  });

  it('a duplicate that replaces a live connection re-sends to the peer once', async () => {
    const [lo, hi] = await orderedPair();
    const { gated, peer, openGate, isOldClosed } = await gatedDuplicate(lo, hi);
    openGate();
    await until(isOldClosed);
    expect(gated.reconnects).toEqual([peer.id.machineId]);
  });
});

const ENDPOINT: SshEndpoint = {
  target: 'remote-box',
  node: '/usr/bin/node',
  mainJs: '/opt/conduit/main.js',
  userData: '/home/user/.conduit',
};
const OWNER_REFUSED = 'link: owner frame refused on ssh link';

/** A Duplex that reads `readable` and writes `writable`: one end of a two-way in-memory pipe. */
function bridge(readable: PassThrough, writable: PassThrough): Duplex {
  const d = new Duplex({
    read() {
      readable.resume();
    },
    write(chunk: Buffer, _enc, cb) {
      writable.write(chunk, cb);
    },
    final(cb) {
      writable.end(cb);
    },
    destroy(err, cb) {
      readable.destroy();
      writable.destroy();
      cb(err);
    },
  });
  readable.on('data', (chunk: Buffer) => {
    if (!d.push(chunk)) readable.pause();
  });
  readable.on('end', () => d.push(null));
  return d;
}

/** Two in-memory byte pipes: `near` is the dialer's stdio, `far` is what the bridge reads. */
function streamPair(): [Duplex, Duplex] {
  const ab = new PassThrough();
  const ba = new PassThrough();
  return [bridge(ba, ab), bridge(ab, ba)];
}

interface FakeSsh {
  dial: SshDial;
  args: SshEndpoint[];
  hellos: HelloFrame[];
  streams: Array<[Duplex, Duplex]>;
  /** Kills the newest ssh session from both ends, as a dropped ssh child does. */
  dropLast(): void;
}

/** Each dial hands `far` to the target's acceptStream, the way the bridge's preamble would. */
function fakeSsh(into: () => Node): FakeSsh {
  const args: SshEndpoint[] = [];
  const hellos: HelloFrame[] = [];
  const streams: Array<[Duplex, Duplex]> = [];
  const dial: SshDial = (ssh) => {
    args.push(ssh);
    const pair = streamPair();
    streams.push(pair);
    const decoder = new FrameDecoder(LINK_FRAME_MAX_BYTES);
    const captureHello = (chunk: Buffer): void => {
      for (const raw of decoder.push(chunk).frames) {
        const frame = parseLinkFrame(raw);
        if (frame?.t !== 'hello') continue;
        hellos.push(frame);
        pair[1].off('data', captureHello);
      }
    };
    pair[1].on('data', captureHello);
    into().manager.acceptStream(pair[1]);
    return { stream: pair[0], failure: async () => null };
  };
  return {
    dial,
    args,
    hellos,
    streams,
    dropLast: () => {
      const last = streams[streams.length - 1];
      if (!last) throw new Error('no ssh session to drop');
      last[0].destroy();
      last[1].destroy();
    },
  };
}

/** `a` dials `b` over a fake ssh; `b` only accepts, as an ssh target does. */
async function sshPair(bHasOwnerKey = true, intercept?: SshDial) {
  const owner = identity();
  const ownerKey = { publicKey: owner.serverPublicKey, privateKey: owner.serverPrivateKey };
  // Each side can dial the other, so either may be the controller in a test.
  const toB = fakeSsh(() => b);
  const toA = fakeSsh(() => a);
  const b = await node(bHasOwnerKey ? identity(ownerKey) : identity(), 'win-box', 0, toA.dial);
  const a = await node(identity(ownerKey), 'linux-box', 0, intercept ?? toB.dial);
  a.manager.start();
  b.manager.start();
  return { a, b, ssh: toB, reverse: toA };
}

async function expectMutual(a: Node, b: Node) {
  for (const [local, remote] of [
    [a, b],
    [b, a],
  ] as const) {
    await until(() => local.manager.view(remote.id.machineId)?.state === 'up');
    expect(local.manager.channelState(remote.id.machineId, 'dialed')).toBe('up');
    expect(local.manager.channelState(remote.id.machineId, 'accepted')).toBe('up');
    expect(local.store.links()).toEqual([
      expect.objectContaining({
        machineId: remote.id.machineId,
        controller: true,
        ssh: expect.any(Object),
      }),
    ]);
  }
}

/**
 * A proof as a stranger who holds `key` sends it. It signs as the id its hello claims, so the only
 * question left for the far end is whether `key` is the one that hello names. `opts` overrides the
 * nonce or the bound machine id, for the replay and mis-binding cases. The forger's own check of
 * our proof accepts anything: it is not under test.
 */
function forgedProof(
  key: Identity,
  claimedId: string,
  opts: { nonce?: string; bound?: string } = {},
): HelloProof {
  const claimed = { ...key, machineId: claimedId };
  return {
    sign: (peerNonce, peerMachineId) =>
      signProof(claimed, opts.nonce ?? peerNonce, opts.bound ?? peerMachineId),
    verify: () => true,
  };
}

/** A stream whose far end speaks as `hello` would, proving with `proof`: what a remote says on its ssh stream. */
function forgingStream(hello: HelloFrame, proof: HelloProof): Duplex {
  const [near, far] = streamPair();
  void openConnection(far, { hello, now: Date.now, log: quiet, proof });
  return near;
}

/**
 * A far end that answers our hello with `claim(ourHello)` and records every frame we write to it.
 * `ended` settles once we close our side, so `sent` is complete when it resolves.
 */
function claimingStream(claim: (ours: HelloFrame) => HelloFrame): {
  stream: Duplex;
  sent: LinkFrame[];
  ended: Promise<void>;
} {
  const [near, far] = streamPair();
  const sent: LinkFrame[] = [];
  const decoder = new FrameDecoder(LINK_FRAME_MAX_BYTES);
  let answered = false;
  far.on('data', (chunk: Buffer) => {
    for (const raw of decoder.push(chunk).frames) {
      const f = parseLinkFrame(raw);
      if (f === null) continue;
      sent.push(f);
      if (!answered && f.t === 'hello') {
        answered = true;
        far.write(encodeFrame(claim(f)));
      }
    }
  });
  const ended = new Promise<void>((resolve) => far.on('end', () => resolve()));
  return { stream: near, sent, ended };
}

const proofFrames = (sent: LinkFrame[]): LinkFrame[] => sent.filter((f) => f.t === 'hello.proof');

const wire: WireMessage = {
  messageId: 'm_abcdefghijklmnop',
  threadId: 't_abcdefghijklmnop',
  from: 'agent-1',
  to: ['agent-2'],
  subject: 'hi',
  kind: 'inform',
  priority: 'normal',
  sentAt: '2026-01-01T00:00:00Z',
  body: 'hello',
  attachments: [],
};

function fakeMcp(inbox: string[]): McpNetworkPort {
  return {
    spaceRuleChanges: () => [],
    localDirectory: () => [],
    // The receiver drops a message it already holds, so a redelivery after a lost ack is harmless.
    hasMessage: (messageId: string) => inbox.includes(messageId),
    messageGuestLink: () => undefined,
    storedRecipients: vi.fn(() => undefined),
    readBlob: async () => undefined,
    threadExportedTo: () => false,
    wireThreadFor: (threadId: string) => threadId,
    deliverInbound: async (msg: MessageRecord) => {
      inbox.push(msg.messageId);
      return {
        appended: true,
        outcomes: msg.to.map((handle) => ({ handle, status: 'delivered' as const, reason: null })),
        attachments: [],
      };
    },
    setRemoteStatus: async () => undefined,
    onLocalStatus: () => () => undefined,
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
  };
}

/** Messaging wired to a node the way the network service does: links from the manager, frames back in. */
function messagingOver(
  n: Node,
  mcp: McpNetworkPort,
  file = join(testTempDir('link-messaging-'), 'outbox.json'),
  after = (fn: () => void, ms: number) => {
    const h = setTimeout(fn, ms);
    return () => clearTimeout(h);
  },
): Messaging {
  const svc = createMessaging({
    file,
    guestShare: () => undefined,
    guestGeneration: () => 0,
    attachmentFreeBytes: () => Infinity,
    machineId: () => n.id.machineId,
    links: () =>
      n.manager.views().map((v) => ({
        machineId: v.machineId,
        linkId: v.linkId,
        name: v.name,
        trust: v.trust,
        transport: v.transport,
        state: v.state,
        capabilities: v.capabilities,
        peerCapabilities: v.peerCapabilities,
      })),
    send: (machineId, frame) => n.manager.send(machineId, frame),
    guestPace: (machineId, bytes) => n.manager.guestPace(machineId, bytes),
    waitWritable: (machineId) => n.manager.waitWritable(machineId),
    mcp: () => mcp,
    audit: { record: () => undefined },
    log: { warn: () => undefined, error: () => undefined },
    now: Date.now,
    after,
  });
  n.setFrameSink((machineId, f, channel) => {
    if (f.t === 'msg' || f.t === 'ack' || f.t === 'receipt') svc.onFrame(machineId, f, channel);
  });
  svc.start();
  cleanup.push(() => svc.stop());
  return svc;
}

async function guestPair(openerName = 'Ann') {
  const a = await node(identity(), openerName);
  const b = await node(identity(), 'Sam');
  const linkId = 'guest-burst';
  const recordFor = (peer: Node) => ({
    linkId,
    machineId: peer.id.machineId,
    serverKey: peer.id.serverKeyRaw.toString('base64'),
    cert: peer.cert,
  });
  a.link(guestLinkRecord(recordFor(b)));
  b.link(guestLinkRecord({ ...recordFor(a), guestRole: 'joiner', addresses: [a.address] }));
  return { a, b, linkId };
}

async function dialGuest(a: Node, b: Node) {
  const { sock } = await dial({
    address: a.address,
    cert: b.cert,
    key: b.id.serverPrivateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    peerCert: a.cert,
    peerMachineId: a.id.machineId,
    expectKeyRaw: a.id.serverKeyRaw,
    timeoutMs: 5_000,
  });
  cleanup.push(() => {
    sock.destroy();
  });
  sock.on('error', () => undefined);
  return sock;
}

it('allows only one pending application handshake from the same pinned guest', async () => {
  const { a, b } = await guestPair('꧁'.repeat(MAX_NAME_CHARS));
  a.manager.start();
  const first = await dialGuest(a, b);
  const decoder = new FrameDecoder(LINK_FRAME_MAX_BYTES);
  let helloBytes = 0;
  let peerHello: LinkFrame | null = null;
  for await (const chunk of first.iterator({ destroyOnReturn: false })) {
    helloBytes += chunk.length;
    const { frames, error } = decoder.push(chunk);
    expect(error).toBeNull();
    if (frames.length === 0) continue;
    expect(frames).toHaveLength(1);
    peerHello = parseLinkFrame(frames[0]);
    break;
  }
  expect(peerHello?.t).toBe('hello');
  expect(helloBytes + new X509Certificate(a.cert).raw.length).toBeLessThan(1024);
  const second = await dialGuest(a, b);
  second.resume();
  await until(() => second.destroyed, 750);
  expect(first.destroyed).toBe(false);
  first.write(encodeFrame(helloOf(b)));
  await until(() => a.manager.view(b.id.machineId)?.state === 'up');

  const third = await dialGuest(a, b);
  const accepted = await openConnection(third, { hello: helloOf(b), now: Date.now, log: quiet });
  expect('error' in accepted).toBe(false);
});

it.each(['fresh add', 'obsolete callback'] as const)(
  'does not keep an obsolete guest tombstone handshake after %s',
  async (kind) => {
    const { a, b } = await guestPair();
    const old = a.store.get(b.id.machineId);
    if (!old || old.trust !== 'guest') throw new Error('missing guest pin');
    a.store.revoke(b.id.machineId, Date.now());
    a.manager.start();
    const stale = await dialGuest(a, b);
    const frames: unknown[] = [];
    const decoder = new FrameDecoder(LINK_FRAME_MAX_BYTES);
    stale.on('data', (data: Buffer) => frames.push(...decoder.push(data).frames));
    stale.resume();
    await until(() => frames.length === 1);

    const fresh = { ...old, linkId: 'fresh-guest-pairing' };
    if (kind === 'fresh add') {
      a.link(fresh);
      const current = await dialGuest(a, b);
      const conn = await openConnection(current, {
        hello: helloOf(b),
        now: Date.now,
        log: quiet,
        helloTimeoutMs: 750,
      });
      expect('error' in conn).toBe(false);
      await until(() => a.manager.view(b.id.machineId)?.state === 'up');
      expect(a.manager.view(b.id.machineId)?.linkId).toBe(fresh.linkId);
    } else {
      a.store.put(fresh);
      stale.write(encodeFrame(helloOf(b)));
    }
    await until(() => stale.destroyed, 750);
    expect(frames).toHaveLength(1);
  },
);

it('paces a guest burst above the frame budget without reconnecting', {
  timeout: 30_000,
}, async () => {
  const { a, b, linkId } = await guestPair();
  const inbox: string[] = [];
  const small = Buffer.alloc(2_950_000);
  const large = Buffer.alloc(10 * 1024 * 1024);
  const sender = fakeMcp([]);
  vi.spyOn(sender, 'messageGuestLink').mockReturnValue(linkId);
  vi.spyOn(sender, 'readBlob').mockImplementation(async (sha) =>
    sha.startsWith('a') ? small : large,
  );
  const recipient = fakeMcp(inbox);
  vi.spyOn(recipient, 'storedRecipients').mockImplementation((id) =>
    inbox.includes(id) ? ['agent-2'] : undefined,
  );
  messagingOver(a, recipient);
  const outbox = join(testTempDir('guest-burst-'), 'outbox.json');
  const pending = () => {
    const parsed = parseOutboxFile(readFileSync(outbox, 'utf8'));
    if (parsed.kind !== 'ok') throw new Error('could not read the persisted burst queue');
    return new Set(parsed.entries.map((entry) => entry.message.messageId));
  };
  const sent: string[] = [];
  const send = b.manager.send.bind(b.manager);
  const watchSend = vi.spyOn(b.manager, 'send').mockImplementation((machineId, frame) => {
    if (frame.t === 'msg') sent.push(frame.message.messageId);
    return send(machineId, frame);
  });
  cleanup.push(() => {
    watchSend.mockRestore();
  });
  const timers = new Map<() => void, number>();
  const svc = messagingOver(b, sender, outbox, (fn, ms) => {
    timers.set(fn, performance.now() + ms);
    return () => {
      timers.delete(fn);
    };
  });
  let connections = 0;
  let wasUp = false;
  b.setStateSink(() => {
    const up = b.manager.view(a.id.machineId)?.state === 'up';
    if (up === wasUp) return;
    wasUp = up;
    if (up) {
      connections += 1;
      svc.linkUp(a.id.machineId);
    } else svc.linkDown(a.id.machineId);
  });
  a.manager.start();
  b.manager.start();
  await until(() => wasUp);
  const target: RemoteEntry = {
    trust: 'guest',
    guestLinkId: linkId,
    machineId: a.id.machineId,
    machine: 'Ann',
    handle: 'agent-2',
    label: 'Agent',
    display: 'agent-2@Ann',
    address: `agent-2@${a.id.machineId}`,
    link: 'up',
    tasks: false,
  };
  let offset = 0;
  const realTick = performance.now.bind(performance);
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => realTick() + offset);
  cleanup.push(() => {
    clock.mockRestore();
  });
  for (const digit of 'abcdefg') {
    expect(
      svc.enqueue(
        {
          ...wire,
          messageId: `m_${digit.repeat(16)}`,
          to: [target.address],
          attachments: [
            {
              attachmentId: 'a1',
              name: 'test.bin',
              mime: 'application/octet-stream',
              sha256: (digit === 'a' ? 'a' : 'b').repeat(64),
              bytes: digit === 'a' ? small.length : large.length,
            },
          ],
        },
        [target],
      )[0]?.status,
    ).toBe('queued');
  }
  await until(() => timers.size === 2 || a.warns.some((msg) => msg.includes('budget')));
  expect(a.warns.filter((msg) => msg.includes('budget'))).toEqual([]);
  await until(() => inbox.length === 4);
  const remaining = pending();
  const acked = new Set(sent.filter((id) => !remaining.has(id)));
  expect(acked.size).toBeGreaterThan(0);
  const sentBeforeNextWindow = sent.length;
  offset += 70_001;
  for (const [fn, deadline] of [...timers]) {
    if (performance.now() < deadline) continue;
    timers.delete(fn);
    fn();
  }
  await until(() => pending().size === 0);
  expect(sent.slice(sentBeforeNextWindow).some((id) => acked.has(id))).toBe(false);
  expect(inbox).toHaveLength(7);
  expect(new Set(inbox).size).toBe(7);
  expect(connections).toBe(1);
  expect(a.warns.filter((msg) => msg.includes('budget'))).toEqual([]);
});

it('increases guest reconnect backoff after reconnecting with less than a hello left in the budget', {
  timeout: 15_000,
}, async () => {
  const { a, b } = await guestPair();
  const received: string[] = [];
  a.setFrameSink((_peer, frame) => {
    if (frame.t === 'msg') received.push(frame.message.messageId);
  });
  a.manager.start();
  b.manager.start();
  await until(() => b.manager.view(a.id.machineId)?.state === 'up');
  const frame: LinkFrame = {
    t: 'msg',
    message: {
      ...wire,
      attachments: [
        {
          name: 'test.bin',
          mime: 'application/octet-stream',
          data: Buffer.alloc(10 * 1024 * 1024).toString('base64'),
        },
      ],
    },
  };
  for (let i = 0; i < 4; i++) {
    b.manager.send(a.id.machineId, frame);
    await b.manager.waitWritable(a.id.machineId);
  }
  const padding: LinkFrame = { t: 'msg', message: { ...wire, body: '' } };
  const fill =
    GUEST_FRAME_BUDGET_BYTES - 64 - 4 * encodeFrame(frame).length - encodeFrame(padding).length;
  padding.message.body = 'a'.repeat(fill);
  b.manager.send(a.id.machineId, padding);
  await until(() => received.length === 5, 4_000);
  expect(a.warns.filter((msg) => msg.includes('budget'))).toEqual([]);
  const next: LinkFrame = { t: 'msg', message: wire };
  b.manager.send(a.id.machineId, next);
  await until(
    () =>
      a.warns.filter((msg) => msg.includes('budget')).length === 1 &&
      b.manager.view(a.id.machineId)?.state === 'down',
  );
  await until(() => b.manager.view(a.id.machineId)?.state === 'up');
  b.manager.send(a.id.machineId, next);
  await until(
    () =>
      a.warns.filter((msg) => msg.includes('budget')).length === 2 &&
      b.manager.view(a.id.machineId)?.state === 'down',
  );
  const retries = b.scheduledDelays.filter((ms) => ms !== 0 && ms !== 5000);
  expect(retries).toEqual([1_000, 2_000]);
});

it('resends a guest directory only when it changes or the connection is replaced', async () => {
  const { a, b } = await guestPair();
  const received: LinkFrame[] = [];
  b.setFrameSink((_peer, frame) => received.push(frame));
  a.manager.start();
  b.manager.start();
  await until(() => b.manager.view(a.id.machineId)?.state === 'up');
  const first: LinkFrame = { t: 'guest.directory', sessions: [] };
  const changed: LinkFrame = {
    t: 'guest.directory',
    sessions: [{ handle: 'agent-2', label: 'Agent', tasks: false }],
  };
  a.manager.send(b.id.machineId, first);
  a.manager.send(b.id.machineId, first);
  a.manager.send(b.id.machineId, changed);
  a.manager.send(b.id.machineId, changed);
  await until(() =>
    received.some((frame) => frame.t === 'guest.directory' && frame.sessions.length > 0),
  );
  expect(received).toEqual([first, changed]);
  await b.manager.stop();
  await until(() => a.manager.view(b.id.machineId)?.state === 'down');
  b.manager.start();
  await until(
    () =>
      a.manager.view(b.id.machineId)?.state === 'up' &&
      b.manager.view(a.id.machineId)?.state === 'up',
  );
  a.manager.send(b.id.machineId, changed);
  await until(() => received.length === 3);
  expect(received).toEqual([first, changed, changed]);
});

it('uses the base retry delay after an own-link outage and normal flap', {
  timeout: 20_000,
}, async () => {
  const { a, b, ssh } = await sshPair();
  expect((await a.manager.addSshPeer(ENDPOINT)).ok).toBe(true);
  await until(() => a.manager.view(b.id.machineId)?.state === 'up');
  await b.manager.stop();
  await until(() => a.scheduledDelays.includes(4_000));
  b.manager.start();
  await until(() => a.manager.view(b.id.machineId)?.state === 'up');
  ssh.dropLast();
  await until(() => a.manager.view(b.id.machineId)?.state === 'down');
  expect(a.scheduledDelays.filter((ms) => ms !== 0 && ms !== 5000)).toEqual([
    1000, 2000, 4000, 1000,
  ]);
});

describe('ssh links', { timeout: 60_000 }, () => {
  it('persists mute on dialed ssh links and refreshes their views without notifying the peer', async () => {
    const { a, b } = await sshPair();
    const id = b.id.machineId;
    expect(a.manager).toHaveProperty('setAlertsMuted', expect.any(Function));
    expect(a.manager.setAlertsMuted(id, true)).toBe('not-found');
    expect(await a.manager.addSshPeer(ENDPOINT)).toEqual({ ok: true, machineId: id });
    await until(() => b.manager.view(a.id.machineId)?.state === 'up');
    expect(b.manager.setAlertsMuted(a.id.machineId, true)).toBe('refused');
    expect(a.manager.setAlertsMuted(id, true)).toBe('ok');
    expect(a.store.get(id)).toHaveProperty('alertsMuted', true);
    expect(a.manager.view(id)).toHaveProperty('alertsMuted', true);
    expect(b.manager.view(a.id.machineId)).not.toHaveProperty('alertsMuted');
    expect(a.manager.setAlertsMuted(id, false)).toBe('ok');
    expect(a.store.get(id)).not.toHaveProperty('alertsMuted');
    expect(a.manager.view(id)).not.toHaveProperty('alertsMuted');
  });

  it('an ssh link to a server with no owner key works', async () => {
    const { a, b } = await sshPair(false);
    expect(await a.manager.addSshPeer(ENDPOINT)).toEqual({ ok: true, machineId: b.id.machineId });
    await until(() => b.manager.view(a.id.machineId)?.state === 'up');
    expect(a.manager.view(b.id.machineId)?.state).toBe('up');
    expect(a.store.get(b.id.machineId)?.ownerKey).toBeNull();
  });

  it('a dialed ssh record is named after its target, and a redial does not rename it', async () => {
    const { a, b, ssh } = await sshPair();
    expect(await a.manager.addSshPeer(ENDPOINT)).toEqual({ ok: true, machineId: b.id.machineId });
    expect(a.store.get(b.id.machineId)?.name).toBe(ENDPOINT.target);
    // A dropped ssh session redials, and B's hello on the new stream names B 'win-box'.
    ssh.dropLast();
    await until(() => a.manager.view(b.id.machineId)?.state !== 'up');
    await until(() => a.manager.view(b.id.machineId)?.state === 'up');
    expect(a.store.get(b.id.machineId)?.name).toBe(ENDPOINT.target);
  });

  it("a linked peer's session with a handle is counted by its machine and listed as its row", async () => {
    const { a, b } = await sshPair();
    expect((await a.manager.addSshPeer(ENDPOINT)).ok).toBe(true);
    await until(() => b.manager.view(a.id.machineId)?.state === 'up');
    await until(() => a.manager.view(b.id.machineId)?.state === 'up');
    // Both sides of an ssh link carry messaging and monitor. The dialer's record for B has no drive;
    // B's record for its controller does (plan CON-41 decision 3).
    expect(a.store.get(b.id.machineId)?.capabilities).toEqual(OWN_DEFAULT_CAPABILITIES);
    expect(b.store.get(a.id.machineId)?.capabilities).toEqual({
      ...OWN_DEFAULT_CAPABILITIES,
      drive: true,
    });
    const session: MonitorSession = {
      sessionId: 'sid-claude-1',
      handle: 'claude-1',
      label: 'claude-1',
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
    // What B's monitor publisher sends: its snapshot, shaped by its own capabilities for A.
    const caps = b.manager.view(a.id.machineId)?.capabilities;
    if (caps === undefined) throw new Error('B has no view of A');
    const snapshot = snapshotFor(
      caps,
      {
        sessions: () => [{ ...session, spaceId: null }],
        spaceIds: () => ({ ids: new Set(), complete: true }),
        requests: () => [],
        youUnread: () => 0,
        ownerPresence: () => 'here',
        agents: () => [],
      },
      1,
    );
    if (snapshot === null) throw new Error('B sends nothing to A');
    const directory = createRemoteDirectory();
    const linkInfo = () => a.manager.views();
    directory.setLinks(linkInfo(), 'linux-box');
    a.setFrameSink((machineId, f) => {
      if (f.t === 'snapshot') directory.apply(machineId, f.snapshot);
    });
    expect(b.manager.send(a.id.machineId, { t: 'snapshot', snapshot })).toBe(true);
    const machines = createMachines({
      refreshRuntime: async () => null,
      manager: a.manager,
      store: a.store,
      bootstrap: () => Promise.reject(new Error('not used: the machine is pinned')),
      directory,
      probe: () => Promise.reject(new Error('not used: no probe is run')),
      changed: () => undefined,
    });
    await until(() =>
      machines.list().some((m) => m.machine_id === b.id.machineId && m.sessions === 1),
    );
    expect(directory.entries()).toMatchObject([{ handle: 'claude-1', machineId: b.id.machineId }]);
  });

  it('acceptStream answers a tombstoned peer with revoked and does not re-link it', async () => {
    const { a, b } = await sshPair();
    const bKey = b.id.serverKeyRaw.toString('base64');
    a.store.addSsh({
      machineId: b.id.machineId,
      serverKey: bKey,
      ownerKey: null,
      name: 'win-box',
      ssh: null,
    });
    a.store.revoke(b.id.machineId, Date.now());
    const [x, y] = streamPair();
    cleanup.push(async () => {
      x.destroy();
      y.destroy();
    });
    a.manager.acceptStream(y);
    const frames: LinkFrame[] = [];
    const conn = await openConnection(x, {
      hello: helloOf(b),
      now: Date.now,
      log: quiet,
      proof: forgedProof(b.id, b.id.machineId),
    });
    if ('error' in conn) throw new Error('connection failed');
    conn.start({
      onMalformedMessage: () => undefined,
      onFrame: (f) => frames.push(f),
      onClose: () => undefined,
    });
    await until(() => frames.some((f) => f.t === 'revoked'));
    expect(a.store.get(b.id.machineId)).toBeNull();
  });

  it('addSshPeer re-adds a revoked peer and clears its tombstone', async () => {
    const { a, b } = await sshPair();
    const bKey = b.id.serverKeyRaw.toString('base64');
    await a.manager.addSshPeer(ENDPOINT);
    await until(() => b.manager.view(a.id.machineId)?.state === 'up');
    // B is away while A revokes it, so B never learns of the revoke and keeps no tombstone.
    await b.manager.stop();
    expect(a.manager.revoke(b.id.machineId)).toBe(true);
    b.manager.start();
    expect((await a.manager.addSshPeer(ENDPOINT)).ok).toBe(true);
    expect(a.manager.view(b.id.machineId)?.state).toBe('up');
    expect(a.store.get(b.id.machineId)).toMatchObject({ transport: 'ssh', ssh: ENDPOINT });
    expect('tombstone' in (a.store.byServerKey(bKey) ?? {})).toBe(false);
  });

  it('preserves accepted state and capability edits after an incompatible dial and a fresh add', async () => {
    let oldHello: HelloFrame | undefined;
    let dial = refuseSsh;
    const pair = await sshPair(true, (endpoint) => {
      const old = oldHello;
      if (!old) return dial(endpoint);
      const reply = claimingStream((hello) => ({
        ...old,
        nonce: hello.nonce,
        protocol: { ...LINK_PROTOCOL, minor: 12 },
      }));
      return { stream: reply.stream, failure: async () => null };
    });
    const { a, b, ssh } = pair;
    dial = ssh.dial;
    await b.manager.addSshPeer({ ...ENDPOINT, target: 'linux-box' });
    await until(() => a.manager.view(b.id.machineId)?.state === 'up');
    expect((await a.manager.addSshPeer(ENDPOINT)).ok).toBe(true);
    await expectMutual(a, b);
    oldHello = helloOf(b);
    ssh.dropLast();
    await until(() => a.manager.channelState(b.id.machineId, 'dialed') === 'incompatible');
    expect(a.manager.channelState(b.id.machineId, 'accepted')).toBe('up');
    const view = a.manager.view(b.id.machineId);
    if (!view) throw new Error('missing mutual link');
    expect
      .soft(a.manager.setCapability(b.id.machineId, 'monitor', true, view.editToken))
      .toBe('ok');
    oldHello = undefined;
    expect((await a.manager.addSshPeer(ENDPOINT)).ok).toBe(true);
    await expectMutual(a, b);
  });

  it('refuses an old accepted back-link before signing and keeps the dialed peer up', async () => {
    const { a, b } = await sshPair();
    expect((await a.manager.addSshPeer(ENDPOINT)).ok).toBe(true);
    const reply = claimingStream((ours) => ({
      ...helloOf(b),
      nonce: ours.nonce,
      protocol: { ...LINK_PROTOCOL, minor: 12 },
    }));
    a.manager.acceptStream(reply.stream);
    await until(
      () =>
        proofFrames(reply.sent).length > 0 ||
        a.audit.some(
          (event) => event.kind === 'link.refused' && event.detail?.reason === 'incompatible',
        ),
      2_500,
    );
    expect(proofFrames(reply.sent)).toEqual([]);
    expect(a.audit.at(-1)).toMatchObject({
      kind: 'link.refused',
      peer: b.id.machineId,
      detail: { reason: 'incompatible' },
    });
    expect(a.manager.channelState(b.id.machineId, 'dialed')).toBe('up');
    expect(a.store.get(b.id.machineId)).not.toHaveProperty('controller');
  });

  it('an identity change closes both streams of a mutual peer', async () => {
    let impostor: Node | undefined;
    let dial = refuseSsh;
    const pair = await sshPair(true, (endpoint) => {
      if (!impostor) return dial(endpoint);
      const other = impostor;
      const fake = claimingStream(() => helloOf(other));
      return { stream: fake.stream, failure: async () => null };
    });
    const { a, b, ssh, reverse } = pair;
    dial = ssh.dial;
    expect((await b.manager.addSshPeer({ ...ENDPOINT, target: 'linux-box' })).ok).toBe(true);
    await until(() => a.manager.view(b.id.machineId)?.state === 'up');
    expect((await a.manager.addSshPeer(ENDPOINT)).ok).toBe(true);
    await expectMutual(a, b);
    impostor = await node(identity(), 'impostor');
    expect(await a.manager.addSshPeer(ENDPOINT)).toMatchObject({
      ok: false,
      error: { code: 'identity-changed' },
    });
    expect(a.manager.channelState(b.id.machineId, 'dialed')).toBe('identity-changed');
    expect(a.manager.channelState(b.id.machineId, 'accepted')).toBe('identity-changed');
    expect(ssh.streams[0]?.[0].writableEnded).toBe(true);
    expect(reverse.streams[0]?.[1].writableEnded).toBe(true);
  });

  it('adding back a machine that added me gives one record with both directions up', async () => {
    const { a, b } = await sshPair();
    await b.manager.addSshPeer({ ...ENDPOINT, target: 'linux-box' });
    await until(() => a.manager.view(b.id.machineId)?.state === 'up');
    expect(a.store.get(b.id.machineId)?.ssh).toBeNull();
    expect(await a.manager.addSshPeer(ENDPOINT)).toEqual({ ok: true, machineId: b.id.machineId });
    await expectMutual(a, b);
  });

  it('both adding at once end with one record each and both directions up', async () => {
    const { a, b } = await sshPair();
    expect(
      await Promise.all([
        a.manager.addSshPeer(ENDPOINT),
        b.manager.addSshPeer({ ...ENDPOINT, target: 'linux-box' }),
      ]),
    ).toEqual([
      { ok: true, machineId: b.id.machineId },
      { ok: true, machineId: a.id.machineId },
    ]);
    await expectMutual(a, b);
  });

  async function mutualPair() {
    const pair = await sshPair();
    const { a, b } = pair;
    expect((await b.manager.addSshPeer({ ...ENDPOINT, target: 'linux-box' })).ok).toBe(true);
    await until(() => a.manager.view(b.id.machineId)?.state === 'up');
    expect((await a.manager.addSshPeer(ENDPOINT)).ok).toBe(true);
    await expectMutual(a, b);
    return pair;
  }

  it('the next authenticated accepted connection restores a controller key lost in an older rewrite', async () => {
    const { a, b, reverse } = await mutualPair();
    const record = a.store.get(b.id.machineId);
    if (record?.trust !== 'own') throw new Error('expected an own link');
    const { controller: _controller, ...rewritten } = record;
    a.store.put(rewritten);
    expect(a.store.get(b.id.machineId)).not.toHaveProperty('controller');

    reverse.dropLast();
    await until(() => reverse.streams.length === 2);
    await until(() => a.manager.channelState(b.id.machineId, 'accepted') === 'up');
    expect(a.store.get(b.id.machineId)).toEqual(record);
  });

  it('delivers human authority only from an authenticated accepted SSH stream', async () => {
    const { a, b, ssh } = await sshPair();
    const authority: boolean[] = [];
    const mcp = fakeMcp([]);
    const deliver = mcp.deliverInbound;
    mcp.deliverInbound = (record, blobs, human, guest) => {
      authority.push(human === true);
      return deliver(record, blobs, human, guest);
    };
    messagingOver(a, mcp);
    const messages = [
      'm_aaaaaaaaaaaaaaaa',
      'm_bbbbbbbbbbbbbbbb',
      'm_cccccccccccccccc',
      'm_dddddddddddddddd',
      'm_eeeeeeeeeeeeeeee',
    ].map((messageId) => ({ t: 'msg', message: { ...wire, messageId, from: 'you' } }) as const);
    await b.manager.addSshPeer({ ...ENDPOINT, target: 'linux-box' });
    await until(() => a.manager.channelState(b.id.machineId, 'accepted') === 'up');
    expect(b.manager.send(a.id.machineId, messages[0])).toBe(true);
    await until(() => authority.length === 1);
    expect((await a.manager.addSshPeer(ENDPOINT)).ok).toBe(true);
    await expectMutual(a, b);
    expect(b.manager.send(a.id.machineId, messages[1])).toBe(true);
    await until(() => authority.length === 2);
    ssh.streams[0]?.[1].write(encodeFrame(messages[2]));
    await until(() => authority.length === 3);
    expect(b.manager.forgetDialed(a.id.machineId)).toBe(true);
    await until(() => a.manager.channelState(b.id.machineId, 'accepted') === 'down');
    expect(b.manager.send(a.id.machineId, messages[3])).toBe(true);
    await until(() => authority.length === 4);

    const current = a.store.get(b.id.machineId);
    if (current?.trust !== 'own') throw new Error('missing mutual record');
    const { controller: _controller, ...rewritten } = current;
    a.store.put(rewritten);
    expect(a.manager.isSshController(b.id.machineId)).toBe(false);
    await a.manager.stop();
    a.manager.start();
    await until(
      () => ssh.streams.length > 1 && b.manager.messagingView(a.id.machineId)?.state === 'up',
    );
    expect(b.manager.send(a.id.machineId, messages[4])).toBe(true);
    await until(() => authority.length === 5);
    expect(authority).toEqual([true, true, false, false, false]);
  });

  it('a control frame on a connection I dialed is dropped and audited', async () => {
    const { a, b, ssh } = await mutualPair();
    const received: LinkFrame[] = [];
    a.setFrameSink((_id, frame) => received.push(frame));
    const control = { t: 'drive.input', sessionId: 's1', data: 'eA==' } as const;
    const stream = ssh.streams[0]?.[1];
    if (!stream) throw new Error('missing dialed stream');
    stream.write(encodeFrame(control));
    stream.write(encodeFrame(control));
    const marker = { t: 'msg', message: wire } as const;
    stream.write(encodeFrame(marker));
    await until(() => received.length > 0);
    expect(received).toEqual([marker]);
    expect(a.audit.filter((event) => event.kind === 'link.refused')).toEqual([
      expect.objectContaining({
        peer: b.id.machineId,
        detail: { transport: 'ssh', reason: 'direction' },
      }),
    ]);
    expect(b.manager.send(a.id.machineId, control)).toBe(true);
    await until(() => received.length > 1);
    expect(received[1]).toEqual(control);
  });

  it('the hello I send when dialing never grants drive, though the record does', async () => {
    const { a, b, ssh } = await mutualPair();
    expect(a.store.get(b.id.machineId)?.capabilities.drive).toBe(true);
    expect(b.store.get(a.id.machineId)?.capabilities.drive).toBe(true);
    expect(a.manager.view(b.id.machineId)?.peerCapabilities?.drive).toBe(true);
    ssh.dropLast();
    await until(() => ssh.hellos.length === 2);
    expect(ssh.hellos[1]?.capabilities.drive).toBe(false);
  });

  it('capability updates hide drive on the dialed stream and preserve inbound drive', async () => {
    const { a, b, ssh } = await mutualPair();
    const frames: LinkFrame[] = [];
    const socket = ssh.streams[0]?.[1];
    if (!socket) throw new Error('missing dialed stream');
    const decoder = new FrameDecoder(LINK_FRAME_MAX_BYTES);
    socket.on('data', (bytes: Buffer) => {
      for (const raw of decoder.push(bytes).frames) {
        const frame = parseLinkFrame(raw);
        if (frame) frames.push(frame);
      }
    });
    const view = a.manager.view(b.id.machineId);
    if (!view) throw new Error('missing mutual link');
    expect(a.manager.setCapability(b.id.machineId, 'drive', true, view.editToken)).toBe('ok');
    await until(() => frames.some((frame) => frame.t === 'caps'));
    expect(frames.find((frame) => frame.t === 'caps')).toMatchObject({
      capabilities: { drive: false, monitor: true },
    });
    expect(a.store.get(b.id.machineId)?.capabilities.drive).toBe(true);
  });

  it('losing one direction leaves the other up and the either lane moves', async () => {
    const { a, b, ssh } = await mutualPair();
    const replacements: string[] = [];
    const observed: Array<[LinkState | null, LinkState | null]> = [];
    a.setReplacementSink((id) => replacements.push(id));
    a.setStateSink(() => {
      observed.push([
        a.manager.channelState(b.id.machineId, 'dialed'),
        a.manager.channelState(b.id.machineId, 'accepted'),
      ]);
    });
    a.reconnects.length = 0;
    ssh.dropLast();
    await until(() => a.manager.channelState(b.id.machineId, 'dialed') === 'down');
    expect(a.manager.channelState(b.id.machineId, 'accepted')).toBe('up');
    expect(a.manager.view(b.id.machineId)?.state).toBe('down');
    expect(
      a.manager.send(b.id.machineId, { t: 'drive.input', sessionId: 's1', data: 'eA==' }),
    ).toBeNull();
    const received: LinkFrame[] = [];
    b.setFrameSink((_id, frame) => received.push(frame));
    const marker = { t: 'msg', message: wire } as const;
    expect(a.manager.send(b.id.machineId, marker)).toBe(true);
    await until(() => received.length > 0);
    expect(received).toEqual([marker]);
    expect(replacements).toEqual([b.id.machineId]);
    expect(a.reconnects).toEqual([b.id.machineId]);
    expect(a.manager.messagingView(b.id.machineId)?.state).toBe('up');
    await until(() => a.manager.channelState(b.id.machineId, 'dialed') === 'up');
    expect(observed).toContainEqual(['down', 'up']);
    expect(observed).toContainEqual(['up', 'up']);
  });

  it('a back-link with a peer below minor 13 is refused before our proof is sent, as incompatible', async () => {
    let reply: ReturnType<typeof claimingStream> | undefined;
    const { a, b } = await sshPair(true, () => {
      reply = claimingStream((ours) => ({
        ...helloOf(b),
        nonce: ours.nonce,
        protocol: { ...LINK_PROTOCOL, minor: 12 },
      }));
      return { stream: reply.stream, failure: async () => null };
    });
    expect((await b.manager.addSshPeer({ ...ENDPOINT, target: 'linux-box' })).ok).toBe(true);
    await until(() => a.manager.view(b.id.machineId)?.state === 'up');
    expect(await a.manager.addSshPeer(ENDPOINT)).toEqual({
      ok: false,
      error: { code: 'incompatible', machine: ENDPOINT.target },
    });
    if (!reply) throw new Error('missing reply');
    expect(proofFrames(reply.sent)).toEqual([]);
    expect(a.manager.channelState(b.id.machineId, 'accepted')).toBe('up');
    expect(a.store.get(b.id.machineId)?.ssh).toBeNull();
  });

  it('forgetting the dialed endpoint keeps accepted state and never schedules an SSH dial after restart', async () => {
    const { a, b, ssh } = await mutualPair();
    expect(a.manager.forgetDialed(b.id.machineId)).toBe(true);
    expect(a.manager.channelState(b.id.machineId, 'accepted')).toBe('up');
    expect(a.manager.channelState(b.id.machineId, 'dialed')).toBe('down');
    expect(ssh.streams[0]?.[0].writableEnded).toBe(true);
    const send = { t: 'drive.input', sessionId: 's1', data: 'typed' } as const;
    const received: LinkFrame[] = [];
    a.setFrameSink((_machineId, frame) => received.push(frame));
    expect(b.manager.send(a.id.machineId, send)).toBe(true);
    await until(() => received.some((frame) => frame.t === 'drive.input'));
    expect(received).toContainEqual(send);
    await a.manager.stop();
    a.scheduledDelays.length = 0;
    a.manager.start();
    expect(a.scheduledDelays).not.toContain(0);
    expect(ssh.args).toHaveLength(1);
  });

  it('revoke closes both', async () => {
    const { a, b, ssh, reverse } = await mutualPair();
    expect(a.manager.revoke(b.id.machineId)).toBe(true);
    expect(a.manager.channelState(b.id.machineId, 'dialed')).toBe('revoked');
    expect(a.manager.channelState(b.id.machineId, 'accepted')).toBe('revoked');
    await until(() => b.manager.view(a.id.machineId)?.state === 'revoked');
    await until(
      () => ssh.streams[0]?.[0].destroyed === true && reverse.streams[0]?.[1].destroyed === true,
    );
  });

  it('acceptStream pins a new controller, and a second key under its machine id is refused', async () => {
    const { a, b } = await sshPair();
    expect(await a.manager.addSshPeer(ENDPOINT)).toEqual({ ok: true, machineId: b.id.machineId });
    await until(() => b.manager.view(a.id.machineId)?.state === 'up');
    expect(b.store.get(a.id.machineId)).toMatchObject({ transport: 'ssh', ssh: null });
    expect(a.store.get(b.id.machineId)).toMatchObject({ transport: 'ssh', ssh: ENDPOINT });

    // Another key claiming A's machine id is not a sound hello (the id is the key's hash), so it is
    // refused before any identity rule runs, and the pinned record and link are untouched.
    const impostor = identity();
    await acceptForged(
      b,
      { ...helloOf(a), serverKey: impostor.serverKeyRaw.toString('base64') },
      forgedProof(impostor, a.id.machineId),
    );
    expect(b.warns).toContain(HELLO_REFUSED);
    expect(b.store.get(a.id.machineId)?.serverKey).toBe(a.id.serverKeyRaw.toString('base64'));
    expect(b.manager.view(a.id.machineId)?.state).toBe('up');
  });

  it('addSshPeer pins B, and a stream close redials with backoff using the injected sshDial', async () => {
    const { a, b, ssh } = await sshPair();
    expect((await a.manager.addSshPeer(ENDPOINT)).ok).toBe(true);
    await until(() => b.manager.view(a.id.machineId)?.state === 'up');
    ssh.dropLast();
    await until(
      () =>
        ssh.streams.length === 2 &&
        a.manager.view(b.id.machineId)?.state === 'up' &&
        b.manager.view(a.id.machineId)?.state === 'up',
    );
    expect(ssh.args).toEqual([ENDPOINT, ENDPOINT]);
  });

  it('an owner frame on an ssh link is dropped', async () => {
    const { a, b } = await sshPair();
    await a.manager.addSshPeer(ENDPOINT);
    await until(() => b.manager.view(a.id.machineId)?.state === 'up');
    expect(
      b.manager.send(a.id.machineId, { t: 'owner', publicKey: 'AAAA', privateKey: 'BBBB' }),
    ).toBe(true);
    await until(() => a.warns.includes(OWNER_REFUSED));
    expect(a.ownerKeys).toEqual([]);
    expect(a.manager.view(b.id.machineId)?.state).toBe('up');
  });

  it('messages queued while an ssh link is down are delivered once after redial', async () => {
    const { a, b, ssh } = await sshPair();
    const bInbox: string[] = [];
    const svcA = messagingOver(a, fakeMcp([]));
    const svcB = messagingOver(b, fakeMcp(bInbox));
    const recipient = {
      handle: 'agent-2',
      address: `agent-2@${b.id.machineId}`,
      machineId: b.id.machineId,
    } as RemoteEntry;
    await a.manager.addSshPeer(ENDPOINT);
    const bothUp = () =>
      a.manager.view(b.id.machineId)?.state === 'up' &&
      b.manager.view(a.id.machineId)?.state === 'up';
    await until(bothUp);
    svcA.linkUp(b.id.machineId);
    svcB.linkUp(a.id.machineId);

    ssh.dropLast();
    await until(() => !bothUp());
    svcA.linkDown(b.id.machineId);
    svcB.linkDown(a.id.machineId);
    svcA.enqueue({ ...wire, attachments: [] }, [recipient]);

    await until(() => ssh.streams.length === 2 && bothUp());
    svcA.linkUp(b.id.machineId);
    svcB.linkUp(a.id.machineId);
    await until(() => bInbox.length === 1);
    // Exactly once: a second copy would land after the first ack, so give one a window to appear.
    await new Promise((r) => setTimeout(r, 300));
    expect(bInbox).toHaveLength(1);
  });
});

const SELF_LINK = 'link: ssh self-link refused';
const HELLO_REFUSED = 'link: ssh hello refused';
const PROOF_REFUSED = 'link: ssh proof refused';

/**
 * Accepts a stream whose far end sends `hello` and proves with `proof`. A refused handshake returns
 * at once, since the far end never comes up; an accepted one resolves when the acceptor closes it.
 */
async function acceptForged(target: Node, hello: HelloFrame, proof: HelloProof): Promise<void> {
  const [x, y] = streamPair();
  cleanup.push(async () => {
    x.destroy();
    y.destroy();
  });
  target.manager.acceptStream(y);
  const conn = await openConnection(x, { hello, now: Date.now, log: quiet, proof });
  if ('error' in conn) return;
  await new Promise<void>((resolve) =>
    conn.start({
      onMalformedMessage: () => undefined,
      onFrame: () => undefined,
      onClose: () => resolve(),
    }),
  );
}

describe('ssh hello identity and per-host pinning', { timeout: 60_000 }, () => {
  it('a hello whose machine id is not the hash of its key is refused on accept', async () => {
    const { a, b } = await sshPair();
    await acceptForged(
      b,
      { ...helloOf(a), machineId: 'm-00000000' },
      forgedProof(a.id, 'm-00000000'),
    );
    expect(b.store.links()).toEqual([]);
    expect(b.warns).toContain(HELLO_REFUSED);
  });

  it('a hello whose key is not a raw 32-byte key is refused on accept, before any proof', async () => {
    const { a, b } = await sshPair();
    // The malformed key is refused by the pre-sign identity check, so no proof is ever signed for it.
    await acceptForged(
      b,
      { ...helloOf(a), serverKey: 'not-a-key' },
      forgedProof(a.id, a.id.machineId),
    );
    expect(b.store.links()).toEqual([]);
    expect(b.warns).toContain(HELLO_REFUSED);
    expect(b.warns).not.toContain(PROOF_REFUSED);
  });

  it('a hello naming this machine is refused as a self-link on accept', async () => {
    const { b } = await sshPair();
    await acceptForged(b, helloOf(b), forgedProof(b.id, b.id.machineId));
    expect(b.store.links()).toEqual([]);
    expect(b.warns).toContain(SELF_LINK);
  });

  it('a dialed hello whose machine id is forged is bad-hello, and nothing is stored', async () => {
    const owner = identity();
    const ownerKey = { publicKey: owner.serverPublicKey, privateKey: owner.serverPrivateKey };
    const c = await node(identity(ownerKey), 'c-box');
    const a = await node(identity(ownerKey), 'linux-box', 0, () => ({
      stream: forgingStream(
        { ...helloOf(c), machineId: 'm-00000000' },
        forgedProof(c.id, 'm-00000000'),
      ),
      failure: async () => null,
    }));
    a.manager.start();
    expect(await a.manager.addSshPeer(ENDPOINT)).toEqual({
      ok: false,
      error: { code: 'bad-hello' },
    });
    expect(a.store.links()).toEqual([]);
  });

  it('a dial that reaches this machine is refused as a self-link', async () => {
    const owner = identity();
    const ownerKey = { publicKey: owner.serverPublicKey, privateKey: owner.serverPrivateKey };
    const self: Node = await node(identity(ownerKey), 'self-box', 0, () => {
      const [near, far] = streamPair();
      self.manager.acceptStream(far);
      return { stream: near, failure: async () => null };
    });
    self.manager.start();
    expect(await self.manager.addSshPeer(ENDPOINT)).toEqual({
      ok: false,
      error: { code: 'bad-hello' },
    });
    expect(self.warns).toContain(SELF_LINK);
    expect(self.store.links()).toEqual([]);
  });

  it('a peer claiming a known machine id and key under another target is identity-conflict', async () => {
    const owner = identity();
    const ownerKey = { publicKey: owner.serverPublicKey, privateKey: owner.serverPrivateKey };
    const c = await node(identity(ownerKey), 'c-box');
    const toC = fakeSsh(() => c);
    const a = await node(identity(ownerKey), 'linux-box', 0, (ssh) =>
      ssh.target === 'c-target'
        ? toC.dial(ssh)
        : {
            stream: forgingStream(helloOf(c), forgedProof(c.id, c.id.machineId)),
            failure: async () => null,
          },
    );
    c.manager.start();
    a.manager.start();
    expect((await a.manager.addSshPeer({ ...ENDPOINT, target: 'c-target' })).ok).toBe(true);
    await until(() => a.manager.view(c.id.machineId)?.state === 'up');
    const before = a.store.get(c.id.machineId);

    expect(await a.manager.addSshPeer({ ...ENDPOINT, target: 'b-target' })).toEqual({
      ok: false,
      error: { code: 'identity-conflict', machine: 'c-target' },
    });
    expect(a.store.get(c.id.machineId)).toEqual(before);
    // The link that was pinned for C still carries its frames to C.
    const got: LinkFrame[] = [];
    c.setFrameSink((_machineId, f) => got.push(f));
    expect(a.manager.send(c.id.machineId, { t: 'view.close', viewId: 'after' })).toBe(true);
    await until(() => got.some((f) => f.t === 'view.close' && f.viewId === 'after'));
  });

  // A reinstalled remote (or an impostor on the same target) has a new key, so a new machine id.
  // Spec 6: the known target is refused until the owner acts, and the old pin is left as it was.
  it('a known ssh target answering with a new identity is identity-changed, and nothing is stored', async () => {
    const owner = identity();
    const ownerKey = { publicKey: owner.serverPublicKey, privateKey: owner.serverPrivateKey };
    const b = await node(identity(ownerKey), 'win-box');
    const toB = fakeSsh(() => b);
    const reinstalled = await node(identity(), 'win-box');
    let reinstalledAnswers = false;
    const a = await node(identity(ownerKey), 'linux-box', 0, (ssh) =>
      reinstalledAnswers
        ? {
            stream: forgingStream(
              helloOf(reinstalled),
              forgedProof(reinstalled.id, reinstalled.id.machineId),
            ),
            failure: async () => null,
          }
        : toB.dial(ssh),
    );
    b.manager.start();
    a.manager.start();
    expect((await a.manager.addSshPeer(ENDPOINT)).ok).toBe(true);
    await until(() => a.manager.view(b.id.machineId)?.state === 'up');
    const before = a.store.get(b.id.machineId);

    reinstalledAnswers = true;
    expect(await a.manager.addSshPeer(ENDPOINT)).toEqual({
      ok: false,
      error: { code: 'identity-changed' },
    });
    expect(a.store.get(b.id.machineId)).toEqual(before);
    expect(a.store.links()).toHaveLength(1);
    expect(a.manager.view(b.id.machineId)?.state).toBe('identity-changed');
  });

  it('a dial to the same target updates the endpoint the record was pinned with', async () => {
    const { a, b } = await sshPair();
    expect((await a.manager.addSshPeer(ENDPOINT)).ok).toBe(true);
    await until(() => b.manager.view(a.id.machineId)?.state === 'up');
    const moved = { ...ENDPOINT, mainJs: '/opt/conduit-new/main.js' };
    expect((await a.manager.addSshPeer(moved)).ok).toBe(true);
    expect(a.store.get(b.id.machineId)?.ssh).toEqual(moved);
    expect(a.store.get(b.id.machineId)).not.toHaveProperty('controller');
    expect(a.manager.isSshController(b.id.machineId)).toBe(false);
  });

  it('refreshes a pinned endpoint once and refuses a superseded runtime snapshot', async () => {
    const { a, b, ssh } = await sshPair();
    expect(await a.manager.addSshPeer(ENDPOINT)).toEqual({ ok: true, machineId: b.id.machineId });
    const old = a.store.get(b.id.machineId);
    if (old === null) throw new Error('missing machine pin');
    a.store.setMachine(b.id.machineId, {
      os: 'macos',
      arch: 'arm64',
      version: '1.2.3',
      mode: 'light',
      agents: ['claude'],
      enabled: true,
      survivesLogout: false,
    });
    const moved = { ...ENDPOINT, mainJs: '/opt/conduit-new/main.js' };
    expect(await a.manager.addSshPeer(moved, old)).toEqual({ ok: true, machineId: b.id.machineId });
    expect(a.store.get(b.id.machineId)?.machine?.mode).toBe('light');
    expect(await a.manager.addSshPeer(ENDPOINT, old)).toEqual({
      ok: false,
      error: { code: 'ssh_failed', detail: 'not_adopted' },
    });
    expect(ssh.args).toHaveLength(2);
    expect(a.store.get(b.id.machineId)?.ssh).toEqual(moved);
  });

  it('refuses a runtime refresh disabled during the probe before starting a dial', async () => {
    const { a, b, ssh } = await sshPair();
    const id = b.id.machineId;
    expect(await a.manager.addSshPeer(ENDPOINT)).toEqual({ ok: true, machineId: id });
    a.store.setMachine(id, {
      os: 'macos',
      arch: 'arm64',
      version: '1.2.3',
      mode: 'full',
      agents: [],
      enabled: true,
      survivesLogout: null,
    });
    const saved = a.store.get(id);
    if (saved === null) throw new Error('missing machine pin');
    const moved = { ...ENDPOINT, mainJs: '/opt/conduit-new/main.js' };
    const refresh = Promise.resolve(moved).then((endpoint) =>
      a.manager.addSshPeer(endpoint, saved),
    );

    expect(a.manager.disconnect(id)).toBe(true);
    expect(await refresh).toEqual({
      ok: false,
      error: { code: 'ssh_failed', detail: 'not_adopted' },
    });
    expect(ssh.args).toEqual([ENDPOINT]);
    expect(a.store.get(id)).toMatchObject({ ssh: ENDPOINT, machine: { enabled: false } });
  });

  it('refuses a runtime refresh superseded while its dial is in flight', async () => {
    const { a, b, ssh } = await sshPair();
    const id = b.id.machineId;
    expect(await a.manager.addSshPeer(ENDPOINT)).toEqual({ ok: true, machineId: id });
    a.store.setMachine(id, {
      os: 'macos',
      arch: 'arm64',
      version: '1.2.3',
      mode: 'full',
      agents: [],
      enabled: true,
      survivesLogout: null,
    });
    const saved = a.store.get(id);
    if (saved === null) throw new Error('missing machine pin');
    const moved = { ...ENDPOINT, mainJs: '/opt/conduit-new/main.js' };
    const refresh = a.manager.addSshPeer(moved, saved);
    expect(ssh.args).toEqual([ENDPOINT, moved]);
    const newer = { ...ENDPOINT, mainJs: '/opt/conduit-newer/main.js' };
    expect(a.store.update(id, { ssh: newer })).not.toBeNull();

    expect(await refresh).toEqual({
      ok: false,
      error: { code: 'ssh_failed', detail: 'not_adopted' },
    });
    expect(a.store.get(id)?.ssh).toEqual(newer);
  });

  it('a dial to another target for a known machine is identity-conflict, and the endpoint stays', async () => {
    const { a, b } = await sshPair();
    expect((await a.manager.addSshPeer(ENDPOINT)).ok).toBe(true);
    await until(() => b.manager.view(a.id.machineId)?.state === 'up');
    expect(await a.manager.addSshPeer({ ...ENDPOINT, target: 'other-box' })).toEqual({
      ok: false,
      error: { code: 'identity-conflict', machine: 'remote-box' },
    });
    expect(a.store.get(b.id.machineId)?.ssh).toEqual(ENDPOINT);
  });

  it('a tls record of the same machine is identity-conflict even when its key is stale', async () => {
    const { a, b } = await sshPair();
    a.store.put(record(b, 'win-box', { serverKey: Buffer.alloc(32, 7).toString('base64') }));
    expect(await a.manager.addSshPeer(ENDPOINT)).toEqual({
      ok: false,
      error: { code: 'identity-conflict', machine: 'win-box' },
    });
  });

  it('an ssh record with no endpoint never dials', async () => {
    const owner = identity();
    const ownerKey = { publicKey: owner.serverPublicKey, privateKey: owner.serverPrivateKey };
    const a = await node(identity(ownerKey), 'linux-box', 0, refuseSsh);
    a.store.addSsh({
      machineId: 'm-0badcafe',
      serverKey: Buffer.alloc(32, 9).toString('base64'),
      ownerKey: null,
      name: 'controller',
      ssh: null,
    });
    a.manager.start();
    await new Promise((r) => setTimeout(r, 200));
    expect(a.audit.filter((e) => e.kind === 'link.state')).toEqual([]);
  });

  it('concurrent addSshPeer calls for one target share a single dial', async () => {
    const { a, b, ssh } = await sshPair();
    const [first, second] = await Promise.all([
      a.manager.addSshPeer(ENDPOINT),
      a.manager.addSshPeer(ENDPOINT),
    ]);
    expect(first).toEqual({ ok: true, machineId: b.id.machineId });
    expect(second).toEqual(first);
    expect(ssh.args).toHaveLength(1);
  });

  it('addSshPeer on a stopped manager dials, pins nothing, and says not_adopted', async () => {
    const owner = identity();
    const ownerKey = { publicKey: owner.serverPublicKey, privateKey: owner.serverPrivateKey };
    const b = await node(identity(ownerKey), 'win-box');
    b.manager.start();
    const toB = fakeSsh(() => b);
    const a = await node(identity(ownerKey), 'linux-box', 0, toB.dial);
    expect(await a.manager.addSshPeer(ENDPOINT)).toEqual({
      ok: false,
      error: { code: 'ssh_failed', detail: 'not_adopted' },
    });
    expect(a.store.links()).toEqual([]);
  });

  it('a message in flight when the ssh stream drops is delivered exactly once', async () => {
    const { a, b, ssh } = await sshPair();
    const bInbox: string[] = [];
    const svcA = messagingOver(a, fakeMcp([]));
    const svcB = messagingOver(b, fakeMcp(bInbox));
    const recipient = {
      handle: 'agent-2',
      address: `agent-2@${b.id.machineId}`,
      machineId: b.id.machineId,
    } as RemoteEntry;
    await a.manager.addSshPeer(ENDPOINT);
    const bothUp = () =>
      a.manager.view(b.id.machineId)?.state === 'up' &&
      b.manager.view(a.id.machineId)?.state === 'up';
    await until(bothUp);
    svcA.linkUp(b.id.machineId);
    svcB.linkUp(a.id.machineId);

    svcA.enqueue({ ...wire, attachments: [] }, [recipient]);
    // The frame may or may not have reached B before the stream dies; either way it must land once.
    ssh.dropLast();
    await until(() => !bothUp());
    svcA.linkDown(b.id.machineId);
    svcB.linkDown(a.id.machineId);
    await until(() => ssh.streams.length === 2 && bothUp());
    svcA.linkUp(b.id.machineId);
    svcB.linkUp(a.id.machineId);
    await until(() => bInbox.length >= 1);
    await new Promise((r) => setTimeout(r, 300));
    expect(bInbox).toHaveLength(1);
  });

  // Redials of a stored ssh record pin no key at dial time, so attach's comparison is the only guard.
  it('a redial of a stored ssh record that meets another key is identity-changed', async () => {
    const real = await node(identity(), 'real');
    const impostor = await node(identity(), 'impostor');
    const dial: SshDial = () => ({
      stream: forgingStream(helloOf(impostor), forgedProof(impostor.id, impostor.id.machineId)),
      failure: async () => null,
    });
    const a = await node(identity(), 'ctl', 0, dial);
    a.store.addSsh({
      machineId: real.id.machineId,
      serverKey: real.id.serverKeyRaw.toString('base64'),
      ownerKey: null,
      name: 'real',
      ssh: ENDPOINT,
    });
    a.manager.start();
    await until(() => a.manager.view(real.id.machineId)?.state === 'identity-changed');
  });
});

const META = {
  os: 'linux' as const,
  arch: 'x64' as const,
  version: '0.9.0',
  mode: 'full' as const,
  agents: [] as string[],
  enabled: true,
  survivesLogout: false,
};

/** A clock the manager reads through now and after: timers fire only when the test moves time. */
function fakeClock(start = Date.parse('2026-11-16T10:00:00.000Z')) {
  let t = start;
  const timers: Array<{ at: number; fn: () => void; live: boolean }> = [];
  const nextDue = (end: number) =>
    timers.filter((x) => x.live && x.at <= end).sort((a, b) => a.at - b.at)[0];
  return {
    now: () => t,
    after(fn: () => void, ms: number) {
      const timer = { at: t + ms, fn, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
    /** Moves time, firing each timer at its own instant on the way. */
    run(ms: number) {
      const end = t + ms;
      for (let next = nextDue(end); next; next = nextDue(end)) {
        next.live = false;
        t = next.at;
        next.fn();
      }
      t = end;
    },
    /** Moves time at once: everything due fires late, as after the machine slept. */
    jump(ms: number) {
      t += ms;
      for (let next = nextDue(t); next; next = nextDue(t)) {
        next.live = false;
        next.fn();
      }
    },
  };
}

const settle = async () => {
  for (let i = 0; i < 4; i += 1) await new Promise((r) => setTimeout(r, 0));
};

/** Every dial fails at once: a stream that is already closed, as a refused ssh child leaves it. */
function refusingDial() {
  const dials: string[] = [];
  const dial: SshDial = (ssh) => {
    dials.push(ssh.target);
    const stream = new PassThrough();
    stream.destroy();
    return { stream, failure: async () => null };
  };
  return { dial, dials };
}

function clockedManager(dial: SshDial, pingMs?: number) {
  const clock = fakeClock();
  const id = identity();
  const store = openLinkStore('/net/links.json', { now: clock.now, log: quiet, io: memIo() });
  const manager = createLinkManager({
    identity: () => id,
    selfName: () => 'controller',
    appVersion: '9.9.9',
    tls: () => ({ cert: '', key: '' }),
    store,
    audit: { record: () => undefined },
    sshDial: dial,
    log: quiet,
    now: clock.now,
    rand: () => 0.5,
    after: (fn, ms) => clock.after(fn, ms),
    onMalformedMessage: () => undefined,
    onFrame: () => undefined,
    changed: () => undefined,
    onOwnerKey: () => false,
    reconnected: () => undefined,
    connectionReplaced: () => undefined,
    pingMs,
  });
  return { clock, store, manager };
}

/** An ssh machine we pinned, with its machine block as bootstrap writes it. */
function pinnedMachine(store: LinkStore, machineId: string, target: string, enabled = true) {
  const endpoint = { ...ENDPOINT, target };
  store.addSsh({
    machineId,
    serverKey: Buffer.alloc(32, machineId.length).toString('base64'),
    ownerKey: null,
    name: target,
    ssh: endpoint,
  });
  store.setMachine(machineId, { ...META, enabled });
}

/**
 * Drives a peer that keeps failing until its backoff has reached the 60 s cap, so the next retry
 * is far away: a wake must then be the thing that redials it.
 */
async function backedOffToCap(clock: ReturnType<typeof fakeClock>) {
  for (let i = 0; i < 150; i += 1) {
    clock.run(1_000);
    await settle();
  }
}

describe('machine lifecycle on the manager', { timeout: 60_000 }, () => {
  it('a disabled ssh peer is not dialed when the manager starts', async () => {
    const { dial, dials } = refusingDial();
    const { clock, store, manager } = clockedManager(dial);
    pinnedMachine(store, 'm-00000001', 'vm-off', false);
    manager.start();
    clock.run(0);
    await settle();
    expect(dials).toEqual([]);
    manager.stop();
  });

  it('enable clears the disabled flag and dials at once', async () => {
    const { dial, dials } = refusingDial();
    const { clock, store, manager } = clockedManager(dial);
    pinnedMachine(store, 'm-00000001', 'vm-off', false);
    manager.start();
    expect(manager.enable('m-00000001')).toBe(true);
    clock.run(0);
    expect(dials).toEqual(['vm-off']);
    expect(store.get('m-00000001')?.machine?.enabled).toBe(true);
    manager.stop();
  });

  it('enable and disconnect of an unknown peer, or one with no machine block, are refused', () => {
    const { dial } = refusingDial();
    const { store, manager } = clockedManager(dial);
    store.addSsh({
      machineId: 'm-00000002',
      serverKey: Buffer.alloc(32, 2).toString('base64'),
      ownerKey: null,
      name: 'legacy',
      ssh: ENDPOINT,
    });
    expect(manager.enable('m-00000009')).toBe(false);
    expect(manager.disconnect('m-00000009')).toBe(false);
    expect(manager.enable('m-00000002')).toBe(false);
    expect(manager.disconnect('m-00000002')).toBe(false);
  });

  it('waitUp reports no failure when the link does not come up in time', async () => {
    const { dial } = refusingDial();
    const { clock, store, manager } = clockedManager(dial);
    pinnedMachine(store, 'm-00000001', 'vm-off', false);
    manager.start();
    const waiting = manager.waitUp('m-00000001', 1_000, new AbortController().signal);
    clock.run(1_000);
    expect(await waiting).toEqual({ up: false, failure: null });
    manager.stop();
  });

  it('waitUp returns at once, with no failure, when its signal is already aborted', async () => {
    const { dial } = refusingDial();
    const { store, manager } = clockedManager(dial);
    pinnedMachine(store, 'm-00000001', 'vm-off', false);
    manager.start();
    const ac = new AbortController();
    ac.abort();
    expect(await manager.waitUp('m-00000001', 30_000, ac.signal)).toEqual({
      up: false,
      failure: null,
    });
    manager.stop();
  });

  it('disconnect clears enabled, closes the link, and nothing redials it', async () => {
    const { a, b, ssh } = await sshPair();
    expect((await a.manager.addSshPeer(ENDPOINT)).ok).toBe(true);
    await until(() => b.manager.view(a.id.machineId)?.state === 'up');
    a.store.setMachine(b.id.machineId, { ...META, enabled: true });
    expect(a.manager.disconnect(b.id.machineId)).toBe(true);
    expect(a.store.get(b.id.machineId)?.machine?.enabled).toBe(false);
    await until(() => a.manager.view(b.id.machineId)?.state === 'down');
    const dialsAfterDisconnect = ssh.args.length;
    await new Promise((r) => setTimeout(r, 300));
    expect(ssh.args.length).toBe(dialsAfterDisconnect);
    expect(a.manager.view(b.id.machineId)?.state).toBe('down');
  });

  it('enable on a disconnected peer brings the link back up over a redial', async () => {
    const { a, b } = await sshPair();
    expect((await a.manager.addSshPeer(ENDPOINT)).ok).toBe(true);
    await until(() => b.manager.view(a.id.machineId)?.state === 'up');
    a.store.setMachine(b.id.machineId, { ...META, enabled: true });
    a.manager.disconnect(b.id.machineId);
    await until(() => a.manager.view(b.id.machineId)?.state === 'down');
    expect(a.manager.enable(b.id.machineId)).toBe(true);
    await until(() => a.manager.view(b.id.machineId)?.state === 'up');
  });

  it('a tick more than 3 intervals after the last one redials each enabled, down ssh peer at once', async () => {
    const { dial, dials } = refusingDial();
    const { clock, store, manager } = clockedManager(dial);
    pinnedMachine(store, 'm-00000001', 'vm-on');
    pinnedMachine(store, 'm-00000002', 'vm-off', false);
    manager.start();
    clock.run(0);
    await settle();
    await backedOffToCap(clock);
    const before = dials.length;
    // The 60 s retry is still far off; only the wake can dial now.
    clock.jump(20_000);
    expect(dials.slice(before)).toEqual(['vm-on']);
    await settle();
    manager.stop();
  });

  it('a tick on time does not redial a peer that is waiting out its backoff', async () => {
    const { dial, dials } = refusingDial();
    const { clock, store, manager } = clockedManager(dial);
    pinnedMachine(store, 'm-00000001', 'vm-on');
    manager.start();
    clock.run(0);
    await settle();
    await backedOffToCap(clock);
    const before = dials.length;
    for (let i = 0; i < 5; i += 1) {
      clock.run(1_000);
      await settle();
    }
    expect(dials.length).toBe(before);
    manager.stop();
  });
});

describe('a dial failure is kept on the peer until a dial succeeds', { timeout: 60_000 }, () => {
  it('waitUp reports the failed dial, and that failure is cleared once a redial is up', async () => {
    const owner = identity();
    const ownerKey = { publicKey: owner.serverPublicKey, privateKey: owner.serverPrivateKey };
    const toB = fakeSsh(() => b);
    let dials = 0;
    // The first dial's ssh child dies before any hello with a host key change; later dials reach B.
    const flaky: SshDial = (ssh) => {
      dials += 1;
      if (dials === 1) {
        const stream = new PassThrough();
        stream.destroy();
        return {
          stream,
          failure: async () => ({ code: 'ssh_needs_person', reason: 'host_key_changed' }),
        };
      }
      return toB.dial(ssh);
    };
    const b = await node(identity(ownerKey), 'win-box', 0, () => {
      throw new Error('b never dials');
    });
    const a = await node(identity(ownerKey), 'linux-box', 0, flaky);
    a.store.addSsh({
      machineId: b.id.machineId,
      serverKey: b.id.serverKeyRaw.toString('base64'),
      ownerKey: ownerPub(b.id),
      name: 'win-box',
      ssh: ENDPOINT,
    });
    a.store.setMachine(b.id.machineId, { ...META, enabled: true });
    b.manager.start();
    a.manager.start();

    const signal = new AbortController().signal;
    expect(await a.manager.waitUp(b.id.machineId, 20_000, signal)).toEqual({
      up: false,
      failure: { code: 'ssh_needs_person', reason: 'host_key_changed' },
    });
    // The retry is the second dial, which reaches B and comes up.
    await until(() => a.manager.view(b.id.machineId)?.state === 'up');
    expect(dials).toBe(2);

    // Once up, the old failure must not come back: a link that drops with nothing dialing says so.
    a.manager.disconnect(b.id.machineId);
    expect(await a.manager.waitUp(b.id.machineId, 300, signal)).toEqual({
      up: false,
      failure: null,
    });
  });
});

describe('re-adding and disconnecting a machine', { timeout: 60_000 }, () => {
  // The reviewer's probe: an explicit add of a disabled machine must come up when the add returns, and
  // its machine block then reads enabled. No wait for B first: a re-add right after the disconnect is the
  // case that used to race B's stale stream (review CON-39 T1, B3).
  it('re-adding a disabled machine enables it before its link attaches, so it comes up', async () => {
    const { a, b } = await sshPair();
    expect((await a.manager.addSshPeer(ENDPOINT)).ok).toBe(true);
    await until(() => b.manager.view(a.id.machineId)?.state === 'up');
    a.store.setMachine(b.id.machineId, { ...META, enabled: true });
    a.manager.disconnect(b.id.machineId);
    await until(() => a.manager.view(b.id.machineId)?.state === 'down');
    expect((await a.manager.addSshPeer(ENDPOINT)).ok).toBe(true);
    expect(a.manager.view(b.id.machineId)?.state).toBe('up');
    a.store.setMachine(b.id.machineId, { ...META, enabled: true });
    // B's stale close must not arrive and take the link down after the add has reported it up.
    await new Promise((r) => setTimeout(r, 300));
    expect(a.manager.view(b.id.machineId)?.state).toBe('up');
    expect(a.store.get(b.id.machineId)?.machine?.enabled).toBe(true);
  });

  // The disconnect check in attach: a disconnect that lands while an established peer's hello is in
  // flight must close that stream, not bring the link up.
  it('a disconnect during a peer hello closes that stream rather than bringing the link up', async () => {
    const owner = identity();
    const ownerKey = { publicKey: owner.serverPublicKey, privateKey: owner.serverPrivateKey };
    const b = await node(identity(ownerKey), 'win-box');
    let far: Duplex | undefined;
    const a = await node(identity(ownerKey), 'linux-box', 0, () => {
      const [near, peer] = streamPair();
      far = peer;
      return { stream: near, failure: async () => null };
    });
    a.store.addSsh({
      machineId: b.id.machineId,
      serverKey: b.id.serverKeyRaw.toString('base64'),
      ownerKey: ownerPub(b.id),
      name: 'win-box',
      ssh: ENDPOINT,
    });
    a.store.setMachine(b.id.machineId, { ...META, enabled: true });
    a.manager.start();
    await until(() => far !== undefined);
    expect(a.manager.disconnect(b.id.machineId)).toBe(true);
    // B's hello arrives only now, after the disconnect.
    if (far === undefined) throw new Error('no ssh stream');
    void openConnection(far, { hello: helloOf(b), now: Date.now, log: quiet });
    await new Promise((r) => setTimeout(r, 300));
    expect(a.manager.view(b.id.machineId)?.state).not.toBe('up');
  });
});

describe('enable and waitUp, from the outside', () => {
  it('enable clears the last failed dial, so a wait it starts does not return that failure', async () => {
    const dial: SshDial = () => {
      const stream = new PassThrough();
      stream.destroy();
      return { stream, failure: async () => ({ code: 'ssh_auth_failed' }) };
    };
    const { clock, store, manager } = clockedManager(dial);
    pinnedMachine(store, 'm-00000001', 'vm-off', false);
    manager.start();
    expect(manager.enable('m-00000001')).toBe(true);
    clock.run(0);
    await settle();
    expect(await manager.waitUp('m-00000001', 1_000, new AbortController().signal)).toEqual({
      up: false,
      failure: { code: 'ssh_auth_failed' },
    });

    // A new attempt: its wait must not answer with the old failure before the new dial has run.
    expect(manager.enable('m-00000001')).toBe(true);
    let answered = false;
    const waiting = manager.waitUp('m-00000001', 1_000, new AbortController().signal);
    void waiting.then(() => {
      answered = true;
    });
    await settle();
    expect(answered).toBe(false);
    manager.stop();
  });

  it('waitUp leaves no timer behind once it is aborted or times out', async () => {
    vi.useFakeTimers();
    try {
      const store = openLinkStore('/net/links.json', { now: Date.now, log: quiet, io: memIo() });
      const manager = createLinkManager({
        identity,
        selfName: () => 'controller',
        appVersion: '9.9.9',
        tls: () => ({ cert: '', key: '' }),
        store,
        audit: { record: () => undefined },
        sshDial: refusingDial().dial,
        log: quiet,
        now: Date.now,
        rand: () => 0.5,
        after: (fn, ms) => {
          const handle = setTimeout(fn, ms);
          return () => clearTimeout(handle);
        },
        onMalformedMessage: () => undefined,
        onFrame: () => undefined,
        changed: () => undefined,
        onOwnerKey: () => false,
        reconnected: () => undefined,
        connectionReplaced: () => undefined,
      });
      pinnedMachine(store, 'm-00000001', 'vm-off', false);
      const ac = new AbortController();
      const aborted = manager.waitUp('m-00000001', 30_000, ac.signal);
      expect(vi.getTimerCount()).toBe(1);
      ac.abort();
      expect(await aborted).toEqual({ up: false, failure: null });
      expect(vi.getTimerCount()).toBe(0);

      const timed = manager.waitUp('m-00000001', 30_000, new AbortController().signal);
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersByTime(30_000);
      expect(await timed).toEqual({ up: false, failure: null });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("an ssh peer's hello writes its machine block (protocol 1.1)", () => {
  it.runIf(process.platform === 'linux' && process.arch === 'x64')(
    'a dialed peer gets os, arch and version from its hello; the rest of the block is the default',
    async () => {
      const { a, b } = await sshPair();
      expect(await a.manager.addSshPeer(ENDPOINT)).toEqual({
        ok: true,
        machineId: b.id.machineId,
      });
      expect(a.store.get(b.id.machineId)?.machine).toEqual({
        os: 'linux',
        arch: 'x64',
        version: '9.9.9',
        mode: 'full',
        agents: [],
        enabled: true,
        survivesLogout: null,
      });
      // B pinned A from the accepted stream, where A's record has no endpoint: no block there.
      expect(b.store.get(a.id.machineId)?.machine).toBeNull();
    },
  );

  // B1: an existing block keeps what only the operator or bootstrap set; only the hello's three fields move.
  it.runIf(process.platform === 'linux' && process.arch === 'x64')(
    'a 1.1 hello refreshes only os, arch and version of an existing block',
    async () => {
      const { a, b } = await sshPair();
      a.store.addSsh({
        machineId: b.id.machineId,
        serverKey: b.id.serverKeyRaw.toString('base64'),
        ownerKey: null,
        name: 'win-box',
        ssh: ENDPOINT,
      });
      a.store.setMachine(b.id.machineId, {
        os: 'windows',
        arch: 'x64',
        version: '0.1.0',
        mode: 'light',
        agents: ['claude'],
        enabled: true,
        survivesLogout: true,
      });
      expect(await a.manager.addSshPeer(ENDPOINT)).toEqual({
        ok: true,
        machineId: b.id.machineId,
      });
      expect(a.store.get(b.id.machineId)?.machine).toEqual({
        os: 'linux',
        arch: 'x64',
        version: '9.9.9',
        mode: 'light',
        agents: ['claude'],
        enabled: true,
        survivesLogout: true,
      });
    },
  );

  // A hello that changes nothing must not rewrite links.json on every attach.
  it.runIf(process.platform === 'linux' && process.arch === 'x64')(
    'a hello that changes nothing writes nothing to the store',
    async () => {
      const { a } = await sshPair();
      expect((await a.manager.addSshPeer(ENDPOINT)).ok).toBe(true);
      let writes = 0;
      const setMachine = a.store.setMachine;
      a.store.setMachine = (...args) => {
        writes += 1;
        return setMachine(...args);
      };
      expect((await a.manager.addSshPeer(ENDPOINT)).ok).toBe(true);
      expect(writes).toBe(0);
    },
  );

  it.each(['macos', 'other'] as const)(
    'records a Mac hello and preserves older Mac metadata (%s)',
    async (os) => {
      const owner = identity();
      const ownerKey = { publicKey: owner.serverPublicKey, privateKey: owner.serverPrivateKey };
      const c = await node(identity(ownerKey), 'mac-box');
      const a = await node(identity(ownerKey), 'controller', 0, () => ({
        stream: forgingStream(
          { ...helloOf(c), platform: { os, arch: 'arm64' }, version: '9.9.9' },
          forgedProof(c.id, c.id.machineId),
        ),
        failure: async () => null,
      }));
      const meta = {
        os: 'macos' as const,
        arch: 'arm64' as const,
        version: '1.2.3',
        mode: 'full' as const,
        agents: [],
        enabled: true,
        survivesLogout: null,
      };
      if (os === 'other') {
        a.store.addSsh({
          machineId: c.id.machineId,
          serverKey: c.id.serverKeyRaw.toString('base64'),
          ownerKey: null,
          name: 'mac-box',
          ssh: ENDPOINT,
        });
        a.store.setMachine(c.id.machineId, meta);
      }
      a.manager.start();
      expect(await a.manager.addSshPeer(ENDPOINT)).toEqual({ ok: true, machineId: c.id.machineId });
      expect(a.store.get(c.id.machineId)?.machine).toEqual({
        ...meta,
        version: os === 'macos' ? '9.9.9' : meta.version,
      });
    },
  );

  it("a peer on os 'other' with x64 leaves its block untouched, and says so", async () => {
    const owner = identity();
    const ownerKey = { publicKey: owner.serverPublicKey, privateKey: owner.serverPrivateKey };
    const c = await node(identity(ownerKey), 'c-box');
    const a = await node(identity(ownerKey), 'linux-box', 0, () => ({
      stream: forgingStream(
        {
          ...helloOf(c),
          platform: { os: 'other', arch: 'x64' },
          version: '9.9.9',
        },
        forgedProof(c.id, c.id.machineId),
      ),
      failure: async () => null,
    }));
    a.manager.start();
    expect(await a.manager.addSshPeer(ENDPOINT)).toEqual({ ok: true, machineId: c.id.machineId });
    expect(a.store.get(c.id.machineId)?.machine).toBeNull();
    expect(a.warns.some((w) => w.includes('platform'))).toBe(true);
  });

  it('a peer whose hello has no platform (an older one) links, and its block stays absent', async () => {
    const owner = identity();
    const ownerKey = { publicKey: owner.serverPublicKey, privateKey: owner.serverPrivateKey };
    const c = await node(identity(ownerKey), 'c-box');
    const a = await node(identity(ownerKey), 'linux-box', 0, () => ({
      stream: forgingStream(helloOf(c), forgedProof(c.id, c.id.machineId)),
      failure: async () => null,
    }));
    a.manager.start();
    expect(await a.manager.addSshPeer(ENDPOINT)).toEqual({ ok: true, machineId: c.id.machineId });
    expect(a.store.get(c.id.machineId)?.machine).toBeNull();
  });

  it('a peer on a platform we do not record leaves its block untouched, and says so', async () => {
    const owner = identity();
    const ownerKey = { publicKey: owner.serverPublicKey, privateKey: owner.serverPrivateKey };
    const c = await node(identity(ownerKey), 'c-box');
    const a = await node(identity(ownerKey), 'linux-box', 0, () => ({
      stream: forgingStream(
        {
          ...helloOf(c),
          platform: { os: 'linux', arch: 'arm64' },
          version: '9.9.9',
        },
        forgedProof(c.id, c.id.machineId),
      ),
      failure: async () => null,
    }));
    a.manager.start();
    expect(await a.manager.addSshPeer(ENDPOINT)).toEqual({ ok: true, machineId: c.id.machineId });
    expect(a.store.get(c.id.machineId)?.machine).toBeNull();
    expect(a.warns.some((w) => w.includes('platform'))).toBe(true);
  });
});

describe('forget and the drive grant', { timeout: 60_000 }, () => {
  it('an ssh controller is granted drive on accept, and the hello it gets says so', async () => {
    const { a, b } = await sshPair();
    expect((await a.manager.addSshPeer(ENDPOINT)).ok).toBe(true);
    await until(() => b.manager.view(a.id.machineId)?.state === 'up');
    // B's record for its controller is the one drive.ts reads; A's record for B stays read-only.
    expect(b.store.get(a.id.machineId)?.capabilities.drive).toBe(true);
    expect(a.manager.view(b.id.machineId)?.peerCapabilities?.drive).toBe(true);
    expect(a.store.get(b.id.machineId)?.capabilities.drive).toBe(false);
  });

  it('forget closes without a revoked frame and leaves no tombstone', async () => {
    const { a, b } = await sshPair();
    await a.manager.addSshPeer(ENDPOINT);
    await until(() => b.manager.view(a.id.machineId)?.state === 'up');
    const changes = a.changes;
    expect(a.manager.forget(b.id.machineId)).toBe(true);
    expect(a.changes).toBeGreaterThan(changes);
    expect(a.store.get(b.id.machineId)).toBeNull();
    expect(a.store.byServerKey(b.id.serverKeyRaw.toString('base64'))).toBeNull();
    expect(a.manager.view(b.id.machineId)).toBeNull();
    expect(a.audit.some((e) => e.kind === 'link.revoked')).toBe(false);
    // The far side sees a plain close, never a revoke: its record and its state are its own.
    await until(() => b.manager.view(a.id.machineId)?.state === 'down');
    expect(b.manager.view(a.id.machineId)?.revokedBy).toBeNull();
    expect(b.store.get(a.id.machineId)).not.toBeNull();
  });

  it('forget stops a pending redial: no dial happens after it', async () => {
    // Each dial's stream is closed before any hello, so the peer fails and schedules a retry about 1 s on.
    let dials = 0;
    const a = await node(identity(), 'linux-box', 0, () => {
      dials += 1;
      const [near, far] = streamPair();
      near.destroy();
      far.destroy();
      return { stream: near, failure: async () => null };
    });
    const x = await node(identity(), 'x-box');
    a.store.addSsh({
      machineId: x.id.machineId,
      serverKey: x.id.serverKeyRaw.toString('base64'),
      ownerKey: null,
      name: 'x-box',
      ssh: ENDPOINT,
    });
    a.store.setMachine(x.id.machineId, { ...META, enabled: true });
    a.manager.start();
    await until(() => dials >= 1);
    expect(a.manager.forget(x.id.machineId)).toBe(true);
    const atForget = dials;
    await new Promise((r) => setTimeout(r, 2_500));
    expect(dials).toBe(atForget);
  });

  it('a wait on a machine that is forgotten returns at once, with no failure', async () => {
    const a = await node(identity(), 'linux-box', 0, () => {
      const [near] = streamPair();
      return { stream: near, failure: async () => null };
    });
    const x = await node(identity(), 'x-box');
    a.store.addSsh({
      machineId: x.id.machineId,
      serverKey: x.id.serverKeyRaw.toString('base64'),
      ownerKey: null,
      name: 'x-box',
      ssh: ENDPOINT,
    });
    a.store.setMachine(x.id.machineId, { ...META, enabled: true });
    a.manager.start();
    const waiting = a.manager.waitUp(x.id.machineId, 60_000, new AbortController().signal);
    expect(a.manager.forget(x.id.machineId)).toBe(true);
    const outcome = await Promise.race([
      waiting,
      new Promise<string>((r) => setTimeout(() => r('still waiting'), 2_000)),
    ]);
    expect(outcome).toEqual({ up: false, failure: null });
  });

  it('an inbound ssh hello never grants drive to a record we dial', async () => {
    // A dialed record (ssh set) is ours to dial, so B may not drive A through it (spec S5).
    const x = await node(identity(), 'x-box');
    let dialed = 0;
    const a = await node(identity(), 'linux-box', 0, () => {
      dialed += 1;
      const [near] = streamPair();
      return { stream: near, failure: async () => null };
    });
    a.store.addSsh({
      machineId: x.id.machineId,
      serverKey: x.id.serverKeyRaw.toString('base64'),
      ownerKey: null,
      name: 'x-box',
      ssh: ENDPOINT,
    });
    a.store.setMachine(x.id.machineId, { ...META, enabled: true });
    a.manager.start();
    await until(() => dialed >= 1);
    const [near, far] = streamPair();
    a.manager.acceptStream(far);
    void openConnection(near, { hello: helloOf(x), now: Date.now, log: quiet });
    await new Promise((r) => setTimeout(r, 300));
    expect(a.store.get(x.id.machineId)?.capabilities.drive).toBe(false);
  });

  it('forget of an unknown machine is false and changes nothing', async () => {
    const { a } = await sshPair();
    const changes = a.changes;
    expect(a.manager.forget('m-99999999')).toBe(false);
    expect(a.changes).toBe(changes);
  });
});

describe('ssh proof of possession (plan F1)', { timeout: 60_000 }, () => {
  const refusals = (n: Node) => n.audit.filter((e) => e.kind === 'link.refused');
  const refusalOf = (peer: Identity, reason: string) => ({
    kind: 'link.refused',
    peer: peer.machineId,
    detail: { transport: 'ssh', reason },
  });

  it('both ends of an ssh link prove their keys, and the link is up on both', async () => {
    const { a, b } = await sshPair();
    expect((await a.manager.addSshPeer(ENDPOINT)).ok).toBe(true);
    await until(
      () =>
        a.manager.view(b.id.machineId)?.state === 'up' &&
        b.manager.view(a.id.machineId)?.state === 'up',
    );
    expect(refusals(a)).toEqual([]);
    expect(refusals(b)).toEqual([]);
  });

  it('a proof signed by another key is refused, audited, and nothing is pinned', async () => {
    const t = await node(identity(), 'win-box');
    t.manager.start();
    const victim = identity();
    const mallory = identity();
    await acceptForged(t, helloFor(victim), forgedProof(mallory, victim.machineId));
    await until(() => refusals(t).length > 0);
    expect(refusals(t)).toEqual([refusalOf(victim, 'bad-proof')]);
    expect(t.warns).toContain(PROOF_REFUSED);
    expect(t.store.links()).toEqual([]);
  });

  it('a proof over an older nonce is a replay: refused, audited, and nothing is pinned', async () => {
    const t = await node(identity(), 'win-box');
    t.manager.start();
    const victim = identity();
    const stale = Buffer.alloc(32, 3).toString('base64');
    await acceptForged(
      t,
      helloFor(victim),
      forgedProof(victim, victim.machineId, { nonce: stale }),
    );
    await until(() => refusals(t).length > 0);
    expect(refusals(t)).toEqual([refusalOf(victim, 'bad-proof')]);
    expect(t.store.links()).toEqual([]);
  });

  it('a proof that binds other machine ids is refused, audited, and nothing is pinned', async () => {
    const t = await node(identity(), 'win-box');
    t.manager.start();
    const victim = identity();
    const bystander = identity();
    await acceptForged(
      t,
      helloFor(victim),
      forgedProof(victim, victim.machineId, { bound: bystander.machineId }),
    );
    await until(() => refusals(t).length > 0);
    expect(refusals(t)).toEqual([refusalOf(victim, 'bad-proof')]);
    expect(t.store.links()).toEqual([]);
  });

  it('a hello with no nonce is refused as bad-proof, audited, and nothing is pinned', async () => {
    const t = await node(identity(), 'win-box');
    t.manager.start();
    const victim = identity();
    const { nonce: _nonce, ...noNonce } = helloFor(victim);
    await acceptForged(t, noNonce, forgedProof(victim, victim.machineId));
    await until(() => refusals(t).length > 0);
    expect(refusals(t)).toEqual([refusalOf(victim, 'bad-proof')]);
    expect(t.store.links()).toEqual([]);
  });

  it('a peer below the proof minor is refused as incompatible, audited, and nothing is pinned', async () => {
    const t = await node(identity(), 'win-box');
    t.manager.start();
    const victim = identity();
    const { nonce: _nonce, ...noNonce } = helloFor(victim);
    await acceptForged(
      t,
      { ...noNonce, protocol: { major: LINK_PROTOCOL.major, minor: 6 } },
      forgedProof(victim, victim.machineId),
    );
    await until(() => refusals(t).length > 0);
    expect(refusals(t)).toEqual([refusalOf(victim, 'incompatible')]);
    expect(t.store.links()).toEqual([]);
  });

  it('a peer that sends its hello and never its proof is refused at the hello timeout', async () => {
    const t = await node(identity(), 'win-box');
    t.manager.start();
    const victim = identity();
    const [x, y] = streamPair();
    cleanup.push(async () => {
      x.destroy();
      y.destroy();
    });
    t.manager.acceptStream(y);
    x.resume();
    x.write(encodeFrame(helloFor(victim)));
    await until(() => refusals(t).length > 0, 15_000);
    expect(refusals(t)).toEqual([refusalOf(victim, 'bad-proof')]);
    expect(t.store.links()).toEqual([]);
  });

  it('an ssh dial whose target fails the proof is bad-proof, audited, and nothing is pinned', async () => {
    const victim = identity();
    const mallory = identity();
    const a = await node(identity(), 'linux-box', 0, () => ({
      stream: forgingStream(helloFor(victim), forgedProof(mallory, victim.machineId)),
      failure: async () => null,
    }));
    a.manager.start();
    expect(await a.manager.addSshPeer(ENDPOINT)).toEqual({
      ok: false,
      error: { code: 'bad-proof' },
    });
    expect(refusals(a)).toEqual([refusalOf(victim, 'bad-proof')]);
    expect(a.store.links()).toEqual([]);
  });
});

describe('ssh pre-sign identity check (review M1)', { timeout: 60_000 }, () => {
  const refusals = (n: Node) => n.audit.filter((e) => e.kind === 'link.refused');

  it('a dialed peer that echoes our own identity and nonce (reflection) gets no proof from us', async () => {
    const claims: ReturnType<typeof claimingStream>[] = [];
    const a = await node(identity(), 'linux-box', 0, () => {
      // The far end is us: it claims our machine id, our key and our nonce.
      const c = claimingStream((ours) => ours);
      claims.push(c);
      return { stream: c.stream, failure: async () => null };
    });
    a.manager.start();
    expect(await a.manager.addSshPeer(ENDPOINT)).toEqual({
      ok: false,
      error: { code: 'bad-hello' },
    });
    await claims[0]?.ended;
    expect(proofFrames(claims[0]?.sent ?? [])).toEqual([]);
    expect(refusals(a)).toHaveLength(1);
  });

  it('a dial to a target whose hello claims a machine already pinned on another target gets no proof', async () => {
    const owner = identity();
    const ownerKey = { publicKey: owner.serverPublicKey, privateKey: owner.serverPrivateKey };
    const c = await node(identity(ownerKey), 'c-box');
    const toC = fakeSsh(() => c);
    const claims: ReturnType<typeof claimingStream>[] = [];
    const a = await node(identity(ownerKey), 'linux-box', 0, (ssh) => {
      if (ssh.target === 'c-target') return toC.dial(ssh);
      // B answers as C: C's identity, with the nonce we just sent.
      const spy = claimingStream((ours) => ({ ...helloOf(c), nonce: ours.nonce }));
      claims.push(spy);
      return { stream: spy.stream, failure: async () => null };
    });
    c.manager.start();
    a.manager.start();
    expect((await a.manager.addSshPeer({ ...ENDPOINT, target: 'c-target' })).ok).toBe(true);
    await until(() => a.manager.view(c.id.machineId)?.state === 'up');
    const before = a.store.get(c.id.machineId);

    expect(await a.manager.addSshPeer({ ...ENDPOINT, target: 'b-target' })).toEqual({
      ok: false,
      error: { code: 'identity-conflict', machine: 'c-target' },
    });
    await claims[0]?.ended;
    expect(proofFrames(claims[0]?.sent ?? [])).toEqual([]);
    expect(a.store.get(c.id.machineId)).toEqual(before);
  });

  it('a redial whose peer presents another key is identity-changed before any proof is signed', async () => {
    const real = await node(identity(), 'real');
    const impostor = await node(identity(), 'impostor');
    const claims: ReturnType<typeof claimingStream>[] = [];
    const dial: SshDial = () => {
      const spy = claimingStream((ours) => ({ ...helloOf(impostor), nonce: ours.nonce }));
      claims.push(spy);
      return { stream: spy.stream, failure: async () => null };
    };
    const a = await node(identity(), 'ctl', 0, dial);
    a.store.addSsh({
      machineId: real.id.machineId,
      serverKey: real.id.serverKeyRaw.toString('base64'),
      ownerKey: null,
      name: 'real',
      ssh: ENDPOINT,
    });
    a.manager.start();
    await until(() => a.manager.view(real.id.machineId)?.state === 'identity-changed');
    await until(() => claims.length > 0);
    await claims[0]?.ended;
    expect(proofFrames(claims[0]?.sent ?? [])).toEqual([]);
    expect(refusals(a)).toEqual([
      {
        kind: 'link.refused',
        peer: impostor.id.machineId,
        detail: { transport: 'ssh', reason: 'identity-changed' },
      },
    ]);
  });
});

it('audits one authenticated guest sync refusal without applying either frame', async () => {
  const { a, b } = await guestPair();
  const apply = vi.fn(async () => ({ ok: true as const, changes: [], refused: [] }));
  const sync = createSpaceSync({
    spaces: {
      frame: () => null,
      apply,
      onChange: () => () => {},
      sharedOf: () => null,
      localOf: () => null,
    },
    machineId: () => a.id.machineId,
    now: Date.now,
    peers: () => [{ machineId: b.id.machineId, ssh: false, own: false, up: true, minor: 14 }],
    send: () => false,
    audit: { record: (event) => a.audit.push(event) },
    setTimer: () => () => {},
    warn: () => {},
  });
  cleanup.push(sync.close);
  let barrier = false;
  a.setFrameSink((id, frame) => {
    if (frame.t === 'space.sync') sync.frame(id, frame);
    if (frame.t === 'guest.directory') barrier = true;
  });
  a.manager.start();
  const socket = await dialGuest(a, b);
  const remote = await openConnection(socket, { hello: helloOf(b), now: Date.now, log: quiet });
  if ('error' in remote) throw new Error('guest connection failed');
  remote.start({ onFrame: () => {}, onClose: () => {}, onMalformedMessage: () => {} });
  remote.send({ t: 'space.sync', first: true, records: [] });
  remote.send({ t: 'space.sync', first: true, records: [] });
  remote.send({ t: 'guest.directory', sessions: [] });
  await until(() => barrier);
  expect(a.audit.filter((event) => event.kind === 'space.refused')).toEqual([
    { kind: 'space.refused', peer: b.id.machineId, detail: { reason: 'link-ineligible' } },
  ]);
  expect(apply).not.toHaveBeenCalled();
});

it('does not send space sync directly on an authenticated minor-13 SSH channel', async () => {
  const host = await node(identity(), 'host');
  const peer = identity();
  host.manager.start();
  const [near, far] = streamPair();
  cleanup.push(() => {
    near.destroy();
    far.destroy();
  });
  host.manager.acceptStream(near);
  const remote = await openConnection(far, {
    hello: { ...helloFor(peer), protocol: { major: LINK_PROTOCOL.major, minor: 13 } },
    now: Date.now,
    log: quiet,
    proof: forgedProof(peer, peer.machineId),
  });
  if ('error' in remote) throw new Error('SSH connection failed');
  const received: LinkFrame[] = [];
  remote.start({
    onFrame: (frame) => received.push(frame),
    onClose: () => {},
    onMalformedMessage: () => {},
  });
  await until(() => host.manager.view(peer.machineId)?.state === 'up');
  expect(
    host.manager.send(peer.machineId, { t: 'space.sync', first: false, records: [] }),
  ).toBeNull();
  host.manager.send(peer.machineId, { t: 'ack', messageId: 'm_abcdefghijklmnop', recipients: [] });
  await until(() => received.some((frame) => frame.t === 'ack'));
  expect(received.some((frame) => frame.t === 'space.sync')).toBe(false);
});
