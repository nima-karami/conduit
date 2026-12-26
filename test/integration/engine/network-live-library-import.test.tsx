import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, onTestFinished, vi } from 'vitest';
import { AddFolder } from '../../../packages/client/dashboard/library/add-folder';
import { LibraryContext } from '../../../packages/client/dashboard/library/common';
import { client } from '../../../packages/client/dashboard/library/data';
import { enrollEngine, startLiveNetworkCloud, unwrap } from './live-network-cloud';
import { enrollTestPasskey } from './live-network-passkey';
import { agentOf, soon, startNetworkEngine } from './network-engine';

it('reviews two old folders before sending and records friction without changing Library or agent settings', async () => {
  const live = await startLiveNetworkCloud();
  const owner = await live.user('Alice');
  const engine = await startNetworkEngine(live.origin, { listen: true });
  live.beforeClose(engine.stop);
  const machineId = await enrollEngine(engine, live.origin, owner.api);
  const agent = await agentOf(engine);
  const network = owner.network;
  const key = await enrollTestPasskey(live.origin, owner.cookie);
  const api = client(owner.api, network, async (options) => key.assertion(options));

  const docs = join(engine.work, 'docs');
  const notes = join(engine.work, 'notes');
  await Promise.all([mkdir(docs), mkdir(notes)]);
  await Promise.all([
    writeFile(join(docs, 'guide.md'), 'Guide kept from local Library'),
    writeFile(join(docs, 'ignore.md'), 'Personal draft'),
    writeFile(join(notes, 'notes.md'), 'Notes kept from local Library'),
  ]);
  const existing = 'c-00000053';
  expect(
    await engine.call('library.save', {
      next: {
        rev: 0,
        collections: [
          {
            id: existing,
            name: 'Team docs',
            sources: [
              {
                id: 's-00000031',
                name: 'Docs',
                kind: 'folder',
                path: docs,
                exclude: ['ignore.md'],
              },
              { id: 's-00000032', name: 'Notes', kind: 'folder', path: notes, exclude: [] },
            ],
          },
        ],
        roleCollections: { lead: [existing], worker: [existing] },
      },
    }),
  ).toMatchObject({ result: { ok: true } });
  const local = engine.services().networkLibrary?.machine('local');
  if (!local) throw Error('Missing Library machine');
  await vi.waitFor(
    async () =>
      expect(await local().status({ network })).toMatchObject({
        imports: [{ id: existing, name: 'Team docs' }],
      }),
    soon,
  );
  const preview = await local().folder({ network, existing });
  if (!preview) throw Error('Missing import preview');
  const dir = unwrap(await owner.api.call('GET directory'));
  const base = await api.load();
  const { JSDOM } = createRequire(join(process.cwd(), 'package.json'))('jsdom') as {
    JSDOM: new () => { window: typeof globalThis };
  };
  const { window } = new JSDOM();
  vi.stubGlobal('window', window);
  vi.stubGlobal('document', window.document);
  vi.stubGlobal('HTMLElement', window.HTMLElement);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  onTestFinished(async () => {
    try {
      await act(async () => root.unmount());
    } finally {
      window.close();
      vi.unstubAllGlobals();
    }
  });
  let adding: Promise<unknown> | undefined;
  const done = () => {};
  await act(async () => {
    root.render(
      <LibraryContext.Provider
        value={{
          ...base,
          api,
          dir,
          machines: [],
          owner: true,
          canApprove: true,
          canEdit: true,
          canShare: true,
          query: '',
          filter: [],
          sort: '',
          busy: false,
          error: '',
          dismiss: done,
          dialogs: done,
          left: { current: undefined },
          version: '',
          refresh: done,
          run(job) {
            adding = job(() => true);
            return done;
          },
        }}
      >
        <AddFolder
          preview={preview}
          on={{ id: machineId, calls: local() }}
          close={done}
          open={done}
        />
      </LibraryContext.Provider>,
    );
  });
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog?.getAttribute('aria-label')).toBe('Add Team docs');
  for (const details of dialog?.querySelectorAll('details') ?? []) details.open = true;
  for (const shown of [
    'Team docs/Docs/guide.md',
    'Team docs/Notes/notes.md',
    'Team docs/Docs/ignore.md',
  ])
    expect(dialog?.textContent).toContain(shown);
  expect(dialog?.querySelector('[aria-label="Remove lead"]')).toBeTruthy();
  expect(dialog?.querySelector('[aria-label="Remove worker"]')).toBeTruthy();
  expect((await api.load()).collections).toEqual([]);
  expect(await api.changes()).toEqual([]);
  const add = dialog?.querySelector<HTMLButtonElement>('[aria-label="Add to Library"]');
  if (!add) throw Error('Missing Add to Library button');
  await act(async () => {
    add.click();
    if (!adding) throw Error('The Add button did not start the import');
    await adding;
  });
  const imported = await api.load();
  expect(imported.collections).toEqual([
    expect.objectContaining({
      name: 'Team docs',
      paths: ['Team docs/Docs', 'Team docs/Notes'],
      agentRoles: ['lead', 'worker'],
    }),
  ]);
  expect(imported.entries.map(({ path }) => path)).toEqual([
    'Team docs/Docs/guide.md',
    'Team docs/Notes/notes.md',
  ]);
  expect(await local().status({ network })).toMatchObject({
    imports: [],
    folders: [
      expect.objectContaining({ prefix: 'Team docs/Docs', state: 'connected' }),
      expect.objectContaining({ prefix: 'Team docs/Notes', state: 'connected' }),
    ],
  });

  const settings = () => structuredClone(engine.services().domain.settings());
  const policy = join(engine.userData, 'conduit-mcp', 'policy.json');
  const before = { settings: settings(), policy: await readFile(policy, 'utf8') };
  const requestId = randomUUID();
  expect(
    await agent.call('record_friction', {
      what: 'The guide link is hard to find.',
      requestId,
    }),
  ).toMatchObject({
    structuredContent: { entryId: requestId },
  });
  expect((await api.friction()).entries).toContainEqual(
    expect.objectContaining({
      id: requestId,
      what: 'The guide link is hard to find.',
      by: { kind: 'agent', machine: machineId, person: owner.id, session: agent.session },
    }),
  );
  expect((await api.load()).head).toEqual(imported.head);
  expect({ settings: settings(), policy: await readFile(policy, 'utf8') }).toEqual(before);
}, 90_000);
