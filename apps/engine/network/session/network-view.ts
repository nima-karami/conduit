import type { Directory, NetworkEvent } from '@conduit/protocol/network/directory';
import type { NetworkPeer } from '@conduit/protocol/network/peer';
import type { NetworkResult } from '@conduit/protocol/network/result';
import { RECOVERY_TIMEOUT_MS, recoveryDelay } from '@conduit/protocol/reconnect';

type Seen = Pick<Directory, 'networks' | 'machines' | 'sessions' | 'spaces' | 'people'>;
const merge = <T>(
  list: T[],
  gone: string[],
  changed: T[] | undefined,
  key: (item: T) => string,
) => {
  const next = new Map(list.map((item) => [key(item), item]));
  for (const id of gone) next.delete(id);
  for (const item of changed ?? []) next.set(key(item), item);
  return [...next.values()];
};
const idOf = (item: { id: string }) => item.id;
const addressOf = (s: { machine: string; session: string }) => `${s.machine}/${s.session}`;
interface Deps {
  read(signal: AbortSignal): Promise<NetworkResult<Directory>>;
  peer: Pick<NetworkPeer, 'state' | 'onEvent' | 'onState'>;
  /** The list was read again, so it may differ in ways no event told. */
  changed(): void;
}
/**
 * What this engine's owner sees of their networks. Null until the Cloud has said so once. While the Cloud is away the last list
 * stands, because a missing network means that access to it is gone.
 */
export function createNetworkView({ read, peer, changed }: Deps) {
  const stop = new AbortController();
  let seen: Seen | null = null;
  /** The Cloud's revision that `seen` is from. */
  let revision = -1;
  let wanted = false;
  let running: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let attempts = 0;

  async function pump() {
    if (running || timer || stop.signal.aborted) return;
    const turn = new AbortController();
    running = turn;
    try {
      while (wanted) {
        wanted = false;
        const deadline = setTimeout(
          () => turn.abort(new DOMException('No answer in time', 'TimeoutError')),
          RECOVERY_TIMEOUT_MS,
        );
        const clear = () => clearTimeout(deadline);
        turn.signal.addEventListener('abort', clear, { once: true });
        let answer: NetworkResult<Directory>;
        try {
          answer = await read(turn.signal);
        } finally {
          clear();
          turn.signal.removeEventListener('abort', clear);
        }
        if (running !== turn || stop.signal.aborted) return;
        if (turn.signal.aborted) throw Error('Directory timeout');
        if (!answer.ok) throw Error('Directory unavailable');
        attempts = 0;
        // An event that came first can already say more.
        if (answer.value.revision < revision) continue;
        ({ revision } = answer.value);
        seen = answer.value;
        changed();
      }
    } catch {
      if (running !== turn || stop.signal.aborted) return;
      wanted = true;
      timer = setTimeout(() => {
        timer = undefined;
        void pump();
      }, recoveryDelay(attempts++));
      timer.unref();
    } finally {
      if (running === turn) running = undefined;
    }
  }
  function load() {
    wanted = true;
    void pump();
  }
  function moved(event: NetworkEvent) {
    if (event.t !== 'directory' || event.to <= revision) return;
    if (!seen || event.from !== revision) return load();
    const { changed, removed } = event;
    seen = {
      networks: merge(seen.networks, removed.networks, changed.networks, idOf),
      machines: merge(seen.machines, removed.machines, changed.machines, idOf),
      sessions: merge(seen.sessions, removed.sessions.map(addressOf), changed.sessions, addressOf),
      spaces: merge(seen.spaces, removed.spaces, changed.spaces, idOf),
      people: merge(seen.people, removed.people, changed.people, idOf),
    };
    revision = event.to;
  }
  const offEvent = peer.onEvent(moved);
  const offState = peer.onState(() => {
    if (peer.state() !== 'online') return;
    // The Cloud sends changes only to a device that asked while it was online, and may have started over since.
    revision = -1;
    clearTimeout(timer);
    timer = undefined;
    attempts = 0;
    running?.abort();
    running = undefined;
    load();
  });
  load();
  return {
    networks: () => seen?.networks ?? null,
    directory: () => seen,
    load,
    close() {
      stop.abort();
      running?.abort();
      clearTimeout(timer);
      offEvent();
      offState();
    },
  };
}
