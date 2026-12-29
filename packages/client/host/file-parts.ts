import {
  DOWNLOAD_CHUNK_BYTES,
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
type Load = {
  message: FileContent;
  first: FirstPart;
  /** In base64. A part's length divides by three, so they join as they are. */
  parts: string[];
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
  Number.isSafeInteger(size) &&
  size > 0 &&
  size <= MAX_PDF_BYTES &&
  base64.length === lengthOf(size, 0);
/** In base64, of the part with this number. */
const lengthOf = (size: number, part: number) =>
  Math.ceil(Math.min(DOWNLOAD_CHUNK_BYTES, size - part * DOWNLOAD_CHUNK_BYTES) / 3) * 4;

/**
 * Large images and PDFs from one machine. A channel keeps its order, so a whole one would hold up what is clicked
 * after it. In parts, only those already asked for are ahead of the click.
 */
export function createFileParts(d: {
  read: ReadFileChunk;
  /** A part has come: who waits for the file can go on waiting. */
  progress(path: string): void;
  done(message: FileContent): void;
  /** Reading it whole always answers, also with why it can't be read. */
  whole(path: string): void;
  now?(): number;
}) {
  const now = d.now ?? (() => performance.now());
  /** The file opened last is at the end, and goes first. */
  let loads: Load[] = [];
  let shown: ReadonlySet<string> = new Set();
  /** What the machine serves at once. */
  let atOnce = 0;
  /** What the line carries in time. */
  let fits = 1;
  let asked = 0;
  /** When a file was asked for whose first part has not come. */
  const opened = new Map<string, number>();
  /** No longer wanted, or done. */
  const leave = (load: Load) => {
    loads = loads.filter((one) => one !== load);
  };

  function arrived(since: number, among: number) {
    fits = Math.max(1, Math.floor((ON_THE_LINE_MS * among) / Math.max(1, now() - since)));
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
      if (base64.length === lengthOf(size, part)) {
        load.parts[part] = base64;
        load.missing -= 1;
        d.progress(path);
        finish(load);
      } else {
        leave(load);
        d.whole(path);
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
      const load = loads.findLast((one) => one.next < one.parts.length);
      if (!load) return;
      void fetch(load, load.next++);
    }
  }

  return {
    /** What the machine says it serves at once. */
    allow(count: unknown) {
      atOnce = typeof count === 'number' && Number.isSafeInteger(count) && count > 0 ? count : 0;
    },
    /** The person or the app opens this file. True when it may come in parts. */
    opens(path: string): boolean {
      if (!atOnce || !comesInParts(path)) return false;
      opened.set(path, now());
      return true;
    },
    /** False for an answer that is complete. */
    take(message: FileContent): boolean {
      const { path } = message.doc;
      const before = loads.find((one) => one.message.doc.path === path);
      const { first } = message;
      if (message.requestId !== undefined) return false;
      const since = opened.get(path);
      opened.delete(path);
      if (before) leave(before);
      if (!first) return false;
      if (!usable(first)) {
        d.whole(path);
        return true;
      }
      // Opened again while it loads, it goes on where it was.
      if (before?.first.version === first.version) loads.push(before);
      else {
        const parts = Array<string>(Math.ceil(first.size / DOWNLOAD_CHUNK_BYTES)).fill('');
        parts[0] = first.base64;
        const load = { message, first, parts, next: 1, missing: parts.length - 1 };
        loads.push(load);
        finish(load);
      }
      if (since !== undefined) arrived(since, asked + 1);
      d.progress(path);
      fill();
      return true;
    },
    /** The files with a tab on screen. One that had a tab and has none now is no longer read. */
    tabs(files: readonly string[]) {
      const now = new Set(files);
      loads = loads.filter(({ message: { doc } }) => !shown.has(doc.path) || now.has(doc.path));
      shown = now;
    },
    /** The connection is gone. On the next one the app asks for the file again. */
    clear() {
      loads = [];
      opened.clear();
      fits = 1;
      shown = new Set();
      atOnce = 0;
    },
  };
}
