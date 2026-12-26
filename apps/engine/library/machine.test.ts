import { randomUUID } from 'node:crypto';
import { CALL_RULES } from '@conduit/workspace/contracts/host-rules';
import { expect, it, vi } from 'vitest';
import { createLibraryMachine } from './machine';
import { blobId } from './secret-patterns';

const network = randomUUID(),
  person = randomUUID(),
  token = randomUUID();
it('derives the owner and locality from the caller and parses strict requests', async () => {
  const confirm = vi.fn();
  const settings = {
    confirm,
    preview: vi.fn(),
    compare: vi.fn(),
    resolve: vi.fn(),
    discard: vi.fn(),
    off: vi.fn(),
  };
  const deps = {
    imports: undefined,
    self: () => person,
    networks: () => [{ id: network, name: 'Mine', owner: person }],
    settings: { network, person, actions: settings },
    folders: {
      status: () => [],
      connect: vi.fn(),
      disconnect: vi.fn(),
      resolve: vi.fn(),
      compare: vi.fn(),
      preview: vi.fn(),
      locate: vi.fn(),
    },
    client: { library: vi.fn() },
    pick: vi.fn(),
    queued: () => [],
    saved: () => undefined,
    savedFile: () => ({ text: '' }),
    refused: () => [],
  };
  const request = { network, token, choices: [] };
  const agent = createLibraryMachine(deps, {
    via: 'agent',
    person,
    session: 's',
    device: randomUUID(),
  });
  const foreign = createLibraryMachine(deps, {
    via: 'client',
    person: randomUUID(),
    device: randomUUID(),
  });
  const root = '/work/Docs';
  const prefix = 'Docs';
  for (const denied of [agent, foreign])
    for (const ask of [
      () => denied.status({ network }),
      () => denied.folder({ network, root }),
      () => denied.locate({ network, prefix, root }),
      () => denied.disconnect({ network, prefix }),
      () => denied.preview({ network, choices: [] }),
      () => denied.confirm(request),
      () => denied.off({ network, harness: 'codex' }),
      () => denied.folderCompare({ network, prefix, path: 'a' }),
    ])
      await expect(ask()).rejects.toThrow('Access denied.');
  expect(deps.folders.preview).not.toHaveBeenCalled();
  const local = createLibraryMachine(deps, 'local');
  await expect(local.confirm({ ...request, ...{ local: true, person } })).rejects.toThrow();
  await expect(local.confirm({ ...request, network: randomUUID() })).rejects.toThrow();
  for (const settings of [
    { ...deps.settings, person: randomUUID() },
    { ...deps.settings, network: randomUUID() },
  ]) {
    const other = createLibraryMachine({ ...deps, settings }, 'local');
    await expect(other.confirm(request)).rejects.toThrow();
  }
  expect(confirm).not.toHaveBeenCalled();
  await local.confirm(request);
  expect(confirm).toHaveBeenCalledWith({ person, via: 'client' }, token, []);
  const phone = createLibraryMachine(deps, { via: 'client', person, device: randomUUID() });
  await phone.confirm(request);
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(deps.folders.compare).not.toHaveBeenCalled();
  await phone.folderCompare({ network, prefix, path: 'a' });
  expect(deps.folders.compare).toHaveBeenCalledWith(network, prefix, 'a');
  expect(CALL_RULES['library.folderCompare']).toEqual(CALL_RULES['library.resolveFolder']);
  expect(CALL_RULES['library.confirm']).toEqual({ action: 'machine.settings', on: 'machine' });
});
it('keeps the root local and rejects replacement content before passkey approval', async () => {
  const preview = {
    files: new Map([['note', Buffer.from(blobId(Buffer.from('shown')), 'hex')]]),
    sizes: new Map([['note', 5]]),
    excluded: [],
    total: 5,
  };
  const library = vi.fn(async (_network, route, options) => {
    if (route === 'GET collections/:id/connect')
      return { ok: true, value: { id: options.params.id, paths: ['Docs'] } };
    if (route === 'GET changes/:id')
      return {
        ok: true,
        value: {
          files: [
            { kind: 'put', previous: null, path: 'Docs/note', content: { text: 'different' } },
          ],
        },
      };
    // This caller is the Engine. Its fake Cloud refuses collection writes just like production.
    if (route.startsWith('PUT collections') || route.startsWith('DELETE collections'))
      return { ok: false, error: 'no_access' };
    return { ok: true, value: {} };
  });
  const folders = {
    preview: vi.fn(async () => preview),
    connect: vi.fn(),
    status: () =>
      folders.connect.mock.calls.length
        ? [
            {
              prefix: 'Docs',
              state: 'connected' as const,
              conflicts: [],
              parts: ['id'],
              pending: 'id',
            },
          ]
        : [],
    locate: vi.fn(),
    disconnect: vi.fn(),
    resolve: vi.fn(),
    compare: vi.fn(),
  };
  const machine = createLibraryMachine(
    {
      self: () => person,
      networks: () => [{ id: network, name: 'Mine', owner: person }],
      folders,
      imports: undefined,
      pick: async () => '/private/Docs',
      queued: () => [],
      saved: () => undefined,
      savedFile: () => ({ text: '' }),
      refused: () => [],
      client: { library: vi.fn().mockImplementation(library) },
    },
    'local',
  );
  const shown = await machine.folder({ network });
  if (!shown) throw Error();
  expect(library).not.toHaveBeenCalled();
  expect(shown.files).toEqual(['Docs/note']);
  expect(JSON.stringify(shown)).not.toContain('/private');
  const request = { network, token: shown.token, collection: shown.collection.id };
  await expect(machine.connect(request)).rejects.toThrow(/changed/i);
  await expect(machine.connect(request)).rejects.toThrow(/changed/i);
  const calls = library.mock.calls.map(([, route]) => route);
  expect(calls).toEqual([
    'GET collections/:id/connect',
    'GET changes/:id',
    'GET collections/:id/connect',
    'POST changes/:id/withdraw',
  ]);
});

it('requires current permission and the exact previewed paths before opening a folder', async () => {
  let self = person;
  let allowed = false;
  let paths = ['different'];
  const folders = {
    status: () => [],
    preview: vi.fn(async () => ({ files: new Map(), sizes: new Map(), excluded: [], total: 0 })),
    connect: vi.fn().mockRejectedValue(Error('Folder changed. Review the change.')),
    disconnect: vi.fn(),
    locate: vi.fn(),
    resolve: vi.fn(),
    compare: vi.fn(),
  };
  const library = vi.fn(async (_network, route, { params }) => {
    if (route === 'GET collections/:id/connect' && allowed)
      return { ok: true, value: { id: params.id, paths } };
    return { ok: false, error: 'no_access' };
  });
  const machine = createLibraryMachine(
    {
      imports: undefined,
      self: () => self,
      networks: () => [{ id: network, name: 'Mine', owner: person }],
      folders,
      pick: async () => '/private/Docs',
      queued: () => [],
      saved: () => undefined,
      savedFile: () => ({ text: '' }),
      refused: () => [],
      client: { library: vi.fn().mockImplementation(library) },
    },
    'local',
  );
  const pick = async () => {
    const shown = await machine.folder({ network });
    if (!shown) throw Error('Missing preview');
    return { network, token: shown.token, collection: shown.collection.id };
  };
  const selected = await pick();
  self = randomUUID();
  await expect(machine.connect(selected)).rejects.toThrow(/Preview changed/);
  self = person;
  await expect(machine.connect(await pick())).rejects.toThrow(/no_access/);
  allowed = true;
  await expect(machine.connect(await pick())).rejects.toThrow(/Preview changed/);
  expect(folders.connect).not.toHaveBeenCalled();
  paths = ['Docs'];
  await expect(machine.connect(await pick())).rejects.toThrow(/Folder changed/);
  expect(folders.connect).toHaveBeenCalledTimes(1);
});
