import { ChannelClosed } from '@conduit/protocol/network/channel';
import { createCloudCaller } from '@conduit/protocol/network/cloud-caller';
import type { Directory, NetworkEvent } from '@conduit/protocol/network/directory';
import { networkErrorCode } from '@conduit/protocol/network/result';
import { afterEach, expect, it, vi } from 'vitest';
import { createNetworkStore } from './network-store';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
function setup(cache?: Parameters<typeof createNetworkStore>[2]) {
  const directory: Directory = {
    revision: 1,
    me: crypto.randomUUID(),
    machines: [],
    sessions: [],
    connections: [],
    networks: [],
    spaces: [],
    people: [],
  };
  const prefs = { lastView: 'editor', showHiddenFolders: false, spaces: {} };
  const fetch = vi.fn(async (url: URL) =>
    Response.json({ ok: true, value: url.pathname.endsWith('directory') ? directory : prefs }),
  );
  vi.stubGlobal('fetch', fetch);
  const cloud = createCloudCaller({ origin: 'http://127.0.0.1', token: async () => null });
  let event: (e: NetworkEvent) => void = () => {};
  let state: () => void = () => {};
  let online = true;
  const store = createNetworkStore(cloud, null, cache);
  const peer = {
    state: () => (online ? ('online' as const) : ('offline' as const)),
    onState(cb: () => void) {
      state = cb;
      return () => {};
    },
    onEvent(cb: typeof event) {
      event = cb;
      return () => {};
    },
  };
  return {
    store,
    fetch,
    directory,
    prefs,
    start: () => store.connect(peer),
    event: (e: NetworkEvent) => event(e),
    toggle: () => {
      online = !online;
      state();
    },
  };
}
it('keeps the last directory offline and refreshes after a gap', async () => {
  const s = setup();
  expect(s.fetch).not.toHaveBeenCalled();
  await s.start();
  expect(s.store.directory()).toEqual(s.directory);
  expect(s.store.preferences()).toEqual(s.prefs);
  const before = s.store.directory();
  s.toggle();
  expect(s.store.status()).toBe('offline');
  expect(s.store.directory()).toBe(before);
  s.directory.revision = 3;
  s.toggle();
  await vi.waitFor(() => expect(s.store.directory()?.revision).toBe(3));
  s.directory.revision = 6;
  s.event({ t: 'access', revision: 5 });
  await vi.waitFor(() => expect(s.store.directory()?.revision).toBe(6));
  s.event({ t: 'signed-out' });
  expect(s.store.status()).toBe('signed-out');
  expect(s.store.directory()).toBeNull();
  expect(s.store.preferences()).toBeNull();
});
it('does not repopulate private state from a late reply after sign-out', async () => {
  const s = setup();
  const pending = s.start();
  s.store.disconnect();
  await pending;
  expect(s.store.directory()).toBeNull();
  expect(s.store.status()).toBe('signed-out');
});
it('has the previous view while a connection is still starting and clears it at sign-out', async () => {
  const cloud = createCloudCaller({ origin: 'http://127.0.0.1', token: async () => null });
  const cached = { lastView: 'dashboard' as const, spaces: {}, showHiddenFolders: false };
  const cache = { load: () => cached, save: vi.fn(), clear: vi.fn() };
  const store = createNetworkStore(cloud, null, cache);
  await store.connect({
    state: () => 'connecting',
    onState: () => vi.fn(),
    onEvent: () => vi.fn(),
  });
  expect(store.preferences()).toEqual(cached);
  store.disconnect();
  expect(cache.clear).toHaveBeenCalled();
});
it('stays offline while it tries again, until the Cloud answers', async () => {
  const s = setup();
  let state: 'connecting' | 'offline' | 'online' = 'connecting';
  let changed = () => {};
  await s.store.connect({
    state: () => state,
    onState(cb) {
      changed = cb;
      return () => {};
    },
    onEvent: () => () => {},
  });
  expect(s.store.status()).toBe('loading');
  const seen: string[] = [];
  s.store.subscribe(() => seen.push(s.store.status()));
  for (state of ['offline', 'connecting', 'offline', 'connecting'] as const) changed();
  expect(new Set(seen)).toEqual(new Set(['offline']));
  state = 'online';
  changed();
  await vi.waitFor(() => expect(s.store.status()).toBe('online'));
});
it('keeps a working directory online after a failed preference save', async () => {
  const s = setup();
  await s.start();
  s.fetch.mockResolvedValueOnce(Response.json({ ok: false, error: 'timeout' }));
  const changed = vi.fn();
  s.store.subscribe(changed);
  s.store.setPreferences({ showHiddenFolders: true });
  await vi.waitFor(() => expect(changed).toHaveBeenCalled());
  expect(s.store.preferences()).toEqual(s.prefs);
  expect(s.store.status()).toBe('online');
});
it.each(networkErrorCode.options)(
  'is not signed out by one failed call that says %s, and is back at the next',
  async (error) => {
    vi.useFakeTimers();
    const cache = { load: () => null, save: vi.fn(), clear: vi.fn() };
    const s = setup(cache);
    await s.start();
    s.fetch.mockResolvedValueOnce(Response.json({ ok: false, error }));
    s.store.setPreferences({ showHiddenFolders: true });
    await vi.advanceTimersByTimeAsync(1);
    expect(s.store.status()).toBe('online');
    s.fetch.mockResolvedValueOnce(Response.json({ ok: false, error }));
    s.event({ t: 'access', revision: 5 });
    await vi.advanceTimersByTimeAsync(1);
    expect(s.store.status()).toBe('offline');
    // Shown as in any outage, and nothing newer is.
    expect(s.store.directory()).toEqual(s.directory);
    expect(s.store.preferences()).toEqual(s.prefs);
    s.directory.revision = 9;
    await vi.advanceTimersByTimeAsync(5000);
    expect(s.store.status()).toBe('online');
    expect(s.store.directory()?.revision).toBe(9);
    expect(cache.clear).not.toHaveBeenCalled();
    s.event({ t: 'signed-out' });
    expect(s.store.status()).toBe('signed-out');
    expect(cache.clear).toHaveBeenCalledOnce();
  },
);
it('preserves a final token refusal from the account check', async () => {
  const cloud = createCloudCaller({
    origin: 'http://127.0.0.1',
    token: async () => {
      throw new ChannelClosed('signed_out');
    },
  });
  expect(await cloud.call('GET directory')).toEqual({ ok: false, error: 'signed_out' });
});

it('loads approval rows on connect, rereads on notices and clears them on sign-out', async () => {
  const s = setup();
  const network = crypto.randomUUID();
  const id = crypto.randomUUID();
  s.directory.networks.push({ id: network, name: 'Studio', owner: s.directory.me });
  let rows = [{ id, title: 'guide.md' }];
  s.fetch.mockImplementation(async (url: URL) =>
    Response.json({
      ok: true,
      value: url.pathname.endsWith('pending-approvals')
        ? { rows, more: false }
        : url.pathname.endsWith('directory')
          ? s.directory
          : s.prefs,
    }),
  );
  const changed = vi.fn();
  const off = s.store.subscribe(changed);
  try {
    expect(s.store.libraryApprovals()).toEqual([]);
    expect(s.fetch).not.toHaveBeenCalled();
    await s.start();
    await vi.waitFor(() => expect(s.store.libraryApprovals()).toEqual([{ ...rows[0], network }]));
    const before = changed.mock.calls.length;
    rows = [];
    s.event({ t: 'library', network, version: 1 });
    await vi.waitFor(() => expect(s.store.libraryApprovals()).toEqual([]));
    expect(changed.mock.calls.length).toBeGreaterThan(before);
    rows = [{ id, title: 'guide.md' }];
    s.event({ t: 'library', network, version: 1 });
    s.event({ t: 'signed-out' });
    expect(s.store.libraryApprovals()).toEqual([]);
  } finally {
    off();
    s.store.disconnect();
  }
});

function machineOf(id: string, online: boolean, lastSeen: number): Directory['machines'][number] {
  return {
    id,
    owner: id,
    name: 'Second computer',
    form: 'full',
    system: 'linux',
    version: '1',
    remoteAccess: true,
    agents: [],
    access: 'control-start',
    lastSeen,
    online,
  };
}
const shown = (store: ReturnType<typeof setup>['store']) => {
  const machine = store.directory()?.machines[0];
  return machine && machine.access !== 'locked' ? machine.online : undefined;
};
/** Directory reads answer only when the test lets them, in the order the test chooses. */
async function heldReads() {
  const s = setup();
  const id = crypto.randomUUID();
  s.directory.machines = [machineOf(id, true, 10)];
  await s.start();
  const answers: ((online: boolean) => void)[] = [];
  s.fetch.mockImplementation(
    () =>
      new Promise((resolve) => {
        answers.push((online) =>
          resolve(
            Response.json({
              ok: true,
              value: { ...s.directory, machines: [machineOf(id, online, 10)] },
            }),
          ),
        );
      }),
  );
  return { ...s, id, answers };
}
it('keeps the newer directory when an older read answers last', async () => {
  const s = await heldReads();
  s.event({ t: 'access', revision: 2 });
  s.event({ t: 'access', revision: 3 });
  await vi.waitFor(() => expect(s.answers).toHaveLength(2));
  s.answers[1](false);
  await vi.waitFor(() => expect(shown(s.store)).toBe(false));
  s.answers[0](true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(shown(s.store)).toBe(false);
});
it('ends offline when a read from before the presence notice answers after it', async () => {
  const s = await heldReads();
  s.event({ t: 'access', revision: 2 });
  s.event({ t: 'presence', machine: s.id, online: false, at: 20 });
  expect(shown(s.store)).toBe(false);
  // The Cloud sends the patch right after the presence notice, and it starts the newer read.
  s.event({
    t: 'directory',
    from: 1,
    to: 3,
    changed: {},
    removed: { machines: [], people: [], sessions: [], spaces: [], networks: [] },
  });
  await vi.waitFor(() => expect(s.answers).toHaveLength(2));
  s.answers[0](true);
  s.answers[1](false);
  await vi.waitFor(() => expect(shown(s.store)).toBe(false));
});
it('keeps who went offline while an older directory was on its way', async () => {
  const s = await heldReads();
  s.event({ t: 'access', revision: 2 });
  await vi.waitFor(() => expect(s.answers).toHaveLength(1));
  s.event({ t: 'presence', machine: s.id, online: false, at: 20 });
  s.answers[0](true);
  await new Promise((done) => setTimeout(done, 20));
  expect(shown(s.store)).toBe(false);
});
it('does not read again without a notice, however long a change goes untold', async () => {
  vi.useFakeTimers();
  const s = setup();
  const id = crypto.randomUUID();
  s.directory.machines = [machineOf(id, true, 10)];
  await s.start();
  const reads = s.fetch.mock.calls.length;
  s.directory.machines = [machineOf(id, false, 10)];
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(s.fetch.mock.calls).toHaveLength(reads);
});
it('keeps a preference that was changed while the first ones were on their way', async () => {
  const s = setup();
  const cached = { lastView: 'editor' as const, showHiddenFolders: false, spaces: {} };
  const saved = vi.fn();
  const cloud = createCloudCaller({ origin: 'http://127.0.0.1', token: async () => null });
  const store = createNetworkStore(cloud, undefined, {
    load: () => cached,
    save: saved,
    clear: vi.fn(),
  });
  const first = Promise.withResolvers<void>();
  s.fetch.mockImplementation((async (url: URL, { method }: RequestInit) => {
    if (method === 'PATCH')
      return Response.json({ ok: true, value: { ...cached, showHiddenFolders: true } });
    if (!url.pathname.endsWith('directory')) return Response.json({ ok: true, value: cached });
    await first.promise;
    return Response.json({ ok: true, value: s.directory });
  }) as never);
  const connected = store.connect({
    state: () => 'online',
    onState: () => () => {},
    onEvent: () => () => {},
  });
  store.setPreferences({ showHiddenFolders: true });
  await vi.waitFor(() => expect(store.preferences()?.showHiddenFolders).toBe(true));
  first.resolve();
  await connected;
  expect(store.preferences()?.showHiddenFolders).toBe(true);
  expect(saved.mock.lastCall?.[0]).toMatchObject({ showHiddenFolders: true });
});

it('saves a preference again after a failure that can pass, with the newest choice', async () => {
  vi.useFakeTimers();
  try {
    const s = setup();
    await s.start();
    s.fetch.mockResolvedValueOnce(Response.json({ ok: false, error: 'cloud_unreachable' }));
    s.store.setPreferences({ lastView: 'dashboard' });
    await vi.advanceTimersByTimeAsync(1);
    s.fetch.mockResolvedValueOnce(Response.json({ ok: false, error: 'timeout' }));
    s.store.setPreferences({ showHiddenFolders: true });
    s.store.setPreferences({ lastView: 'editor' });
    await vi.advanceTimersByTimeAsync(1);
    s.fetch.mockClear();
    await vi.advanceTimersByTimeAsync(30_000);
    const [, sent] = s.fetch.mock.calls[0] as unknown as [URL, RequestInit];
    expect(JSON.parse(String(sent.body))).toEqual({ lastView: 'editor', showHiddenFolders: true });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(s.fetch).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});
