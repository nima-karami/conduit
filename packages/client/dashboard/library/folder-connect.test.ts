import type { Collection } from '@conduit/protocol/network/library';
import { expect, it, vi } from 'vitest';
import { Unanswered } from '../../host/remote-session';
import { client } from './data';
import type { FolderPreview, LibraryMachine } from './machine';

const preview: FolderPreview = {
  token: 'preview',
  name: 'Docs',
  collection: { id: 'new', name: 'Docs', paths: ['docs'] },
  files: ['guide.md'],
  excluded: [],
  total: 9,
  agentRoles: [],
};
const old: Collection = {
  id: 'existing',
  name: 'Old docs',
  paths: ['docs'],
  people: [{ id: 'reader', level: 'read', agentsToo: false }],
  agentRoles: ['old'],
  spaces: ['team'],
};
function fixture(previous?: Collection) {
  const entries = new Map(previous ? [[previous.id, previous]] : []);
  const library = vi
    .fn()
    .mockImplementation(
      async (
        _network: string,
        route: string,
        request?: { params: { id: string }; body: Collection & { expected?: Collection | null } },
      ) => {
        if (route === 'GET collections') return { ok: true, value: [...entries.values()] };
        if (!request) throw Error('Unexpected Library request.');
        const { id } = request.params;
        const { expected, ...definition } = request.body;
        if (JSON.stringify(entries.get(id) ?? null) !== JSON.stringify(expected))
          return { ok: false, error: 'conflict' };
        if (route === 'PUT collections/:id') {
          entries.set(id, definition);
          return { ok: true, value: definition };
        }
        if (route !== 'DELETE collections/:id') throw Error('Unexpected Library request.');
        entries.delete(id);
        return { ok: true, value: {} };
      },
    );
  const api = client({ call: vi.fn(), library }, 'network');
  const machine = {
    connect: vi.fn<LibraryMachine['connect']>().mockResolvedValue([]),
    status: vi.fn<LibraryMachine['status']>(),
  };
  return {
    entries,
    library,
    machine,
    connect: () => api.connectFolder(machine, preview, ['worker'], 'owner'),
  };
}

it('reuses the collection for the same prefixes and preserves its readers and spaces', async () => {
  const f = fixture(old);
  await expect(f.connect()).resolves.toEqual([]);
  expect(f.machine.connect).toHaveBeenCalledWith({
    network: 'network',
    token: preview.token,
    collection: old.id,
  });
  expect([...f.entries.values()]).toEqual([
    {
      ...old,
      name: 'Docs',
      agentRoles: ['worker'],
      people: [...old.people, { id: 'owner', level: 'read-propose', agentsToo: true }],
    },
  ]);
});

it.each([undefined, old])(
  'rolls back only its own write on definitive failure (%j)',
  async (previous) => {
    const f = fixture(previous);
    const failure = Error('Folder changed.');
    f.machine.connect.mockRejectedValue(failure);
    await expect(f.connect()).rejects.toBe(failure);
    expect([...f.entries.values()]).toEqual(previous ? [previous] : []);
  },
);

it('preserves someone else’s collection edit during a failed connection', async () => {
  const f = fixture();
  f.machine.connect.mockImplementation(async () => {
    const own = f.entries.get(preview.collection.id);
    if (!own) throw Error('Missing collection write.');
    f.entries.set(own.id, { ...own, name: 'Concurrent edit' });
    throw Error('Folder changed.');
  });
  await expect(f.connect()).rejects.toThrow('Folder changed.');
  expect(f.entries.get(preview.collection.id)?.name).toBe('Concurrent edit');
});

it('retains a collection after a dropped reply and reuses it on retry', async () => {
  const f = fixture();
  const failure = new Unanswered('machine_offline');
  f.machine.connect.mockRejectedValueOnce(failure);
  f.machine.status.mockRejectedValueOnce(failure);
  await expect(f.connect()).rejects.toBe(failure);
  expect([...f.entries.keys()]).toEqual([preview.collection.id]);
  await expect(f.connect()).resolves.toEqual([]);
  expect([...f.entries.keys()]).toEqual([preview.collection.id]);
});
