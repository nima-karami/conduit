import {
  DOWNLOAD_CHUNK_BYTES,
  DOWNLOAD_READ_AHEAD,
  type DownloadChunk,
  type DownloadChunkResult,
  type DownloadFailure,
  type ReadFileChunk,
} from '@conduit/workspace/contracts/download';
import { FILE_UPLOAD_LIMIT } from '@conduit/workspace/contracts/upload';

export interface DownloadSink {
  write(base64: string): Promise<void>;
  finish(): Promise<void>;
  cancel(): Promise<void>;
}

export class DownloadError extends Error {
  constructor(readonly failure: DownloadFailure) {
    super(failure.error);
  }
}

type Chunk = Extract<DownloadChunkResult, { ok: true }>;
const checked = (chunk: DownloadChunkResult) => {
  if (!chunk.ok) throw new DownloadError(chunk);
  return chunk;
};

function sizeOf(base64: string) {
  return base64.length * 0.75 - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0);
}

export function downloadBytes(base64: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(sizeOf(base64));
  const text = atob(base64);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes;
}

async function interrupted<T>(response: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    // The abort is the answer.
    void response.catch(() => {});
    throw signal.reason;
  }
  let abort!: () => void;
  try {
    return await Promise.race([
      response,
      new Promise<never>((_, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
      }),
    ]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

/** How long a machine whose connection was lost has to come back before its download ends. */
const RETURN_MS = 120_000;
const AGAIN_MS = 1000;

/** A part carries its offset and version, so asking it again after a lost connection is safe. */
async function answered(read: ReadFileChunk, request: DownloadChunk, signal: AbortSignal) {
  let until: number | undefined;
  for (;;) {
    const chunk = await interrupted(read(request), signal);
    if (chunk.ok || chunk.code !== 'offline') return checked(chunk);
    until ??= Date.now() + RETURN_MS;
    if (Date.now() >= until) return checked(chunk);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const pause = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, AGAIN_MS);
    });
    try {
      await interrupted(pause, signal);
    } finally {
      clearTimeout(timer);
    }
  }
}

export async function streamSavedFile(d: {
  path: string;
  read: ReadFileChunk;
  sink(size: number): Promise<DownloadSink | null>;
  signal: AbortSignal;
}) {
  const first = checked(await interrupted(d.read({ path: d.path, offset: 0 }), d.signal));
  const { version, size } = first;
  if (!Number.isSafeInteger(size) || size < 0 || size > FILE_UPLOAD_LIMIT)
    throw Error('The receiving computer cannot download a file of this size.');
  const sink = await d.sink(size);
  if (!sink) return;
  let finished = false;
  // Parts read ahead are no longer wanted once one of them has ended the download.
  const over = new AbortController();
  const wanted = AbortSignal.any([d.signal, over.signal]);
  async function write(chunk: Chunk, offset: number) {
    d.signal.throwIfAborted();
    if (chunk.version !== version || chunk.size !== size)
      throw new DownloadError({ ok: false, code: 'changed', error: 'The file changed.' });
    if (sizeOf(chunk.base64) !== Math.min(DOWNLOAD_CHUNK_BYTES, size - offset))
      throw Error('The download did not contain all the expected bytes.');
    if (chunk.base64) await sink?.write(chunk.base64);
  }

  try {
    await write(first, 0);
    for (let offset = DOWNLOAD_CHUNK_BYTES; offset < size; ) {
      const batch: Array<{ offset: number; response: Promise<Chunk> }> = [];
      for (let i = 0; i < DOWNLOAD_READ_AHEAD && offset < size; i++) {
        batch.push({
          offset,
          response: answered(d.read, { path: d.path, offset, version }, wanted),
        });
        offset += DOWNLOAD_CHUNK_BYTES;
      }
      const chunks = await Promise.all(batch.map(({ response }) => response));
      for (const [i, chunk] of chunks.entries()) await write(chunk, batch[i].offset);
    }
    d.signal.throwIfAborted();
    await sink.finish();
    finished = true;
  } finally {
    over.abort();
    // The error that ended the download is the one to report.
    if (!finished) await sink.cancel().catch(() => {});
  }
}
