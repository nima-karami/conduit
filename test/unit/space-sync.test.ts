import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  clockOf,
  isSpaceSyncBody,
  mergeSpaces,
  recordsOf,
  type SpaceBook,
  type SpaceRecord,
  type SpaceSyncBody,
  type StoredSpace,
  spaceDigest,
  wireName,
} from '../../src/space-sync.js';

const stamp = { n: 0, by: 'a' };
const live: SpaceRecord = { ids: ['x'], name: 'Work', stamp, deleted: false, fresh: true };
const dead: SpaceRecord = { ids: ['y'], name: '', stamp, deleted: true, fresh: false };
const body = (...records: SpaceRecord[]) => ({ first: true, records });

describe('space sync wire contract', () => {
  it('accepts every cap at once', () => {
    const caps = {
      ids: Array.from({ length: 16 }, (_, i) => String(i).padStart(64, 'x')),
      stamp: { n: Number.MAX_SAFE_INTEGER, by: 'a'.repeat(64) },
    };
    expect(
      isSpaceSyncBody(
        body(
          ...Array.from({ length: 500 }, () => ({ ...live, ...caps, name: 'a'.repeat(80) })),
          ...Array.from({ length: 1000 }, () => ({ ...dead, ...caps })),
        ),
      ),
    ).toBe(true);
  });

  it.each([
    ['501 live', body(...Array<SpaceRecord>(501).fill(live))],
    ['1001 deleted', body(...Array<SpaceRecord>(1001).fill(dead))],
    ['no ids', body({ ...live, ids: [] })],
    ['17 ids', body({ ...live, ids: Array.from({ length: 17 }, (_, i) => String(i)) })],
    ['repeated id', body({ ...live, ids: ['x', 'x'] })],
    ['long id', body({ ...live, ids: ['x'.repeat(65)] })],
    ['empty id', body({ ...live, ids: [''] })],
    ['long name', body({ ...live, name: 'a'.repeat(81) })],
    ['empty live name', body({ ...live, name: '' })],
    ['deleted name', body({ ...dead, name: 'Work' })],
    ['fresh deletion', body({ ...dead, fresh: true })],
    ['negative stamp', body({ ...live, stamp: { ...stamp, n: -1 } })],
    ['fractional stamp', body({ ...live, stamp: { ...stamp, n: 1.5 } })],
    ['unsafe stamp', body({ ...live, stamp: { ...stamp, n: 2 ** 53 } })],
    ['string stamp', { first: true, records: [{ ...live, stamp: { ...stamp, n: '1' } }] }],
    ['empty author', body({ ...live, stamp: { ...stamp, by: '' } })],
    ['long author', body({ ...live, stamp: { ...stamp, by: 'a'.repeat(65) } })],
    ['control in id', body({ ...live, ids: ['a\u0000'] })],
    ['control in name', body({ ...live, name: 'a\u007f' })],
    ['control in author', body({ ...live, stamp: { ...stamp, by: 'a\u0085' } })],
    ['missing body key', { records: [] }],
    ['extra body key', { ...body(), extra: true }],
    ['missing record key', { first: true, records: [{ ...live, fresh: undefined }] }],
    ['extra record key', { first: true, records: [{ ...live, extra: true }] }],
    ['missing stamp key', { first: true, records: [{ ...live, stamp: { n: 0 } }] }],
    ['extra stamp key', body({ ...live, stamp: { ...stamp, ...{ extra: true } } })],
  ])('refuses %s', (_label, value) => {
    expect(isSpaceSyncBody(value)).toBe(false);
  });

  it('ignores order and fresh in the digest', () => {
    expect(spaceDigest([live, dead])).toBe(spaceDigest([dead, { ...live, fresh: false }]));
    expect(spaceDigest([live])).not.toBe(spaceDigest([{ ...live, name: 'Home' }]));
  });

  it('counts tombstones in the clock', () => {
    expect(
      clockOf({ spaces: [], peers: [], tombstones: [{ ids: ['x'], stamp: { n: 8, by: 'a' } }] }),
    ).toBe(8);
  });

  it('leaves held spaces and the 501st space out of records', () => {
    const book: SpaceBook = {
      spaces: Array.from({ length: 502 }, (_, order) => ({
        id: String(order),
        sharedIds: [String(order)],
        order,
        name: 'Work',
        stamp,
        fresh: false,
        ...(order === 0 ? { held: { by: 'a' } } : {}),
      })),
      peers: [],
      tombstones: [],
    };
    const records = recordsOf(book);
    expect(records).toHaveLength(500);
    expect(records[0]?.ids).toEqual(['1']);
    expect(records.at(-1)?.ids).toEqual(['500']);
  });

  it('normalizes names into parsable records without cutting a surrogate pair', () => {
    expect(wireName('x'.repeat(120))).toHaveLength(80);
    expect(wireName('x'.repeat(79) + '😀')).toBe('x'.repeat(79));
    expect(wireName(' \t ')).toBe('Untitled project');
    for (let i = 0; i < 128; i++) {
      const book: SpaceBook = {
        spaces: [String.fromCharCode(i), '', 'x'.repeat(i), 'a  b'].map((name, order) => ({
          id: String(order),
          sharedIds: [String(order)],
          order,
          name,
          stamp,
          fresh: false,
        })),
        peers: [],
        tombstones: [{ ids: ['old'], stamp }],
      };
      expect(isSpaceSyncBody(body(...recordsOf(book)))).toBe(true);
    }
  });
});

describe('mergeSpaces', () => {
  const space = (id: string, name: string, sharedIds = [id], n = 0, by = 'a'): StoredSpace => ({
    id,
    name,
    sharedIds,
    stamp: { n, by },
    fresh: true,
    order: 0,
  });
  const book = (...spaces: StoredSpace[]): SpaceBook => ({
    spaces: spaces.map((item, order) => ({ ...item, order })),
    peers: [],
    tombstones: [],
  });
  const apply = (local: SpaceBook, frame: SpaceSyncBody, mustKeep = () => false) => {
    let nextId = local.spaces.length;
    return mergeSpaces(local, 'peer', frame, {
      newLocalId: () => `added-${nextId++}`,
      mustKeep,
      hash: (input) => createHash('sha256').update(input).digest('hex'),
    });
  };
  const exchange = (a: SpaceBook, b: SpaceBook) => [
    apply(a, body(...recordsOf(b))).book,
    apply(b, body(...recordsOf(a))).book,
  ];

  it('matches first links without case and retains local ids and order', () => {
    const a = book(space('a1', 'Conduit'), space('a2', 'Home'));
    const b = book(space('b1', 'conduit'), space('b2', 'Work'));
    const [left, right] = exchange(a, b);
    expect(left?.spaces.map(({ id, order }) => [id, order])).toEqual([
      ['a1', 0],
      ['a2', 1],
      ['added-2', 2],
    ]);
    expect(right?.spaces.map(({ id, order }) => [id, order])).toEqual([
      ['b1', 0],
      ['b2', 1],
      ['added-2', 2],
    ]);
    expect(spaceDigest(recordsOf(left!))).toBe(spaceDigest(recordsOf(right!)));
  });

  it.each([
    [5, 'b'],
    [4, 'z'],
  ])('resolves offline renames by counter then author', (n, by) => {
    const [a, b] = exchange(
      book(space('a1', 'Home', ['x'], 4, 'a')),
      book(space('b1', 'Work', ['x'], n, by)),
    );
    expect(a?.spaces[0]?.name).toBe('Work');
    expect(b?.spaces[0]?.name).toBe('Work');
  });

  it('matches fresh names apart and protects an already hit space from a duplicate', () => {
    const a = { ...book(space('a1', 'Work')), peers: ['peer'] };
    const matched = apply(a, { first: false, records: [{ ...live, ids: ['b1'] }] }).book;
    expect(matched.spaces.map((s) => s.sharedIds)).toEqual([['a1', 'b1']]);
    expect(matched.spaces[0]?.fresh).toBe(false);
    const duplicate = apply(matched, {
      first: false,
      records: [...recordsOf(matched), { ...live, ids: ['b2'] }],
    });
    expect(duplicate.book.spaces.map((s) => s.sharedIds)).toEqual([['a1', 'b1'], ['b2']]);
  });

  it('settles a newer delete before matching its replacement by name', () => {
    const a = book(space('a1', 'Work', ['x']));
    const tombstone = { ...dead, ids: ['x'], stamp: { n: 2, by: 'b' } };
    const result = apply(a, body({ ...live, ids: ['replacement'] }, tombstone));
    expect(result.book.spaces.map((s) => s.id)).toEqual(['added-1']);
    expect(result.book.tombstones).toEqual([{ ids: ['x'], stamp: tombstone.stamp }]);
    const renamed = apply(a, body(tombstone, { ...live, name: 'Home', stamp: { n: 3, by: 'b' } }));
    expect(renamed.book.spaces.map((s) => [s.id, s.name])).toEqual([['a1', 'Home']]);
    expect(renamed.book.tombstones).toEqual([]);
  });

  it('uses the original incoming tombstone ids to exclude partial-delete targets from a name match', () => {
    const a = book(space('local', 'Work', ['x', 'y']));
    const frame = body(
      { ...dead, ids: ['x'], stamp: { n: 1, by: 'peer' } },
      { ...live, ids: ['z'] },
    );
    const result = apply(a, frame);
    expect(result.book.spaces.map(({ id, sharedIds }) => [id, sharedIds])).toEqual([
      ['local', ['x', 'y']],
      ['added-1', ['z']],
    ]);
    expect(result.book.tombstones).toEqual([]);
    expect(frame.records[0]?.ids).toEqual(['x']);
  });

  it('keeps overlapping tombstones distinct', () => {
    const result = apply(book(), body({ ...dead, ids: ['a', 'b'] }, { ...dead, ids: ['b', 'c'] }));
    expect(result.book.tombstones.map((t) => t.ids)).toEqual([
      ['a', 'b'],
      ['b', 'c'],
    ]);
  });

  it('holds a protected space, emits no repeated change and restores it after a rename', () => {
    const a = book(space('a1', 'Work', ['x']));
    const tombstone = { ...dead, ids: ['x'], stamp: { n: 2, by: 'b' } };
    const held = apply(a, body(tombstone), () => true);
    expect(held.book.spaces[0]?.held).toEqual({ by: 'b' });
    expect(recordsOf(held.book)).toEqual([tombstone]);
    expect(apply(held.book, body(tombstone), () => true).changes).toEqual([]);
    const restored = apply(
      held.book,
      body({ ...live, name: 'Home', stamp: { n: 3, by: 'b' } }),
      () => true,
    );
    expect(restored.book.spaces.map((s) => [s.id, s.name, s.held])).toEqual([
      ['a1', 'Home', undefined],
    ]);
  });

  it('refuses implausible counters and invalid names and remembers the peer', () => {
    const result = apply(
      book(),
      body(
        { ...live, stamp: { n: 1_000_001, by: 'b' } },
        { ...live, name: 'x'.repeat(81) },
        { ...live, name: ' ' },
      ),
    );
    expect(result.refused.map((r) => r.reason)).toEqual(['stamp', 'name', 'name']);
    expect(result.book.peers).toEqual(['peer']);
    expect(clockOf(result.book)).toBe(0);
  });

  it('converges shared records after a partial delete in either order, preserving only covered placement', () => {
    const a = book(space('local', 'Work', ['x']));
    const del = body({ ...dead, ids: ['x'], stamp: { n: 1, by: 'a' } });
    const joined = body({ ...live, ids: ['x', 'y'] });
    const run = (frames: SpaceSyncBody[]) => {
      let session = { id: 'session', projectId: 'local' as string | null };
      const final = frames.reduce((current, frame) => {
        const result = apply(current, frame);
        if (
          result.changes.some(
            (change) => change.kind === 'deleted' && change.localId === session.projectId,
          )
        ) {
          session = { ...session, projectId: null };
        }
        return result.book;
      }, a);
      return { digest: spaceDigest(recordsOf(final)), session };
    };
    const deleteFirst = run([del, joined]);
    const joinFirst = run([joined, del]);
    expect(deleteFirst.digest).toBe(joinFirst.digest);
    expect(deleteFirst.session).toEqual({ id: 'session', projectId: null });
    expect(joinFirst.session).toEqual({ id: 'session', projectId: 'local' });
  });
});

it('converges after seeded offline edits and reordered deliveries', () => {
  for (let seed = 1; seed <= 200; seed++) {
    let state = seed;
    const random = (max: number) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return Math.floor((state / 2 ** 32) * max);
    };
    const count = 3 + (seed % 2);
    const shape = seed % 3;
    const edges = Array.from({ length: count - 1 }, (_, i) => [shape === 0 ? 0 : i, i + 1]);
    if (shape === 2) edges.push([count - 1, 0]);
    const directions = edges.flatMap(
      ([a, b]) =>
        [
          [a!, b!],
          [b!, a!],
        ] as const,
    );
    const books: SpaceBook[] = Array.from({ length: count }, () => ({
      peers: [],
      spaces: [],
      tombstones: [],
    }));
    const frames: { from: number; to: number; frame: SpaceSyncBody }[] = [];
    const history: string[] = [];
    let id = 0;
    const snapshot = (from: number, to: number) => ({
      from,
      to,
      frame: { first: !books[from]!.peers.includes(String(to)), records: recordsOf(books[from]!) },
    });
    const apply = ({ from, to, frame }: ReturnType<typeof snapshot>) => {
      const before = books[to]!;
      const serialized = JSON.stringify(frame);
      const result = mergeSpaces(before, String(from), frame, {
        newLocalId: () => `local-${++id}`,
        mustKeep: () => false,
        hash: (input) => createHash('sha256').update(input).digest('hex'),
      });
      if (JSON.stringify(frame) !== serialized)
        throw new Error(`seed ${seed}: merge changed frame ${serialized}\n${history.join('\n')}`);
      for (const old of before.spaces) {
        if (result.book.spaces.some((space) => space.id === old.id)) continue;
        const covering = [
          ...before.tombstones,
          ...frame.records.filter((record) => record.deleted),
        ].some((tombstone) => old.sharedIds.every((shared) => tombstone.ids.includes(shared)));
        if (!covering)
          throw new Error(
            `seed ${seed}: removed ${old.id} without coverage\n${history.join('\n')}`,
          );
      }
      books[to] = result.book;
    };

    for (let step = 0; step < 40; step++) {
      const machine = random(count);
      const current = books[machine]!;
      const previous = current.spaces[random(current.spaces.length)];
      const action = random(3);
      const name = `name-${random(5)}`;
      const stamp = { n: clockOf(current) + 1, by: String(machine) };
      const spaces = [...current.spaces];
      const tombstones = [...current.tombstones];
      if (!previous || action === 0) {
        const shared = `shared-${++id}`;
        spaces.push({
          id: shared,
          sharedIds: [shared],
          name,
          stamp,
          fresh: true,
          order: step + 1000,
        });
        history.push(`${machine} create ${shared} ${name}`);
      } else if (action === 1) {
        spaces[spaces.indexOf(previous)] = { ...previous, name, stamp };
        history.push(`${machine} rename ${previous.id} ${name}`);
      } else {
        spaces.splice(spaces.indexOf(previous), 1);
        tombstones.push({ ids: previous.sharedIds, stamp });
        history.push(`${machine} delete ${previous.sharedIds.join(',')}`);
      }
      books[machine] = { ...current, spaces, tombstones };
      const [from, to] = directions[random(directions.length)]!;
      if (random(4) !== 0) frames.push(snapshot(from, to));
      if (frames.length && random(2)) {
        const [delivery] = frames.splice(random(frames.length), 1);
        history.push(`${delivery!.from} → ${delivery!.to} ${spaceDigest(delivery!.frame.records)}`);
        apply(delivery!);
      }
    }
    for (let round = 0; round < 12; round++) {
      for (const [from, to] of directions) apply(snapshot(from, to));
    }
    const digests = books.map((current) => spaceDigest(recordsOf(current)));
    expect(
      new Set(digests).size,
      `seed ${seed}\n${history.join('\n')}\n${digests.join('\n')}`,
    ).toBe(1);
  }
});

it('splits later local hits without changing their placement or name', () => {
  const spaces: StoredSpace[] = [
    { id: 'local-first', order: 0, name: 'Home', sharedIds: ['x'], stamp, fresh: false },
    { id: 'local-second', order: 1, name: 'Old', sharedIds: ['y'], stamp, fresh: false },
  ];
  const frame = body(
    { ...live, ids: ['x', 'y'], stamp: { n: 1, by: 'peer' } },
    { ...live, ids: ['x', 'z'], name: 'New', stamp: { n: 2, by: 'peer' } },
  );
  const options = {
    newLocalId: () => 'unexpected',
    mustKeep: () => false,
    hash: (input: string) => createHash('sha256').update(input).digest('hex'),
  };
  const result = mergeSpaces({ spaces, peers: [], tombstones: [] }, 'peer', frame, options);
  expect(
    result.book.spaces.map(({ id, name, sharedIds, stamp: value }) => [id, name, sharedIds, value]),
  ).toEqual([
    ['local-first', 'New', ['x', 'y', 'z'], { n: 2, by: 'peer' }],
    ['local-second', 'Old', [options.hash('x\ny')], stamp],
  ]);
});
