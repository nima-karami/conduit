import type { Channel } from '@conduit/protocol/network/channel';
import { parsePreviewUrl } from '@conduit/workspace/preview-url';
import { app, type Event, session, type WebContents, type WebPreferences } from 'electron';
import { PREVIEW_PARTITION } from '../preview-protocol';
import {
  createRemotePreviewAliases,
  isRemotePreviewToken,
  type RemotePreviewLease,
} from './remote-preview-access';
import { openRemotePreviewReader } from './remote-preview-reader';

export function createDesktopRemotePreviews() {
  const aliases = createRemotePreviewAliases();
  const sources = new WeakMap<RemotePreviewLease, () => Promise<Channel>>();
  const readers = new WeakMap<
    RemotePreviewLease,
    Promise<ReturnType<typeof openRemotePreviewReader>>
  >();

  return {
    aliases,
    offer(
      window: number,
      machine: string,
      channel: Channel,
      url: string,
      open: (token: string) => Promise<Channel>,
    ) {
      const lease = aliases.issue({ window, machine, channel }, url);
      if (!lease) return null;
      sources.set(lease, () => open(lease.rootToken));
      return lease.url;
    },
    prepareGuest(owner: WebContents, src: string, preferences: WebPreferences): boolean {
      const address = parsePreviewUrl(src);
      if (!address || !isRemotePreviewToken(address.token)) return true;
      const lease = aliases.get(address.token);
      if (
        !lease ||
        lease.window !== owner.id ||
        lease.url !== src ||
        aliases.bound(address.token)
      ) {
        return false;
      }
      preferences.partition = PREVIEW_PARTITION;
      const partition = session.fromPartition(PREVIEW_PARTITION);
      // Electron creates the guest synchronously after will-attach-webview.
      // Bind during creation, before Electron starts the guest's first navigation.
      const bindGuest = (_event: Event, guest: WebContents) => {
        if (
          guest.getType() !== 'webview' ||
          guest.hostWebContents !== owner ||
          guest.session !== partition
        ) {
          return;
        }
        app.removeListener('web-contents-created', bindGuest);
        const guestId = guest.id;
        if (
          !aliases.claim(address.token, owner.id, guestId, () =>
            guest.setWebRTCIPHandlingPolicy('disable_non_proxied_udp'),
          )
        ) {
          queueMicrotask(() => {
            if (!guest.isDestroyed()) guest.close();
          });
          return;
        }
        guest.once('destroyed', () => aliases.revokeGuest(guestId));
      };
      app.on('web-contents-created', bindGuest);
      queueMicrotask(() => app.removeListener('web-contents-created', bindGuest));
      return true;
    },
    async load(lease: RemotePreviewLease, segments: string[], request: Request) {
      const open = sources.get(lease);
      if (!open || lease.signal.aborted) return new Response(null, { status: 404 });
      let reader = readers.get(lease);
      try {
        if (!reader) {
          const opening = open().then((channel) => {
            if (lease.signal.aborted) {
              channel.close();
              lease.signal.throwIfAborted();
            }
            channel.onClose(() => {
              if (readers.get(lease) === opening) readers.delete(lease);
            });
            return openRemotePreviewReader(channel, lease.signal);
          });
          reader = opening;
          readers.set(lease, opening);
        }
        const path = '/' + segments.map(encodeURIComponent).join('/');
        return await (await reader).load(path, request);
      } catch {
        if (readers.get(lease) === reader) readers.delete(lease);
        return new Response(null, { status: 503 });
      }
    },
  };
}
