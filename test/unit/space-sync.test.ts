import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  clockOf,
  isSpaceSyncBody,
  type MergeOptions,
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
    expect(wireName(`${'x'.repeat(79)}😀`)).toBe('x'.repeat(79));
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
  const apply = (
    local: SpaceBook,
    frame: SpaceSyncBody,
    mustKeep: MergeOptions['mustKeep'] = () => false,
  ) => {
    let nextId = local.spaces.length;
    return mergeSpaces(local, 'peer', frame, {
      newLocalId: () => `added-${nextId++}`,
      mustKeep,
      hash: (input) => createHash('sha256').update(input).digest('hex'),
    });
  };
  const exchange = (a: SpaceBook, b: SpaceBook): [SpaceBook, SpaceBook] => [
    apply(a, body(...recordsOf(b))).book,
    apply(b, body(...recordsOf(a))).book,
  ];

  it('applies linked incoming records as a unit before splitting local hits', () => {
    const start = book(
      space('L7', 'work', ['s3'], 4, 'm2'),
      space('L9', 'Old', ['s1', 's2'], 3, 'm2'),
    );
    const frame = body(
      { ...live, ids: ['s1'], name: 'xxx', stamp: { n: 5, by: 'm2' } },
      { ...live, ids: ['s2', 's3'], name: 'work', stamp: { n: 4, by: 'm2' } },
    );
    const first = apply(start, frame);
    expect(first.book.spaces.map(({ id, name }) => [id, name])).toEqual([
      ['L7', 'xxx'],
      ['L9', 'Old'],
    ]);
    expect(first.changes).toEqual([{ kind: 'renamed', localId: 'L7', name: 'xxx' }]);
    const repeat = apply(first.book, frame);
    expect(repeat.book).toEqual(first.book);
    expect(repeat.changes).toEqual([]);
  });

  it('rechecks pending IDs after a split creates a hash already in the frame', () => {
    const hash = createHash('sha256').update('s11\ns20').digest('hex');
    const local = {
      ...book(
        { ...space('P', 'Café', ['s20'], 22, '1'), fresh: false },
        { ...space('Q', 'Café', ['s11'], 19, '1'), fresh: false },
      ),
      peers: ['peer'],
    };
    const frame = {
      first: false,
      records: [
        { ...live, ids: [hash, 's19'], name: 'Work', stamp: { n: 15, by: '0' }, fresh: false },
        { ...live, ids: ['s11', 's20'], name: 'Café', stamp: { n: 19, by: '1' }, fresh: false },
      ],
    };
    const result = apply(local, frame);
    expect(result.book.spaces.map(({ id, name, sharedIds }) => [id, name, sharedIds])).toEqual([
      ['P', 'Café', ['s11', 's20']],
      ['Q', 'Café', [hash, 's19']],
    ]);
    expect(apply(result.book, frame)).toEqual({ book: result.book, changes: [], refused: [] });
  });

  it('keeps the local full name when its wire name and stamp tie', () => {
    const name = 'a'.repeat(100);
    const local = book(space('local', name, ['x']));
    const result = apply(local, body({ ...live, name: 'a'.repeat(80) }));
    expect(result.book.spaces[0]?.name).toBe(name);
    expect(result.changes).toEqual([]);
  });

  it('retains exactly the highest-stamped tombstones at the cap', () => {
    const tombstones = Array.from({ length: 1000 }, (_, n) => ({
      ids: [`deleted-${n}`],
      stamp: { n, by: 'a' },
    }));
    const result = apply(
      { ...book(), tombstones },
      body({ ...dead, ids: ['newer'], stamp: { n: 1000, by: 'a' } }),
    );
    expect(result.book.tombstones).toHaveLength(1000);
    expect(result.book.tombstones[0]?.ids).toEqual(['newer']);
    expect(result.book.tombstones.at(-1)?.ids).toEqual(['deleted-1']);
  });

  it('caps the IDs of a newly added group and inherits freshness from any record', () => {
    const aliases = Array.from({ length: 17 }, (_, i) => `id-${String(i).padStart(2, '0')}`);
    const frame = {
      first: false,
      records: [
        { ...live, ids: aliases.slice(0, 16), fresh: false },
        { ...live, ids: aliases.slice(15), fresh: true },
      ],
    };
    const added = apply(book(), frame).book;
    expect(added.spaces.map((s) => s.sharedIds)).toEqual([aliases.slice(0, 16)]);
    const established = {
      ...book({ ...space('local', 'Work', ['zz']), fresh: false }),
      peers: ['peer'],
    };
    const matched = apply(established, frame);
    expect(matched.book.spaces.map(({ id, sharedIds }) => [id, sharedIds])).toEqual([
      ['local', aliases.slice(0, 16)],
    ]);
  });

  it('revives a held ID when only the local record is covered', () => {
    const original = { ...space('held', 'Work', ['x']), held: { by: 'peer' }, fresh: false };
    const tombstones = [{ ids: ['x'], stamp: { n: 3, by: 'peer' } }];
    const result = apply(
      { ...book(original), tombstones },
      body({ ...live, ids: ['x', 'y'] }),
      () => true,
    );
    expect(result.book.spaces).toEqual([{ ...space('held', 'Work', ['x', 'y']), fresh: false }]);
    expect(result.book.tombstones).toEqual([]);
  });

  it('lets a covered ID hit preserve aliases of a newer non-held space', () => {
    const local = {
      ...book(space('local', 'New', ['x', 'y'], 3)),
      tombstones: [{ ids: ['w', 'x'], stamp: { n: 2, by: 'peer' } }],
    };
    const frame = body({ ...live, ids: ['w', 'x'], name: 'Old', stamp: { n: 1, by: 'peer' } });
    const result = apply(local, frame);
    expect(result.book.spaces.map(({ id, name, sharedIds }) => [id, name, sharedIds])).toEqual([
      ['local', 'New', ['w', 'x', 'y']],
    ]);
    expect(result.book.tombstones).toEqual([]);
  });

  it('revives a held split space only when a pending record survives its tombstone', () => {
    const hash = createHash('sha256').update('s11\ns20').digest('hex');
    const local = {
      ...book(
        { ...space('P', 'Current', ['s20'], 22, '1'), fresh: false },
        { ...space('Q', 'Held', ['s11'], 19, '1'), held: { by: 'peer' }, fresh: false },
      ),
      tombstones: [
        { ids: ['s11'], stamp: { n: 20, by: 'peer' } },
        { ids: [hash, 's19'], stamp: { n: 21, by: 'peer' } },
      ],
    };
    const merge = (n: number) =>
      apply(
        local,
        {
          first: false,
          records: [
            { ...live, ids: [hash, 's19'], name: 'Revived', stamp: { n, by: '0' }, fresh: false },
            {
              ...live,
              ids: ['s11', 's20'],
              name: 'Current',
              stamp: { n: 19, by: '1' },
              fresh: false,
            },
          ],
        },
        (id) => id === 'Q',
      );
    const stale = merge(20);
    expect(stale.book.spaces[1]).toMatchObject({
      id: 'Q',
      name: 'Held',
      held: { by: 'peer' },
      sharedIds: [hash],
    });
    const newer = merge(22);
    expect(newer.book.spaces[1]).toMatchObject({
      id: 'Q',
      name: 'Revived',
      sharedIds: [hash, 's19'],
    });
    expect(newer.book.spaces[1]?.held).toBeUndefined();
  });

  it('groups incoming records with the same ID without adding overlapping spaces', () => {
    const result = apply(
      book(),
      body(
        { ...live, ids: ['p', 'q'] },
        { ...live, ids: ['p'], name: 'New', stamp: { n: 2, by: 'peer' } },
      ),
    );
    expect(result.book.spaces.map(({ name, sharedIds }) => [name, sharedIds])).toEqual([
      ['New', ['p', 'q']],
    ]);
  });

  it('never trims a tombstone using a held or unsent space', () => {
    const held = { ...space('held', 'Work', ['x', 'y']), held: { by: 'peer' } };
    const spaces = Array.from({ length: 500 }, (_, i) => space(`visible-${i}`, 'Other'));
    const extra = space('extra', 'Private', ['z', 'w']);
    const full = { ids: ['x', 'y'], stamp: { n: 3, by: 'peer' } };
    const partial = { ids: ['x', 'z'], stamp: { n: 2, by: 'peer' } };
    const local = { ...book(held, ...spaces, extra), tombstones: [full] };
    const frame = body({ ...dead, ...partial });
    const merged = apply(local, frame, (id) => id === 'held').book;
    expect(merged.tombstones).toEqual([full, partial]);
    expect(apply(merged, frame, (id) => id === 'held').book).toEqual(merged);
  });

  it('preserves separate same-name spaces unless either is fresh or the peer is new', () => {
    const established = { ...space('local', 'Work'), fresh: false };
    const frame = { first: false, records: [{ ...live, ids: ['other'], fresh: false }] };
    const result = apply({ ...book(established), peers: ['peer'] }, frame);
    expect(result.book.spaces).toHaveLength(2);
    const first = apply(book(established), frame);
    expect(first.book.spaces.map((s) => s.sharedIds)).toEqual([['local', 'other']]);
    expect(first.changes).toEqual([{ kind: 'matched', localId: 'local', name: 'Work' }]);
  });

  it.each([
    [true, false, false],
    [false, true, false],
    [false, false, true],
  ])(
    'matches an established peer with first=%s, sender fresh=%s, local fresh=%s',
    (first, remoteFresh, localFresh) => {
      const local = { ...book({ ...space('local', 'Work'), fresh: localFresh }), peers: ['peer'] };
      const result = apply(local, {
        first,
        records: [{ ...live, ids: ['remote'], fresh: remoteFresh }],
      });
      expect(result.book.spaces.map(({ sharedIds }) => sharedIds)).toEqual([['local', 'remote']]);
    },
  );

  it('only revives a held space by an ID hit that beats its covering tombstone', () => {
    const held = { ...space('local', 'Work', ['x']), held: { by: 'peer' }, fresh: false };
    const tombstone = { ids: ['x'], stamp: { n: 2, by: 'peer' } };
    const local = { ...book(held), tombstones: [tombstone] };
    const obsolete = apply(
      local,
      body({ ...live, name: 'Older', stamp: { n: 1, by: 'peer' } }),
      () => true,
    );
    expect(obsolete.book.spaces).toEqual([held]);
    expect(obsolete.changes).toEqual([]);
    const replacement = apply(local, body({ ...live, ids: ['replacement'] }), () => true);
    expect(replacement.book.spaces).toHaveLength(2);
    const revived = apply(
      local,
      body({ ...live, name: 'Newer', stamp: { n: 3, by: 'peer' } }),
      () => true,
    );
    expect(revived.book.spaces[0]).toMatchObject({ id: 'local', name: 'Newer' });
    expect(revived.book.spaces[0]?.held).toBeUndefined();
  });

  it('ignores covered pending records and keeps the higher exact tombstone', () => {
    const strongest = { ids: ['x'], stamp: { n: 3, by: 'peer' } };
    const local = { ...book(), tombstones: [strongest] };
    const outcome = apply(
      local,
      body(
        { ...dead, ids: ['x'], stamp: { n: 2, by: 'peer' } },
        { ...live, name: 'Old', stamp: { n: 1, by: 'peer' } },
      ),
    );
    expect(outcome.book.spaces).toEqual([]);
    expect(outcome.changes).toEqual([]);
    expect(outcome.book.tombstones).toEqual([strongest]);
    const equal = apply(local, body({ ...live, stamp: strongest.stamp }));
    expect(equal.book.spaces).toHaveLength(1);
  });

  it('settles before name matching to free room, with a single refusal for excess spaces', () => {
    const spaces = Array.from({ length: 500 }, (_, i) => space(`original-${i}`, 'Other'));
    const outcome = apply(
      book(...spaces),
      body(
        { ...dead, ids: ['original-0'], stamp: { n: 1, by: 'peer' } },
        { ...live, ids: ['first'], name: 'First' },
        { ...live, ids: ['second'], name: 'Second' },
        { ...live, ids: ['third'], name: 'Third' },
      ),
    );
    expect(outcome.book.spaces).toHaveLength(500);
    expect(outcome.book.spaces.at(-1)?.name).toBe('First');
    expect(outcome.refused).toEqual([{ name: 'Second', reason: 'capacity' }]);
  });

  it('uses distinct checked hash inputs for later split spaces', () => {
    const start = book(space('a', 'A'), space('b', 'B'), space('c', 'C'));
    const frame = body({ ...live, ids: ['a', 'b', 'c'] });
    const options = {
      newLocalId: () => 'added',
      mustKeep: () => false,
      hash: (input: string) => createHash('sha256').update(input).digest('hex'),
    };
    const first = mergeSpaces(start, 'peer', frame, options).book;
    expect(first.spaces.map(({ sharedIds }) => sharedIds)).toEqual([
      ['a', 'b', 'c'],
      [options.hash('a\nb\nc')],
      [options.hash('a\nb\nc\n1')],
    ]);
    expect(() =>
      mergeSpaces(start, 'peer', frame, { ...options, hash: () => 'x'.repeat(65) }),
    ).toThrow(/hash/i);
  });

  it('accepts the exact stamp jump, rejects clock exhaustion and stores normalized names', () => {
    const outcome = apply(
      book(),
      body({ ...live, name: '  Cafe\u0301   work ', stamp: { n: 1_000_000, by: 'peer' } }),
    );
    expect(outcome.book.spaces[0]?.name).toBe('Café work');
    expect(wireName('Cafe\u0301')).toBe('Café');
    const nearLimit = Number.MAX_SAFE_INTEGER - 1_000_000;
    const local = book(space('local', 'Work', ['x'], nearLimit - 1, 'peer'));
    const exhausted = apply(local, body({ ...live, stamp: { n: nearLimit, by: 'peer' } }));
    expect(exhausted.refused).toEqual([{ name: 'Work', reason: 'stamp' }]);
  });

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
    expect(spaceDigest(recordsOf(left))).toBe(spaceDigest(recordsOf(right)));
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

  it.each(['a', 'b'])('keeps the two Work histories apart when C links to %s first', (first) => {
    const books = new Map([
      [
        'a',
        {
          ...book(space('a-old', 'Old', ['ab'], 2), space('a-work', 'Work', ['new'], 3)),
          peers: ['b'],
        },
      ],
      ['b', { ...book(space('b-work', 'Work', ['ab'], 1)), peers: ['a'] }],
      ['c', book(space('c-work', 'Work', ['c'], 0, 'c'))],
    ]);
    let nextId = 0;
    const options = {
      newLocalId: () => `local-${++nextId}`,
      mustKeep: () => false,
      hash: (input: string) => createHash('sha256').update(input).digest('hex'),
    };
    const pair = (left: string, right: string) => {
      const l = books.get(left);
      const r = books.get(right);
      if (!l || !r) throw new Error('missing fixture book');
      const leftFrame = { first: !l.peers.includes(right), records: recordsOf(l) };
      const rightFrame = { first: !r.peers.includes(left), records: recordsOf(r) };
      books.set(left, mergeSpaces(l, right, rightFrame, options).book);
      books.set(right, mergeSpaces(r, left, leftFrame, options).book);
    };
    pair('c', first);
    pair('c', first === 'a' ? 'b' : 'a');
    for (let round = 0; round < 2; round++) {
      pair('a', 'b');
      pair('a', 'c');
      pair('b', 'c');
    }
    for (const result of books.values()) {
      expect(result.spaces.map(({ name }) => name).sort()).toEqual(['Old', 'Work']);
      expect(new Set(result.spaces.flatMap(({ sharedIds }) => sharedIds)).size).toBe(3);
    }
    expect(new Set([...books.values()].map((result) => spaceDigest(recordsOf(result)))).size).toBe(
      1,
    );
    expect(books.get('c')?.spaces.find(({ id }) => id === 'c-work')?.name).toBe(
      first === 'a' ? 'Work' : 'Old',
    );
  });

  it('matches 17 machines while keeping the same smallest 16 wire IDs', () => {
    const aliases = Array.from({ length: 17 }, (_, i) => `alias-${String(i).padStart(2, '0')}`);
    let combined = book(space('first', 'Work', aliases.slice(0, 1)));
    const machines = aliases.slice(1).map((alias) => book(space(alias, 'Work')));
    for (const machine of machines) [combined] = exchange(combined, machine);
    const final = [
      combined,
      ...machines.map((machine) => apply(machine, body(...recordsOf(combined))).book),
    ];
    for (const result of final) {
      expect(result.spaces.map(({ sharedIds }) => sharedIds)).toEqual([aliases.slice(0, 16)]);
      expect(isSpaceSyncBody(body(...recordsOf(result)))).toBe(true);
    }
    expect(new Set(final.map((result) => spaceDigest(recordsOf(result)))).size).toBe(1);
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
      return { digest: spaceDigest(recordsOf(final)), session, spaceId: final.spaces[0]?.id };
    };
    const deleteFirst = run([del, joined]);
    const joinFirst = run([joined, del]);
    expect(deleteFirst.digest).toBe(joinFirst.digest);
    expect(deleteFirst.session).toEqual({ id: 'session', projectId: null });
    expect(joinFirst.session).toEqual({ id: 'session', projectId: 'local' });
    expect(deleteFirst.spaceId).toBe('added-0');
    expect(joinFirst.spaceId).toBe('local');
  });
});

type HistoryStep = {
  id: number;
  machine: number;
  select: number;
  action: number;
  name: string;
  edge: number;
  capture: boolean;
  deliver: number | null;
};

function seededHistory(seed: number, machines: number, edges: number): HistoryStep[] {
  let state = seed;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
  return Array.from({ length: 40 }, (_, id) => ({
    id,
    machine: Math.floor(random() * machines),
    select: random(),
    action: Math.floor(random() * 3),
    name: `name-${Math.floor(random() * 5)}`,
    edge: Math.floor(random() * edges),
    capture: random() >= 0.25,
    deliver: random() >= 0.5 ? random() : null,
  }));
}

function replayHistory(
  count: number,
  directions: readonly (readonly [number, number])[],
  steps: readonly HistoryStep[],
): { rule: string; detail: string; history: string[] } | null {
  const books = Array.from(
    { length: count },
    (): SpaceBook => ({ peers: [], spaces: [], tombstones: [] }),
  );
  const placements = Array.from({ length: count }, () => new Map<string, string | null>());
  const trace: string[] = [];
  const failure = (rule: string, detail: string) => ({ rule, detail, history: [...trace] });
  let nextId = 0;
  const options = {
    newLocalId: () => `local-${++nextId}`,
    mustKeep: (id: string) => /^shared-[0-9]*[27]$/.test(id),
    hash: (input: string) => createHash('sha256').update(input).digest('hex'),
  };
  const machineBook = (machine: number): SpaceBook => {
    const book = books[machine];
    if (!book) throw new Error(`unknown machine ${machine}`);
    return book;
  };
  const snapshot = (from: number, to: number) => {
    const sender = machineBook(from);
    return {
      from,
      to,
      frame: { first: !sender.peers.includes(String(to)), records: recordsOf(sender) },
    };
  };
  type Delivery = ReturnType<typeof snapshot>;
  const pending: Delivery[] = [];
  const compare = (a: SpaceRecord, b: SpaceRecord): number => {
    const cmp = (a: string, b: string) => (a === b ? 0 : a < b ? -1 : 1);
    return a.stamp.n - b.stamp.n || cmp(a.stamp.by, b.stamp.by) || cmp(a.name, b.name);
  };
  const apply = ({ from, to, frame }: Delivery) => {
    const before = machineBook(to);
    const originalFrame = JSON.stringify(frame);
    const result = mergeSpaces(before, String(from), frame, options);
    if (JSON.stringify(frame) !== originalFrame) return failure('frame changed', originalFrame);
    const repeated = mergeSpaces(result.book, String(from), frame, options);
    if (
      JSON.stringify(repeated.book) !== JSON.stringify(result.book) ||
      repeated.changes.length > 0
    ) {
      return failure(
        'frame replay changed book',
        JSON.stringify({ before, frame, first: result, again: repeated }),
      );
    }
    const ids = result.book.spaces.flatMap((space) => space.sharedIds);
    if (new Set(ids).size !== ids.length)
      return failure('local spaces share an ID', JSON.stringify(result.book.spaces));

    const sessions = placements[to];
    if (!sessions) throw new Error(`unknown placement machine ${to}`);
    for (const event of result.changes) {
      if (event.kind !== 'deleted') continue;
      for (const [session, project] of sessions) {
        if (project === event.localId) sessions.set(session, null);
      }
    }
    for (const old of before.spaces) {
      if (result.book.spaces.some((space) => space.id === old.id)) continue;
      const covered = [
        ...before.tombstones,
        ...frame.records.filter((record) => record.deleted),
      ].some((tombstone) => old.sharedIds.every((id) => tombstone.ids.includes(id)));
      if (!covered) return failure('uncovered delete', old.id);
    }

    for (const project of sessions.values()) {
      if (project !== null && !result.book.spaces.some((space) => space.id === project)) {
        return failure('session lost its space without a delete event', project);
      }
    }

    const localLive = before.spaces.map((space) => ({
      ids: space.sharedIds,
      name: wireName(space.name),
      stamp: space.stamp,
      fresh: space.fresh,
      deleted: false,
    }));
    const available = [...localLive, ...frame.records];
    for (const current of result.book.spaces) {
      if (current.held) continue;
      const oldRecord = localLive[before.spaces.findIndex((space) => space.id === current.id)];
      const newer = frame.records.filter(
        (record) => !record.deleted && record.ids.some((id) => current.sharedIds.includes(id)),
      );
      if (oldRecord) newer.push(oldRecord);
      const best = newer.sort(compare).at(-1);
      const actual = {
        ids: current.sharedIds,
        name: current.name,
        stamp: current.stamp,
        deleted: false,
        fresh: current.fresh,
      };
      const sameEdit = (record: SpaceRecord) => !record.deleted && compare(record, actual) === 0;
      // A split can retain a winning edit from an earlier hit even after its aliases move.
      if ((best && compare(actual, best) < 0) || !available.some(sameEdit)) {
        return failure('highest name', JSON.stringify({ current, best }));
      }
    }
    books[to] = result.book;
    return null;
  };

  for (const step of steps) {
    const current = machineBook(step.machine);
    const spaces = [...current.spaces];
    const tombstones = [...current.tombstones];
    const sessions = placements[step.machine];
    if (!sessions) throw new Error(`unknown placement machine ${step.machine}`);
    const selected = Math.floor(step.select * spaces.length);
    const previous = spaces[selected];
    const stamp = { n: clockOf(current) + 1, by: String(step.machine) };
    if (!previous || step.action === 0) {
      const shared = `shared-${step.id}`;
      spaces.push({
        id: shared,
        sharedIds: [shared],
        name: step.name,
        stamp,
        fresh: true,
        order: step.id + 1000,
      });
      sessions.set(`session-${step.id}`, shared);
      trace.push(`${step.machine} creates ${shared} named ${step.name}`);
    } else if (step.action === 1) {
      spaces[selected] = { ...previous, name: step.name, stamp };
      trace.push(`${step.machine} renames ${previous.id} to ${step.name}`);
    } else {
      spaces.splice(selected, 1);
      for (const [session, project] of sessions) {
        if (project === previous.id) sessions.set(session, null);
      }
      tombstones.push({ ids: previous.sharedIds, stamp });
      trace.push(`${step.machine} deletes ${previous.sharedIds.join(',')}`);
    }
    books[step.machine] = { ...current, spaces, tombstones };
    const direction = directions[step.edge];
    if (!direction) throw new Error(`unknown edge ${step.edge}`);
    const separated = (from: number, to: number) =>
      step.id >= 10 && step.id < 30 && from < Math.ceil(count / 2) !== to < Math.ceil(count / 2);
    if (step.capture && !separated(...direction)) pending.push(snapshot(...direction));
    if (pending.length && step.deliver !== null) {
      const [delivery] = pending.splice(Math.floor(step.deliver * pending.length), 1);
      if (!delivery) throw new Error('missing queued frame');
      if (!separated(delivery.from, delivery.to)) {
        trace.push(
          `${delivery.from} sends saved records to ${delivery.to}: ${spaceDigest(delivery.frame.records)}`,
        );
        const failed = apply(delivery);
        if (failed) return failed;
      }
    }
  }

  for (let round = 0; round < 12; round++) {
    for (const [from, to] of directions) {
      const failed = apply(snapshot(from, to));
      if (failed)
        return {
          ...failed,
          detail: `settlement round ${round}, ${from} to ${to}: ${failed.detail}`,
        };
    }
    const digests = books.map((book) => spaceDigest(recordsOf(book)));
    if (new Set(digests).size === 1) return null;
  }
  return failure('convergence', books.map((book) => spaceDigest(recordsOf(book))).join('\n'));
}

function minimizeHistory(
  steps: HistoryStep[],
  fails: (candidate: HistoryStep[]) => boolean,
): HistoryStep[] {
  let shortest = steps;
  for (let width = Math.ceil(shortest.length / 2); width >= 1; width = Math.floor(width / 2)) {
    let start = 0;
    while (start < shortest.length) {
      const candidate = [...shortest.slice(0, start), ...shortest.slice(start + width)];
      if (fails(candidate)) {
        shortest = candidate;
        start = 0;
      } else {
        start += width;
      }
    }
  }
  return shortest;
}

it('converges after seeded offline edits and reordered deliveries', () => {
  for (const seed of [...Array.from({ length: 200 }, (_, i) => i + 1), 7013, 7226]) {
    const count = seed === 7226 ? 3 : 3 + (Math.floor(seed / 3) % 3);
    const shape = seed % 3;
    const edges = Array.from(
      { length: count - 1 },
      (_, i) => [shape === 0 ? 0 : i, i + 1] as const,
    );
    if (shape === 2) edges.push([2, 0]);
    const directions = edges.flatMap(
      ([a, b]) =>
        [
          [a, b],
          [b, a],
        ] as const,
    );
    const history = seededHistory(seed, count, directions.length);
    const replay = (steps: HistoryStep[]) => replayHistory(count, directions, steps);
    const issue = replay(history);
    if (!issue) continue;
    const minimized = minimizeHistory(history, (steps) => replay(steps)?.rule === issue.rule);
    const shortest = replay(minimized);
    if (!shortest) throw new Error(`seed ${seed}: minimization lost ${issue.rule}`);
    throw new Error(
      [
        `seed ${seed}: ${shortest.rule}, reduced from ${history.length} to ${minimized.length} steps`,
        ...shortest.history,
        shortest.detail,
        JSON.stringify(minimized),
      ].join('\n'),
    );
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
    ['local-second', 'Old', [options.hash('x\ny\nz')], stamp],
  ]);
});
