import type { Directory } from '@conduit/protocol/network/directory';
import { expect, it, vi } from 'vitest';
import { pendingLibraryChanges } from './pending-library-changes';

const one = { id: 'one', name: 'Studio', owner: 'me' };
const two = { id: 'two', name: 'Team', owner: 'other' };
const row = { id: 'change', title: 'guide.md' };
const ready = (rows: (typeof row)[], more = false) => ({ ok: true, value: { rows, more } });
function fixture(networks = [one]) {
  type Snapshot = Pick<Directory, 'me' | 'revision' | 'networks'> &
    Partial<Pick<Directory, 'people'>>;
  let dir: Snapshot | null = {
    revision: 1,
    me: 'me',
    networks,
  };
  let status: 'online' | 'offline' | 'signed-out' = 'offline';
  let changed = () => {};
  const library = vi.fn();
  const source = pendingLibraryChanges({
    directory: () => dir,
    status: () => status,
    subscribe(listener) {
      changed = listener;
      return () => {
        changed = () => {};
      };
    },
    cloud: { call: vi.fn(), library },
  });
  return {
    source,
    library,
    directory(next: typeof dir) {
      dir = next;
      changed();
    },
    connection(next: typeof status) {
      status = next;
      changed();
    },
  };
}

it('reads each network on connection and refreshes only the network that sent a Library notice', async () => {
  const f = fixture([one, two]);
  f.library.mockImplementation(async (network) =>
    network === one.id ? ready([row]) : ready([], true),
  );
  f.connection('online');
  await vi.waitFor(() =>
    expect(f.source.current()).toEqual({
      rows: [{ ...row, network: one.id, networkName: one.name }],
      more: true,
    }),
  );
  expect(f.library.mock.calls.map(([id]) => id)).toEqual([one.id, two.id]);
  f.library.mockResolvedValueOnce(ready([]));
  f.source.notice(one.id);
  await vi.waitFor(() => expect(f.source.current()).toEqual({ rows: [], more: true }));
  expect(f.library.mock.calls.map(([id]) => id)).toEqual([one.id, two.id, one.id]);
});

it('rereads immediately when the signed-in person’s role changes', async () => {
  const f = fixture();
  const snapshot = (revision: number, role: string): Parameters<typeof f.directory>[0] => ({
    me: 'me',
    revision,
    networks: [one],
    people: [{ id: 'me', name: 'Alice', lastSeen: 0, roles: [{ network: one.id, role }] }],
  });
  try {
    f.directory(snapshot(2, 'approver'));
    f.library.mockResolvedValueOnce(ready([row]));
    f.connection('online');
    await vi.waitFor(() => expect(f.source.current().rows).toHaveLength(1));
    f.library.mockResolvedValueOnce({ ok: false, error: 'no_access' });
    f.directory(snapshot(3, 'member'));
    await vi.waitFor(() => expect(f.source.current().rows).toHaveLength(0));
    expect(f.library).toHaveBeenCalledTimes(2);
  } finally {
    f.source.close();
  }
});

it('retains the last list on a failed read, then refreshes it when the connection returns', async () => {
  const f = fixture();
  f.library
    .mockResolvedValueOnce(ready([row]))
    .mockResolvedValueOnce({ ok: false, error: 'cloud_unreachable' });
  f.connection('online');
  await vi.waitFor(() => expect(f.source.current().rows).toEqual([{ ...row, network: one.id }]));
  f.source.notice(one.id);
  await vi.waitFor(() => expect(f.library).toHaveBeenCalledTimes(2));
  expect(f.source.current().rows).toEqual([{ ...row, network: one.id }]);
  f.connection('offline');
  f.library.mockResolvedValueOnce(ready([]));
  f.connection('online');
  await vi.waitFor(() => expect(f.source.current().rows).toEqual([]));
  expect(f.library).toHaveBeenCalledTimes(3);
});

it.each(['signed_out', 'cloud_unreachable', 'limit'] as const)(
  'keeps the list after %s while the person is signed in, and reads it again by itself',
  async (error) => {
    vi.useFakeTimers();
    try {
      const f = fixture();
      f.library.mockResolvedValueOnce(ready([row])).mockResolvedValueOnce({ ok: false, error });
      f.connection('online');
      await vi.advanceTimersByTimeAsync(1);
      f.source.notice(one.id);
      await vi.advanceTimersByTimeAsync(1);
      expect(f.source.current().rows).toHaveLength(1);
      f.library.mockResolvedValue(ready([]));
      await vi.advanceTimersByTimeAsync(30_000);
      expect(f.library).toHaveBeenCalledTimes(3);
      expect(f.source.current().rows).toEqual([]);
      f.source.close();
    } finally {
      vi.useRealTimers();
    }
  },
);
it('clears a refused network, removes departures and ignores a reply after sign-out', async () => {
  const f = fixture([one, two]);
  f.library.mockResolvedValue(ready([row]));
  f.connection('online');
  await vi.waitFor(() => expect(f.source.current().rows).toHaveLength(2));
  f.library.mockResolvedValueOnce({ ok: false, error: 'no_access' });
  f.source.notice(one.id);
  await vi.waitFor(() =>
    expect(f.source.current().rows.map(({ network }) => network)).toEqual([two.id]),
  );
  const pending = Promise.withResolvers<ReturnType<typeof ready>>();
  f.library.mockReturnValueOnce(pending.promise);
  f.directory({ me: 'me', revision: 2, networks: [one] });
  expect(f.source.current()).toEqual({ rows: [], more: false });
  f.connection('signed-out');
  pending.resolve(ready([row]));
  await pending.promise;
  expect(f.source.current()).toEqual({ rows: [], more: false });
});

it('collects frequent directory revisions into one read after thirty seconds', async () => {
  vi.useFakeTimers();
  const f = fixture();
  try {
    f.library.mockResolvedValue(ready([row]));
    f.connection('online');
    for (let revision = 2; revision <= 51; revision++)
      f.directory({ me: 'me', revision, networks: [one] });
    expect(f.library).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(f.library).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.library).toHaveBeenCalledTimes(2);
  } finally {
    f.source.close();
    vi.useRealTimers();
  }
});
