import { describe, expect, it, vi } from 'vitest';
import { type LinkStoreIo, openLinkStore } from '../../server/network/link-store';
import { TOMBSTONE_TTL_MS } from '../../src/contracts/link-protocol';
import type { LinkRecord, OwnLinkRecord } from '../../src/network/link-file';
import { guestLinkRecord } from '../helpers/guest-link-record';

const DIR = '/mem/network';
const FILE = `${DIR}/links.json`;
const CORRUPT = `${DIR}/links.corrupt.json`;
const T0 = Date.parse('2026-11-14T12:00:00.000Z');

function memoryIo(initial: Record<string, string> = {}) {
  const files = new Map(Object.entries(initial));
  const writes: string[] = [];
  const io: LinkStoreIo = {
    read: (p) => files.get(p) ?? null,
    write: (p, text) => {
      writes.push(p);
      files.set(p, text);
    },
    rename: (from, to) => {
      const text = files.get(from);
      if (text === undefined) throw new Error(`no file at ${from}`);
      files.delete(from);
      files.set(to, text);
    },
  };
  return { io, files, writes };
}

function rec(machineId: string, over: Partial<OwnLinkRecord> = {}): LinkRecord {
  return {
    linkId: `link-${machineId}`,
    machineId,
    serverKey: `key-${machineId}`,
    ownerKey: 'owner-key',
    name: 'laptop',
    trust: 'own',
    addresses: ['127.0.0.1:47391'],
    capabilities: { messaging: true, monitor: false, drive: false },
    fingerprint: 'fp-1',
    createdAt: '2026-11-14T10:00:00.000Z',
    cert: `PEM-${machineId}`,
    ownerTransfer: null,
    transport: 'tls',
    ssh: null,
    machine: null,
    ...over,
  };
}

function logSpy() {
  return { error: vi.fn<(msg: string, data?: Record<string, unknown>) => void>() };
}

describe('link store', () => {
  it('alertsMuted is stored only when true, survives a reopen, and is refused for a guest', () => {
    const { io, files } = memoryIo();
    const open = () => openLinkStore(FILE, { now: () => T0, log: logSpy(), io });
    const store = open();
    store.put(rec('m-aaaaaaaa'));
    const guest = guestLinkRecord();
    store.put(guest);

    expect(store.update('m-aaaaaaaa', { alertsMuted: true })).toHaveProperty('alertsMuted', true);
    store.update('m-aaaaaaaa', { name: 'renamed' });
    expect(open().get('m-aaaaaaaa')).toMatchObject({ name: 'renamed', alertsMuted: true });

    expect(store.update('m-aaaaaaaa', { alertsMuted: false })).not.toHaveProperty('alertsMuted');
    expect(files.get(FILE)).not.toContain('alertsMuted');
    expect(store.update(guest.machineId, { alertsMuted: true })).toBeNull();
  });

  // The endpoint is set once an ssh peer's record needs one; a tls record never gets one.
  it('update sets ssh on an ssh record and is refused on a tls record', () => {
    const { io } = memoryIo();
    const store = openLinkStore(FILE, { now: () => T0, log: logSpy(), io });
    store.put(rec('m-aaaaaaaa'));
    store.addSsh({
      machineId: 'm-bbbbbbbb',
      serverKey: 'key-bbbbbbbb',
      ownerKey: null,
      name: 'r',
      ssh: null,
    });
    const ssh = { target: 'vm', node: '/usr/bin/node', mainJs: '/m.js', userData: '/u' };
    expect(store.update('m-bbbbbbbb', { ssh })?.ssh).toEqual(ssh);
    expect(store.get('m-bbbbbbbb')?.ssh).toEqual(ssh);
    expect(store.update('m-aaaaaaaa', { ssh })).toBeNull();
    expect(store.get('m-aaaaaaaa')?.ssh).toBeNull();
  });

  // An ssh peer has no certificate; it must never widen the listener's trusted CAs.
  it('trustedCerts skips ssh records', () => {
    const { io } = memoryIo();
    const store = openLinkStore(FILE, { now: () => T0, log: logSpy(), io });
    store.put(rec('m-aaaaaaaa'));
    store.addSsh({
      machineId: 'm-bbbbbbbb',
      serverKey: 'key-bbbbbbbb',
      ownerKey: 'owner-key',
      name: 'remote',
      ssh: null,
    });
    expect(store.get('m-bbbbbbbb')?.transport).toBe('ssh');
    expect(store.trustedCerts()).toEqual(['PEM-m-aaaaaaaa']);
    // A revoked ssh peer leaves a tombstone with no certificate: an empty PEM is not a CA.
    store.revoke('m-bbbbbbbb', T0);
    expect(store.trustedCerts()).toEqual(['PEM-m-aaaaaaaa']);
  });

  it('persists guest records and tombstones separately from the v3 own records', () => {
    const { io, files, writes } = memoryIo();
    const opts = { now: () => T0, log: logSpy(), io };
    const store = openLinkStore(FILE, opts);
    const own = rec('m-aaaaaaaa');
    const guest = guestLinkRecord({ machineId: 'm-bbbbbbbb', guestRole: 'joiner' });
    store.put(own);
    const ownBytes = files.get(FILE);
    store.put(guest);
    expect(writes).toEqual([FILE, `${DIR}/guest-links.json`]);
    expect(files.get(FILE)).toBe(ownBytes);
    const reopened = openLinkStore(FILE, opts);
    expect(reopened.links()).toEqual([own, guest]);
    expect(() => reopened.put({ ...guest, trust: 'own' })).toThrow('cannot change trust');
    expect(reopened.update(guest.machineId, { ownerTransfer: 'send' })).toBeNull();
    expect(reopened.revoke(guest.machineId, T0)?.trust).toBe('guest');
    expect(openLinkStore(FILE, opts).byServerKey(guest.serverKey)).toMatchObject({
      tombstone: { trust: 'guest', machineId: guest.machineId },
    });
    expect(files.get(FILE)).toBe(ownBytes);
  });

  it('keeps an incoming directory available when guest persistence fails', () => {
    const { io } = memoryIo();
    const log = logSpy();
    let fail = false;
    const store = openLinkStore(FILE, {
      now: () => T0,
      log,
      io: {
        ...io,
        write(name, bytes) {
          if (fail) throw new Error('disk full');
          io.write(name, bytes);
        },
      },
    });
    const guest = guestLinkRecord();
    store.put(guest);
    const latest = [{ handle: 'worker', label: 'Current', tasks: true }];
    fail = true;
    expect(store.setGuestDirectory(guest.machineId, guest.linkId, latest)).toBe(true);
    expect(store.get(guest.machineId)).toMatchObject({ guestDirectory: latest });
    expect(store.flushGuestDirectories()).toBe(false);
    expect(log.error).toHaveBeenCalledWith('Guest directory could not be persisted', {
      message: 'Error: disk full',
    });
    const newer = [{ handle: 'worker', label: 'Coalesced', tasks: false }];
    expect(store.setGuestDirectory(guest.machineId, guest.linkId, newer)).toBe(true);
    expect(store.flushGuestDirectories()).toBe(false);
    expect(store.get(guest.machineId)).toMatchObject({ guestDirectory: newer });
    fail = false;
    expect(store.flushGuestDirectories()).toBe(true);
    expect(openLinkStore(FILE, { now: () => T0, log, io }).get(guest.machineId)).toMatchObject({
      guestDirectory: newer,
    });
  });

  it('scopes missing-peer and writable checks to the trust partition', () => {
    const guestFile = `${DIR}/guest-links.json`;
    const future = JSON.stringify({ version: 999, links: [], tombstones: [] });
    const { io, files } = memoryIo({ [guestFile]: future });
    const store = openLinkStore(FILE, { now: () => T0, log: logSpy(), io });
    expect(store.status('own')).toEqual({ known: true, writable: true });
    expect(store.status('guest')).toEqual({ known: false, writable: false, reason: 'newer' });
    expect(() => store.put(guestLinkRecord())).toThrow(/^Guest links are unavailable$/);
    expect(store.peerKnown('m-aaaaaaaa', 'own')).toBe(false);
    expect(store.peerKnown('m-aaaaaaaa', 'guest')).toBeNull();
    store.put(rec('m-aaaaaaaa'));
    expect(store.peerKnown('m-aaaaaaaa', 'own')).toBe(true);
    expect(files.get(guestFile)).toBe(future);
  });

  it('a missing file opens as an empty writable store without writing', () => {
    const { io, writes } = memoryIo();
    const store = openLinkStore(FILE, { now: () => T0, log: logSpy(), io });
    expect(store.status('own').writable).toBe(true);
    expect(store.links()).toEqual([]);
    expect(writes).toEqual([]);
  });

  it('put, then reopen on the same io, returns the same links', () => {
    const { io } = memoryIo();
    const log = logSpy();
    const a = rec('m-0000000a');
    const b = rec('m-0000000b', { name: 'desk' });
    const first = openLinkStore(FILE, { now: () => T0, log, io });
    first.put(a);
    first.put(b);
    const reopened = openLinkStore(FILE, { now: () => T0, log, io });
    expect(reopened.links()).toEqual([a, b]);
    expect(reopened.get(b.machineId)).toEqual(b);
  });

  it('update patches only the given fields', () => {
    const { io } = memoryIo();
    const log = logSpy();
    const a = rec('m-0000000a');
    const store = openLinkStore(FILE, { now: () => T0, log, io });
    store.put(a);
    const updated = store.update(a.machineId, { name: 'renamed' });
    expect(updated).toEqual({ ...a, name: 'renamed' });
    const reopened = openLinkStore(FILE, { now: () => T0, log, io });
    expect(reopened.get(a.machineId)).toEqual({ ...a, name: 'renamed' });
  });

  it('update of an unknown machine returns null', () => {
    const { io } = memoryIo();
    const store = openLinkStore(FILE, { now: () => T0, log: logSpy(), io });
    expect(store.update('m-0000000c', { name: 'x' })).toBeNull();
  });

  it('revoke removes the live record and keeps a tombstone under the same server key', () => {
    const { io } = memoryIo();
    const a = rec('m-0000000a');
    const store = openLinkStore(FILE, { now: () => T0, log: logSpy(), io });
    store.put(a);
    const tombstone = store.revoke(a.machineId, T0);
    expect(tombstone).toEqual({
      linkId: a.linkId,
      machineId: a.machineId,
      serverKey: a.serverKey,
      revokedAt: new Date(T0).toISOString(),
      cert: a.cert,
    });
    expect(store.trustedCerts()).toContain(a.cert);
    expect(store.get(a.machineId)).toBeNull();
    expect(store.byServerKey(a.serverKey)).toEqual({ tombstone });
  });

  it('revoke of an unknown machine returns null', () => {
    const { io } = memoryIo();
    const store = openLinkStore(FILE, { now: () => T0, log: logSpy(), io });
    expect(store.revoke('m-0000000c', T0)).toBeNull();
  });

  it('a tombstone older than 30 days is ignored, and dropped on the next write', () => {
    const { io, files } = memoryIo();
    const log = logSpy();
    let clock = T0;
    const a = rec('m-0000000a');
    const store = openLinkStore(FILE, { now: () => clock, log, io });
    store.put(a);
    store.revoke(a.machineId, T0);
    clock = T0 + TOMBSTONE_TTL_MS + 1;
    expect(store.byServerKey(a.serverKey)).toBeNull();
    store.put(rec('m-0000000b'));
    const persisted = JSON.parse(files.get(FILE) ?? '{}') as { tombstones: unknown[] };
    expect(persisted.tombstones).toEqual([]);
  });

  it('conflicts names a machine id already held under another server key, live or revoked', () => {
    const { io } = memoryIo();
    const store = openLinkStore(FILE, { now: () => T0, log: logSpy(), io });
    store.put(rec('m-11111111'));
    store.put(rec('m-22222222'));
    store.revoke('m-22222222', T0);
    expect(store.conflicts('m-33333333', 'key-x')).toBe(false);
    expect(store.conflicts('m-11111111', 'key-m-11111111')).toBe(false);
    expect(store.conflicts('m-11111111', 'key-other')).toBe(true);
    expect(store.conflicts('m-22222222', 'key-other')).toBe(true);
    expect(store.conflicts('m-22222222', 'key-m-22222222')).toBe(false);
  });

  it('put for a revoked machine clears its tombstone', () => {
    const { io, files } = memoryIo();
    const log = logSpy();
    const a = rec('m-0000000a');
    const store = openLinkStore(FILE, { now: () => T0, log, io });
    store.put(a);
    store.revoke(a.machineId, T0);
    store.put(a);
    expect(store.byServerKey(a.serverKey)).toEqual(a);
    const persisted = JSON.parse(files.get(FILE) ?? '{}') as { tombstones: unknown[] };
    expect(persisted.tombstones).toEqual([]);
  });

  it('a newer file is read-only: put works in memory and nothing is written', () => {
    const newer = JSON.stringify({ version: 4, links: [], tombstones: [] });
    const { io, files, writes } = memoryIo({ [FILE]: newer });
    const log = logSpy();
    const store = openLinkStore(FILE, { now: () => T0, log, io });
    expect(store.status('own').writable).toBe(false);
    expect(log.error).toHaveBeenCalledTimes(1);
    const a = rec('m-0000000a');
    store.put(a);
    expect(store.get(a.machineId)).toEqual(a);
    store.update(a.machineId, { name: 'x' });
    store.revoke(a.machineId, T0);
    expect(writes).toEqual([]);
    expect(files.get(FILE)).toBe(newer);
    expect(files.has(CORRUPT)).toBe(false);
  });

  it('a corrupt file is moved to links.corrupt.json, logged, and the store starts empty', () => {
    const { io, files } = memoryIo({ [FILE]: '{not json' });
    const log = logSpy();
    const store = openLinkStore(FILE, { now: () => T0, log, io });
    expect(log.error).toHaveBeenCalledTimes(1);
    expect(files.get(CORRUPT)).toBe('{not json');
    expect(files.has(FILE)).toBe(false);
    expect(store.status('own').writable).toBe(true);
    expect(store.links()).toEqual([]);
  });

  it('a second corrupt file never overwrites the first backup', () => {
    const { io, files } = memoryIo({ [FILE]: 'second bad', [CORRUPT]: 'first bad' });
    const log = logSpy();
    const store = openLinkStore(FILE, { now: () => T0, log, io });
    expect(log.error).toHaveBeenCalledTimes(1);
    expect(files.get(CORRUPT)).toBe('first bad');
    expect(store.status('own').writable).toBe(true);
    expect(store.links()).toEqual([]);
    store.put(rec('m-0000000a'));
    expect(files.get(CORRUPT)).toBe('first bad');
    expect(files.get(FILE)).toContain('m-0000000a');
  });

  it('links() and get() return copies that callers cannot use to mutate the store', () => {
    const { io } = memoryIo();
    const store = openLinkStore(FILE, { now: () => T0, log: logSpy(), io });
    store.put(rec('m-0000000a'));
    const copy = store.get('m-0000000a');
    if (copy === null) throw new Error('expected a link');
    copy.addresses.push('10.0.0.1');
    copy.capabilities.drive = true;
    store.links()[0].name = 'hacked';
    const fresh = store.get('m-0000000a');
    expect(fresh?.addresses).toEqual(['127.0.0.1:47391']);
    expect(fresh?.capabilities.drive).toBe(false);
    expect(fresh?.name).toBe('laptop');
  });
});

describe('link store: machine metadata', () => {
  const meta = {
    os: 'linux' as const,
    arch: 'x64' as const,
    version: '0.9.0',
    mode: 'full' as const,
    agents: ['claude'],
    enabled: true,
    survivesLogout: true,
  };
  const endpoint = { target: 'vm', node: '/n', mainJs: '/m.js', userData: '/u' };

  it('setMachine stores the meta on an ssh record and returns the record', () => {
    const { io } = memoryIo();
    const store = openLinkStore(FILE, { now: () => T0, log: logSpy(), io });
    store.addSsh({
      machineId: 'm-aaaaaaaa',
      serverKey: 'key-m-aaaaaaaa',
      ownerKey: null,
      name: 'vm',
      ssh: endpoint,
    });
    const updated = store.setMachine('m-aaaaaaaa', meta);
    expect(updated).toMatchObject({ machineId: 'm-aaaaaaaa', machine: meta });
    expect(store.get('m-aaaaaaaa')?.machine).toEqual(meta);
  });

  it('setMachine survives a reopen of the same file', () => {
    const { io } = memoryIo();
    const first = openLinkStore(FILE, { now: () => T0, log: logSpy(), io });
    first.addSsh({
      machineId: 'm-aaaaaaaa',
      serverKey: 'key-m-aaaaaaaa',
      ownerKey: null,
      name: 'vm',
      ssh: endpoint,
    });
    first.setMachine('m-aaaaaaaa', { ...meta, enabled: false });
    const reopened = openLinkStore(FILE, { now: () => T0, log: logSpy(), io });
    expect(reopened.get('m-aaaaaaaa')?.machine).toEqual({ ...meta, enabled: false });
  });

  it('setMachine is refused on a tls record, and on an unknown machine', () => {
    const { io } = memoryIo();
    const store = openLinkStore(FILE, { now: () => T0, log: logSpy(), io });
    store.put(rec('m-bbbbbbbb'));
    expect(store.setMachine('m-bbbbbbbb', meta)).toBeNull();
    expect(store.get('m-bbbbbbbb')?.machine).toBeNull();
    expect(store.setMachine('m-cccccccc', meta)).toBeNull();
  });

  it('setMachine copies its argument: a later edit to the caller does not change the store', () => {
    const { io } = memoryIo();
    const store = openLinkStore(FILE, { now: () => T0, log: logSpy(), io });
    store.addSsh({
      machineId: 'm-aaaaaaaa',
      serverKey: 'key-m-aaaaaaaa',
      ownerKey: null,
      name: 'vm',
      ssh: endpoint,
    });
    const mine = { ...meta, agents: ['claude'] };
    store.setMachine('m-aaaaaaaa', mine);
    mine.agents.push('codex');
    expect(store.get('m-aaaaaaaa')?.machine?.agents).toEqual(['claude']);
  });
});

describe('link store: remove', () => {
  it('remove deletes the record with no tombstone: byServerKey is null afterwards', () => {
    const { io } = memoryIo();
    const store = openLinkStore(FILE, { now: () => T0, log: { error: () => undefined }, io });
    store.put(rec('m1', { serverKey: 'key-m1' }));
    expect(store.remove('m1')).toBe(true);
    expect(store.get('m1')).toBeNull();
    expect(store.byServerKey('key-m1')).toBeNull();
  });

  it('remove of an unknown machine returns false and writes nothing', () => {
    const { io, writes } = memoryIo();
    const store = openLinkStore(FILE, { now: () => T0, log: { error: () => undefined }, io });
    expect(store.remove('nobody')).toBe(false);
    expect(writes).toEqual([]);
  });
});

it('peerKnown distinguishes authoritative absence from corrupt or newer unknown baselines', () => {
  for (const text of [null, '{bad', '{"version":99}']) {
    const mem = memoryIo(text === null ? {} : { [FILE]: text });
    const store = openLinkStore(FILE, { now: () => T0, log: logSpy(), io: mem.io });
    expect(store.peerKnown('m-aaaaaaaa', 'own')).toBe(text === null ? false : null);
    if (store.status('own').writable) {
      store.put(rec('m-aaaaaaaa'));
      expect(store.peerKnown('m-aaaaaaaa', 'own')).toBe(true);
      expect(store.peerKnown('m-bbbbbbbb', 'own')).toBe(false);
      store.revoke('m-aaaaaaaa', T0);
      expect(store.peerKnown('m-aaaaaaaa', 'own')).toBe(false);
    }
  }
});

it.each([false, true])(
  'a corrupt guest partition is known only after a fresh backup (%s)',
  (backupExists) => {
    const file = `${DIR}/guest-links.json`;
    const backup = `${DIR}/guest-links.corrupt.json`;
    const { io, files } = memoryIo({
      [file]: '{broken',
      ...(backupExists ? { [backup]: '{older' } : {}),
    });
    const store = openLinkStore(FILE, { now: () => T0, log: logSpy(), io });
    expect(store.status('guest').known).toBe(!backupExists);
    expect(files.get(backup)).toBe(backupExists ? '{older' : '{broken');
    expect(files.has(file)).toBe(backupExists);
    if (backupExists) {
      expect(store.status('guest').writable).toBe(false);
      expect(store.status('guest').reason).toBe('corrupt-not-backed-up');
      expect(() => store.put(guestLinkRecord())).toThrow(
        'Guest links are unavailable. Check guest-links.json and its corrupt backup.',
      );
      expect(store.links()).toEqual([]);
      expect(files.get(file)).toBe('{broken');
      expect(files.get(backup)).toBe('{older');
    }
  },
);

it('rejects a guest partition that contains an owner key', () => {
  const guestFile = `${DIR}/guest-links.json`;
  const raw = JSON.stringify({
    version: 2,
    links: [{ ...guestLinkRecord(), ownerKey: 'foreign-owner' }],
    tombstones: [],
  });
  const { io, files } = memoryIo({ [guestFile]: raw });
  const store = openLinkStore(FILE, { now: () => T0, log: logSpy(), io });
  expect(store.links()).toEqual([]);
  expect(files.get(`${DIR}/guest-links.corrupt.json`)).toBe(raw);
});

it.each([
  ['own', 'EACCES'],
  ['guest', 'EIO'],
] as const)(
  'keeps the other link partition working when %s cannot be read (%s)',
  (unreadable, code) => {
    const { io, files } = memoryIo();
    const guestFile = `${DIR}/guest-links.json`;
    const log = logSpy();
    const options = { now: () => T0, log, io };
    const original = openLinkStore(FILE, options);
    const own = rec('m-aaaaaaaa');
    const guest = guestLinkRecord();
    original.put(own);
    original.put(guest);
    const blocked = unreadable === 'own' ? FILE : guestFile;
    const available = unreadable === 'own' ? 'guest' : 'own';
    const before = files.get(blocked);
    const recovered = openLinkStore(FILE, {
      ...options,
      io: {
        ...io,
        read(name) {
          if (name === blocked) throw Object.assign(new Error(code), { code });
          return io.read(name);
        },
      },
    });
    expect(recovered.status(unreadable)).toEqual({
      known: false,
      writable: false,
      reason: 'unreadable',
    });
    if (unreadable === 'guest')
      expect(() => recovered.put(guest)).toThrow(/^Guest links are unavailable$/);
    expect(recovered.status(available)).toEqual({ known: true, writable: true });
    const other = available === 'own' ? own : guest;
    expect(recovered.links()).toEqual([other]);
    expect(recovered.update(other.machineId, { name: 'Updated' })?.name).toBe('Updated');
    expect(openLinkStore(FILE, options).get(other.machineId)?.name).toBe('Updated');
    expect(files.get(blocked)).toBe(before);
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('could not be read'), {
      file: blocked,
      message: code,
    });
  },
);

it('an older build’s rewrite that drops the key loses nothing but the key', () => {
  const { io, files } = memoryIo();
  const open = () => openLinkStore(FILE, { now: () => T0, log: logSpy(), io });
  const store = open();
  const ssh = { target: 'vm', node: '/usr/bin/node', mainJs: '/m.js', userData: '/u' };
  const machineId = 'm-aaaaaaaa';
  store.put(rec(machineId, { transport: 'ssh', ssh }));
  store.update(machineId, { controller: true });
  const current = open().get(machineId);
  expect(current).toHaveProperty('controller', true);
  const saved = files.get(FILE);
  if (!saved) throw new Error('missing link file');
  const { controller: _controller, ...olderRow } = JSON.parse(saved).links[0];
  files.set(FILE, JSON.stringify({ version: 3, links: [olderRow], tombstones: [] }));
  expect(open().get(machineId)).toEqual(olderRow);
});

it('an explicit null clears the SSH endpoint and the machine metadata', () => {
  const { io } = memoryIo();
  const open = () => openLinkStore(FILE, { now: () => T0, log: logSpy(), io });
  const store = open();
  const ssh = { target: 'vm', node: '/usr/bin/node', mainJs: '/m.js', userData: '/u' };
  const machine = {
    os: 'linux',
    arch: 'x64',
    version: '1',
    mode: 'light',
    agents: [],
    enabled: true,
    survivesLogout: true,
  } as const;
  const id = 'm-aaaaaaaa';
  store.put(rec(id, { transport: 'ssh', ssh }));
  store.update(id, { machine: { ...machine, agents: [] } });
  expect(open().get(id)?.machine).toEqual(machine);
  store.update(id, { ssh: null, machine: null });
  expect(open().get(id)).toMatchObject({ ssh: null, machine: null });
});

it('refuses a controller flag on a TLS record', () => {
  const { io } = memoryIo();
  const store = openLinkStore(FILE, { now: () => T0, log: logSpy(), io });
  const id = 'm-aaaaaaaa';
  store.put(rec(id));
  expect(store.update(id, { controller: true })).toBeNull();
  expect(store.get(id)).not.toHaveProperty('controller');
});

it('moving an existing dialed endpoint never stores an inbound controller grant', () => {
  const { io } = memoryIo();
  const open = () => openLinkStore(FILE, { now: () => T0, log: logSpy(), io });
  const store = open();
  const ssh = { target: 'dialed', node: 'node', mainJs: 'main', userData: 'data' };
  const id = 'm-aaaaaaaa';
  store.put(rec(id, { transport: 'ssh', ssh }));
  const moved = { ...ssh, mainJs: '/new/main' };
  const updated = store.update(id, { ssh: moved });
  expect(updated?.ssh).toEqual(moved);
  expect(updated).not.toHaveProperty('controller');
  expect(open().get(id)).toEqual(updated);
});
