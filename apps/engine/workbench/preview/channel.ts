import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { ChannelClosed } from '@conduit/protocol/network/channel';
import type { httpDown, previewUp } from '@conduit/protocol/network/channel-messages';
import { DOWNLOAD_CHUNK_BYTES } from '@conduit/workspace/contracts/download';
import { realLeaf } from '@conduit/workspace/path-guard';
import { MAX_PREVIEW_BYTES, PREVIEW_SCHEME, parsePreviewUrl } from '@conduit/workspace/preview-url';
import type { z } from 'zod';
import type { ChannelHandler } from '../../network/session/accept';
import type { Files } from '../host';
import { openChecked, type Reach } from '../reach';
import { type PreviewTokens, previewStat, previewVerdictForRequest } from './confine';

type PreviewUp = z.infer<typeof previewUp>;
type Reply =
  z.infer<typeof httpDown> extends infer R
    ? R extends { id: string }
      ? Omit<R, 'id'>
      : never
    : never;

/** One path of a page, as the channel carries it. Null for one that doesn't name exactly one file below the root. */
export const previewAddress = (token: string, path: string) =>
  path.startsWith('/') ? parsePreviewUrl(`${PREVIEW_SCHEME}://${token}${path}`) : null;

/** The first and last byte asked for, null for the whole file, or false when the file has none of them. */
function rangeOf(asked: string | undefined, size: number): [number, number] | null | false {
  const found = /^bytes=(\d*)-(\d*)$/.exec(asked ?? '');
  if (!found || (!found[1] && !found[2])) return null;
  const [from, to] = [found[1], found[2]];
  const first = from ? Number(from) : Math.max(0, size - Number(to));
  const last = from && to ? Math.min(Number(to), size - 1) : size - 1;
  return first <= last ? [first, last] : false;
}

/**
 * One previewed page on another device. The channel's name is the token of its root. Every request is confined again:
 * the page is somebody's code, and it can ask for anything.
 */
export function openPreviewChannel(
  d: { tokens: PreviewTokens; roots(): string[]; reach(files: Files): Reach },
  channel: { name: string; send(text: string): Promise<void> },
): ChannelHandler {
  let ended = false;

  async function send(id: string, reply: Reply): Promise<boolean> {
    if (ended) return false;
    try {
      await channel.send(JSON.stringify({ id, ...reply }));
      return true;
    } catch (error) {
      if (error instanceof ChannelClosed) return false;
      throw error;
    }
  }
  const empty = async (id: string, status: number, headers: Record<string, string> = {}) =>
    void ((await send(id, { status, headers })) && (await send(id, { body: '', more: false })));

  async function serve(id: string, file: FileHandle, type: string, asked?: string) {
    const { size } = await file.stat();
    if (size > MAX_PREVIEW_BYTES) return empty(id, 413);
    const range = rangeOf(asked, size);
    if (range === false) return empty(id, 416, { 'content-range': `bytes */${size}` });
    const [first, last] = range ?? [0, size - 1];
    const headers = {
      'content-type': type,
      'accept-ranges': 'bytes',
      ...(range ? { 'content-range': `bytes ${first}-${last}/${size}` } : {}),
    };
    if (!(await send(id, { status: range ? 206 : 200, headers }))) return;
    let at = first;
    do {
      const want = Math.min(DOWNLOAD_CHUNK_BYTES, last - at + 1);
      const { bytesRead, buffer } = await file.read(Buffer.alloc(want), 0, want, at);
      at += bytesRead;
      // A file cut short while it is read ends here, or the page would wait for the rest.
      const more = at <= last && bytesRead > 0;
      const body = buffer.toString('base64', 0, bytesRead);
      if (!(await send(id, { body, more })) || !more) return;
    } while (!ended);
  }

  async function answer({ id, path, range }: PreviewUp, files: Files) {
    const address = previewAddress(channel.name, path);
    const judge = async () => {
      const root = address && d.tokens.rootOf(address.token, d.roots());
      const mine = root && (await d.reach(files).opens(join(root, ...address.segments)));
      return mine
        ? previewVerdictForRequest(d.tokens, address, d.roots(), previewStat, realLeaf)
        : null;
    };
    const last: { verdict: Awaited<ReturnType<typeof judge>> } = { verdict: null };
    let file: FileHandle | null;
    try {
      file = await openChecked(async () => {
        const verdict = await judge();
        last.verdict = verdict;
        return verdict?.ok ? verdict.path : null;
      });
    } catch {
      return empty(id, 500);
    }
    const { verdict } = last;
    // One answer for a file that isn't there and one that isn't theirs: the difference is itself a leak.
    if (!verdict || (!verdict.ok && verdict.status === 404))
      return void (await send(id, { error: 'not_found' }));
    if (!verdict.ok) return empty(id, verdict.status);
    if (!file) return void (await send(id, { error: 'not_found' }));
    try {
      await serve(id, file, verdict.contentType, range);
    } finally {
      await file.close();
    }
  }

  return {
    async handle(frame, _who, files, hold) {
      if (ended || frame.kind !== 'preview') return;
      const work = answer(frame.body, files);
      hold(work);
      // Nothing here can be cancelled, and one file at a time bounds what a page can keep open.
      await work;
    },
    /** Every request asks access again. */
    restrict() {},
    dispose() {
      ended = true;
    },
  };
}
