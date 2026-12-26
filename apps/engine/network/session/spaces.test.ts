import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { startTwoEngines } from '@conduit/test-support/network/two-engines';
import { expect, onTestFinished as finished, it, vi } from 'vitest';
import { createSpaces } from './spaces';

type Deps = Parameters<typeof createSpaces>[0];
const owner = randomUUID();
function setup(adopt: Deps['adopt'], over: Partial<Deps> = {}) {
  const db = over.db ?? new DatabaseSync(':memory:');
  if (!over.db) finished(() => db.close());
  const spaces = createSpaces({
    db,
    owner,
    adopt,
    create: vi.fn(),
    claim: vi.fn(),
    rename: vi.fn(),
    remove: vi.fn(),
    changed: vi.fn(),
    ...over,
  });
  finished(() => spaces.close());
  return spaces;
}

it('same-named spaces of mine are one space across engines', async ({ onTestFinished }) => {
  const { engines, close } = await startTwoEngines();
  onTestFinished(close);
  const spaces = engines.map(({ api }) =>
    setup(async (name, _was, signal) => api.call('POST spaces/adopt', { body: { name }, signal })),
  );
  await Promise.all(
    spaces.map((s, i) =>
      s.sync([
        { id: String(i), name: i ? ' Café  desk ' : 'Cafe\u0301 desk', theirs: false, cloud: null },
      ]),
    ),
  );
  expect(spaces[0].id('0')).toBeTruthy();
  expect(spaces[1].id('1')).toBe(spaces[0].id('0'));
  await spaces[1].sync([]);
  expect(spaces[1].id('1')).toBeNull();
}, 20000);
it('a late adoption cannot overwrite a rename and a failed request backs off despite local changes', async ({
  onTestFinished,
}) => {
  vi.useFakeTimers();
  const id = randomUUID();
  let resolve!: (value: { ok: true; value: { id: string } }) => void;
  const pending = {
    promise: new Promise<{ ok: true; value: { id: string } }>((done) => {
      resolve = done;
    }),
  };
  const adopt = vi
    .fn()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ ok: false, error: 'cloud_unreachable' })
    .mockResolvedValue({ ok: true, value: { id } });
  const spaces = setup(adopt);
  onTestFinished(() => {
    spaces.close();
    vi.useRealTimers();
  });
  const first = spaces.sync([{ id: 'p', name: 'one', theirs: false, cloud: null }]);
  const next = [{ id: 'p', name: 'two', theirs: false, cloud: null }];
  void spaces.sync(next);
  resolve({ ok: true, value: { id: randomUUID() } });
  await first;
  expect(spaces.id('p')).toBeNull();
  for (let i = 0; i < 20; i++) await spaces.sync(next);
  expect(adopt).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1100);
  expect(spaces.id('p')).toEqual(id);
  expect(adopt).toHaveBeenCalledTimes(3);
});
function rooms() {
  const guest = randomUUID(),
    network = randomUUID();
  const room = { id: randomUUID(), network, name: 'Shop', owner, people: [guest] };
  return {
    guest,
    room,
    theirs: { ...room, id: randomUUID(), owner: guest, people: [owner] },
  };
}
it('maps a Cloud space only for its members and never aliases a different space with the same name', async () => {
  const { room } = rooms();
  const create = vi.fn(() => 'local');
  const spaces = setup(vi.fn(), { create });
  const lookup = (space = room, guard = () => true) => spaces.forStart(space.id, [space], guard);
  expect(await lookup({ ...room, owner: randomUUID(), people: [] })).toBeNull();
  expect(await spaces.forStart(randomUUID(), [room], () => true)).toBeNull();
  expect(await lookup(room, () => false)).toBeNull();
  expect(create).not.toHaveBeenCalled();
  expect(await Promise.all([lookup(), lookup()])).toEqual(['local', 'local']);
  expect(create).toHaveBeenCalledOnce();
  expect(spaces.id('local')).toBe(room.id);
  expect(spaces.projectOf(room.id)).toBe('local');
  expect(create).toHaveBeenCalledWith('Shop', false);
});
it('knows its spaces at once after a restart, and corrects one the Cloud has replaced', async () => {
  const db = new DatabaseSync(':memory:');
  finished(() => db.close());
  const [before, after] = [randomUUID(), randomUUID()];
  const list = [{ id: 'mine', name: 'Shop', theirs: false, cloud: null }];
  await setup(async () => ({ ok: true, value: { id: before } }), { db }).sync(list);
  const later = setup(async () => ({ ok: true, value: { id: after } }), { db });
  const kept = { ...rooms().room, id: before, name: 'Renamed since' };
  await later.sync(list);
  expect(later.id('mine')).toBe(before);
  await later.reading()([kept]);
  expect(later.id('mine')).toBe(before);
  const slow = later.reading();
  await later.reading()([]);
  expect(later.id('mine')).toBe(after);
  // This list was asked for while the project still was the old space.
  void slow([]);
  expect(later.id('mine')).toBe(after);
  // A list asked for before a project had its space can't say that the space is gone.
  const early = later.reading();
  await later.sync([...list, { id: 'new', name: 'Shop', theirs: false, cloud: null }]);
  const settled = early([]);
  expect([later.id('mine'), later.id('new')]).toEqual([null, after]);
  await settled;
});
it('a list as long as the Cloud ever sends says nothing about what is missing from it', async () => {
  const { room } = rooms();
  const spaces = setup(async () => ({ ok: true, value: { id: room.id } }));
  await spaces.sync([{ id: 'mine', name: 'Shop', theirs: false, cloud: null }]);
  const others = Array.from({ length: 1000 }, () => ({ ...room, id: randomUUID() }));
  void spaces.reading()(others);
  expect(spaces.id('mine')).toBe(room.id);
  void spaces.reading()(others.slice(1));
  expect(spaces.id('mine')).toBeNull();
});
it('waits for my own space to be known instead of refusing it', async () => {
  const { room } = rooms();
  const create = vi.fn(() => 'second');
  const spaces = setup(async () => ({ ok: true, value: { id: room.id } }), { create });
  void spaces.sync([{ id: 'mine', name: 'Shop', theirs: false, cloud: null }]);
  expect(await spaces.forStart(room.id, [room], () => true)).toBe('mine');
  expect(create).not.toHaveBeenCalled();
});
it("keeps another person's space apart from mine of the same name, also after a restart", async () => {
  const { room, theirs } = rooms();
  const db = new DatabaseSync(':memory:');
  finished(() => db.close());
  const adopt = vi.fn(async (_name: string) => ({ ok: true as const, value: { id: room.id } }));
  let list = [{ id: 'mine', name: 'Shop', theirs: false, cloud: null }];
  const spaces = setup(adopt, {
    db,
    // The project store announces a new project before it returns.
    create(name, theirs) {
      expect(theirs).toBe(true);
      list = [...list, { id: 'theirs', name, theirs: true, cloud: null }];
      void spaces.sync(list);
      return 'theirs';
    },
  });
  await spaces.sync(list);
  const start = () => spaces.forStart(theirs.id, [room, theirs], () => true);
  expect(await start()).toBe('theirs');
  expect(await start()).toBe('theirs');
  await spaces.sync(list);
  expect(spaces.id('theirs')).toBe(theirs.id);
  expect(spaces.id('mine')).toBe(room.id);
  expect(adopt.mock.calls.map(([name]) => name)).toEqual(['Shop']);
  const later = setup(adopt, { db });
  await later.sync(list);
  expect(later.id('theirs')).toBe(theirs.id);
  expect(later.id('mine')).toBe(room.id);
  await later.sync([list[0]]);
  expect(later.id('theirs')).toBeNull();
});
it("never takes another person's project for mine, whatever is known here about its space", async () => {
  const { room, theirs } = rooms();
  const adopt = vi.fn(async (_name: string) => ({ ok: true as const, value: { id: room.id } }));
  const list = [
    { id: 'theirs', name: 'Shop', theirs: true, cloud: null },
    { id: 'other', name: 'Theirs only', theirs: true, cloud: null },
  ];
  const db = new DatabaseSync(':memory:');
  finished(() => db.close());
  // Signed in as another machine, so nothing is known of the pairs from before.
  const spaces = setup(adopt, { db, create: () => 'found' });
  await spaces.sync(list);
  expect(adopt).not.toHaveBeenCalled();
  const mine = { id: 'mine', name: 'Shop', theirs: false, cloud: null };
  await spaces.sync([...list, mine]);
  expect(adopt.mock.calls.map(([name]) => name)).toEqual(['Shop']);
  expect(['theirs', 'other', 'mine'].map(spaces.id)).toEqual([null, null, room.id]);
  expect(spaces.projectOf(room.id)).toBe('mine');
  // A project of that name that isn't mine keeps nobody from starting in my space.
  const named = { ...room, id: randomUUID(), name: 'Theirs only' };
  expect(await spaces.forStart(named.id, [named, theirs], () => true)).toBe('found');
  spaces.close();
  db.prepare('INSERT INTO engine_own_projects VALUES(?,?)').run('theirs', randomUUID());
  const later = setup(adopt, { db });
  await later.sync([...list, mine]);
  expect(later.id('theirs')).toBeNull();
});
it('a space renamed in the Cloud stays the same project, also after a restart', async () => {
  const { room } = rooms();
  const db = new DatabaseSync(':memory:');
  finished(() => db.close());
  const adopt = vi.fn(async (name: string) => ({
    ok: true as const,
    value: { id: name === 'Shop' ? room.id : randomUUID() },
  }));
  const create = vi.fn(() => 'second');
  const list = [{ id: 'mine', name: 'Shop', theirs: false, cloud: null }];
  const spaces = setup(adopt, { db, create });
  await spaces.sync(list);
  const renamed = { ...room, name: 'Store' };
  expect(await spaces.forStart(room.id, [renamed], () => true)).toBe('mine');
  const asked = adopt.mock.calls.length;
  const later = setup(adopt, { db, create });
  await later.sync(list);
  await later.reading()([renamed]);
  expect(later.id('mine')).toBe(room.id);
  expect(await later.forStart(room.id, [renamed], () => true)).toBe('mine');
  // And one renamed here.
  await later.sync([{ id: 'mine', name: 'Store front', theirs: false, cloud: null }]);
  expect(later.id('mine')).toBe(room.id);
  expect(adopt).toHaveBeenCalledTimes(asked);
  expect(create).not.toHaveBeenCalled();
});
it('a space deleted and made again under its name is found without a restart', async () => {
  const { room } = rooms();
  let now = room.id;
  const create = vi.fn(() => 'second');
  const spaces = setup(async () => ({ ok: true, value: { id: now } }), { create });
  await spaces.sync([{ id: 'mine', name: 'Shop', theirs: false, cloud: null }]);
  now = randomUUID();
  const listed = [{ ...room, id: now }];
  void spaces.reading()(listed);
  expect(await spaces.forStart(now, listed, () => true)).toBe('mine');
  expect(spaces.id('mine')).toBe(now);
  expect(create).not.toHaveBeenCalled();
});
it('a second space of mine with the name of the first gets a project of its own', async () => {
  const { room } = rooms();
  const create = vi.fn(() => 'second');
  const spaces = setup(async () => ({ ok: true, value: { id: room.id } }), { create });
  await spaces.sync([{ id: 'mine', name: 'Shop', theirs: false, cloud: null }]);
  const other = { ...room, id: randomUUID() };
  const both = [{ ...room, name: 'Store' }, other];
  expect(await spaces.forStart(other.id, both, () => true)).toBe('second');
  expect(create).toHaveBeenCalledExactlyOnceWith('Shop', false);
  expect([spaces.id('mine'), spaces.id('second')]).toEqual([room.id, other.id]);
});
it('makes no project while the Cloud has not said which space the one of that name is', async () => {
  const { room } = rooms();
  const create = vi.fn(() => 'second');
  const spaces = setup(async () => ({ ok: false, error: 'cloud_unreachable' }), { create });
  void spaces.sync([{ id: 'mine', name: 'Shop', theirs: false, cloud: null }]);
  expect(await spaces.forStart(room.id, [room], () => true)).toBeNull();
  expect(create).not.toHaveBeenCalled();
});
it("makes no project for another person's space once access has ended", async () => {
  const { theirs } = rooms();
  const create = vi.fn(() => 'second');
  const spaces = setup(vi.fn(), { create });
  expect(await spaces.forStart(theirs.id, [theirs], () => false)).toBeNull();
  expect(create).not.toHaveBeenCalled();
});
it('a list without the project being made does not forget whose space it is', async () => {
  const { room, theirs } = rooms();
  const db = new DatabaseSync(':memory:');
  finished(() => db.close());
  const adopt = vi.fn(async (_name: string) => ({ ok: true as const, value: { id: room.id } }));
  const first = setup(adopt, { db, create: () => 'theirs' });
  await first.forStart(theirs.id, [theirs], () => true);
  const list = [{ id: 'theirs', name: 'Shop', theirs: true, cloud: null }];
  const second = { ...theirs, id: randomUUID(), name: 'Depot' };
  const later = setup(adopt, {
    db,
    create(name) {
      // The store announces the new one while its list is still the old one.
      void later.sync([]);
      list.push({ id: 'depot', name, theirs: true, cloud: null });
      return 'depot';
    },
  });
  await later.sync(list);
  await later.forStart(second.id, [theirs, second], () => true);
  await later.sync(list);
  expect([later.id('theirs'), later.id('depot')]).toEqual([theirs.id, second.id]);
  expect(adopt).not.toHaveBeenCalled();
});

/** Projects as this computer keeps them, whoever signs in. */
function computer(...names: string[]) {
  const list: Parameters<ReturnType<typeof createSpaces>['sync']>[0][number][] = names.map(
    (name) => ({ id: name, name, theirs: false, cloud: null }),
  );
  const claim = vi.fn<Deps['claim']>((id, cloud) => {
    const at = list.findIndex((p) => p.id === id);
    if (at >= 0) list[at] = { ...list[at], cloud };
  });
  return { list, claim };
}
/** One space for each name of each person, as the Cloud has it. */
function names(ids = new Map<string, string>()) {
  return (person: string) =>
    vi.fn<Deps['adopt']>(async (name) => {
      const key = `${person} ${name}`;
      const id = ids.get(key) ?? randomUUID();
      ids.set(key, id);
      return { ok: true, value: { id } };
    });
}
it("a person who signs in gets none of the last one's projects, and the last one theirs again", async () => {
  const { list, claim } = computer('Shop', 'Depot');
  const cloud = names();
  const first = setup(cloud(owner), { claim });
  await first.sync(list);
  const shop = first.id('Shop');
  expect(claim).toHaveBeenCalledWith('Shop', { owner, space: shop });
  first.close();
  list.push({ id: 'New', name: 'New', theirs: false, cloud: null });
  const next = randomUUID();
  const adopt = cloud(next);
  const second = setup(adopt, { owner: next, claim });
  await second.sync(list);
  expect(adopt.mock.calls.map(([name]) => name)).toEqual(['New']);
  expect(['Shop', 'Depot'].map(second.id)).toEqual([null, null]);
  second.close();
  const back = setup(cloud(owner), { claim });
  await back.sync(list);
  expect(back.id('Shop')).toBe(shop);
  expect(back.id('New')).toBeNull();
});
it('marks the projects that were already known here before there were marks', async () => {
  const { list, claim } = computer('mine', 'theirs');
  const db = new DatabaseSync(':memory:');
  finished(() => db.close());
  setup(vi.fn(), { db }).close();
  const [own, shared] = [randomUUID(), randomUUID()];
  db.prepare('INSERT INTO engine_own_projects VALUES(?,?)').run('mine', own);
  db.prepare('INSERT INTO engine_shared_spaces VALUES(?,?)').run('theirs', shared);
  await setup(vi.fn(), { db, claim }).sync(list);
  expect(list.map((p) => p.cloud)).toEqual([
    { owner, space: own },
    { owner: null, space: shared },
  ]);
  const adopt = vi.fn();
  await setup(adopt, { owner: randomUUID(), claim }).sync(list);
  expect(adopt).not.toHaveBeenCalled();
});
it("a start in another person's space takes the project it had before signing out", async () => {
  const { theirs } = rooms();
  const { list, claim } = computer();
  const create = vi.fn(() => {
    list.push({ id: 'theirs', name: 'Shop', theirs: true, cloud: null });
    return 'theirs';
  });
  const first = setup(vi.fn(), { create, claim });
  expect(await first.forStart(theirs.id, [theirs], () => true)).toBe('theirs');
  expect(claim).toHaveBeenCalledExactlyOnceWith('theirs', {
    owner: theirs.owner,
    space: theirs.id,
  });
  first.close();
  const again = setup(vi.fn(), { create, claim });
  await again.sync(list);
  expect(again.id('theirs')).toBeNull();
  expect(await again.forStart(theirs.id, [theirs], () => true)).toBe('theirs');
  expect(again.id('theirs')).toBe(theirs.id);
  expect(create).toHaveBeenCalledOnce();
});
it("lets go of another person's space once the Cloud no longer has it, without making it mine", async () => {
  const { theirs } = rooms();
  const adopt = vi.fn();
  // The store doesn't say anything of the new project here, so only what is known of it counts.
  const spaces = setup(adopt, { create: () => 'theirs' });
  await spaces.forStart(theirs.id, [theirs], () => true);
  const early = spaces.reading();
  await early([theirs]);
  expect(spaces.id('theirs')).toBe(theirs.id);
  await spaces.reading()([]);
  expect(spaces.id('theirs')).toBeNull();
  expect(adopt).not.toHaveBeenCalled();
  expect(await spaces.forStart(theirs.id, [theirs], () => true)).toBe('theirs');
});
it('lets go of a space only when its project is missing from a complete list', async () => {
  const space = randomUUID();
  const spaces = setup(async () => ({ ok: true, value: { id: space } }));
  const shop = { id: 'p', name: 'shop', theirs: false, cloud: null };
  await spaces.sync([shop]);
  await spaces.sync([], false);
  await spaces.sync([shop], false);
  expect(spaces.id('p')).toBe(space);
  await spaces.sync([]);
  expect(spaces.id('p')).toBeNull();
});
it('gives a project the name its space has in the Cloud, and takes no older list’s word for it', async () => {
  const { room } = rooms();
  const rename = vi.fn();
  const spaces = setup(async () => ({ ok: true, value: { id: room.id } }), { rename });
  const list = (name: string) => [{ id: 'mine', name, theirs: false, cloud: null }];
  await spaces.sync(list('Shop'));
  await spaces.reading()([room]);
  expect(rename).not.toHaveBeenCalled();
  await spaces.reading()([{ ...room, name: 'Store' }]);
  expect(rename).toHaveBeenCalledExactlyOnceWith('mine', 'Store');
  await spaces.sync(list('Store'));
  // Renamed here after the Cloud took it: a list that still has the last name changes nothing.
  await spaces.sync(list('Depot'));
  await spaces.reading()([{ ...room, name: 'Store' }]);
  expect(rename).toHaveBeenCalledOnce();
});
it('after a restart the Cloud’s name wins over the one kept here', async () => {
  const { room } = rooms();
  const db = new DatabaseSync(':memory:');
  finished(() => db.close());
  const adopt = async () => ({ ok: true as const, value: { id: room.id } });
  await setup(adopt, { db }).sync([{ id: 'mine', name: 'Shop', theirs: false, cloud: null }]);
  const rename = vi.fn();
  const later = setup(adopt, { db, rename });
  await later.sync([{ id: 'mine', name: 'Shop', theirs: false, cloud: null }]);
  await later.reading()([{ ...room, name: 'Store' }]);
  expect(rename).toHaveBeenCalledExactlyOnceWith('mine', 'Store');
});

it('removes the project of a space of mine that was deleted, and only then', async () => {
  const [deleted, next] = [randomUUID(), randomUUID()];
  const adopt = vi.fn<Deps['adopt']>(async (_name, was) => ({
    ok: true,
    value: was === deleted ? { gone: true } : { id: next },
  }));
  const remove = vi.fn();
  const spaces = setup(adopt, { remove });
  const gone = { id: 'p', name: 'Shop', theirs: false, cloud: { owner, space: deleted } };
  await spaces.sync([gone]);
  expect(adopt).toHaveBeenCalledExactlyOnceWith('Shop', deleted, expect.any(AbortSignal));
  expect(remove).toHaveBeenCalledExactlyOnceWith('p');
  expect(spaces.id('p')).toBeNull();
  // The store hasn't finished removing it yet.
  await spaces.sync([gone]);
  expect(adopt).toHaveBeenCalledOnce();
  // One made later under the same name has no mark, so it gets a space of its own.
  await spaces.sync([{ id: 'q', name: 'Shop', theirs: false, cloud: null }]);
  expect(adopt).toHaveBeenLastCalledWith('Shop', undefined, expect.any(AbortSignal));
  expect(spaces.id('q')).toBe(next);
  expect(remove).toHaveBeenCalledOnce();
});
it('keeps a project of a deleted space while the list of projects is not complete', async () => {
  const adopt = vi.fn<Deps['adopt']>(async () => ({ ok: true, value: { gone: true } }));
  const remove = vi.fn();
  const spaces = setup(adopt, { remove });
  const cloud = { owner, space: randomUUID() };
  await spaces.sync([{ id: 'p', name: 'Shop', theirs: false, cloud }], false);
  expect(adopt).toHaveBeenCalledOnce();
  expect(remove).not.toHaveBeenCalled();
});
it('lets a same-named project without a mark keep its own space', async () => {
  const [deleted, next] = [randomUUID(), randomUUID()];
  const adopt = vi.fn<Deps['adopt']>(async (_name, was) => ({
    ok: true,
    value: was === deleted ? { gone: true } : { id: next },
  }));
  const remove = vi.fn();
  const spaces = setup(adopt, { remove });
  await spaces.sync([
    { id: 'old', name: 'Shop', theirs: false, cloud: { owner, space: deleted } },
    { id: 'new', name: 'Shop', theirs: false, cloud: null },
  ]);
  expect(remove).toHaveBeenCalledExactlyOnceWith('old');
  expect(spaces.id('new')).toBe(next);
});
it('takes what an event says, without the list being read again', async () => {
  const { room } = rooms();
  const adopt = vi.fn<Deps['adopt']>(async (_name, was) => ({
    ok: true,
    value: was ? { gone: true } : { id: room.id },
  }));
  const [remove, rename] = [vi.fn(), vi.fn()];
  const spaces = setup(adopt, { remove, rename });
  const project = { id: 'p', name: 'Shop', theirs: false };
  await spaces.sync([{ ...project, cloud: null }]);
  await spaces.told([{ ...room, name: 'Store' }], []);
  expect(rename).toHaveBeenCalledExactlyOnceWith('p', 'Store');
  await spaces.sync([{ ...project, cloud: { owner, space: room.id } }]);
  await spaces.told([], [room.id]);
  expect(adopt).toHaveBeenLastCalledWith('Shop', room.id, expect.any(AbortSignal));
  expect(remove).toHaveBeenCalledExactlyOnceWith('p');
});
