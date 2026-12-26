import {
  DOWNLOAD_CHUNK_BYTES,
  type DownloadChunkResult,
} from '@conduit/workspace/contracts/download';
import { afterEach, expect, it, vi } from 'vitest';
import { DownloadError, streamSavedFile } from './download-stream';

const path = '/project/日本語.txt';
const part = Buffer.alloc(DOWNLOAD_CHUNK_BYTES, 42).toString('base64');
const size = DOWNLOAD_CHUNK_BYTES * 5 + 1;
const version = 'saved-record';
afterEach(() => vi.useRealTimers());
const answer = (offset: number) => ({
  ok: true as const,
  size,
  version,
  base64: offset === DOWNLOAD_CHUNK_BYTES * 5 ? 'Kg==' : part,
});

it('keeps at most four reads in flight and writes in file order', async () => {
  const sink = {
    write: vi.fn(async () => {}),
    finish: vi.fn(async () => {}),
    cancel: vi.fn(async () => {}),
  };
  const pending = new Map<number, (reply: DownloadChunkResult) => void>();
  const read = vi.fn(({ offset }: { offset: number }) =>
    offset
      ? new Promise<DownloadChunkResult>((resolve) => pending.set(offset, resolve))
      : Promise.resolve(answer(0)),
  );
  const done = streamSavedFile({
    path,
    read,
    sink: async () => sink,
    signal: new AbortController().signal,
  });
  await vi.waitFor(() => expect(pending.size).toBe(4));
  const [first, ...rest] = [...pending.keys()];
  for (const offset of rest.reverse()) {
    pending.get(offset)?.(answer(offset));
    pending.delete(offset);
  }
  expect(sink.write).toHaveBeenCalledExactlyOnceWith(part);
  pending.get(first)?.(answer(first));
  pending.delete(first);
  const last = DOWNLOAD_CHUNK_BYTES * 5;
  await vi.waitFor(() => expect([...pending.keys()]).toEqual([last]));
  pending.get(last)?.(answer(last));
  await done;
  expect(
    read.mock.calls.slice(1).every(([request]) => Reflect.get(request, 'version') === version),
  ).toBe(true);
  expect(sink.write.mock.calls).toEqual([[part], [part], [part], [part], [part], ['Kg==']]);
  expect(sink.finish).toHaveBeenCalledOnce();
  expect(sink.cancel).not.toHaveBeenCalled();
});

it('discards staging when the engine reports a change instead of publishing partial bytes', async () => {
  const sink = {
    write: vi.fn(async () => {}),
    finish: vi.fn(async () => {}),
    cancel: vi.fn(async () => {}),
  };
  const read = vi.fn(
    async ({ offset }: { offset: number }): Promise<DownloadChunkResult> =>
      offset ? { ok: false, code: 'changed', error: 'The file changed.' } : answer(0),
  );
  await expect(
    streamSavedFile({ path, read, sink: async () => sink, signal: new AbortController().signal }),
  ).rejects.toBeInstanceOf(DownloadError);
  expect(sink.write).toHaveBeenCalledExactlyOnceWith(part);
  expect(sink.cancel).toHaveBeenCalledOnce();
  expect(sink.finish).not.toHaveBeenCalled();
});

const offline = { ok: false, code: 'offline', error: 'The machine is offline' } as const;
const staging = () => ({
  write: vi.fn(async () => {}),
  finish: vi.fn(async () => {}),
  cancel: vi.fn(async () => {}),
});
/** A read whose machine is away while `away()` says so, for the parts `lost` names. */
function readFrom(away: () => boolean, lost: (offset: number) => boolean = () => true) {
  return vi.fn(
    async ({ offset }: { offset: number; version?: string }): Promise<DownloadChunkResult> =>
      away() && lost(offset) ? offline : answer(offset),
  );
}
const asked = (read: ReturnType<typeof readFrom>, at: number) =>
  read.mock.calls.filter(([request]) => request.offset === at).map(([request]) => request.version);

it('asks for the same part again once the machine is back, and finishes the file', async () => {
  vi.useFakeTimers();
  const sink = staging();
  let away = false;
  const read = readFrom(
    () => away,
    (offset) => offset === DOWNLOAD_CHUNK_BYTES * 2,
  );
  away = true;
  const done = streamSavedFile({
    path,
    read,
    sink: async () => sink,
    signal: new AbortController().signal,
  });
  await vi.advanceTimersByTimeAsync(90_000);
  expect(sink.cancel).not.toHaveBeenCalled();
  away = false;
  await vi.advanceTimersByTimeAsync(5_000);
  await done;
  const again = asked(read, DOWNLOAD_CHUNK_BYTES * 2);
  expect(again.length).toBeGreaterThan(1);
  expect(new Set(again)).toEqual(new Set([version]));
  expect(asked(read, DOWNLOAD_CHUNK_BYTES)).toHaveLength(1);
  expect(sink.write.mock.calls).toEqual([[part], [part], [part], [part], [part], ['Kg==']]);
  expect(sink.finish).toHaveBeenCalledOnce();
});

it('says at once that a machine is offline when nothing has arrived yet', async () => {
  vi.useFakeTimers();
  const read = readFrom(() => true);
  const sink = vi.fn();
  await expect(
    streamSavedFile({ path, read, sink, signal: new AbortController().signal }),
  ).rejects.toEqual(new DownloadError(offline));
  expect(read).toHaveBeenCalledOnce();
  expect(sink).not.toHaveBeenCalled();
});

it('gives up with the machine’s last answer when it stays away for two minutes', async () => {
  vi.useFakeTimers();
  const sink = staging();
  const read = readFrom(
    () => true,
    (offset) => offset > 0,
  );
  const failed = vi.fn();
  const done = streamSavedFile({
    path,
    read,
    sink: async () => sink,
    signal: new AbortController().signal,
  }).catch(failed);
  await vi.advanceTimersByTimeAsync(119_000);
  expect(failed).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(2_000);
  await done;
  expect(failed).toHaveBeenCalledExactlyOnceWith(new DownloadError(offline));
});

it('stops asking the moment the person cancels', async () => {
  vi.useFakeTimers();
  const sink = staging();
  let away = false;
  const read = readFrom(
    () => away,
    (offset) => offset > 0,
  );
  away = true;
  const controller = new AbortController();
  const failed = vi.fn();
  const done = streamSavedFile({
    path,
    read,
    sink: async () => sink,
    signal: controller.signal,
  }).catch(failed);
  await vi.advanceTimersByTimeAsync(3_000);
  controller.abort();
  await done;
  expect(sink.cancel).toHaveBeenCalledOnce();
  const calls = read.mock.calls.length;
  await vi.advanceTimersByTimeAsync(10_000);
  expect(read).toHaveBeenCalledTimes(calls);
});

it.each(['changed', 'access'] as const)(
  'ends on %s, and leaves no part still being asked for',
  async (code) => {
    vi.useFakeTimers();
    const sink = staging();
    const read = vi.fn(async ({ offset }: { offset: number }): Promise<DownloadChunkResult> => {
      if (!offset) return answer(0);
      return offset === DOWNLOAD_CHUNK_BYTES ? { ok: false, code, error: code } : offline;
    });
    await expect(
      streamSavedFile({ path, read, sink: async () => sink, signal: new AbortController().signal }),
    ).rejects.toBeInstanceOf(DownloadError);
    const calls = read.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(read).toHaveBeenCalledTimes(calls);
  },
);
