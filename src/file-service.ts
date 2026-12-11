import { isUtf8 } from 'node:buffer';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { isBinary } from './content-search';
import { isGoldenPath, langFromPath, langFromPathAndText } from './lang';
import { imageMime, mediaKindForPath, pdfKindForPath } from './media-kind';
import {
  isInsideRoot,
  realPathLeaf,
  validateWrite,
  type WriteOptions,
  type WriteResult,
} from './path-guard';
import type { DiffBase, DiffScope, DirEntryDTO, FileContentDTO, FileDiffDTO } from './protocol';
import type { GrantStore } from './read-grants';
import { applyReplacedMode, checkReplaceable } from './user-file-replace';

export { isBinary, langFromPath };

// Explorer tree ignore set — mirrors VS Code's default `files.exclude`: hide only VCS/OS
// metadata, show everything else (dist/out/node_modules), each read lazily per dir on expand.
const IGNORED = new Set(['.git', '.svn', '.hg', '.DS_Store', 'Thumbs.db']);
/** Text-file ceiling shared by readDiff and the editor's HEAD-blob read — the two must agree,
 *  or the editor would mark a file Review refuses to diff. */
export const MAX_BYTES = 2 * 1024 * 1024;

/** Hard cap for image previews: files larger than this return an error notice instead
 *  of a potentially giant base64 payload. */
export const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

/** Hard cap for PDF previews. Bounds the base64 IPC payload (a PDF is delivered as a
 *  data URL just like an image); over-cap returns the error notice, no data URL. */
const MAX_PDF_BYTES = 50 * 1024 * 1024;

export function sortEntries(entries: DirEntryDTO[]): DirEntryDTO[] {
  return [...entries].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
    return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
  });
}

export async function readDir(absPath: string): Promise<DirEntryDTO[]> {
  try {
    const ents = await fs.promises.readdir(absPath, { withFileTypes: true });
    const mapped: DirEntryDTO[] = ents
      .filter((e) => !IGNORED.has(e.name))
      .map((e) => ({ name: e.name, kind: (e.isDirectory() ? 'dir' : 'file') as 'dir' | 'file' }));
    return sortEntries(mapped);
  } catch {
    return [];
  }
}

export async function readFile(absPath: string, cap = MAX_BYTES): Promise<FileContentDTO> {
  const language = langFromPath(absPath);
  try {
    if (mediaKindForPath(absPath) === 'image') {
      const stat = await fs.promises.stat(absPath);
      const bytes = stat.size;
      if (bytes > MAX_IMAGE_BYTES) {
        const mb = (bytes / (1024 * 1024)).toFixed(1);
        return {
          path: absPath,
          content: '',
          language,
          truncated: false,
          binary: true,
          error: `Image too large to preview (${mb} MB)`,
        };
      }
      const buf = await fs.promises.readFile(absPath);
      const dot = absPath.lastIndexOf('.');
      const ext = dot >= 0 ? absPath.slice(dot) : '';
      const mime = imageMime(ext);
      const dataUrl = `data:${mime};base64,${buf.toString('base64')}`;
      return {
        path: absPath,
        content: '',
        language,
        truncated: false,
        binary: true,
        image: { mime, dataUrl, bytes },
      };
    }
    if (pdfKindForPath(absPath)) {
      const stat = await fs.promises.stat(absPath);
      const bytes = stat.size;
      if (bytes > MAX_PDF_BYTES) {
        const mb = (bytes / (1024 * 1024)).toFixed(1);
        const limitMb = Math.round(MAX_PDF_BYTES / (1024 * 1024));
        return {
          path: absPath,
          content: '',
          language,
          truncated: false,
          binary: true,
          error: `PDF too large to preview (${mb} MB; the in-app viewer limit is ${limitMb} MB). Open it in your system PDF app instead.`,
        };
      }
      const buf = await fs.promises.readFile(absPath);
      const dataUrl = `data:application/pdf;base64,${buf.toString('base64')}`;
      return {
        path: absPath,
        content: '',
        language,
        truncated: false,
        binary: true,
        pdf: { dataUrl, bytes },
      };
    }
    const { buf, truncated, tail } = await readBounded(absPath, cap, language === 'log');
    if (isBinary(buf))
      return { path: absPath, content: '', language, truncated: false, binary: true };
    const textLanguage =
      language === 'plaintext'
        ? langFromPathAndText(absPath, buf.subarray(0, 1024).toString('utf8'))
        : language;
    if (truncated) {
      return {
        path: absPath,
        content: buf.toString('utf8'),
        language: textLanguage,
        truncated: true,
        binary: false,
        ...(tail ? { window: 'tail' as const } : {}),
      };
    }
    const readOnlyReason = !isUtf8(buf)
      ? 'invalid-utf8'
      : isGoldenPath(absPath) && rewritesEol(buf)
        ? 'mixed-eol'
        : undefined;
    return {
      path: absPath,
      content: buf.toString('utf8'),
      language: textLanguage,
      truncated: false,
      binary: false,
      ...(readOnlyReason ? { readOnlyReason } : {}),
    };
  } catch (e) {
    // A file gone since it was listed (a quick-open pick off a stale list) says so, rather than
    // reading as a permissions or I/O failure.
    const code = (e as NodeJS.ErrnoException).code;
    const gone = code === 'ENOENT' || code === 'ENOTDIR';
    return {
      path: absPath,
      content: '',
      language,
      truncated: false,
      binary: false,
      error: gone ? FILE_GONE : 'File could not be read.',
    };
  }
}

export const FILE_GONE = 'This file no longer exists. It was moved or deleted.';

/**
 * A text file's bytes, never more than `cap` of them kept and never more than `cap + 1` read: the
 * size is decided by what the handle returns, not by an earlier stat a growing file has outrun.
 * Over the cap, `tail` keeps the last `cap` bytes from the first whole line instead of the head.
 * See spec 2026-10-08-language-support §2.5.
 */
async function readBounded(
  absPath: string,
  cap: number,
  tail: boolean,
): Promise<{ buf: Buffer; truncated: boolean; tail: boolean }> {
  const fh = await fs.promises.open(absPath, 'r');
  try {
    // Sized from the stat plus one sentinel byte: filling it means the file is longer than the
    // stat said, so it is read again against the cap rather than trusted.
    const hint = Math.min((await fh.stat()).size, cap) + 1;
    let head = Buffer.allocUnsafe(hint);
    let bytesRead = (await fh.read(head, 0, hint, 0)).bytesRead;
    if (bytesRead === hint && hint <= cap) {
      head = Buffer.allocUnsafe(cap + 1);
      bytesRead = (await fh.read(head, 0, cap + 1, 0)).bytesRead;
    }
    if (bytesRead <= cap)
      return { buf: head.subarray(0, bytesRead), truncated: false, tail: false };
    if (!tail) return { buf: head.subarray(0, cap), truncated: true, tail: false };
    // One byte before the window says whether the window already starts on a whole line.
    const { size } = await fh.stat();
    const window = Buffer.allocUnsafe(cap + 1);
    const got = (await fh.read(window, 0, cap + 1, Math.max(0, size - cap - 1))).bytesRead;
    const read = window.subarray(0, got);
    const body = read[0] === 0x0a ? read.subarray(1) : fromFirstWholeLine(read.subarray(1));
    return { buf: body, truncated: true, tail: true };
  } finally {
    await fh.close();
  }
}

/** The window starts mid-line: drop the partial line (a split CRLF or UTF-8 sequence with it).
 *  With no newline at all, only a split character's continuation bytes go. */
function fromFirstWholeLine(buf: Buffer): Buffer {
  const nl = buf.indexOf(0x0a);
  if (nl !== -1) return buf.subarray(nl + 1);
  let i = 0;
  while (i < 3 && i < buf.length && (buf[i] & 0xc0) === 0x80) i++;
  return buf.subarray(i);
}

/** Whether Monaco's buffer would change this text's line endings on load: more than one kind of
 *  EOL (it normalises to the majority) or any lone CR (always read as a line break). */
function rewritesEol(buf: Uint8Array): boolean {
  let crlf = false;
  let lf = false;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 0x0d) {
      if (buf[i + 1] !== 0x0a) return true;
      crlf = true;
      i++;
    } else if (buf[i] === 0x0a) lf = true;
  }
  return crlf && lf;
}

/** Refusal when the target's current content isn't `expected`; null when it matches. Uncapped
 *  and decoded exactly as `readFile` decodes, so a >2 MB or BOM-led file compares whole. */
async function compareOnDisk(target: string, expected: string): Promise<WriteResult | null> {
  let onDisk: string;
  try {
    onDisk = (await fs.promises.readFile(target)).toString('utf8');
  } catch (e: unknown) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { ok: false, conflict: 'deleted', error: 'The file was deleted on disk.' };
    }
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  return onDisk === expected
    ? null
    : { ok: false, conflict: 'changed', error: 'The file changed on disk.' };
}

/** IPC trust boundary for `writeFile`'s options: `undefined` → `{}`; a plain object whose
 *  `expected` is absent or a string → `{expected?}` (other keys ignored); anything else → null. */
export function parseWriteOptions(raw: unknown): WriteOptions | null {
  if (raw === undefined) return {};
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { expected } = raw as { expected?: unknown };
  if (expected === undefined) return {};
  return typeof expected === 'string' ? { expected } : null;
}

/**
 * Write `content` to `absPath`, but ONLY after the path-guard confirms it stays
 * inside one of the open workspace `roots` (see path-guard.ts for the rules). The
 * renderer can request any path, so this is the trust boundary: a path that escapes
 * the workspace (via `..`, an absolute path outside a root, or a symlink) is
 * rejected and NOTHING is written.
 *
 * The write itself is atomic: content goes to a temp file in the same directory,
 * which is then renamed over the target. A failure mid-write (permission denied,
 * disk full) leaves the original file intact and surfaces the error to the caller,
 * so the renderer can keep the buffer dirty rather than falsely clearing it.
 *
 * A write is permitted when EITHER `validateWrite` passes against `roots`, OR (K2)
 * the canonical real path of the target is a recorded read-grant — a file the host
 * itself served via `readFile`, which can legitimately live outside every root
 * (go-to-definition targets, out-of-root recents). The grant branch still rejects a
 * directory and still re-canonicalizes the CURRENT real path at write time (so a
 * post-read symlink swap can't redirect the write — it just fails closed back to the
 * root check). `validateWrite` itself is never weakened. See src/read-grants.ts.
 *
 * `opts.expected` (auto-save) adds a compare-before-write that runs only AFTER the target is
 * confined, so a rejected path answers exactly as it would without it. See
 * docs/specs/archive/2026-09-28-auto-save.md §3.
 */
export async function writeFile(
  absPath: string,
  content: string,
  roots: readonly string[],
  grants?: GrantStore,
  opts?: WriteOptions,
): Promise<WriteResult> {
  const verdict = validateWrite(absPath, roots);
  let target: string;
  if (verdict.ok) {
    target = verdict.path;
  } else {
    // Root containment rejected — fall back to the read-grant allowance. Resolve the
    // CURRENT real path and check it against the grants the host recorded on read.
    const real = realPathLeaf(path.resolve(absPath));
    if (!grants?.has(real)) return verdict; // neither rooted nor granted — original reason
    // A grant is an exact FILE; never clobber a directory even on this branch.
    try {
      if (fs.statSync(real).isDirectory()) {
        return { ok: false, error: `Refusing to write over a directory: ${absPath}` };
      }
    } catch {
      /* missing target — a granted file that's since been deleted; the write recreates it */
    }
    target = real;
  }
  if (opts?.expected !== undefined) {
    const refused = await compareOnDisk(target, opts.expected);
    if (refused) return refused;
  }
  const dir = path.dirname(target);
  // Same-directory temp so the final rename is atomic (same filesystem/volume).
  const tmp = path.join(dir, `.${path.basename(target)}.${process.pid}.${Date.now()}.tmp`);
  try {
    // A read-only target is refused before any temp file exists; see user-file-replace.ts.
    const replace = await checkReplaceable(target);
    if (!replace.ok) return replace;
    // Overwrite of a buffer whose folder was deleted under it. Rooted writes only: validateWrite
    // proved the whole path inside a root; a read grant is one exact file, never its folders.
    // And only below a root that still exists — a recursive mkdir would otherwise recreate a
    // deleted root and every missing ancestor above it, outside every root.
    if (verdict.ok && !fs.statSync(dir, { throwIfNoEntry: false })) {
      const root = roots.find((r) => isInsideRoot(target, r));
      if (!root || !fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
        return { ok: false, error: `The workspace folder no longer exists: ${root ?? absPath}` };
      }
      await fs.promises.mkdir(dir, { recursive: true });
    }
    await fs.promises.writeFile(tmp, content, 'utf8');
    if (replace.original) await applyReplacedMode(tmp, replace.original);
    await fs.promises.rename(tmp, target);
    return { ok: true, path: target };
  } catch (e: unknown) {
    // Best-effort cleanup of the temp file; never let cleanup mask the real error.
    await fs.promises.rm(tmp, { force: true }).catch(() => {});
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export const IMAGE_OVER_CAP = Symbol('image-over-cap');

export function buildImageNotice(
  absPath: string,
  status: NonNullable<FileDiffDTO['image']>['status'],
  overCap = false,
): FileDiffDTO {
  return {
    path: absPath,
    head: '',
    work: '',
    binary: true,
    image: overCap ? { status, overCap } : { status },
  };
}

/** Build the image side of a diff (or the text side as before). Pure over its inputs
 *  so the status/over-cap decision is unit-testable without git or the filesystem. */
export function buildImageDiff(
  absPath: string,
  workBuf: Buffer | null | typeof IMAGE_OVER_CAP,
  headBuf: Buffer | null | typeof IMAGE_OVER_CAP,
): FileDiffDTO {
  if (workBuf === IMAGE_OVER_CAP || headBuf === IMAGE_OVER_CAP)
    return buildImageNotice(absPath, 'modified', true);
  const dot = absPath.lastIndexOf('.');
  const mime = imageMime(dot >= 0 ? absPath.slice(dot) : '');
  const toData = (buf: Buffer) => `data:${mime};base64,${buf.toString('base64')}`;

  const workOver = workBuf != null && workBuf.length > MAX_IMAGE_BYTES;
  const headOver = headBuf != null && headBuf.length > MAX_IMAGE_BYTES;
  // Either side over the cap ⇒ degrade to the plain "no preview" notice (never a
  // misleading one-sided diff). binary:true keeps non-image consumers unaffected.
  if (workOver || headOver) return buildImageNotice(absPath, 'modified', true);

  const work = workBuf ? { dataUrl: toData(workBuf), bytes: workBuf.length } : undefined;
  const head = headBuf ? { dataUrl: toData(headBuf), bytes: headBuf.length } : undefined;
  // Status is derived from which sides exist — the renderer never re-derives it.
  const status: 'modified' | 'added' | 'deleted' = !head ? 'added' : !work ? 'deleted' : 'modified';
  return { path: absPath, head: '', work: '', binary: true, image: { head, work, status } };
}

/** An UNMERGED path, which a blob read reports instead of text/bytes. A conflict leaves no
 *  stage-0 index entry, and an empty read is otherwise indistinguishable from an empty blob —
 *  which renders the whole file as deleted. */
export const UNMERGED = { unmerged: true } as const;
export type Unmerged = typeof UNMERGED;
const isUnmerged = (v: unknown): v is Unmerged =>
  typeof v === 'object' && v !== null && 'unmerged' in v;

// Stat first: buildImageDiff only sees the buffer after it is already allocated.
export async function readWorkImage(
  absPath: string,
): Promise<Buffer | null | typeof IMAGE_OVER_CAP> {
  try {
    if ((await fs.promises.stat(absPath)).size > MAX_IMAGE_BYTES) return IMAGE_OVER_CAP;
    return await fs.promises.readFile(absPath);
  } catch {
    return null;
  }
}

export async function readDiff(
  absPath: string,
  gitShow: (p: string, ref: DiffBase) => Promise<string | Unmerged>,
  gitShowBuffer?: (p: string, ref: DiffBase) => Promise<Buffer | null | Unmerged>,
  scope: DiffScope = {},
): Promise<FileDiffDTO> {
  const base = scope.base ?? 'head';
  const side = scope.side ?? 'worktree';
  const conflicted: FileDiffDTO = {
    path: absPath,
    head: '',
    work: '',
    binary: false,
    unmerged: true,
  };

  if (mediaKindForPath(absPath) === 'image' && gitShowBuffer) {
    // A missing blob on either side is how "added"/"deleted" is expressed, so both reads
    // collapse a failure to null rather than throwing.
    const workBuf =
      side === 'index'
        ? await gitShowBuffer(absPath, 'index').catch(() => null)
        : await readWorkImage(absPath);
    const headBuf = await gitShowBuffer(absPath, base).catch(() => null);
    if (isUnmerged(workBuf) || isUnmerged(headBuf)) return conflicted;
    return buildImageDiff(absPath, workBuf, headBuf);
  }

  let work = '';
  let binary = false;
  if (side === 'index') {
    const staged = await gitShow(absPath, 'index').catch(() => '');
    if (isUnmerged(staged)) return conflicted;
    if (staged.length > MAX_BYTES) {
      return {
        path: absPath,
        head: '',
        work: '',
        binary: false,
        oversize: { bytes: staged.length },
      };
    }
    if (staged.includes('\0')) binary = true;
    else work = staged;
  } else {
    try {
      // Stat before reading so a giant file is flagged without ever allocating its buffer.
      const stat = await fs.promises.stat(absPath);
      if (stat.size > MAX_BYTES) {
        return { path: absPath, head: '', work: '', binary: false, oversize: { bytes: stat.size } };
      }
      const buf = await fs.promises.readFile(absPath);
      if (isBinary(buf)) binary = true;
      else work = buf.toString('utf8');
    } catch {
      /* file may be deleted in the working tree */
    }
  }
  const headRead = await gitShow(absPath, base).catch(() => '');
  if (isUnmerged(headRead)) return conflicted;
  const head = headRead;
  if (head.length > MAX_BYTES) {
    return { path: absPath, head: '', work: '', binary: false, oversize: { bytes: head.length } };
  }
  const headBinary = head.includes('\0');
  const effectiveBinary = binary || headBinary;
  return {
    path: absPath,
    // Normalize CRLF→LF for display only (never a write path): under Windows +
    // core.autocrlf=true the working file is CRLF while `git show` returns LF, so the
    // Monaco diff would otherwise mark every line changed. On-disk EOLs are untouched.
    head: effectiveBinary ? '' : toLf(head),
    work: effectiveBinary ? '' : toLf(work),
    binary: effectiveBinary,
  };
}

/** `readDiff` for the IPC reply: a throw becomes `error` on the DTO, so the tab that asked
 *  always gets an answer instead of waiting on `Loading diff…` forever (spec 2026-09-22 §13 D7). */
export async function readDiffReply(
  absPath: string,
  gitShow: (p: string, ref: DiffBase) => Promise<string | Unmerged>,
  gitShowBuffer: ((p: string, ref: DiffBase) => Promise<Buffer | null | Unmerged>) | undefined,
  scope: DiffScope,
): Promise<FileDiffDTO> {
  try {
    return await readDiff(absPath, gitShow, gitShowBuffer, scope);
  } catch (e) {
    return {
      path: absPath,
      head: '',
      work: '',
      binary: false,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

/** CRLF→LF for DISPLAY only, never a write path. Shared with src/head-blob.ts. */
export const toLf = (s: string): string => s.replace(/\r\n/g, '\n');
