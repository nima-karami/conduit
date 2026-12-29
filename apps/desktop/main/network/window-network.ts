import { type Channel, ChannelClosed } from '@conduit/protocol/network/channel';
import { channelKind, channelName } from '@conduit/protocol/network/channel-messages';
import type { CloudRoute } from '@conduit/protocol/network/cloud-api';
import type {
  CloudRequest,
  LibraryRequest,
  LibraryRoute,
} from '@conduit/protocol/network/cloud-caller';
import { libraryRoutes } from '@conduit/protocol/network/library';
import { type NetworkResult, id as uuid } from '@conduit/protocol/network/result';
import type { DesktopEvent, DesktopRequest } from '@conduit/workspace/contracts/desktop-network';
import type { createDesktopLocalhost } from '../workbench/remote-localhost';
import type { createDesktopRemotePreviews } from '../workbench/remote-preview';
import { trackRemotePreviewRequests } from '../workbench/remote-preview-workbench';
import type { createDesktopNetwork } from './index';

const windowRoutes = new Set<CloudRoute>([
  'DELETE devices/:id',
  'GET directory',
  'GET machines',
  'PUT machines/:id/icon',
  'GET mail/returned',
  'POST mail/ack',
  'GET preferences',
  'PATCH preferences',
  'GET account',
  'PATCH account',
  'POST account/delete-options',
  'DELETE account',
  'PATCH networks/:id',
  'DELETE networks/:id',
  'POST networks/:id/leave',
  'POST networks/:id/machines',
  'POST networks/:id/hand-over',
  'DELETE networks/:id/hand-over',
  'GET hand-overs',
  'POST networks/:id/hand-over/answer',
  'PATCH networks/:id/people/:person',
  'DELETE networks/:id/people/:person',
  'GET networks/:id/roles',
  'POST networks/:id/roles',
  'PUT networks/:id/roles/:role',
  'DELETE networks/:id/roles/:role',
  'GET networks/:id/activity',
  'GET networks/:id/invites',
  'POST networks/:id/invites',
  'POST networks/:id/invites/:invite/confirm',
  'DELETE networks/:id/invites/:invite',
  'POST invites/:token/answer',
  'GET grants',
  'PUT grants',
  'DELETE grants/:id',
  'GET access-requests',
  'POST access-requests',
  'DELETE access-requests/:id',
  'POST access-requests/:id/answer',
  'POST spaces',
  'PATCH spaces/:id',
  'DELETE spaces/:id',
  'PUT spaces/:id/people',
  'PUT spaces/:id/sessions',
]);

function validRequest(route: string, request: object) {
  if (!request || typeof request !== 'object' || 'signal' in request) return false;
  const fields = 'params' in request ? request.params : undefined;
  for (const [, name] of route.matchAll(/:(\w+)/g)) {
    if (
      !fields ||
      typeof fields !== 'object' ||
      !Object.hasOwn(fields, name) ||
      typeof Reflect.get(fields, name) !== 'string'
    )
      return false;
  }
  return true;
}
type Source = Omit<Awaited<ReturnType<typeof createDesktopNetwork>>, 'close' | 'resumed'>;
type PreviewWindow = {
  window: number;
  previews: ReturnType<typeof createDesktopRemotePreviews>;
  localhost: Pick<ReturnType<typeof createDesktopLocalhost>, 'offer' | 'close'>;
};

export function createWindowNetwork(
  network: Source,
  emit: (event: DesktopEvent) => void,
  preview?: PreviewWindow,
) {
  const channels = new Map<string, Channel>();
  const pending = new Map<string, () => void>();
  const previewRequests = new Map<string, ReturnType<typeof trackRemotePreviewRequests>>();
  let closed = false;
  let peer = network.peer();
  const listen = () => peer?.onEvent((event) => emit({ t: 'event', event }));
  let off = listen();
  function clear() {
    off?.();
    for (const ch of channels.values()) ch.close();
    channels.clear();
    previewRequests.clear();
    if (preview) {
      preview.previews.aliases.revokeWindow(preview.window);
      preview.localhost.close(preview.window);
    }
    for (const resolve of pending.values()) resolve();
    pending.clear();
  }
  const unsubscribe = network.subscribe(() => {
    if (network.peer() !== peer) {
      clear();
      peer = network.peer();
      off = listen();
    }
    emit({ t: 'status', status: network.status() });
  });
  async function invoke(input: DesktopRequest): Promise<NetworkResult<unknown>> {
    if (closed) return { ok: false, error: 'machine_offline' };
    const denied = { ok: false, error: 'no_access' } as const;
    try {
      switch (input.op) {
        case 'status':
          return { ok: true, value: network.status() };
        case 'start':
          await network.start();
          break;
        case 'cancel':
          await network.cancel();
          break;
        case 'code':
          return { ok: true, value: await network.code(input.code) };
        case 'signOut':
          await network.signOut(input.removeComputer === true);
          break;
        case 'personMail':
          return network.personMail(input.request);
        case 'cloud': {
          const { route, request } = input;
          if (!peer || !windowRoutes.has(route) || !validRequest(route, request)) return denied;
          // CloudCaller checks the route's body and query schemas. IPC strips the generic route correlation.
          return network.cloud.call(route, request as CloudRequest<CloudRoute>);
        }
        case 'library': {
          if (
            !peer ||
            !Object.hasOwn(libraryRoutes, input.route) ||
            !uuid.safeParse(input.network).success ||
            !validRequest(input.route, input.request)
          )
            return denied;
          return network.cloud.library(
            input.network,
            input.route,
            input.request as LibraryRequest<LibraryRoute>,
          );
        }
        case 'localhost': {
          const { to, session } = input;
          if (
            !peer ||
            !preview ||
            !uuid.safeParse(to).success ||
            typeof session !== 'string' ||
            !channelName.localhost.safeParse(`${session}/1`).success
          )
            return denied;
          const current = peer;
          const active = () => !closed && peer === current;
          const value = await preview.localhost.offer(preview.window, to, session, async (port) => {
            if (!active()) throw new ChannelClosed('machine_offline');
            const channel = await current.open(to, 'localhost', `${session}/${port}`);
            if (!active()) {
              channel.close();
              throw new ChannelClosed('machine_offline');
            }
            return channel;
          });
          return { ok: true, value };
        }
        case 'open': {
          const { id, to, kind, name } = input;
          if (
            !peer ||
            !uuid.safeParse(id).success ||
            !uuid.safeParse(to).success ||
            !channelKind.safeParse(kind).success ||
            typeof name !== 'string' ||
            name.length > 32768 ||
            channels.has(id)
          )
            return denied;
          const current = peer;
          const ch = await current.open(to, kind, name);
          if (closed || peer !== current || channels.has(id)) {
            ch.close();
            return denied;
          }
          channels.set(id, ch);
          const tracker =
            preview && kind === 'rpc' && name === 'workbench'
              ? trackRemotePreviewRequests()
              : undefined;
          if (tracker) previewRequests.set(id, tracker);
          ch.onClose((error) => {
            channels.delete(id);
            previewRequests.delete(id);
            preview?.previews.aliases.revokeChannel(ch);
            pending.get(id)?.();
            pending.delete(id);
            if (!closed) emit({ t: 'close', id, error });
          });
          // Keep the channel stalled until the renderer has consumed the previous message.
          ch.onMessage(
            (body) =>
              new Promise<void>((resolve) => {
                pending.set(id, resolve);
                const data =
                  tracker && preview
                    ? tracker.reply(body, (url) =>
                        preview.previews.offer(preview.window, to, ch, url, async (token) => {
                          const active = () =>
                            !closed && peer === current && channels.get(id) === ch;
                          if (!active()) throw new ChannelClosed('machine_offline');
                          const channel = await current.open(to, 'preview', token);
                          if (!active()) {
                            channel.close();
                            throw new ChannelClosed('machine_offline');
                          }
                          return channel;
                        }),
                      )
                    : body;
                emit({ t: 'data', id, body: data });
              }),
          );
          return { ok: true, value: ch.connectionId };
        }
        case 'send': {
          const ch = channels.get(input.id);
          if (!ch || typeof input.body !== 'string') return denied;
          previewRequests.get(input.id)?.sent(input.body);
          await ch.send(input.body);
          break;
        }
        case 'ack':
          pending.get(input.id)?.();
          pending.delete(input.id);
          break;
        case 'close':
          channels.get(input.id)?.close(input.error);
          break;
        default:
          return denied;
      }
      return { ok: true, value: undefined };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof ChannelClosed && error.code ? error.code : 'cloud_unreachable',
      };
    }
  }
  return {
    invoke,
    close() {
      closed = true;
      unsubscribe();
      clear();
    },
  };
}
