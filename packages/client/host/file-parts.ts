import {
  DOWNLOAD_CHUNK_BYTES,
  FILE_PARTS_AT_ONCE,
  type FirstPart,
  type ReadFileChunk,
} from '@conduit/workspace/contracts/download';
import {
  imageMime,
  MAX_PDF_BYTES,
  mediaKindForPath,
  pdfKindForPath,
} from '@conduit/workspace/media-kind';
import type { FileContentDTO, HostToWebview } from '@conduit/workspace/protocol';

/** A click can't pass the parts that are on the line already, so on a slow one only so much of them goes at once. */
const ON_THE_LINE_MS = 2000;

type FileContent = Extract<HostToWebview, { type: 'fileContent' }>;
type Asked = {
  /** A person waits for it. */
  clicked: boolean;
  /** An older picture of it is on screen. The machine counts the new one as read, so it won't tell of it again. */
  replaces: boolean;
};
type Load = Asked & {
  message: FileContent;
  first: FirstPart;
  /** In base64. A part's length divides by three, so they join as they are. */
  parts: string[];
  /** Of the file's own bytes. */
  loaded: number;
  next: number;
  missing: number;
};

export const comesInParts = (path: string) =>
  mediaKindForPath(path) !== null || pdfKindForPath(path);

function joined(doc: FileContentDTO, parts: string[], bytes: number): FileContentDTO {
  const { path } = doc;
  const mime = pdfKindForPath(path)
    ? 'application/pdf'
    : imageMime(path.slice(path.lastIndexOf('.')));
  const dataUrl = `data:${mime};base64,${parts.join('')}`;
  return pdfKindForPath(path)
    ? { ...doc, pdf: { dataUrl, bytes } }
    : { ...doc, image: { mime, dataUrl, bytes } };
}
/** Another machine says it, so it isn't taken as it comes: the size decides how much room is made here. */
const usable = ({ size, base64, version }: FirstPart) =>
  typeof version === 'string' &&
  typeof base64 === 'string' &&
  Number.isSafeInteger(size) &&
  size > 0 &&
  size <= MAX_PDF_BYTES &&
  base64.length === lengthOf(size, 0);
const bytesIn = (size: number, part: number) =>
  Math.min(DOWNLOAD_CHUNK_BYTES, size - part * DOWNLOAD_CHUNK_BYTES);
/** In base64, of the part with this number. */
const lengthOf = (size: number, part: number) => Math.ceil(bytesIn(size, part) / 3) * 4;

/**
 * Large images and PDFs from one machine. A channel keeps its order, so a whole one would hold up what is clicked
 * after it. In parts, only those already asked for are ahead of the click.
 */
export function createFileParts(d: {
  read: ReadFileChunk;
  /** A part has come: who waits for the file can go on waiting. */
  progress(path: string): void;
  /** How much of a file is here. Null: nothing is known of it any more. */
  loaded(path: string, bytes: { loaded: number; size: number } | null): void;
  done(message: FileContent): void;
  /** Reading it whole always answers, also with why it can't be read. */
  whole(path: string, auto: boolean): void;
  now?(): number;
}) {
  const now = d.now ?? (() => performance.now());
  /** What a person opened goes first, and of that what was opened last, at the end. */
  let loads: Load[] = [];
  let shown: ReadonlySet<string> = new Set();
  /** What the machine serves at once. */
  let atOnce = 0;
  /** What the line carries in time. */
  let fits = 1;
  let asked = 0;
  /** Files whose first part has not come. `gone`: its tab was closed meanwhile. */
  const opened = new Map<string, Asked & { at: number; gone: boolean }>();
  /** Files that could not come in parts, until one whole read has: one that is written again and again never would. */
  const unsettled = new Set<string>();
  /** No longer wanted, or done. */
  const leave = (load: Load) => {
    loads = loads.filter((one) => one !== load);
    d.loaded(load.message.doc.path, null);
  };
  const report = ({ message, loaded, first }: Load) =>
    d.loaded(message.doc.path, { loaded, size: first.size });

  function arrived(since: number, among: number) {
    const took = now() - since;
    const carries = Math.floor((ON_THE_LINE_MS * among) / Math.max(1, took));
    // One part alone takes as long over a long way as on a slow line. Two together show which it is.
    const least = among === 1 && took <= ON_THE_LINE_MS ? 2 : 1;
    fits = Math.max(least, carries);
  }
  function readWhole(path: string, { clicked }: Asked) {
    unsettled.add(path);
    d.whole(path, !clicked);
  }

  async function fetch(load: Load, part: number): Promise<void> {
    const { path } = load.message.doc;
    const { version, size } = load.first;
    asked += 1;
    const among = asked;
    const since = now();
    const answer = await d
      .read({ path, offset: part * DOWNLOAD_CHUNK_BYTES, version })
      .catch(() => null);
    asked -= 1;
    if (answer?.ok) arrived(since, among);
    if (loads.includes(load)) {
      const base64 = answer?.ok && answer.version === version ? answer.base64 : '';
      if (typeof base64 === 'string' && base64.length === lengthOf(size, part)) {
        load.parts[part] = base64;
        load.missing -= 1;
        load.loaded += bytesIn(size, part);
        d.progress(path);
        report(load);
        finish(load);
      } else {
        leave(load);
        readWhole(path, load);
      }
    }
    fill();
  }
  function finish(load: Load) {
    if (load.missing) return;
    leave(load);
    const { first: _, ...message } = load.message;
    d.done({ ...message, doc: joined(message.doc, load.parts, load.first.size) });
  }
  function fill() {
    while (asked < Math.min(atOnce, fits)) {
      const waiting = loads.filter((one) => one.next < one.parts.length);
      const load = waiting.findLast((one) => one.clicked) ?? waiting.at(-1);
      if (!load) return;
      void fetch(load, load.next++);
    }
  }

  return {
    /** What the machine says it serves at once. */
    allow(count: unknown) {
      const serves = typeof count === 'number' && Number.isSafeInteger(count) && count > 0;
      atOnce = serves ? Math.min(count, FILE_PARTS_AT_ONCE) : 0;
    },
    /** The person opens this file, or with `auto` the app reads it again. True when it may come in parts. */
    opens(path: string, auto = false): boolean {
      if (!atOnce || !comesInParts(path) || unsettled.has(path)) return false;
      const asking = opened.get(path);
      const waits = asking?.gone ? undefined : asking;
      const before = waits ?? loads.find((one) => one.message.doc.path === path);
      opened.set(path, {
        clicked: !auto || before?.clicked === true,
        replaces: auto || before?.replaces === true,
        at: waits?.at ?? now(),
        gone: false,
      });
      return true;
    },
    /** False for an answer that is complete. */
    take(message: FileContent): boolean {
      const { path } = message.doc;
      const before = loads.find((one) => one.message.doc.path === path);
      const { first } = message;
      if (message.requestId !== undefined) return false;
      const asking = opened.get(path);
      opened.delete(path);
      if (before) leave(before);
      if (!first) {
        unsettled.delete(path);
        return false;
      }
      // Asked for before the whole file was, which is on its way.
      if (asking?.gone || unsettled.has(path)) return true;
      const how: Asked = {
        clicked: asking?.clicked === true || before?.clicked === true,
        replaces: asking?.replaces === true || before?.replaces === true,
      };
      const same = before?.first.version === first.version;
      if (!usable(first) || (before && !same)) {
        readWhole(path, how);
        return true;
      }
      // Opened again while it loads, it goes on where it was.
      if (before && same) {
        loads.push(Object.assign(before, how));
        report(before);
      } else {
        const parts = Array<string>(Math.ceil(first.size / DOWNLOAD_CHUNK_BYTES)).fill('');
        parts[0] = first.base64;
        const loaded = bytesIn(first.size, 0);
        const load = { ...how, message, first, parts, loaded, next: 1, missing: parts.length - 1 };
        loads.push(load);
        report(load);
        finish(load);
      }
      if (asking) arrived(asking.at, asked + 1);
      d.progress(path);
      fill();
      return true;
    },
    /** The files with a tab on screen. One that had a tab and has none now is no longer read. */
    tabs(files: readonly string[]) {
      const now = new Set(files);
      const closed = (path: string) => shown.has(path) && !now.has(path);
      for (const load of loads.filter((one) => !one.replaces && closed(one.message.doc.path)))
        leave(load);
      for (const [path, asking] of opened) if (!asking.replaces && closed(path)) asking.gone = true;
      for (const path of unsettled) if (closed(path)) unsettled.delete(path);
      shown = now;
    },
    /** The connection is gone. On the next one the app asks for the file again. */
    clear() {
      for (const load of loads) leave(load);
      opened.clear();
      unsettled.clear();
      fits = 1;
      shown = new Set();
      atOnce = 0;
    },
  };
}
