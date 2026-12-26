import { randomUUID } from 'node:crypto';
import type { Channel } from '@conduit/protocol/network/channel';
import { httpDown } from '@conduit/protocol/network/channel-messages';
import { DOWNLOAD_CHUNK_BYTES, DOWNLOAD_READ_AHEAD } from '@conduit/workspace/contracts/download';
import { MAX_PREVIEW_BYTES, previewContentType } from '@conduit/workspace/preview-url';
import { remotePreviewHeaders } from './remote-preview-access';

class ReadFailure extends Error {
  constructor(readonly status: number) {
    super('Preview read failed');
  }
}

type Header = { size: number; length: number; type: string };
type Part = Header & { bytes: Buffer };
type Read = {
  path: string;
  offset: number;
  count: number;
  head?: Header;
  bytes: Buffer[];
  received: number;
  resolve(part: Part): void;
  reject(error: unknown): void;
  stop(): void;
};

function rangeHeader(read: Read, status: number, headers: Record<string, string>): Header {
  if (status === 416 && read.offset === 0 && headers['content-range'] === 'bytes */0') {
    return { size: 0, length: 0, type: previewContentType(read.path) };
  }
  if (status === 404 || status === 413 || status === 500) throw new ReadFailure(status);
  const range = status === 206 && /^bytes (\d+)-(\d+)\/(\d+)$/.exec(headers['content-range'] ?? '');
  if (!range) throw new ReadFailure(502);
  const start = Number(range[1]);
  const end = Number(range[2]);
  const size = Number(range[3]);
  const type = headers['content-type'];
  if (size > MAX_PREVIEW_BYTES) throw new ReadFailure(413);
  if (
    typeof type !== 'string' ||
    !remotePreviewHeaders(type, size) ||
    start !== read.offset ||
    end < start ||
    end !== Math.min(start + read.count, size) - 1
  )
    throw new ReadFailure(502);
  return { size, length: end - start + 1, type };
}

/** Demand-driven ranges limit the data a preview can put ahead of terminal traffic. */
export function openRemotePreviewReader(channel: Channel, leaseSignal: AbortSignal) {
  const link = new AbortController();
  const lifetime = AbortSignal.any([leaseSignal, link.signal]);
  const pending = new Map<string, Read>();
  const waiters = new Set<() => void>();
  const onRevoked = () => channel.close();
  if (leaseSignal.aborted) onRevoked();
  else leaseSignal.addEventListener('abort', onRevoked, { once: true });
  channel.onClose(() => {
    leaseSignal.removeEventListener('abort', onRevoked);
    link.abort();
  });

  function finish(id: string, error?: unknown) {
    const read = pending.get(id);
    if (!read) return;
    pending.delete(id);
    read.stop();
    waiters.values().next().value?.();
    if (error || !read.head) read.reject(error ?? new ReadFailure(502));
    else read.resolve({ ...read.head, bytes: Buffer.concat(read.bytes, read.received) });
  }

  channel.onMessage((body) => {
    let message: ReturnType<typeof httpDown.parse>;
    try {
      if (body.length > 256 * 1024) throw new ReadFailure(502);
      message = httpDown.parse(JSON.parse(body));
    } catch {
      for (const id of pending.keys()) finish(id, new ReadFailure(502));
      return;
    }
    const read = pending.get(message.id);
    if (!read) return;
    try {
      if ('error' in message) {
        throw new ReadFailure(
          message.error === 'not_found' || message.error === 'no_access' ? 404 : 503,
        );
      }
      if ('status' in message) {
        if (read.head) throw new ReadFailure(502);
        read.head = rangeHeader(read, message.status, message.headers);
        return;
      }
      if (!read.head) throw new ReadFailure(502);
      const remaining = read.head.length - read.received;
      if (message.body.length > Math.ceil(remaining / 3) * 4) throw new ReadFailure(502);
      const bytes = Buffer.from(message.body, 'base64');
      if (bytes.length > remaining || (message.more && !bytes.length)) throw new ReadFailure(502);
      read.received += bytes.length;
      read.bytes.push(bytes);
      if (!message.more) {
        if (read.received !== read.head.length) throw new ReadFailure(502);
        finish(message.id);
      }
    } catch (error) {
      finish(message.id, error);
    }
  });

  async function readPart(path: string, offset: number, count: number, requestSignal: AbortSignal) {
    const signal = AbortSignal.any([requestSignal, lifetime]);
    while (pending.size >= DOWNLOAD_READ_AHEAD && !signal.aborted) {
      await new Promise<void>((resolve) => {
        const wake = () => {
          waiters.delete(wake);
          signal.removeEventListener('abort', wake);
          resolve();
        };
        waiters.add(wake);
        signal.addEventListener('abort', wake, { once: true });
        if (signal.aborted) wake();
      });
    }
    if (signal.aborted) {
      // The free place it was woken for goes to the next one.
      waiters.values().next().value?.();
      signal.throwIfAborted();
    }
    const id = randomUUID();
    return new Promise<Part>((resolve, reject) => {
      const sentSignal = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
      const abort = () => finish(id, new ReadFailure(503));
      pending.set(id, {
        path,
        offset,
        count,
        resolve,
        reject,
        bytes: [],
        received: 0,
        stop: () => sentSignal.removeEventListener('abort', abort),
      });
      sentSignal.addEventListener('abort', abort, { once: true });
      if (sentSignal.aborted) {
        abort();
        return;
      }
      void channel
        .send(JSON.stringify({ id, path, range: 'bytes=' + offset + '-' + (offset + count - 1) }))
        .catch((error) => finish(id, error));
    });
  }

  async function load(path: string, request: Request): Promise<Response> {
    const cancel = new AbortController();
    const signal = AbortSignal.any([request.signal, cancel.signal, lifetime]);
    try {
      const head = request.method === 'HEAD';
      const first = await readPart(path, 0, head ? 1 : DOWNLOAD_CHUNK_BYTES, signal);
      signal.throwIfAborted();
      const headers = remotePreviewHeaders(first.type, first.size);
      if (!headers) throw new ReadFailure(502);
      if (head || !first.size) return new Response(null, { headers });
      let offset = first.bytes.length;
      const body = new ReadableStream<Uint8Array>({
        start(output) {
          output.enqueue(first.bytes);
          if (offset === first.size) output.close();
        },
        async pull(output) {
          const count = Math.min(DOWNLOAD_CHUNK_BYTES, first.size - offset);
          const part = await readPart(path, offset, count, signal);
          signal.throwIfAborted();
          if (part.size !== first.size || part.type !== first.type) throw new ReadFailure(502);
          offset += part.bytes.length;
          output.enqueue(part.bytes);
          if (offset === first.size) output.close();
        },
        cancel() {
          cancel.abort();
        },
      });
      return new Response(body, { headers });
    } catch (error) {
      return new Response(null, { status: error instanceof ReadFailure ? error.status : 503 });
    }
  }
  return { load };
}
