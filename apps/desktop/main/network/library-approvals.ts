import type { CloudCaller } from '@conduit/protocol/network/cloud-caller';
import type { Directory } from '@conduit/protocol/network/directory';
import type { NetworkPeer } from '@conduit/protocol/network/peer';
import { pendingLibraryChanges } from '@conduit/workspace/network/pending-library-changes';

type Peer = Pick<NetworkPeer, 'state' | 'onState' | 'onEvent'>;

/** The Desktop badge still counts Library reviews when all its windows are closed. */
export function watchLibraryApprovals(
  peer: Peer,
  cloud: CloudCaller,
  publish: (count: number) => void,
) {
  let directory: Directory | null = null;
  let directoryRequest: AbortController | undefined;
  let notify = () => {};
  const approvals = pendingLibraryChanges({
    cloud,
    directory: () => directory,
    status: () => (peer.state() === 'online' ? 'online' : 'offline'),
    subscribe(listener) {
      notify = listener;
      return () => {
        notify = () => {};
      };
    },
  });
  const offList = approvals.subscribe(() => publish(approvals.current().rows.length));
  async function readDirectory() {
    if (peer.state() !== 'online') return;
    directoryRequest?.abort();
    const request = new AbortController();
    directoryRequest = request;
    const { signal } = request;
    // The Cloud caller records it. The last directory read stays in use.
    const answer = await cloud.call('GET directory', { signal }).catch(() => undefined);
    if (signal.aborted) return;
    directoryRequest = undefined;
    if (answer?.ok && answer.value.revision >= (directory?.revision ?? 0)) directory = answer.value;
    notify();
  }
  function state() {
    if (peer.state() === 'online') void readDirectory();
    else {
      directoryRequest?.abort();
      directoryRequest = undefined;
      notify();
    }
  }
  const offState = peer.onState(state);
  const offEvent = peer.onEvent((event) => {
    if (event.t === 'library') approvals.notice(event.network);
    if (event.t === 'access') void readDirectory();
    if (event.t !== 'directory') return;
    if (!directory) {
      void readDirectory();
      return;
    }
    if (event.to <= directory.revision) return;
    const me = directory.me;
    const mine = event.changed.people?.find(({ id }) => id === me);
    const roles = directory.people.find(({ id }) => id === me)?.roles;
    if (
      event.from === 0 ||
      event.from > directory.revision ||
      event.changed.networks?.length ||
      event.removed.networks.length ||
      (mine && JSON.stringify(mine.roles) !== JSON.stringify(roles))
    ) {
      void readDirectory();
    } else {
      directory = { ...directory, revision: event.to };
      notify();
    }
  });
  state();
  return () => {
    offState();
    offEvent();
    offList();
    directoryRequest?.abort();
    approvals.close();
    publish(0);
  };
}
