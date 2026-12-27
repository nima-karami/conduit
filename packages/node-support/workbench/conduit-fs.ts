// Host-side FS wiring for the `.conduit/` artifact format. Resolves `.conduit/` at the
// OPENED PROJECT's root (not the Conduit install dir), reads with graceful defaults,
// and writes atomically + surfaces errors. Pure schema/migration lives in
// packages/workspace/projects/conduit-store.ts. See docs/adr/0002-conduit-artifact-format.md.

import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { renameWithSharingRetry } from '@conduit/workspace/atomic-write';
import {
  readReviewNotesArtifact,
  serializeReviewNotesArtifact,
} from '@conduit/workspace/conduit-store';
import { readRegular, readRegularSync } from '@conduit/workspace/open-regular';
import { UNPLACED_FOLDER } from '@conduit/workspace/path-guard';
import { checkEntries, placeOf } from '@conduit/workspace/place';
import {
  type PlanCommentsData,
  restorePlanComments,
  serializePlanComments,
} from '@conduit/workspace/plan-comments';
import { emptyNotesData, type ReviewNotesData } from '@conduit/workspace/review-notes';
import { applyReplacedMode, checkReplaceable } from '@conduit/workspace/user-file-replace';
import { PLAN_SLUG_RE } from '@conduit/workspace/workbench/plan-path';

const CONDUIT_DIR = '.conduit';
/** The review-notes artifact's filename — exported so the notes watcher filters FS events on the
 *  same single source of truth instead of duplicating the literal. */
export const REVIEW_NOTES_FILE_NAME = 'review-notes.json';

/** The `.conduit/` directory for a project (`<projectRoot>/.conduit`). */
export function conduitDir(projectRoot: string): string {
  return path.join(projectRoot, CONDUIT_DIR);
}

/** A path inside a project's `.conduit/` (e.g. `conduitPath(root, 'specs', 'card-1.md')`). */
export function conduitPath(projectRoot: string, ...parts: string[]): string {
  return path.join(conduitDir(projectRoot), ...parts);
}

function reviewNotesPath(projectRoot: string): string {
  return conduitPath(projectRoot, REVIEW_NOTES_FILE_NAME);
}

/** Far above any real one. They are read at once and parsed whole, so a larger one would hold up everything else. */
export const MAX_DOCUMENT_BYTES = 8 * 1024 * 1024;

/** A document that is there and can't be used. Its text is for everyone who may read the document:
 *  the file's name and the reason, no folder and no content. */
export class UnreadableDocument extends Error {
  constructor(file: string, cause: unknown) {
    const code = cause instanceof Error && 'code' in cause ? cause.code : undefined;
    const why =
      code === 'EACCES' || code === 'EPERM'
        ? 'no permission to read it'
        : (code ?? (cause instanceof Error ? cause.message : cause));
    super(`${path.basename(file)} can’t be read: ${why}`, { cause });
  }
}

/** Undefined only when there is no such file. Taken for absent, any other would be saved over. */
function textOf(read: () => Buffer | number): string | undefined {
  let data: Buffer | number;
  try {
    data = read();
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
  if (typeof data === 'number') throw new Error('it is too large to open');
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    throw new Error('it is not valid UTF-8');
  }
}

function readDocument<T>(file: string, parse: (text: string | undefined) => T): T {
  try {
    return parse(textOf(() => readRegularSync(file, MAX_DOCUMENT_BYTES)));
  } catch (error) {
    throw new UnreadableDocument(file, error);
  }
}

function readBlob(file: string): string | undefined {
  return readDocument(file, (text) => text);
}

/** Read the raw `.conduit/review-notes.json` blob for a project, or `undefined` if there is none,
 *  which parsed empty notes don't tell. Throws when it can't be read (mid-write, locked). */
export function readReviewNotesBlob(projectRoot: string): string | undefined {
  return readBlob(reviewNotesPath(projectRoot));
}

/** Read a project's review notes; EMPTY if absent. A falsy root never reads the cwd. */
export function readReviewNotesForProject(projectRoot: string): ReviewNotesData {
  if (!projectRoot) return emptyNotesData();
  return readDocument(reviewNotesPath(projectRoot), readReviewNotesArtifact);
}

/** Remove `.conduit/review-notes.json`, unless it holds something that can't be read. A repo with no notes should carry no artifact: an
 *  empty `{"notes":[]}` is a file the user has to look at, decide about and possibly commit. */
export async function removeReviewNotesArtifactFile(projectRoot: string): Promise<void> {
  readReviewNotesForProject(projectRoot);
  return fs.promises.rm(reviewNotesPath(projectRoot), { force: true });
}

/** Write `.conduit/review-notes.json` (mkdir -p, atomic, errors surfaced). */
export function writeReviewNotesArtifactFile(
  projectRoot: string,
  data: ReviewNotesData,
): Promise<void> {
  return writeAtomic(reviewNotesPath(projectRoot), serializeReviewNotesArtifact(data), () =>
    readReviewNotesForProject(projectRoot),
  );
}

const writeTails = new Map<string, Promise<void>>();

/**
 * Write `text` to `target` atomically: a sibling temp file is written then renamed over
 * the target, so a crash mid-write never leaves a truncated artifact. Errors are
 * SURFACED (the promise rejects) — a failed save must never be silently mistaken for
 * success, since `.conduit/` artifacts are committed and reviewed (ADR §5).
 *
 * `current` reads what is there now. When it throws, the file holds something only a person can
 * repair, and it stays as it is.
 */
function writeAtomic(target: string, text: string, current: () => unknown): Promise<void> {
  // A retry of an older edit must finish before a newer edit can replace the file.
  const absolute = path.resolve(target);
  const key = process.platform === 'win32' ? absolute.toLowerCase() : absolute;
  const replace = async () => {
    current();
    const place = placeOf(absolute);
    if (place === null) throw Error(UNPLACED_FOLDER);
    await replaceAtomic(place, text);
  };
  const previous = writeTails.get(key);
  const write = previous ? previous.then(replace, replace) : replace();
  writeTails.set(key, write);
  const clear = () => {
    if (writeTails.get(key) === write) writeTails.delete(key);
  };
  void write.then(clear, clear);
  return write;
}

async function replaceAtomic(target: string, text: string): Promise<void> {
  if (Buffer.byteLength(text) > MAX_DOCUMENT_BYTES)
    throw new Error(`${path.basename(target)} would be too large to open again`);
  const dir = path.dirname(target);
  await fs.promises.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(target)}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    // `.conduit/` lives in the user's project and is edited by hand (plans), so a
    // save keeps its mode and refuses a read-only file, as a save in the editor does.
    const replace = await checkReplaceable(target);
    if (!replace.ok) throw new Error(replace.error);
    checkEntries(tmp, target);
    const staged = await fs.promises.open(tmp, 'wx');
    try {
      // Asked of the empty file: the text never goes to a folder that took this one's place.
      checkEntries(tmp, target);
      await staged.writeFile(text, 'utf8');
    } finally {
      await staged.close();
    }
    if (replace.original) await applyReplacedMode(tmp, replace.original);
    await renameWithSharingRetry(tmp, target, async () => {
      checkEntries(tmp, target);
      fs.renameSync(tmp, target);
    });
  } catch (err) {
    // Best-effort cleanup of the temp file; never mask the original error.
    await fs.promises.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

// ---- Interactive plans (P1): `.conduit/plans/<slug>.md` (+ `.comments.json`) ------
// The markdown is the source of truth; comments are a sibling envelope. Both are the
// host's alone to read and write — the renderer never touches disk. A plan slug is not sanitized into shape: it comes from a path the user opened, so a
// slug that isn't already a slug is a bug to surface, not to rewrite.
// See docs/plans/2026-09-19-interactive-plan.plan.md.

/** Subdirectory under `.conduit/` holding interactive plan documents. */
export const PLANS_DIR_NAME = 'plans';

/** Ceiling on a plan `.md`; a bigger file is refused rather than loaded into the editor. */
export const MAX_PLAN_BYTES = 2 * 1024 * 1024;

function planFilePath(projectRoot: string, slug: string, suffix: string): string {
  if (!PLAN_SLUG_RE.test(slug)) throw new Error('invalid plan slug');
  return conduitPath(projectRoot, PLANS_DIR_NAME, `${slug}${suffix}`);
}

/** Absolute path to a plan's markdown. Throws on a slug `PLAN_SLUG_RE` rejects. */
export function planPath(projectRoot: string, slug: string): string {
  return planFilePath(projectRoot, slug, '.md');
}

/** Absolute path to a plan's comments sidecar. Throws on a slug `PLAN_SLUG_RE` rejects. */
export function planCommentsPath(projectRoot: string, slug: string): string {
  return planFilePath(projectRoot, slug, '.comments.json');
}

/**
 * Read a plan's markdown and its comments. An absent `.md` is `undefined` (not an error —
 * the renderer shows "not found"); an absent sidecar is an empty comment set. A
 * file that is too big or not valid UTF-8 THROWS `plan unreadable: …`, which the host maps
 * to `plan:error` op 'load' — silently handing the editor mojibake would make the next
 * write-through corrupt the user's file.
 */
export async function readPlan(
  projectRoot: string,
  slug: string,
): Promise<{ markdown: string | undefined; comments: PlanCommentsData }> {
  return {
    markdown: await readPlanMarkdown(planPath(projectRoot, slug)),
    comments: readPlanCommentsSync(projectRoot, slug),
  };
}

/**
 * Read ONLY a plan's comments. The sidecar does not depend on the `.md`, so the comment paths
 * (a patch write, a watcher event for the sidecar) must not go through `readPlan` — it stats,
 * reads and fatally decodes up to 2 MB of markdown they have no use for, and an oversized or
 * non-UTF-8 plan would take the comments down with it.
 */
export async function readPlanComments(
  projectRoot: string,
  slug: string,
): Promise<PlanCommentsData> {
  return readPlanCommentsSync(projectRoot, slug);
}

/**
 * Why a plan write must be refused, or null to proceed. Both checks belong BEFORE the write is
 * recorded or attempted: an unvalidated slug leaves a permanent self-write fingerprint keyed on
 * an untrusted field, and markdown over the ceiling would produce a file `readPlan` then refuses
 * to load — the app corrupting its own document out of reach of its own editor.
 */
export function planWriteRefusal(slug: string, markdown: string): string | null {
  if (!PLAN_SLUG_RE.test(slug)) return 'invalid plan slug';
  const bytes = Buffer.byteLength(markdown, 'utf8');
  if (bytes > MAX_PLAN_BYTES) {
    return `plan too large: ${bytes} bytes exceeds the ${MAX_PLAN_BYTES} byte limit`;
  }
  return null;
}

async function readPlanMarkdown(file: string): Promise<string | undefined> {
  let data: Buffer | number;
  try {
    data = await readRegular(file, MAX_PLAN_BYTES);
  } catch (err) {
    return absentOrUnreadable(err);
  }
  return decodePlan(data);
}

/**
 * `readPlan`'s markdown, synchronously — for the plan watcher's arm-time baseline, which must be
 * in place before the watch's first event can settle. Same gate and decode, so the two agree.
 */
export function readPlanMarkdownSync(projectRoot: string, slug: string): string | undefined {
  let data: Buffer | number;
  try {
    data = readRegularSync(planPath(projectRoot, slug), MAX_PLAN_BYTES);
  } catch (err) {
    return absentOrUnreadable(err);
  }
  return decodePlan(data);
}

/** `readPlanComments`, synchronously; see `readPlanMarkdownSync`. */
export function readPlanCommentsSync(projectRoot: string, slug: string): PlanCommentsData {
  return readDocument(planCommentsPath(projectRoot, slug), restorePlanComments);
}

function unreadable(err: unknown): Error {
  return new Error(`plan unreadable: ${(err as Error).message}`);
}

function absentOrUnreadable(err: unknown): undefined {
  if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
  throw unreadable(err);
}

function decodePlan(bytes: Buffer | number): string {
  if (typeof bytes === 'number')
    throw new Error(`plan unreadable: ${bytes} bytes exceeds the ${MAX_PLAN_BYTES} byte limit`);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error('plan unreadable: not valid UTF-8');
  }
}

/** Write a plan's markdown (mkdir -p `.conduit/plans/`, atomic, errors surfaced). */
export async function writePlanFile(
  projectRoot: string,
  slug: string,
  markdown: string,
): Promise<void> {
  return writeAtomic(planPath(projectRoot, slug), markdown, () =>
    readPlanMarkdownSync(projectRoot, slug),
  );
}

/** Write a plan's comments sidecar (mkdir -p, atomic, errors surfaced). */
export async function writePlanCommentsFile(
  projectRoot: string,
  slug: string,
  data: PlanCommentsData,
): Promise<void> {
  return writeAtomic(planCommentsPath(projectRoot, slug), serializePlanComments(data), () =>
    readPlanCommentsSync(projectRoot, slug),
  );
}
