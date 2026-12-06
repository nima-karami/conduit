import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { guestQuota } from '../../server/network/guest-quota';
import { openLinkStore } from '../../server/network/link-store';
import { createRemoteDirectory } from '../../src/network/remote-directory';
import { guestLinkRecord } from '../helpers/guest-link-record';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'conduit-guest-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const share = {
  linkId: 'guest-a',
  sessionId: 'session-a',
  label: 'Image maker',
  tasks: true,
  createdAt: '2026-12-05T00:00:00.000Z',
};

describe('guest sharing', () => {
  it('persists each link’s shares and removes them by session without affecting another session', () => {
    const file = join(dir, 'links.json');
    const opts = { now: Date.now, log: { error: () => {} } };
    const store = openLinkStore(file, opts);
    const machineId = 'm-12345678';
    store.put(guestLinkRecord({ machineId, linkId: share.linkId }));
    store.addShare(share);
    store.addShare({ ...share, sessionId: 'session-b' });
    const edited = store.addShare({
      ...share,
      tasks: false,
      createdAt: '2026-12-06T00:00:00.000Z',
    });
    expect(edited).toEqual({ ...share, tasks: false });
    const reopened = openLinkStore(file, opts);
    const readShares = (value: ReturnType<typeof reopened.get>) =>
      value?.trust === 'guest' ? value.shares : null;
    expect(readShares(reopened.get(machineId))).toEqual([
      { ...share, sessionId: 'session-b' },
      edited,
    ]);
    expect(reopened.pruneShares(machineId, (s) => s.sessionId !== 'session-a')).toEqual([edited]);
    expect(readShares(openLinkStore(file, opts).get(machineId))).toEqual([
      { ...share, sessionId: 'session-b' },
    ]);
    expect(openLinkStore(file, opts).get(machineId)).toMatchObject({
      guestShareGeneration: { 'session-a': 1 },
    });
    reopened.suspendShares(machineId);
    expect(openLinkStore(file, opts).get(machineId)).toMatchObject({
      guestShareGeneration: { 'session-a': 1, 'session-b': 1 },
      shares: [{ sessionId: 'session-b' }],
    });
  });

  it('keeps a known guest addressable without a fresh hello', () => {
    const directory = createRemoteDirectory();
    const machineId = 'm-12345678';
    directory.setLinks(
      [
        {
          machineId,
          name: 'Sam',
          linkId: share.linkId,
          trust: 'guest',
          state: 'down',
          peerCapabilities: null,
          guestDirectory: [{ handle: 'agent-1', label: 'Primary', tasks: true }],
        },
      ],
      'Ann',
    );
    expect(directory.resolve(`you@${machineId}`)).toMatchObject({
      kind: 'remote',
      entry: { link: 'down' },
    });
    expect(directory.entries().map((entry) => entry.label)).toEqual(['Sam', 'Primary']);
  });

  it('exposes only projected rows and the locally named person, and suspends both on identity change', () => {
    const directory = createRemoteDirectory();
    const link = {
      machineId: 'm-12345678',
      name: 'Sam',
      linkId: share.linkId,
      trust: 'guest' as const,
      state: 'up' as const,
      guestDirectory: [],
      peerCapabilities: { messaging: true, drive: false, monitor: false },
    };
    directory.setLinks([link], 'Ann');
    expect(directory.guestRows(link.machineId)).toEqual([
      { handle: 'you', label: 'Sam', kind: 'person' },
    ]);
    directory.setLinks(
      [{ ...link, guestDirectory: [{ handle: 'agent-1', label: 'Image maker', tasks: true }] }],
      'Ann',
    );
    expect(directory.guestRows(link.machineId)).toEqual([
      { handle: 'you', label: 'Sam', kind: 'person' },
      { handle: 'agent-1', label: 'Image maker', tasks: true },
    ]);
    const address = 'agent-2@m-12345678';
    expect(directory.resolve(address)).toEqual({ kind: 'guest_refused' });
    expect(
      directory.resolve(address, (a, id) => a === address && id === link.linkId),
    ).toMatchObject({
      kind: 'remote',
      entry: { address, trust: 'guest' },
    });
    directory.setLinks([{ ...link, state: 'identity-changed' }], 'Ann');
    expect(directory.guestRows(link.machineId)).toEqual([]);
    expect(directory.resolve(address, () => true)).toEqual({ kind: 'guest_refused' });
  });
});

function charge(result: ReturnType<ReturnType<typeof guestQuota>>) {
  if (!result.ok) return result.reason;
  result.commit();
  return null;
}

it('persists daily usage, isolates guests and checks free space for attachments', () => {
  const file = join(dir, 'guest-usage.json');
  const gb = 1024 ** 3;
  let now = Date.UTC(2026, 11, 5);
  let free = 2 * gb;
  const reopen = () =>
    guestQuota(
      file,
      () => free,
      () => now,
      () => {},
    );
  expect(charge(reopen()('guest-a', gb, true))).toBeNull();
  expect(reopen()('guest-a', 1, false)).toMatchObject({ ok: false, reason: 'daily_bytes' });
  expect(charge(reopen()('guest-b', 1, true))).toBeNull();
  free -= 1;
  expect(reopen()('guest-b', 1, true)).toMatchObject({ ok: false, reason: 'disk_floor' });
  expect(charge(reopen()('guest-b', 1, false))).toBeNull();
  now += 24 * 60 * 60 * 1000;
  expect(charge(reopen()('guest-a', 1, false))).toBeNull();
});

it('backs up corrupt usage and resumes admission with a clean ledger', () => {
  const file = join(dir, 'guest-usage.json');
  const corrupt = '{invalid';
  writeFileSync(file, corrupt);
  const approve = guestQuota(
    file,
    () => 4 * 1024 ** 3,
    () => 0,
    () => {},
  );
  expect(charge(approve('guest-a', 10, false))).toBeNull();
  expect(readFileSync(join(dir, 'guest-usage.corrupt.json'), 'utf8')).toBe(corrupt);
});

it('reserves space against overlapping inbound writes and releases it when storage fails', () => {
  const file = join(dir, 'guest-usage.json');
  const gb = 1024 ** 3;
  const admit = guestQuota(
    file,
    () => 2 * gb,
    () => 0,
    () => {},
  );
  const held = admit('guest-a', gb - 1, false);
  expect(typeof held).toBe('object');
  if (!held.ok) throw new Error(held.reason);
  expect(admit('guest-a', 2, false)).toMatchObject({ ok: false, reason: 'daily_bytes' });
  held.release();
  expect(charge(admit('guest-a', gb, false))).toBeNull();
  expect(admit('guest-a', 1, false)).toMatchObject({ ok: false, reason: 'daily_bytes' });
});
