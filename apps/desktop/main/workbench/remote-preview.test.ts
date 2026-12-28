import type { Channel } from '@conduit/protocol/network/channel';
import { parsePreviewUrl } from '@conduit/workspace/preview-url';
import { expect, it, vi } from 'vitest';
import { createDesktopRemotePreviews } from './remote-preview';

vi.mock('electron', () => ({}));

function previewChannel(respond: boolean) {
  const closeListeners: Parameters<Channel['onClose']>[0][] = [];
  let receive: Parameters<Channel['onMessage']>[0] = () => {};
  const channel: Channel = {
    kind: 'preview',
    name: 'root',
    connectionId: '',
    async send(body) {
      if (!respond) return;
      const { id } = JSON.parse(body);
      await receive(
        JSON.stringify({
          id,
          status: 206,
          headers: { 'content-range': 'bytes 0-0/1', 'content-type': 'text/plain' },
        }),
      );
      await receive(JSON.stringify({ id, body: 'eA==', more: false }));
    },
    onMessage(listener) {
      receive = listener;
    },
    onClose(listener) {
      closeListeners.push(listener);
    },
    close() {
      for (const listener of closeListeners) listener(null);
    },
  };
  return channel;
}

it('fails the active read and reopens a closed preview channel under the live alias', async () => {
  const previews = createDesktopRemotePreviews();
  const first = previewChannel(false);
  const send = vi.spyOn(first, 'send');
  const open = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(previewChannel(true));
  const url = previews.offer(
    1,
    'remote-machine',
    first,
    'conduit-preview://12345678/asset.txt',
    open,
  );
  const address = url && parsePreviewUrl(url);
  if (!address) throw Error('Expected an issued preview alias');
  const lease = previews.aliases.get(address.token);
  if (!lease) throw Error('Expected a live preview lease');
  const load = () => previews.load(lease, address.segments, new Request(lease.url));
  try {
    const active = load();
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    first.close();
    expect((await active).status).toBe(503);
    const next = await load();
    expect(next.status).toBe(200);
    expect(await next.text()).toBe('x');
    expect(open).toHaveBeenCalledTimes(2);
  } finally {
    previews.aliases.revokeWindow(1);
  }
});
