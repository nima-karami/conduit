import { describe, expect, it } from 'vitest';
import { bookOf, ProjectStore, parseProjects, serializeProjects } from '../../src/project-store';
import { buildStartupModel } from '../../src/session-migration';

const machineId = () => 'self';
let count = 0;
const newSharedId = () => `shared-${++count}`;
const startup = (projects: ReturnType<typeof parseProjects>) =>
  buildStartupModel({ projects, sessions: null, machineId: machineId(), newSharedId });
const file = (text: string) => parseProjects({ kind: 'text', text });

describe('space book persistence', () => {
  it('assigns missing ids once, with a backup before the first rewrite', () => {
    const legacy = { id: 'local', name: 'Work', order: 0 };
    const first = startup(file(JSON.stringify({ version: 1, projects: [legacy] })));
    expect(first.book.spaces[0]).toMatchObject({
      ...legacy,
      sharedIds: [expect.any(String)],
      stamp: { n: 0, by: 'self' },
      fresh: true,
    });
    expect(first.backups).toContainEqual({
      from: 'projects.json',
      to: 'projects.pre-ids.bak.json',
      overwrite: false,
    });
    expect(first.writeProjects).toBe(true);
    const second = startup(file(serializeProjects(first.book)));
    expect(second.book).toEqual(first.book);
    expect(second.writeProjects).toBe(false);
  });

  it('repairs malformed shared metadata without dropping the space', () => {
    const original = { id: 'local', name: 'Work', order: 0 };
    const parsed = file(
      JSON.stringify({
        version: 1,
        projects: [
          { ...original, sharedIds: ['x', 'x'], stamp: { n: -1, by: 'self' }, fresh: false },
        ],
      }),
    );
    expect(parsed.kind).toBe('ok');
    if (parsed.kind !== 'ok') return;
    const result = bookOf(parsed, { machineId: machineId(), newSharedId });
    expect(result.filled).toBe(true);
    expect(result.book.spaces[0]).toMatchObject({
      ...original,
      sharedIds: [expect.stringMatching(/^shared-/)],
      stamp: { n: 0, by: 'self' },
      fresh: true,
    });
  });

  it('restores held spaces, peers and tombstones', () => {
    const stamp = { n: 5, by: 'peer' };
    const book = {
      spaces: [
        {
          id: 'local',
          name: 'Work',
          order: 0,
          sharedIds: ['x'],
          stamp,
          fresh: false,
          held: { by: 'peer' },
        },
      ],
      peers: ['peer'],
      tombstones: [{ ids: ['x'], stamp: { ...stamp, n: 6 } }],
    };
    expect(startup(file(serializeProjects(book))).book).toEqual(book);
  });

  it('stamps edits and deletes, keeps order local, and publishes ids only after exposure', () => {
    const store = new ProjectStore(
      { spaces: [], tombstones: [], peers: [] },
      {
        newId: () => 'local',
        machineId,
        newSharedId,
      },
    );
    expect(store.create('Work')).toEqual({ id: 'local', name: 'Work', order: 0 });
    expect(store.book().spaces[0]?.stamp).toEqual({ n: 1, by: 'self' });
    expect(store.rename('local', 'Home')).toBe(true);
    expect(store.reorder(['local'])).toBe(true);
    expect(store.book().spaces[0]?.stamp.n).toBe(2);
    const book = store.book();
    const [space] = book.spaces;
    expect(space).toBeDefined();
    if (!space) return;
    space.fresh = false;
    expect(store.list()[0]?.sharedIds).toBeUndefined();
    store.replaceBook(book);
    expect(store.list()[0]?.sharedIds).toEqual(space.sharedIds);
    expect(store.delete('local')).toBe(true);
    expect(store.book().tombstones).toEqual([
      { ids: space.sharedIds, stamp: { n: 3, by: 'self' } },
    ]);
  });
});

it('retains the highest tombstone stamps and deduplicates persisted peers', () => {
  const tombstones = Array.from({ length: 1001 }, (_, i) => ({
    ids: [String(i)],
    stamp: { n: Math.max(1, i), by: i === 0 ? 'a' : 'b' },
  }));
  const parsed = file(
    JSON.stringify({ version: 1, projects: [], tombstones, peers: ['a', 'b', 'a'] }),
  );
  expect(parsed).toMatchObject({ kind: 'ok', peers: ['a', 'b'] });
  if (parsed.kind !== 'ok') throw new Error('missing parsed book');
  expect(parsed.tombstones).toHaveLength(1000);
  expect(parsed.tombstones.at(0)?.ids).toEqual(['1000']);
  expect(parsed.tombstones.at(-1)?.ids).toEqual(['1']);
});

it('replaces a tombstone for exactly the same ids when deleting a held space', () => {
  const stamp = { n: 5, by: 'peer' };
  const store = new ProjectStore(
    {
      spaces: [
        {
          id: 'local',
          order: 0,
          name: 'Work',
          sharedIds: ['x', 'z'],
          stamp,
          fresh: false,
          held: { by: 'peer' },
        },
      ],
      peers: [],
      tombstones: [
        { ids: ['x', 'z'], stamp },
        { ids: ['x'], stamp },
      ],
    },
    { newId: () => 'unused', machineId, newSharedId },
  );
  expect(store.delete('local')).toBe(true);
  expect(store.book().tombstones).toEqual([
    { ids: ['x'], stamp },
    { ids: ['x', 'z'], stamp: { n: 6, by: 'self' } },
  ]);
});
