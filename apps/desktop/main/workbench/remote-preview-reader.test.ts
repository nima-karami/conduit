import type { Channel } from '@conduit/protocol/network/channel';
import { DOWNLOAD_CHUNK_BYTES } from '@conduit/workspace/contracts/download';
import { MAX_PREVIEW_BYTES } from '@conduit/workspace/preview-url';
import { expect, it, vi } from 'vitest';
import { openRemotePreviewReader } from './remote-preview-reader';

type Read = { id: string; path: string; range: string };
function fixture(reply?: (request: Read) => void) {
  const controller = new AbortController();
  const sent: Read[] = [];
  let receive: (message: string) => void = () => {};
  const channel: Channel = {
    kind: 'preview',
    name: 'abcdef123456',
    connectionId: '',
    send: vi.fn(async (body) => {
      const request: Read = JSON.parse(body);
      sent.push(request);
      reply?.(request);
    }),
    onMessage(handler) {
      receive = handler;
    },
    onClose: vi.fn(),
    close: vi.fn(),
  };
  const deliver = (message: object) => receive(JSON.stringify(message));
  return { reader: openRemotePreviewReader(channel, controller.signal), sent, controller, deliver };
}

const resource = (method = 'GET', signal?: AbortSignal) =>
  new Request('conduit-preview://remote12345678/asset.txt', { method, signal });

function sendRange(
  deliver: (message: object) => void,
  id: string,
  from: number,
  end: number,
  size: number,
  bytes: Buffer,
) {
  deliver({
    id,
    status: 206,
    headers: {
      'content-type': 'text/plain',
      'content-range': 'bytes ' + from + '-' + end + '/' + size,
      'set-cookie': 'ignored=1',
    },
  });
  deliver({ id, body: bytes.toString('base64'), more: false });
}

it('streams one file in bounded validated ranges and drops unrelated headers', async () => {
  const data = Buffer.alloc(2 * DOWNLOAD_CHUNK_BYTES + 7, 8);
  const { reader, deliver, sent } = fixture(({ id, range }) => {
    const [from, to] = range.slice(6).split('-').map(Number);
    const end = Math.min(to, data.length - 1);
    sendRange(deliver, id, from, end, data.length, data.subarray(from, end + 1));
  });
  const response = await reader.load('/asset.txt', resource());
  expect(response.status).toBe(200);
  expect(response.headers.get('set-cookie')).toBeNull();
  expect(Buffer.from(await response.arrayBuffer())).toEqual(data);
  expect(sent.map(({ range }) => range)).toEqual([
    'bytes=0-' + (DOWNLOAD_CHUNK_BYTES - 1),
    'bytes=' + DOWNLOAD_CHUNK_BYTES + '-' + (2 * DOWNLOAD_CHUNK_BYTES - 1),
    'bytes=' + 2 * DOWNLOAD_CHUNK_BYTES + '-' + (data.length - 1),
  ]);
});

it('rejects an excessive file size and excess received bytes', async () => {
  const oversized = fixture(({ id }) => {
    sendRange(
      oversized.deliver,
      id,
      0,
      DOWNLOAD_CHUNK_BYTES - 1,
      MAX_PREVIEW_BYTES + 1,
      Buffer.alloc(1),
    );
  });
  expect((await oversized.reader.load('/asset.txt', resource())).status).toBe(413);

  const overrun = fixture(({ id }) => {
    sendRange(overrun.deliver, id, 0, 0, 1, Buffer.alloc(DOWNLOAD_CHUNK_BYTES + 1));
  });
  expect((await overrun.reader.load('/asset.txt', resource())).status).toBe(502);
});

it('limits in-flight reads and completes queued and active requests on revocation', async () => {
  const { reader, sent, controller } = fixture();
  const responses = Array.from({ length: 6 }, () => reader.load('/asset.txt', resource('HEAD')));
  await vi.waitFor(() => expect(sent).toHaveLength(4));
  controller.abort();
  expect((await Promise.all(responses)).map((response) => response.status)).toEqual(
    Array(6).fill(503),
  );
  expect(sent).toHaveLength(4);
});

it('hands the free places on when the reads that were to take them are cancelled', async () => {
  const { reader, sent } = fixture();
  const page = new AbortController();
  const cancelled = Array.from({ length: 8 }, () =>
    reader.load('/asset.txt', resource('HEAD', page.signal)),
  );
  void reader.load('/kept.txt', resource('HEAD'));
  await vi.waitFor(() => expect(sent).toHaveLength(4));
  page.abort();
  await Promise.all(cancelled);
  await vi.waitFor(() => expect(sent.at(-1)?.path).toBe('/kept.txt'));
});

it('starts the reply deadline after a queued read is sent', async () => {
  vi.useFakeTimers();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), ms);
    return controller.signal;
  });
  try {
    const { reader, sent, deliver } = fixture();
    const reads = Array.from({ length: 5 }, () => reader.load('/asset.txt', resource('HEAD')));
    expect(sent).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(30_001);
    expect(sent).toHaveLength(5);
    sendRange(deliver, sent[4].id, 0, 0, 1, Buffer.from('x'));
    expect((await Promise.all(reads)).map((response) => response.status)).toEqual([
      503, 503, 503, 503, 200,
    ]);
  } finally {
    timeout.mockRestore();
    vi.useRealTimers();
  }
});
