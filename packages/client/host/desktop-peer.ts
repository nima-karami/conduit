import { type Channel, ChannelClosed } from '@conduit/protocol/network/channel';
import type { NetworkEvent } from '@conduit/protocol/network/directory';
import type { NetworkErrorCode } from '@conduit/protocol/network/result';
import type {
  DesktopNetwork,
  DesktopRequest,
  DesktopStatus,
} from '@conduit/workspace/contracts/desktop-network';
import type { RemotePeer } from './remote-session';

export function createDesktopPeer(bridge: DesktopNetwork, initial: DesktopStatus) {
  let status = initial;
  const states = new Set<() => void>();
  const events = new Set<(event: NetworkEvent) => void>();
  const channels = new Map<
    string,
    { data(body: string): void; end(error: NetworkErrorCode | null): void }
  >();
  const unsubscribe = bridge.subscribe((event) => {
    switch (event.t) {
      case 'status':
        status = event.status;
        for (const cb of states) cb();
        break;
      case 'event':
        for (const cb of events) cb(event.event);
        break;
      case 'data':
        channels.get(event.id)?.data(event.body);
        break;
      case 'close':
        channels.get(event.id)?.end(event.error);
        break;
    }
  });
  async function invoke(request: DesktopRequest) {
    const answer = await bridge.invoke(request);
    if (!answer.ok) throw new ChannelClosed(answer.error);
    return answer.value;
  }
  const open: RemotePeer['open'] = async (to, kind, name) => {
    const id = crypto.randomUUID();
    let ended: NetworkErrorCode | null | undefined;
    let receive: Parameters<Channel['onMessage']>[0] | undefined;
    let onClose: Parameters<Channel['onClose']>[0] | undefined;
    let waiting: string | undefined;
    function end(error: NetworkErrorCode | null) {
      if (ended !== undefined) return;
      ended = error;
      channels.delete(id);
      onClose?.(error);
    }
    function close(error?: NetworkErrorCode) {
      if (ended !== undefined) return;
      end(error ?? null);
      void bridge.invoke({ op: 'close', id, error });
    }
    async function data(body: string) {
      if (!receive) {
        waiting = body;
        return;
      }
      try {
        await receive(body);
        if (ended === undefined) await invoke({ op: 'ack', id });
      } catch {
        close('invalid');
      }
    }
    channels.set(id, { data, end });
    let connection: unknown;
    try {
      connection = await invoke({ op: 'open', id, to, kind, name });
    } catch (error) {
      channels.delete(id);
      throw error;
    }
    return {
      kind,
      name,
      connectionId: String(connection),
      onMessage(cb) {
        receive = cb;
        if (waiting !== undefined) {
          void data(waiting);
          waiting = undefined;
        }
      },
      onClose(cb) {
        onClose = cb;
        if (ended !== undefined) cb(ended);
      },
      async send(body) {
        if (ended !== undefined) throw new ChannelClosed(ended);
        await invoke({ op: 'send', id, body });
      },
      close,
    };
  };
  return {
    open,
    state: () => status.connection,
    onEvent(cb: (event: NetworkEvent) => void) {
      events.add(cb);
      return () => events.delete(cb);
    },
    onState(cb: () => void) {
      states.add(cb);
      return () => states.delete(cb);
    },
    close() {
      unsubscribe();
      for (const ch of channels.values()) ch.end('machine_offline');
      states.clear();
      events.clear();
    },
  } satisfies RemotePeer & { close(): void };
}
