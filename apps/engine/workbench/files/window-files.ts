import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { HostCalls } from '@conduit/workspace/contracts/client-host';
import {
  DOWNLOAD_READ_AHEAD,
  FILE_PARTS_AT_ONCE,
  FILE_PARTS_FROM_BYTES,
  type FirstPart,
} from '@conduit/workspace/contracts/download';
import {
  listDir,
  MAX_IMAGE_BYTES,
  parseWriteOptions,
  readDir,
  readFile,
  writableFileHash,
  writeFile,
} from '@conduit/workspace/file-service';
import { langFromPath } from '@conduit/workspace/lang';
import { createLatest } from '@conduit/workspace/latest';
import { MAX_PDF_BYTES, mediaKindForPath, pdfKindForPath } from '@conduit/workspace/media-kind';
import { gitWriteDenied } from '@conduit/workspace/network/fs-deny';
import type { FileContentDTO, HostToWebview, WebviewToHost } from '@conduit/workspace/protocol';
import { createGrantStore, hostCanonical } from '@conduit/workspace/read-grants';
import { type DndOpts, fsCopy, fsMove } from '@conduit/workspace/workbench/fs-dnd';
import {
  createDir,
  createFile,
  type FsMutationRequest,
  type MutationResult,
  remove,
  removePermanent,
  rename,
} from '@conduit/workspace/workbench/fs-mutations';
import type { MoveIo } from '@conduit/workspace/workbench/staged-move';
import type { UnfinishedMoves } from '@conduit/workspace/workbench/unfinished-moves';
import { RpcFault } from '../../transport/pipe';
import { NO_ACCESS, type Reach } from '../reach';
import type { IgnoredNames } from './ignored-names';
import { createTreeWalks, repoOf } from './tree-walk';
import { createUploads } from './uploads';

export interface WindowFilesDeps {
  /** Folders this window may change files in. Asked at every call: sessions open and close. */
  roots(): readonly string[];
  emit(message: HostToWebview): void;
  trash(path: string): Promise<void>;
  moves: Pick<UnfinishedMoves, 'begin'>;
  /** Conduit's own folder, where an item is deleted for good. */
  deleting: string;
  ignored: IgnoredNames;
  /** How many names a folder may hold for a client that isn't the owner's to move it. */
  lookThrough?: number;
  watch(changed: (path: string) => void): { set(paths: readonly string[]): void; close(): void };
}

import { readFileChunk } from './read-file-chunk';

export type FileCalls = Pick<
  HostCalls,
  'writeFile' | 'fsMutate' | 'fsMove' | 'fsCopy' | 'upload' | 'readFileChunk' | 'readTree'
>;
export interface WindowFiles {
  /** Null when the message is not about files. */
  post(message: WebviewToHost, reach: Reach): Promise<void> | null;
  /** `reads`: what this person may open, where `reach` holds only what they may also change. */
  calls(reach: Reach, reads?: Reach): FileCalls;
  close(): Promise<void>;
}

/** One window's files on this machine. What it was given to read is its own: another window can't save it. */
const TOO_LARGE = 'This folder is too large to move or copy from another device.';
const ONLY_OWNER = "Only this machine's owner can delete without the trash.";
const LOOK_THROUGH = 20_000;
/** How many files a client on another device may watch. */
const WATCHED = 2000;
/** The largest image or PDF that opening it shows, and null for any other file. */
const longestShown = (file: string) =>
  mediaKindForPath(file) ? MAX_IMAGE_BYTES : pdfKindForPath(file) ? MAX_PDF_BYTES : null;
const replaces = (options?: DndOpts) => options?.onConflict === 'replace';

export function createWindowFiles(d: WindowFilesDeps): WindowFiles {
  const grants = createGrantStore({ canonical: hostCanonical });
  const watcher = d.watch((path) => d.emit({ type: 'fileChanged', path }));
  const uploads = createUploads(d.roots, d.trash, d.moves);
  const trees = createTreeWalks({ list: listDir, ignored: d.ignored.below, repoOf });
  const watches = createLatest();
  let downloads = 0;
  let warned = false;
  // A watch reports only what changes once it is up. A change before that, while no shown session
  // had the file or between its read and its watch, is found by comparing with what was last read.
  const readAs = new Map<string, string>();
  let watching: ReadonlySet<string> = new Set();
  const signature = (file: string) =>
    stat(file).then(
      (s) => `${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`,
      () => 'gone',
    );

  async function reportIfStale(file: string): Promise<void> {
    const seen = readAs.get(file);
    if (seen !== undefined && (await signature(file)) !== seen)
      d.emit({ type: 'fileChanged', path: file });
  }

  function warn() {
    if (warned) return;
    warned = true;
    d.emit({
      type: 'error',
      message: 'Cannot read Git configuration. Check your Git settings before using remote Git.',
    });
  }

  // Git answers at its own pace, so an older list can be ready last. Shown then, it would take a new
  // file away again for a moment, and move the rows under a click or a drag.
  const lists = createLatest();
  const reads = createLatest();
  async function list(
    { path: folder, asked }: Extract<WebviewToHost, { type: 'readDir' }>,
    reach: Reach,
  ): Promise<void> {
    const turn = lists.ask();
    const found = await reach.reads(folder, readDir);
    const entries = (found ?? []).filter((e) => reach.lists(path.join(folder, e.name)));
    const ignored = await d.ignored.names(
      folder,
      entries.map((e) => e.name),
    );
    for (const e of entries) if (ignored.has(e.name)) e.ignored = true;
    if (!lists.accept(folder, turn)) return;
    d.emit({
      type: 'dirEntries',
      path: folder,
      entries,
      ...(!found && { unread: true }),
      ...(asked === undefined ? {} : { asked }),
    });
  }

  /** Null for a file that comes whole, and for one that can't be read: reading it whole says why. */
  async function firstPart(file: string, reach: Reach): Promise<FirstPart | null> {
    const longest = longestShown(file);
    const size = longest
      ? await stat(file).then(
          (s) => s.size,
          () => 0,
        )
      : 0;
    if (!longest || size < FILE_PARTS_FROM_BYTES || size > longest) return null;
    const part = await readFileChunk(reach, { path: file, offset: 0 });
    if (!part.ok || part.size > longest) return null;
    return { version: part.version, size: part.size, base64: part.base64 };
  }

  async function read(
    { path: file, requestId, parts, asked }: Extract<WebviewToHost, { type: 'readFile' }>,
    reach: Reach,
  ): Promise<void> {
    const turn = reads.ask();
    /** False when a later read of the file was faster. */
    const answer = (doc: FileContentDTO, first?: FirstPart | null) => {
      if (requestId === undefined && !reads.accept(file, turn)) return false;
      d.emit({
        type: 'fileContent',
        doc,
        ...(requestId === undefined ? {} : { requestId }),
        ...(asked === undefined ? {} : { asked }),
        ...(first && { first }),
      });
      return true;
    };
    if (!(await reach.opens(file))) {
      const nothing = { content: '', truncated: false, binary: false };
      const doc = { path: file, language: langFromPath(file), ...nothing, error: NO_ACCESS };
      answer(doc);
      return;
    }
    const watched = watching.has(file);
    // Before the read: a write during it then counts as newer than what was read.
    const before = await signature(file);
    const first = parts && requestId === undefined ? await firstPart(file, reach) : null;
    const doc = first
      ? { path: file, language: langFromPath(file), content: '', truncated: false, binary: true }
      : await readFile(file, undefined, (p) => reach.open(p, 'person'));
    // Leave to save exactly this file: a definition or a recent file can be outside every root. See read-grants.ts.
    const hash = reach.here ? undefined : writableFileHash(doc);
    if (!doc.error && !doc.binary && (reach.here || hash !== undefined)) await grants.add(file);
    const newest = answer(hash === undefined ? doc : { ...doc, hash }, first);
    // A read with a request id is a check on the side; the tab keeps what it had.
    if (requestId !== undefined || !newest) return;
    readAs.set(file, before);
    // Only when the watch came up during this read. A watch from before it saw any later write, and
    // comparing then would read a growing log without end.
    if (!watched && watching.has(file)) await reportIfStale(file);
  }

  /** The document asks for these by itself, so a hostile one must not reach a picture outside the roots. */
  async function image(requestId: number, file: string, reach: Reach): Promise<void> {
    const doc = (await reach.embeds(file))
      ? await readFile(file, undefined, (p) => reach.open(p, 'document'))
      : null;
    d.emit({
      type: 'md:imageResult',
      requestId,
      ...(doc?.image
        ? { dataUrl: doc.image.dataUrl }
        : { error: doc ? (doc.error ?? 'Not an image') : 'Image not found' }),
    });
  }

  async function allowed(paths: string[], reach: Reach): Promise<string[]> {
    const may = await Promise.all(paths.map(reach.opens));
    return paths.filter((_, i) => may[i]);
  }

  async function watch(asked: string[], reach: Reach): Promise<void> {
    if (!reach.here && asked.length > WATCHED) throw new RpcFault('refused', 'Too many files');
    const turn = watches.ask();
    const paths = await reach.opensAll(asked);
    // A later list, or the end of this window, counts more than one whose check took longer.
    if (!watches.isLast(turn)) return;
    watcher.set(paths);
    const added = paths.filter((p) => !watching.has(p));
    watching = new Set(paths);
    await Promise.all(added.map(reportIfStale));
  }

  function mutate(request: FsMutationRequest, reach: Reach): Promise<MutationResult> {
    const roots = d.roots();
    switch (request.op) {
      case 'createFile':
        return createFile(request.path, roots);
      case 'createDir':
        return createDir(request.path, roots);
      case 'rename':
        return rename(request.from, request.to, roots, ioFor(reach, request.from));
      case 'remove':
        return remove(request.path, roots, d.trash);
      case 'removePermanent':
        if (!reach.erases) return Promise.resolve({ ok: false, error: ONLY_OWNER });
        return removePermanent(request.path, roots, d.deleting);
    }
  }

  /** Null when it may be taken along. */
  async function refusal(
    reach: Reach,
    path: string,
    staged?: string,
    project = false,
  ): Promise<string | null> {
    const takes = await reach.takes(path, d.lookThrough ?? LOOK_THROUGH, staged, project);
    if (takes === 'yes') return null;
    return takes === 'no' ? NO_ACCESS : TOO_LARGE;
  }

  /** What appeared in a folder while it was looked through must not go along either. */
  const ioFor = (reach: Reach, from: string): MoveIo => ({
    trash: d.trash,
    moves: d.moves,
    direct: reach.here,
    inspect: (staged) => refusal(reach, from, staged, true),
  });

  /** The person sees why. The pipe would turn a throw into a fault with no reason. */
  async function answered<T>(
    reach: Reach,
    paths: string[],
    work: (denies?: (file: string) => boolean) => Promise<T>,
    whole: string[] = [],
    project = false,
  ): Promise<T | { ok: false; error: string }> {
    let release: (() => void) | undefined;
    try {
      // What is taken along whole is asked about by `refusal`, as an entry: a link can lead nowhere.
      const opened = paths.filter((path) => !whole.includes(path));
      if ((await allowed(opened, reach)).length < opened.length)
        return { ok: false, error: NO_ACCESS };
      const denies = reach.here ? undefined : await gitWriteDenied(warn);
      if (denies && paths.some(denies)) return { ok: false, error: NO_ACCESS };
      release = denies?.reserve();
      for (const path of whole) {
        const error = await refusal(reach, path, undefined, project);
        if (error) return { ok: false, error };
      }
      return await work(denies);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    } finally {
      release?.();
    }
  }

  return {
    post(message, reach) {
      switch (message.type) {
        case 'readDir':
          return list(message, reach);
        case 'readFile':
          return read(message, reach);
        case 'md:image':
          return image(message.requestId, message.path, reach);
        case 'watchFiles':
          return watch(message.paths, reach);
        default:
          return null;
      }
    },
    calls: (reach, reads) => ({
      writeFile: async (file, content, raw) => {
        const options = parseWriteOptions(raw);
        if (reach.here) {
          if (!options || options.expected === null)
            return { ok: false as const, error: 'Invalid write options.' };
          return answered(reach, [file], () =>
            writeFile(file, content, d.roots(), grants, { expected: options.expected }),
          );
        }
        const expected = options?.expected;
        if (expected !== null && (expected === undefined || !/^[0-9a-f]{64}$/.test(expected)))
          throw new RpcFault('invalid', 'A signed-in write requires the expected file version');
        return answered(reach, [file], () =>
          writeFile(file, content, d.roots(), grants, undefined, {
            expected,
            stillAllowed: () => reach.opens(file),
          }),
        );
      },
      fsMutate: (request) =>
        request.op === 'rename'
          ? answered(
              reach,
              [request.from, request.to],
              () => mutate(request, reach),
              [request.from],
              true,
            )
          : answered(
              reach,
              [request.path],
              () => mutate(request, reach),
              request.op === 'remove' || request.op === 'removePermanent' ? [request.path] : [],
              true,
            ),
      fsMove: (from, to, options) =>
        answered(
          reach,
          [from, to],
          (denies) => fsMove(from, to, d.roots(), { ...ioFor(reach, from), denies }, options),
          replaces(options) ? [from, to] : [from],
          true,
        ),
      fsCopy: (from, to, options) =>
        answered(
          reach,
          [from, to],
          (denies) => fsCopy(from, to, d.roots(), { ...ioFor(reach, from), denies }, options),
          replaces(options) ? [from, to] : [from],
        ),
      async readFileChunk(part) {
        if (downloads >= DOWNLOAD_READ_AHEAD + FILE_PARTS_AT_ONCE)
          return { ok: false, code: 'invalid', error: 'Too many parts are being downloaded.' };
        downloads++;
        try {
          const longest = reads && longestShown(part.path);
          return await readFileChunk(reach, part, longest ? { reach: reads, longest } : undefined);
        } finally {
          downloads--;
        }
      },
      readTree: (request) => trees.read(request, reach),
      upload: (part) => {
        if (part.entry === 'cancel') return uploads.part(part, undefined, !reach.here);
        const target = path.join(part.folder, part.name);
        const paths = 'relative' in part ? [target, path.join(target, ...part.relative)] : [target];
        const replace = part.entry === 'commit' && part.onConflict === 'overwrite';
        return answered(
          reach,
          paths,
          (denies) => uploads.part(part, denies, !reach.here),
          replace ? [target] : [],
          true,
        );
      },
    }),
    close() {
      watches.ask();
      watcher.close();
      trees.close();
      return uploads.close();
    },
  };
}
