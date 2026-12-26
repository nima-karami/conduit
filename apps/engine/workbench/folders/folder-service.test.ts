import type { AccessDecision, Principal } from '@conduit/protocol/network/access';
import { FOLDER_REPLY_MS } from '@conduit/protocol/network/folders';
import { expect, it, vi } from 'vitest';
import type { FolderAnswer, FolderRequest } from './folder-process';
import type { FolderRunner } from './folder-runner';
import { createFolderService } from './folder-service';

const ana: Principal = { person: 'ana', device: 'laptop', via: 'client' };
const ben: Principal = { person: 'ben', device: 'phone', via: 'client' };
const listing = {
  path: '/w',
  parent: '/',
  home: '/w',
  roots: ['/'],
  entries: [],
  truncated: false,
};

function setup(
  answer: (r: FolderRequest) => FolderAnswer | 'timeout' | 'cancelled' = () => ({
    ok: true,
    value: listing,
  }),
) {
  const asked: FolderRequest[] = [];
  const signals: (AbortSignal | undefined)[] = [];
  const recents: Record<string, string[]> = {};
  const access = vi.fn(
    (who: Principal): AccessDecision => ({
      ok: true,
      files: who.person === 'ana' && who.via === 'client' ? 'owner' : 'filtered',
    }),
  );
  const run = vi.fn<FolderRunner['run']>(async (request, options) => {
    asked.push(request);
    signals.push(options.signal);
    return answer(request);
  });
  const service = createFolderService({
    profile: '/private/engine',
    runner: { run, close() {} },
    recent: { of: (person) => recents[person] ?? [], used() {} },
    access,
    running: () => [['/w/site'], ['/w/lib', '/w/x']],
  });
  return { service, asked, signals, recents, access, run };
}

it('filters for everyone but this computer and its owner', async () => {
  const { service, asked } = setup();
  const agent: Principal = { ...ana, via: 'agent', session: 's1' };
  for (const who of ['local', ana, ben, agent] as const)
    await service(who).list({ path: null, hidden: false });
  expect(asked.map((r) => r.files)).toEqual(['owner', 'owner', 'filtered', 'filtered']);
});

it('asks for access again on every call and does no work without it', async () => {
  const { service, access, run } = setup();
  const calls = service(ben);
  await calls.list({ path: null, hidden: false });
  access.mockReturnValue({ ok: false, error: 'no_access' });
  const refused = { ok: false, error: 'denied' };
  expect(await calls.list({ path: null, hidden: false })).toEqual(refused);
  expect(await calls.recent()).toEqual(refused);
  expect(await calls.details({ paths: ['/w'] })).toEqual(refused);
  expect(await calls.create({ parent: '/w', name: 'x' })).toEqual(refused);
  expect(await calls.search({ id: '1', under: '/w', text: 'x', hidden: false })).toEqual(refused);
  expect(run).toHaveBeenCalledTimes(1);
});

it('says timeout when the disk never answers, within the reply limit', async () => {
  const { service, run } = setup(() => 'timeout');
  expect(await service('local').list({ path: '/dead', hidden: false })).toEqual({
    ok: false,
    error: 'timeout',
  });
  expect(run.mock.calls[0][1].timeoutMs).toBe(FOLDER_REPLY_MS);
});

it('asks for the drives once while they are fresh', async () => {
  const { service, asked } = setup();
  await service('local').list({ path: null, hidden: false });
  await service('local').list({ path: null, hidden: false });
  expect(asked.map((r) => r.op === 'list' && r.roots)).toEqual([null, ['/']]);
});

it('keeps recent folders apart and leaves out those that are gone', async () => {
  const { service, recents, asked } = setup((r) => ({
    ok: true,
    value: r.op === 'usable' ? r.paths.filter((p) => p !== '/gone') : null,
  }));
  recents.owner = ['/gone', '/w/site'];
  recents.ben = ['/srv'];
  const mine = { ok: true, value: { last: '/w/site', recent: ['/w/site'] } };
  expect(await service('local').recent()).toEqual(mine);
  expect(await service(ana).recent()).toEqual(mine);
  expect(await service(ben).recent()).toEqual({
    ok: true,
    value: { last: '/srv', recent: ['/srv'] },
  });
  recents.ben = [];
  expect(await service(ben).recent()).toEqual({ ok: true, value: { last: null, recent: [] } });
  expect(asked).toHaveLength(3);
});

it('asks about a folder together with the folders agents run in', async () => {
  const value = [{ path: '/w/site', branch: 'main', agents: 1 }];
  const { service, asked } = setup(() => ({ ok: true, value }));
  expect(await service('local').details({ paths: ['/w/site'] })).toEqual({ ok: true, value });
  expect(asked).toMatchObject([{ op: 'details', running: [['/w/site'], ['/w/lib', '/w/x']] }]);
});

it("cancels only the caller's own search", async () => {
  const { service, signals } = setup(() => 'cancelled');
  const [first, second] = [service(ben), service('local')];
  const q = { id: 'same', under: '/w', text: 'x', hidden: false };
  const searches = [first.search(q), second.search(q)];
  await first.cancelSearch({ id: 'same' });
  expect(signals.map((s) => s?.aborted)).toEqual([true, false]);
  expect(await searches[0]).toEqual({ ok: true, value: { matches: [], truncated: true } });
  await searches[1];
});

it('ends its searches when the client closes', () => {
  const { service, signals } = setup(() => 'cancelled');
  const client = new AbortController();
  void service(ben, client.signal).search({ id: '1', under: '/w', text: 'x', hidden: false });
  client.abort();
  expect(signals[0]?.aborted).toBe(true);
});
it('serves authorized links only through the same filtered folder worker', async () => {
  const { service, asked } = setup();
  expect(await service.linkedList('/w')).toMatchObject({ ok: true, value: listing });
  expect(asked).toEqual([
    {
      op: 'list',
      path: '/w',
      hidden: false,
      profile: '/private/engine',
      files: 'filtered',
      roots: null,
    },
  ]);
});

it('protects missing Git settings and metadata when the owner creates folders remotely', async () => {
  const { service, asked } = setup();
  for (const name of ['.gitconfig', '.git']) {
    const q = { parent: '~', name };
    expect(await service(ana).create(q)).toMatchObject({ ok: false });
    expect(asked).toHaveLength(0);
  }
});
