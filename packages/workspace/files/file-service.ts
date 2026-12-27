import { isUtf8 } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { renameWithSharingRetry } from '../atomic-write';
import { isGoldenPath, langFromPath, langFromPathAndText } from '../lang';
import type { DiffBase, DiffScope, DirEntryDTO, FileContentDTO, FileDiffDTO } from '../protocol';
import { endWait, inTurn, moveNew, TakenError, waitingIn } from '../workbench/place-new';
import { isBinary } from './content-search';
import { FILE_GONE } from './file-gone';
import { imageMime, mediaKindForPath, pdfKindForPath } from './media-kind';
import { isOnItsWay } from './on-its-way';
import { type Opener, openRegular, openResolved, readRegular } from './open-regular';
import { isInsideRoot, validateWrite, type WriteOptions, type WriteResult } from './path-guard';
import { placeOf, stillAt } from './place';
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

export interface ListedDir {
  entries: DirEntryDTO[];
  /** It holds a repository of its own. */
  isRepo: boolean;
}
/** Null when the folder can't be read. */
export const readDir = async (absPath: string): Promise<DirEntryDTO[] | null> =>
  (await listDir(absPath))?.entries ?? null;

export async function listDir(absPath: string): Promise<ListedDir | null> {
  try {
    const ents = await fs.promises.readdir(absPath, { withFileTypes: true });
    const mapped: DirEntryDTO[] = ents
      .filter((e) => !IGNORED.has(e.name) && !isOnItsWay(e.name))
      .map((e) => ({ name: e.name, kind: (e.isDirectory() ? 'dir' : 'file') as 'dir' | 'file' }));
    return { entries: sortEntries(mapped), isRepo: ents.some((e) => e.name === '.git') };
  } catch {
    return null;
  }
}

/** `open`: how the file is opened, for a reader who may not have every file. */
export async function readFile(
  absPath: string,
  cap = MAX_BYTES,
  open: Opener = openRegular,
): Promise<FileContentDTO> {
  const language = langFromPath(absPath);
  try {
    if (mediaKindForPath(absPath) === 'image') {
      const buf = await readRegular(absPath, MAX_IMAGE_BYTES, open);
      if (typeof buf === 'number') {
        const mb = (buf / (1024 * 1024)).toFixed(1);
        return {
          path: absPath,
          content: '',
          language,
          truncated: false,
          binary: true,
          error: `Image too large to preview (${mb} MB)`,
        };
      }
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
        image: { mime, dataUrl, bytes: buf.length },
      };
    }
    if (pdfKindForPath(absPath)) {
      const buf = await readRegular(absPath, MAX_PDF_BYTES, open);
      if (typeof buf === 'number') {
        const mb = (buf / (1024 * 1024)).toFixed(1);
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
      const dataUrl = `data:application/pdf;base64,${buf.toString('base64')}`;
      return {
        path: absPath,
        content: '',
        language,
        truncated: false,
        binary: true,
        pdf: { dataUrl, bytes: buf.length },
      };
    }
    const { buf, truncated, tail } = await readBounded(absPath, cap, language === 'log', open);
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
  open: Opener,
): Promise<{ buf: Buffer; truncated: boolean; tail: boolean }> {
  const fh = await open(absPath);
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

/** Refusal when the target's current content isn't `expected`; null when it matches. Content that is already
 *  there counts as written: an engine that restarts can save it and lose the answer. Uncapped
 *  and decoded exactly as `readFile` decodes, so a >2 MB or BOM-led file compares whole. */
async function compareOnDisk(
  target: string,
  expected: string,
  content: string,
): Promise<WriteResult | null> {
  let onDisk: string;
  try {
    onDisk = (await readRegular(target)).toString('utf8');
  } catch (e: unknown) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { ok: false, conflict: 'deleted', error: 'The file was deleted on disk.' };
    }
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  if (onDisk === expected) return null;
  if (onDisk === content) return { ok: true, path: target };
  return { ok: false, conflict: 'changed', error: 'The file changed on disk.' };
}

/** IPC trust boundary for `writeFile`'s options: `undefined` → `{}`; a plain object whose
 *  `expected` is absent or a string → `{expected?}` (other keys ignored); anything else → null. */
export function parseWriteOptions(raw: unknown): WriteOptions | null {
  if (raw === undefined) return {};
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { expected } = raw as { expected?: unknown };
  if (expected === undefined) return {};
  return typeof expected === 'string' || expected === null ? { expected } : null;
}

export function writableFileHash(doc: FileContentDTO): string | undefined {
  return doc.error || doc.binary || doc.truncated || doc.readOnlyReason
    ? undefined
    : createHash('sha256').update(doc.content, 'utf8').digest('hex');
}

async function versionConflict(
  target: string,
  expected: string | null,
  wanted: string,
): Promise<WriteResult | null> {
  const before = fs.lstatSync(target, { bigint: true, throwIfNoEntry: false });
  const doc = await readFile(target, undefined, async (file) => {
    const opened = await openResolved(file);
    if (!opened) throw new Error('The file changed on disk.');
    return opened;
  });
  const after = fs.lstatSync(target, { bigint: true, throwIfNoEntry: false });
  if (
    before?.dev !== after?.dev ||
    before?.ino !== after?.ino ||
    before?.ctimeNs !== after?.ctimeNs ||
    before?.mtimeNs !== after?.mtimeNs ||
    before?.size !== after?.size
  )
    return { ok: false, conflict: 'changed', error: 'The file changed while it was being read.' };
  const hash = writableFileHash(doc);
  if (expected === null && doc.error === FILE_GONE) return null;
  if (doc.error === FILE_GONE)
    return {
      ok: false,
      conflict: 'deleted',
      error: 'The file was deleted on disk.',
      currentHash: null,
    };
  if (hash === undefined)
    return { ok: false, conflict: 'changed', error: 'This file cannot be saved as text.' };
  if (hash === wanted) return { ok: true, path: target, hash };
  if (hash === expected) return null;
  return { ok: false, conflict: 'changed', error: 'The file changed on disk.', currentHash: hash };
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
 * root check). `validateWrite` itself is never weakened. See packages/workspace/files/read-grants.ts.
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
  remote?: { expected: string | null; stillAllowed(): Promise<boolean> },
): Promise<WriteResult> {
  if (remote && Buffer.byteLength(content, 'utf8') > MAX_BYTES)
    return { ok: false, error: 'This file is too large to save as text.' };
  if (remote && isBinary(Buffer.from(content, 'utf8')))
    return { ok: false, error: 'Binary content cannot be saved as text.' };
  const wanted = remote ? createHash('sha256').update(content, 'utf8').digest('hex') : '';
  const verdict = validateWrite(absPath, roots);
  let target: string;
  if (verdict.ok) {
    target = verdict.path;
  } else {
    // Root containment rejected — fall back to the read-grant allowance. Resolve the
    // CURRENT real path and check it against the grants the host recorded on read.
    const real = placeOf(absPath);
    if (real === null || !(await grants?.has(real))) return verdict; // neither rooted nor granted — original reason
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
  const dir = path.dirname(target);
  const leadsThere = () => stillAt(target, () => placeOf(absPath));
  const rootOf = (file: string) =>
    roots.map(placeOf).find((root) => root !== null && isInsideRoot(file, root));
  const place = async (): Promise<WriteResult> => {
    const tmp = remote
      ? waitingIn(dir)
      : path.join(dir, `.${path.basename(target)}.${process.pid}.${randomUUID()}.tmp`);
    let ownsTemp = false;
    try {
      if (remote) {
        if (!(await remote.stillAllowed()))
          return { ok: false, error: 'You can no longer save this file.' };
        const conflict = await versionConflict(target, remote.expected, wanted);
        if (conflict) return conflict;
      } else if (typeof opts?.expected === 'string') {
        const settled = await compareOnDisk(target, opts.expected, content);
        if (settled) return settled;
      }
      // A read-only target is refused before any temp file exists; see user-file-replace.ts.
      const replace = await checkReplaceable(target);
      if (!replace.ok) return replace;
      // Overwrite of a buffer whose folder was deleted under it. Rooted writes only: validateWrite
      // proved the whole path inside a root; a read grant is one exact file, never its folders.
      // And only below a root that still exists — a recursive mkdir would otherwise recreate a
      // deleted root and every missing ancestor above it, outside every root.
      if (!remote && verdict.ok && !fs.statSync(dir, { throwIfNoEntry: false })) {
        const root = rootOf(target);
        if (!root || !fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
          return { ok: false, error: `The workspace folder no longer exists: ${root ?? absPath}` };
        }
        await fs.promises.mkdir(dir, { recursive: true });
      }
      const moved = {
        ok: false as const,
        error: 'A folder was changed meanwhile, so the file was not saved. Try again.',
      };
      if (!stillAt(target)) return moved;
      const staged = await fs.promises.open(tmp, 'wx');
      ownsTemp = true;
      try {
        // Asked of the empty file: the text never goes to a folder that took this one's place.
        if (!stillAt(tmp)) return moved;
        await staged.writeFile(content, 'utf8');
      } finally {
        await staged.close();
      }
      if (replace.original) await applyReplacedMode(tmp, replace.original);
      if (remote) {
        const lost = { ok: false as const, error: 'You can no longer save this file.' };
        const refusal = async (): Promise<WriteResult | null> => {
          if (!(await remote.stillAllowed()) || !leadsThere()) return lost;
          const conflict = await versionConflict(target, remote.expected, wanted);
          if (conflict) return conflict;
          return leadsThere() ? null : lost;
        };
        let settled: WriteResult | null = null;
        // A held file is tried again, and access or the file may have changed while it waited.
        await renameWithSharingRetry(tmp, target, async () => {
          settled = await refusal();
          if (settled) return;
          if (remote.expected !== null) return fs.renameSync(tmp, target);
          try {
            await moveNew(tmp, target, { hidden: true });
          } catch (error) {
            if (!(error instanceof TakenError)) throw error;
            settled = !(await remote.stillAllowed())
              ? lost
              : ((await versionConflict(target, null, wanted)) ?? {
                  ok: false,
                  conflict: 'changed',
                  error: 'The file changed on disk.',
                });
          }
        });
        return settled ?? { ok: true, path: target, hash: wanted };
      }
      let gone = false;
      await renameWithSharingRetry(tmp, target, async () => {
        gone = !leadsThere() || !stillAt(tmp);
        if (!gone) fs.renameSync(tmp, target);
      });
      return gone ? moved : { ok: true, path: target };
    } catch (e: unknown) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    } finally {
      // A refusal after staging must not leave the caller's bytes behind.
      if (ownsTemp) await fs.promises.rm(tmp, { force: true }).catch(() => {});
      endWait(tmp);
    }
  };
  if (!remote) return place();
  try {
    if (!(await fs.promises.stat(dir).catch(() => null))?.isDirectory()) {
      if (remote.expected !== null)
        return {
          ok: false,
          conflict: 'deleted',
          currentHash: null,
          error: 'The file was deleted on disk.',
        };
      const root = rootOf(target);
      if (!verdict.ok || !root || !(await fs.promises.stat(root).catch(() => null))?.isDirectory())
        return { ok: false, error: 'The workspace folder no longer exists.' };
      if (!(await remote.stillAllowed()) || !leadsThere())
        return { ok: false, error: 'You can no longer save this file.' };
      await fs.promises.mkdir(dir, { recursive: true });
      if (!leadsThere()) return { ok: false, error: 'You can no longer save this file.' };
    }
    return await inTurn(dir, place);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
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
  open?: Opener,
): Promise<Buffer | null | typeof IMAGE_OVER_CAP> {
  try {
    const image = await readRegular(absPath, MAX_IMAGE_BYTES, open);
    return typeof image === 'number' ? IMAGE_OVER_CAP : image;
  } catch {
    return null;
  }
}

export async function readDiff(
  absPath: string,
  gitShow: (p: string, ref: DiffBase) => Promise<string | Unmerged>,
  gitShowBuffer?: (p: string, ref: DiffBase) => Promise<Buffer | null | Unmerged>,
  scope: DiffScope = {},
  open?: Opener,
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
    const workBuf =
      side === 'index' ? await gitShowBuffer(absPath, 'index') : await readWorkImage(absPath, open);
    const headBuf = await gitShowBuffer(absPath, base);
    if (isUnmerged(workBuf) || isUnmerged(headBuf)) return conflicted;
    return buildImageDiff(absPath, workBuf, headBuf);
  }

  let work = '';
  let binary = false;
  if (side === 'index') {
    const staged = await gitShow(absPath, 'index');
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
      const buf = await readRegular(absPath, MAX_BYTES, open);
      if (typeof buf === 'number')
        return { path: absPath, head: '', work: '', binary: false, oversize: { bytes: buf } };
      if (isBinary(buf)) binary = true;
      else work = buf.toString('utf8');
    } catch {
      /* file may be deleted in the working tree */
    }
  }
  const headRead = await gitShow(absPath, base);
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
  open?: Opener,
): Promise<FileDiffDTO> {
  try {
    return await readDiff(absPath, gitShow, gitShowBuffer, scope, open);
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

/** CRLF→LF for DISPLAY only, never a write path. Shared with packages/workspace/source-control/head-blob.ts. */
export const toLf = (s: string): string => s.replace(/\r\n/g, '\n');
