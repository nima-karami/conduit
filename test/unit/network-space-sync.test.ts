import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuditEvent } from '../../server/network/audit-log';
import { createSpaceSync, SPACE_SEND_MS } from '../../server/network/space-sync';
import type { LinkFrame } from '../../src/contracts/link-protocol';
import {
  mergeSpaces,
  recordsOf,
  type SpaceBook,
  type SpacePort,
  spaceDigest,
} from '../../src/space-sync';

type SyncFrame = Extract<LinkFrame, { t: 'space.sync' }>;

function fixture(ids: string[]) {
  vi.useFakeTimers();
  const sent: { from: string; to: string; frame: SyncFrame }[] = [];
  const audits: AuditEvent[] = [];
  const warnings: string[] = [];
  const nodes = new Map(
    ids.map((id) => {
      let next = 0;
      let book: SpaceBook = {
        spaces: [
          { id, name: 'Home', order: 0, sharedIds: [id], stamp: { n: 0, by: id }, fresh: true },
        ],
        tombstones: [],
        peers: [],
      };
      const peerRows = new Map<
        string,
        { machineId: string; ssh: boolean; own: boolean; up: boolean; minor: number }
      >();
      const listeners = new Set<() => void>();
      const changed = () => {
        for (const listener of listeners) listener();
      };
      const spaces: SpacePort = {
        frame: (peer) => ({ first: !book.peers.includes(peer), records: recordsOf(book) }),
        async apply(from, frame) {
          const result = mergeSpaces(book, from, frame, {
            newLocalId: () => `${id}-new-${++next}`,
            mustKeep: () => false,
            hash: (key) => createHash('sha256').update(key).digest('hex'),
          });
          if (JSON.stringify(book) !== JSON.stringify(result.book)) {
            book = result.book;
            changed();
          }
          return { ok: true, changes: result.changes, refused: result.refused };
        },
        sharedOf: () => null,
        localOf: () => null,
        onChange: (cb) => {
          listeners.add(cb);
          return () => listeners.delete(cb);
        },
      };
      const sync = createSpaceSync({
        spaces,
        machineId: () => id,
        now: () => Date.now(),
        peers: () => [...peerRows.values()],
        send(to, frame) {
          if (frame.t !== 'space.sync') throw new Error('unexpected frame');
          sent.push({ from: id, to, frame });
          nodes.get(to)?.sync.frame(id, frame);
          return true;
        },
        audit: { record: (event) => audits.push(event) },
        setTimer(cb, ms) {
          const timer = setTimeout(cb, ms);
          return () => clearTimeout(timer);
        },
        warn: (warning) => warnings.push(warning),
      });
      return [
        id,
        {
          sync,
          peerRows,
          books: () => book,
          setBook(value: SpaceBook) {
            book = value;
          },
          rename(name: string) {
            const first = book.spaces[0];
            if (!first) throw new Error('missing fixture space');
            book = {
              ...book,
              spaces: [
                { ...first, name, stamp: { n: first.stamp.n + 1, by: id } },
                ...book.spaces.slice(1),
              ],
            };
            changed();
          },
        },
      ] as const;
    }),
  );
  const node = (id: string) => {
    const found = nodes.get(id);
    if (!found) throw new Error(`missing node ${id}`);
    return found;
  };
  const pair = (a: string, b: string, minor = 14) => {
    node(a).peerRows.set(b, { machineId: b, ssh: true, own: true, up: true, minor });
    node(b).peerRows.set(a, { machineId: a, ssh: true, own: true, up: true, minor });
    node(b).sync.linkUp(a);
    node(a).sync.linkUp(b);
  };
  return { node, pair, sent, audits, warnings };
}

afterEach(() => vi.useRealTimers());

describe('space sync sender', () => {
  it('answers a first exchange and promptly opens a waiting link, then coalesces renames', async () => {
    const net = fixture(['a', 'b', 'c']);
    net.pair('a', 'b');
    net.pair('b', 'c');
    await vi.advanceTimersByTimeAsync(0);
    expect(net.sent.map(({ from, to }) => `${from}${to}`).slice(0, 4)).toEqual([
      'ab',
      'ba',
      'bc',
      'cb',
    ]);
    expect(net.node('a').books().spaces).toHaveLength(1);
    for (let i = 0; i < 5; i++) net.node('a').rename(`Home ${i}`);
    const start = net.sent.length;
    await vi.advanceTimersByTimeAsync(4 * SPACE_SEND_MS);
    expect(net.sent.slice(start).filter(({ from }) => from === 'a')).toHaveLength(1);
    expect(net.node('c').books().spaces[0]?.name).toBe('Home 4');
    const end = net.sent.length;
    await vi.advanceTimersByTimeAsync(1000);
    expect(net.sent).toHaveLength(end);
  });

  it('settles simultaneous triangle links and remains silent at equal digests', async () => {
    const net = fixture(['a', 'b', 'c']);
    net.pair('a', 'b');
    net.pair('b', 'c');
    net.pair('a', 'c');
    await vi.advanceTimersByTimeAsync(SPACE_SEND_MS * 5);
    expect(
      new Set(['a', 'b', 'c'].map((id) => spaceDigest(recordsOf(net.node(id).books())))).size,
    ).toBe(1);
    expect(net.sent.length).toBeLessThan(20);
    const end = net.sent.length;
    await vi.advanceTimersByTimeAsync(1000);
    expect(net.sent).toHaveLength(end);
  });

  it.each(['a', 'b'])('keeps both spaces when C first links to %s', async (first) => {
    const net = fixture(['a', 'b', 'c']);
    const space = (
      id: string,
      name: string,
      sharedId: string,
      n: number,
      by: string,
      fresh = false,
    ) => ({
      id,
      name,
      sharedIds: [sharedId],
      order: n,
      stamp: { n, by },
      fresh,
    });
    net.node('a').setBook({
      peers: ['b'],
      tombstones: [],
      spaces: [
        space('a-old', 'Old', 'shared-work', 2, 'a'),
        space('a-new', 'Work', 'new-work', 3, 'a', true),
      ],
    });
    net.node('b').setBook({
      peers: ['a'],
      tombstones: [],
      spaces: [space('b-work', 'Work', 'shared-work', 1, 'b')],
    });
    net.node('c').setBook({
      peers: [],
      tombstones: [],
      spaces: [space('c-work', 'Work', 'c-work', 0, 'c', true)],
    });
    net.pair(first, 'c');
    net.pair(first === 'a' ? 'b' : 'a', 'c');
    net.pair('a', 'b');
    await vi.advanceTimersByTimeAsync(600);
    for (const node of ['a', 'b', 'c'])
      expect(
        net
          .node(node)
          .books()
          .spaces.map((s) => s.name)
          .sort(),
      ).toEqual(['Old', 'Work']);
    expect(
      new Set(['a', 'b', 'c'].map((id) => spaceDigest(recordsOf(net.node(id).books())))).size,
    ).toBe(1);
    expect(
      net
        .node('c')
        .books()
        .spaces.find((s) => s.id === 'c-work')?.name,
    ).toBe(first === 'a' ? 'Work' : 'Old');
    expect(net.audits.some(({ kind, target }) => kind === 'space.sync' && target === 'Work')).toBe(
      true,
    );
  });

  it('rematches by ID on relink and propagates the higher offline rename', async () => {
    const net = fixture(['a', 'b']);
    net.pair('a', 'b');
    await vi.advanceTimersByTimeAsync(500);
    net.node('a').peerRows.delete('b');
    net.node('b').peerRows.delete('a');
    net.node('a').sync.forget('b');
    net.node('b').sync.forget('a');
    net.node('a').rename('A rename');
    net.node('b').rename('B rename');
    net.node('b').rename('B wins');
    net.pair('a', 'b');
    await vi.advanceTimersByTimeAsync(500);
    for (const node of ['a', 'b'])
      expect(
        net
          .node(node)
          .books()
          .spaces.map((s) => s.name),
      ).toEqual(['B wins']);
  });

  it('does not send to older peers and rate-limits denials for guest or TLS traffic', async () => {
    const net = fixture(['a', 'b']);
    net.pair('a', 'b', 13);
    expect(net.sent).toEqual([]);
    const local = net.node('a');
    const invalid = { machineId: 'b', ssh: true, own: false, up: true, minor: 14 };
    const frame: SyncFrame = { t: 'space.sync', first: true, records: [] };
    local.peerRows.set('b', invalid);
    local.sync.frame('b', frame);
    local.sync.frame('b', frame);
    expect(net.audits.map(({ kind }) => kind)).toEqual(['space.refused']);
    await vi.advanceTimersByTimeAsync(60_000);
    local.peerRows.set('b', { ...invalid, ssh: false, own: true });
    local.sync.frame('b', frame);
    expect(net.audits.map(({ kind }) => kind)).toEqual(['space.refused', 'space.refused']);
    expect(local.books().peers).toEqual([]);
  });

  it('releases a waiting first exchange after a silent peer times out', async () => {
    const net = fixture(['a', 'c']);
    net.node('a').peerRows.set('b', { machineId: 'b', own: true, ssh: true, up: true, minor: 14 });
    net.node('a').sync.linkUp('b');
    net.pair('a', 'c');
    expect(net.sent.map(({ to }) => to)).toEqual(['b']);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(net.warnings).toHaveLength(1);
    expect(net.sent.some(({ from, to }) => from === 'c' && to === 'a')).toBe(true);
  });
});

it.each([true, false])(
  'holds an incoming first exchange and coalesces pending frames with initial first=%s',
  async (first) => {
    const net = fixture(['b']);
    const local = net.node('b');
    for (const peer of ['a', 'z']) {
      local.peerRows.set(peer, { machineId: peer, own: true, ssh: true, up: true, minor: 14 });
    }
    local.sync.linkUp('z');
    local.sync.linkUp('a');
    local.sync.frame('a', { t: 'space.sync', first, records: [] });
    for (let i = 0; i < 25; i++) {
      local.sync.frame('a', {
        t: 'space.sync',
        first: false,
        records: [
          {
            ids: [`remote-${i}`],
            name: `Remote ${i}`,
            stamp: { n: i, by: 'a' },
            deleted: false,
            fresh: false,
          },
        ],
      });
    }
    await vi.advanceTimersByTimeAsync(100);
    expect(local.books().peers).not.toContain('a');
    local.peerRows.delete('z');
    local.sync.forget('z');
    await vi.advanceTimersByTimeAsync(0);
    expect(local.books().spaces.map((space) => space.name)).toEqual(['Home', 'Remote 24']);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(net.warnings).toEqual([]);
  },
);

it('answers first even when a known peer sends the same digest', async () => {
  const net = fixture(['b']);
  const local = net.node('b');
  local.setBook({ spaces: [], tombstones: [], peers: ['a'] });
  local.peerRows.set('a', { machineId: 'a', own: true, ssh: true, up: true, minor: 14 });
  local.sync.linkUp('a');
  const initial = net.sent.length;
  local.sync.frame('a', { t: 'space.sync', first: true, records: [] });
  await vi.advanceTimersByTimeAsync(0);
  expect(net.sent).toHaveLength(initial + 1);
});

it('keeps a known peer’s first intent when a newer queued frame replaces it', async () => {
  const net = fixture(['b']);
  const local = net.node('b');
  local.setBook({ spaces: [], tombstones: [], peers: ['a'] });
  for (const peer of ['a', 'z']) {
    local.peerRows.set(peer, { machineId: peer, own: true, ssh: true, up: true, minor: 14 });
  }
  local.sync.linkUp('z');
  local.sync.frame('a', { t: 'space.sync', first: true, records: [] });
  local.sync.frame('a', { t: 'space.sync', first: false, records: [] });
  await vi.advanceTimersByTimeAsync(0);
  expect(net.sent.map(({ to }) => to)).toEqual(['z']);
  local.peerRows.delete('z');
  local.sync.forget('z');
  await vi.advanceTimersByTimeAsync(0);
  expect(net.sent.map(({ to }) => to)).toEqual(['z', 'a']);
});
