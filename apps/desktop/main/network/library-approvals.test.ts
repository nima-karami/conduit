import type { Directory, NetworkEvent } from '@conduit/protocol/network/directory';
import type { NetworkPeer } from '@conduit/protocol/network/peer';
import { expect, it, vi } from 'vitest';
import { watchLibraryApprovals } from './library-approvals';

function desktop() {
  let connection: ReturnType<NetworkPeer['state']> = 'connecting';
  let onState = () => {};
  let onEvent: (event: NetworkEvent) => void = () => {};
  const peer = {
    state: () => connection,
    onState(cb: () => void) {
      onState = cb;
      return () => {
        onState = () => {};
      };
    },
    onEvent(cb: typeof onEvent) {
      onEvent = cb;
      return () => {
        onEvent = () => {};
      };
    },
  };
  const dir: Directory = {
    me: 'alice',
    revision: 1,
    networks: [{ id: 'network', name: 'Studio', owner: 'alice' }],
    people: [],
    machines: [],
    spaces: [],
    sessions: [],
    connections: [],
  };
  const cloud = {
    call: vi.fn().mockResolvedValue({ ok: true, value: dir }),
    library: vi.fn().mockResolvedValue({
      ok: true,
      value: {
        rows: [{ id: 'proposal', title: 'guide.md' }],
        more: false,
      },
    }),
  };
  return {
    dir,
    cloud,
    peer,
    connect() {
      connection = 'online';
      onState();
    },
    event: (event: NetworkEvent) => onEvent(event),
  };
}

it('counts a signed-in Desktop’s pending reviews and clears them without a window', async () => {
  const { peer, cloud, connect, event } = desktop();
  const count = vi.fn();
  const close = watchLibraryApprovals(peer, cloud, count);
  try {
    expect(cloud.library).not.toHaveBeenCalled();
    connect();
    await vi.waitFor(() => expect(count).toHaveBeenLastCalledWith(1));
    cloud.library.mockResolvedValueOnce({ ok: true, value: { rows: [], more: false } });
    event({ t: 'library', network: 'network', version: 2 });
    await vi.waitFor(() => expect(count).toHaveBeenLastCalledWith(0));
    event({ t: 'library', network: 'network', version: 2, change: 'proposal' });
    await vi.waitFor(() => expect(count).toHaveBeenLastCalledWith(1));
  } finally {
    close();
  }
  expect(count).toHaveBeenLastCalledWith(0);
});

const changed = (from: number, to: number): NetworkEvent => ({
  t: 'directory',
  from,
  to,
  changed: {},
  removed: { networks: [], people: [], machines: [], spaces: [], sessions: [] },
});

it('reads the directory again after a failed read or missed changes, not after every change', async () => {
  const { dir, peer, cloud, connect, event } = desktop();
  cloud.call.mockResolvedValueOnce({ ok: false, error: 'cloud_unreachable' });
  const count = vi.fn();
  const close = watchLibraryApprovals(peer, cloud, count);
  try {
    connect();
    await vi.waitFor(() => expect(cloud.call).toHaveBeenCalledTimes(1));
    expect(count).not.toHaveBeenCalledWith(1);
    event(changed(1, 2));
    await vi.waitFor(() => expect(count).toHaveBeenLastCalledWith(1));
    expect(cloud.call).toHaveBeenCalledTimes(2);
    event(changed(dir.revision, 2));
    expect(cloud.call).toHaveBeenCalledTimes(2);
    event(changed(5, 6));
    await vi.waitFor(() => expect(cloud.call).toHaveBeenCalledTimes(3));
  } finally {
    close();
  }
});
