import type { NetworkPeer } from '@conduit/protocol/network/peer';
import type { createAccessCheck } from '../access/access-check';
import { acceptChannel, type ChannelHandler } from './accept';
import type { createHeartbeat } from './heartbeat';
import { createLocalhost } from './localhost';
import type { createMachineSettings } from './machine-settings';
import type { createTerminalService } from './terminal';

type Deps = Pick<
  Parameters<typeof acceptChannel>[0],
  'resolve' | 'open' | 'dropped' | 'refusedAudit' | 'log'
> & {
  peer: NetworkPeer;
  access: ReturnType<typeof createAccessCheck>;
  heartbeat: Omit<ReturnType<typeof createHeartbeat>, 'confirmAccess'>;
  terminal: Pick<ReturnType<typeof createTerminalService>, 'open' | 'close'>;
  settings: Pick<ReturnType<typeof createMachineSettings>, 'call'>;
  signedOut(): void;
  ownPort(port: number): boolean;
};
export function createSessionRelay(deps: Deps) {
  const { peer, access, heartbeat, terminal } = deps;
  let closing: Promise<void> | undefined;
  const accept: Parameters<typeof acceptChannel>[0] = {
    machine: peer.device,
    access,
    resolve: deps.resolve,
    dropped: deps.dropped,
    refusedAudit: deps.refusedAudit,
    log: deps.log,
    open(channel, who, files) {
      switch (channel.kind) {
        case 'terminal':
          return terminal.open(channel, who);
        case 'localhost':
          return createLocalhost(channel, deps.ownPort);
        case 'rpc': {
          if (channel.name !== 'workbench') return deps.open(channel, who, files);
          let host: ChannelHandler | undefined;
          return {
            async handle(frame, principal, scope, hold) {
              if (
                frame.kind === 'workbench' &&
                'call' in frame.body &&
                frame.body.call.startsWith('machine.')
              ) {
                const { id, call, args } = frame.body;
                return hold(
                  deps.settings
                    .call(principal, call, args)
                    .then((value) => channel.send(JSON.stringify({ id, ok: true, value }))),
                );
              }
              host ??= deps.open(channel, principal, scope);
              await host.handle(frame, principal, scope, hold);
            },
            restrict() {
              host?.restrict();
            },
            dispose(reason) {
              host?.dispose(reason);
            },
          };
        }
        default:
          return deps.open(channel, who, files);
      }
    },
  };
  peer.accept((from, channel) => {
    // This machine leaves. The other side's own sign-in has not changed.
    if (closing) return channel.close('machine_offline');
    acceptChannel(accept, from, channel);
  });
  const detach = peer.onEvent((event) => {
    if (event.t === 'access' && access.requireRevision(event.revision)) heartbeat.accessChanged();
    if (event.t === 'signed-out') {
      void close();
      deps.signedOut();
    }
  });
  const unsubscribe = peer.onState(() => {
    if (peer.state() === 'online') heartbeat.online();
  });
  void heartbeat.start();
  function close() {
    if (!closing) {
      detach();
      unsubscribe();
      heartbeat.close();
      access.close();
      terminal.close();
      closing = peer.close();
    }
    return closing;
  }
  return { close };
}
