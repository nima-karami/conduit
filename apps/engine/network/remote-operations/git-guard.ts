import * as fs from 'node:fs';
import * as path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { runGit } from '@conduit/git/git-exec';
import { GIT_REF_READ_ATTEMPTS, GIT_TIMEOUT } from '@conduit/protocol/git';
import { hasDotSegment } from '@conduit/workspace/canonical-path';
import type { getCommitDiff } from '@conduit/workspace/git-history';
import { isEnginePathDenied } from '@conduit/workspace/network/fs-deny';
import { readRegular } from '@conduit/workspace/open-regular';
import { isInsideAnyRealRoot } from '@conduit/workspace/path-guard';
import { placeOf, samePlace } from '@conduit/workspace/place';
import { type PinnedRepo, readNeutralEnv } from './git-neutral';

/** Where a folder's repo is: none, refused, unreadable, or a top the session may read. */
export type Located =
  | { kind: 'none' }
  | {
      kind: 'repo';
      top: string;
      writeEnv: Readonly<Record<string, string>>;
      env: Readonly<Record<string, string>>;
    }
  | { kind: 'refused'; file?: string }
  | { kind: 'failed' };

/** A tree entry can be named `..` by hand; status drops such paths, and show names none either. */
const staysInRepo = (rel: string): boolean => !path.isAbsolute(rel) && !hasDotSegment(rel);

/** A path a listing or a commit would name: denied when its own text is, as fs-serve's lists are. */
export function deniedUnder(dir: string, rel: string, allow?: (file: string) => boolean) {
  const file = path.join(dir, rel);
  return !staysInRepo(rel) || isEnginePathDenied(file) || (allow !== undefined && !allow(file));
}

/**
 * The blob ids at deny-listed paths in the index. A crafted commit can name such a blob under a
 * harmless path, so show hides content by id as well as by name. The index is what a commit is
 * built from; a denied file only in an older commit is left to the name filter.
 */
export async function deniedBlobIds(
  top: string,
  candidates: Set<string>,
  allow?: (file: string) => boolean,
): Promise<Set<string> | null> {
  const r = await runGit(['ls-files', '-s', '-z'], { cwd: top, timeoutMs: GIT_TIMEOUT.diff });
  if (!r.ok) return null;
  const ids = new Set<string>();
  let count = 0;
  for (const entry of r.stdout.split('\0')) {
    if (++count % 512 === 0) await setImmediate();
    const m = /^\d+ ([0-9a-f]+) \d\t(.+)$/s.exec(entry);
    if (m && candidates.has(m[1]) && deniedUnder(top, m[2], allow)) ids.add(m[1]);
  }
  return ids;
}

/** One line with a path. */
const BACK_LINK_MAX_BYTES = 64 * 1024;

/** git's own back-link from a linked worktree's admin dir to its `.git` file; null when absent. */
async function readBackLink(file: string): Promise<string | null> {
  try {
    const link = await readRegular(file, BACK_LINK_MAX_BYTES);
    return typeof link === 'number' ? null : link.toString('utf8').trim();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw err;
  }
}

/**
 * Whether the git dir and common dir git would read for `top` are the session's own. A `.git` file
 * may name any directory, so the dirs must sit inside the session folders, or be a linked worktree
 * whose admin dir points straight back at this top (a worktree's common dir may lie elsewhere).
 */
async function ownsGitDir(
  top: string,
  gitDir: string,
  commonDir: string,
  roots: readonly string[],
): Promise<boolean> {
  if (isInsideAnyRealRoot(gitDir, roots) && isInsideAnyRealRoot(commonDir, roots)) return true;
  // Only an admin dir directly under `<common>/worktrees` can be a worktree's; anything else is a
  // foreign repo whose back-link a peer could not have written without reaching outside.
  if (!samePlace(path.dirname(gitDir), path.join(commonDir, 'worktrees'))) {
    return false;
  }
  const back = await readBackLink(path.join(gitDir, 'gitdir'));
  if (back === null) return false;
  return samePlace(path.resolve(gitDir, back), path.join(top, '.git'));
}

/**
 * Whether a git dir the session can write reads outside it through its own contents. git follows a
 * symlink anywhere under the dir (objects, a pack, a loose object, refs) and an alternates file names
 * extra object stores, so either could serve an outside repo's commits and blobs by sha.
 */
async function gitDirReachesOut(dir: string, roots: readonly string[]): Promise<boolean> {
  for (const alt of ['objects/info/alternates', 'objects/info/http-alternates']) {
    try {
      await fs.promises.lstat(path.join(dir, alt));
      return true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw err;
    }
  }
  // A recursive listing reports symlinks without following them, so a linked dir is never walked.
  const entries = await fs.promises.readdir(dir, { recursive: true, withFileTypes: true });
  for (const e of entries) {
    if (!e.isSymbolicLink()) continue;
    // A dangling link counts as outward: its target could be created outside after this check.
    const target = await fs.promises.realpath(path.join(e.parentPath, e.name)).catch(() => null);
    if (target === null || !isInsideAnyRealRoot(target, roots)) return true;
  }
  return false;
}

/**
 * The git dirs to check for outward links: the ones inside the session folders. A linked worktree's
 * common dir outside them was vouched for by its back-link and is not the session's to write.
 */
async function anyGitDirReachesOut(
  dirs: readonly string[],
  roots: readonly string[],
): Promise<boolean> {
  for (const dir of new Set(dirs.map(placeOf))) {
    if (dir === null) return true;
    if (isInsideAnyRealRoot(dir, roots) && (await gitDirReachesOut(dir, roots))) return true;
  }
  return false;
}

/** The dirs git would read for `top` are those of these folders, and none of them leads out through a link. */
export async function ownGitDirs(
  { top, gitDir, commonDir }: PinnedRepo,
  roots: readonly string[],
): Promise<boolean> {
  return (
    (await ownsGitDir(top, gitDir, commonDir, roots)) &&
    !(await anyGitDirReachesOut([gitDir, commonDir], roots))
  );
}

export function createRepoLocator() {
  /** A loaded machine can be too slow to start git, and no answer reads as "no repository". */
  const ask = async (dir: string, args: string[]) => {
    const read = () => runGit(args, { cwd: dir, timeoutMs: GIT_TIMEOUT.metadata });
    let answer = await read();
    for (let attempt = 1; answer.timedOut && attempt < GIT_REF_READ_ATTEMPTS; attempt++)
      answer = await read();
    return answer;
  };
  const revParse = async (dir: string, arg: string): Promise<string> => {
    const r = await ask(dir, ['rev-parse', arg]);
    return r.ok ? path.resolve(dir, r.stdout.trim()) : '';
  };
  return {
    // Asked fresh every time: gitShow's memo would keep a top that a new core.worktree has moved.
    repoTopLevel: async (dir: string) => {
      const r = await ask(dir, ['rev-parse', '--show-toplevel']);
      return r.ok ? r.stdout.trim() : '';
    },
    absoluteGitDir: (dir: string) => revParse(dir, '--absolute-git-dir'),
    gitCommonDir: (dir: string) => revParse(dir, '--git-common-dir'),
  };
}
/**
 * The repo a confined folder belongs to, checked before any Git operation runs there. Its top
 * must sit inside the session, and its Git directories must belong to the allowed folders.
 */
export const locate = async (
  git: ReturnType<typeof createRepoLocator>,
  refuse: (reason: string) => void,
  folder: string,
  roots: readonly string[],
  {
    configRoots = roots,
    gitDirectoryRoots = roots,
  }: {
    configRoots?: readonly string[];
    gitDirectoryRoots?: readonly string[];
  } = {},
): Promise<Located> => {
  const top = await git.repoTopLevel(folder);
  if (top === '') return { kind: 'none' };
  // A repo whose top sits above the session folder would expose its sibling folders, so it is refused whole.
  if (!isInsideAnyRealRoot(top, roots)) {
    refuse('repo_outside_session');
    return { kind: 'refused' };
  }
  const gitDir = await git.absoluteGitDir(folder);
  const commonDir = await git.gitCommonDir(folder);
  if (gitDir === '' || commonDir === '') return { kind: 'failed' };
  if (!(await ownGitDirs({ top, gitDir, commonDir }, gitDirectoryRoots))) {
    refuse('git_dir_outside');
    return { kind: 'refused' };
  }
  const places = { gitDir: placeOf(gitDir), commonDir: placeOf(commonDir), top: placeOf(top) };
  if (places.gitDir === null || places.commonDir === null || places.top === null) {
    refuse('git_dir_outside');
    return { kind: 'refused' };
  }
  const { gitDir: realGitDir, commonDir: realCommonDir, top: realTop } = places;
  const neutral = await readNeutralEnv(
    { gitDir: realGitDir, commonDir: realCommonDir, top: realTop },
    configRoots,
  );
  if (!neutral.ok) {
    refuse(`git_config_${neutral.reason}`);
    return { kind: 'refused', ...(neutral.file ? { file: neutral.file } : {}) };
  }
  return { kind: 'repo', top, writeEnv: neutral.writeEnv, env: neutral.env };
};

export async function filterDiff(
  top: string,
  shown: Awaited<ReturnType<typeof getCommitDiff>>,
  allow?: (file: string) => boolean,
) {
  const candidates = new Set<string>();
  for (const blob of Object.values(shown.blobs ?? {})) {
    if (blob.head) candidates.add(blob.head);
    if (blob.work) candidates.add(blob.work);
  }
  const denied = await deniedBlobIds(top, candidates, allow);
  if (denied === null) return null;
  const deniedBlob = (id: string | null): boolean => id !== null && denied.has(id);
  // A renamed file's head side is its old path's blob, so the old name is checked as well.
  return shown.files.filter((f) => {
    const from = shown.renamedFrom?.[f.path];
    const blob = shown.blobs?.[f.path];
    return (
      !deniedUnder(top, f.path, allow) &&
      (from === undefined || !deniedUnder(top, from, allow)) &&
      // A file without blob ids can't be checked by content, so it is not shown.
      blob !== undefined &&
      !deniedBlob(blob.head) &&
      !deniedBlob(blob.work)
    );
  });
}
