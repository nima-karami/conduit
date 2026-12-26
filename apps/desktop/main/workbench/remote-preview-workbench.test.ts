import { expect, it, vi } from 'vitest';
import { trackRemotePreviewRequests } from './remote-preview-workbench';

const sent = JSON.stringify({
  post: { type: 'html:canPreview', requestId: 'request', path: '/work/index.html' },
});
const received = (requestId = 'request') =>
  JSON.stringify({
    message: {
      type: 'html:canPreviewResult',
      requestId,
      result: { ok: true, url: 'conduit-preview://12345678/index.html' },
    },
  });

it('offers an alias only for a pending reply on the same workbench channel', () => {
  const first = trackRemotePreviewRequests();
  const second = trackRemotePreviewRequests();
  const offer = vi.fn(() => 'conduit-preview://remote12345678/index.html');
  const refusal = { ok: false, reason: 'unreadable' };
  expect(JSON.parse(first.reply(received(), offer)).message.result).toEqual(refusal);
  first.sent(sent);
  expect(JSON.parse(second.reply(received(), offer)).message.result).toEqual(refusal);
  expect(JSON.parse(first.reply(received('other-request'), offer)).message.result).toEqual(refusal);
  expect(JSON.parse(first.reply(received(), offer)).message.result.url).toBe(
    'conduit-preview://remote12345678/index.html',
  );
  expect(offer).toHaveBeenCalledExactlyOnceWith('conduit-preview://12345678/index.html');
  expect(JSON.parse(first.reply(received(), offer)).message.result).toEqual(refusal);
});

it('preserves ordinary workbench traffic and surfaces a preview refusal', () => {
  const tracker = trackRemotePreviewRequests();
  const offer = vi.fn(() => null);
  const other = JSON.stringify({ message: { type: 'fileContent' } });
  expect(tracker.reply(other, offer)).toBe(other);
  tracker.sent(sent);
  expect(JSON.parse(tracker.reply(received(), offer)).message.result).toEqual({
    ok: false,
    reason: 'unreadable',
  });
});
