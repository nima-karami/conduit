import { ChannelClosed } from '@conduit/protocol/network/channel';
import type {
  ConnectNetworkPeer,
  NetworkPeer,
  NetworkPeerOptions,
} from '@conduit/protocol/network/peer';

export const LOAD_AGAIN_MS = 5_000;

/**
 * A peer whose code is still downloading. That code is a large part of what a browser would
 * otherwise have to load before it draws anything; without it this device is just not connected.
 */
export function createLatePeer(
  load: () => Promise<ConnectNetworkPeer>,
  options: NetworkPeerOptions,
  startOver: () => Promise<void>,
): NetworkPeer & { retry(): void } {
  let peer: NetworkPeer | null = null;
  let failed = false;
  let closed = options.signal?.aborted ?? false;
  let again: ReturnType<typeof setTimeout> | undefined;
  let loading: Promise<void> | null = null;
  const stateListeners = new Set<() => void>();
  const waiting = new Set<(peer: NetworkPeer) => void>();
  const changed = () => {
    for (const listener of stateListeners) listener();
  };
  const stop = () => {
    closed = true;
    clearTimeout(again);
  };
  options.signal?.addEventListener('abort', stop, { once: true });

  async function attempt() {
    clearTimeout(again);
    try {
      const connect = await load();
      if (closed) return;
      peer = connect(options);
      failed = false;
      peer.onState(changed);
      for (const register of waiting) register(peer);
      waiting.clear();
    } catch {
      if (closed) return;
      failed = true;
      again = setTimeout(start, LOAD_AGAIN_MS);
    } finally {
      loading = null;
    }
    changed();
  }
  function start() {
    if (!peer && !closed) loading ??= attempt();
  }
  start();

  /** Registers with the real peer, now or once there is one. */
  function register(on: (peer: NetworkPeer) => () => void): () => void {
    if (peer) return on(peer);
    let off = () => {
      waiting.delete(first);
    };
    const first = (real: NetworkPeer) => {
      off = on(real);
    };
    waiting.add(first);
    return () => off();
  }
  return {
    device: options.keys.id,
    async open(to, kind, name) {
      await loading;
      if (!peer || closed) throw new ChannelClosed('cloud_unreachable');
      return peer.open(to, kind, name);
    },
    accept(listener) {
      register((real) => {
        real.accept(listener);
        return () => {};
      });
    },
    onEvent: (listener) => register((real) => real.onEvent(listener)),
    state: () => peer?.state() ?? (failed || closed ? 'offline' : 'connecting'),
    onState(listener) {
      stateListeners.add(listener);
      return () => {
        stateListeners.delete(listener);
      };
    },
    retry() {
      if (failed && !closed) void startOver();
      start();
    },
    async close() {
      stop();
      stateListeners.clear();
      await peer?.close();
    },
  };
}
