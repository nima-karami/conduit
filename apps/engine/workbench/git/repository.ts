import { devNull } from 'node:os';
import { withGitEnv } from '@conduit/git/git-exec';
import type { RemoteAction } from '@conduit/protocol/network/access';
import { isInsideAnyRealRoot } from '@conduit/workspace/path-guard';
import { placeOf, samePlace } from '@conduit/workspace/place';
import { createRepoLocator, type Located, locate } from '../../network/remote-operations/git-guard';
import { type PinnedRepo, readNeutralEnv } from '../../network/remote-operations/git-neutral';
import { permitted, type WindowScope } from './scope';

function configMessage(reason: string, file?: string) {
  if (reason === 'config_unreadable')
    return 'Remote Git could not read the configuration. Try again.';
  return file
    ? `Remote Git cannot safely use the configuration file “${file}”.`
    : 'Remote Git cannot safely use this repository’s configuration.';
}

const pinned = (env: Readonly<Record<string, string>>): PinnedRepo => ({
  top: env.GIT_WORK_TREE,
  gitDir: env.GIT_DIR,
  commonDir: env.GIT_COMMON_DIR,
});

export class GitConfigError extends Error {}

// A single request can issue several commands, including a diff followed by apply.
// Never reuse the first command's origins, driver list or access decision.
export async function withRemoteGit<T>(
  d: WindowScope,
  env: Readonly<Record<string, string>>,
  valid: () => boolean,
  run: () => Promise<T>,
  mode: 'read' | 'prepare' | 'write' = 'read',
) {
  const repo = pinned(env);
  let refused = '';
  const result = await withGitEnv(async () => {
    if (refused || !valid()) return null;
    const checked = await readNeutralEnv(repo, () => d.roots());
    if (refused || !valid()) return null;
    if (!checked.ok) {
      refused = configMessage(checked.reason, checked.file);
      if (mode === 'read') d.emit({ type: 'error', message: refused });
      return null;
    }
    const more = reachesAll(d, repo) ? {} : ONLY_REAL_PARENTS;
    return mode === 'write'
      ? { ...checked.writeEnv, ...more }
      : { ...checked.env, ...more, GCM_INTERACTIVE: 'Never' };
  }, run).catch((error: unknown) => {
    if (refused && mode !== 'read') throw new GitConfigError(refused);
    throw error;
  });
  if (refused && mode !== 'read') throw new GitConfigError(refused);
  return result;
}

const locator = createRepoLocator();
export async function repository(
  d: WindowScope,
  dir: string,
  id?: string,
  action: RemoteAction = 'files.read',
  gitDirectoryRoots?: readonly string[],
): Promise<Located | { kind: 'config'; message: string }> {
  if (!permitted(d, dir, id, action)) return { kind: 'refused' };
  const folder = placeOf(dir);
  if (folder === null && !d.owner) return { kind: 'refused' };
  try {
    let configReason = '';
    const result = d.owner
      ? await localRepository(dir)
      : await withGitEnv({}, () =>
          locate(
            locator,
            (reason) => {
              if (reason.startsWith('git_config_'))
                configReason = reason.slice('git_config_'.length);
            },
            folder ?? dir,
            d.roots(id),
            { configRoots: d.roots(), gitDirectoryRoots },
          ),
        );
    if (result.kind === 'repo' && !permitted(d, result.top, id, action)) return { kind: 'refused' };
    if (configReason) {
      const message = configMessage(
        configReason,
        result.kind === 'refused' ? result.file : undefined,
      );
      if (action === 'files.read') d.emit({ type: 'error', message });
      return { kind: 'config', message };
    }
    return result;
  } catch {
    return { kind: 'failed' };
  }
}
/**
 * A worktree can be shared without the repository it belongs to, which has every branch and the stash. Its person sees
 * all of it on their own devices.
 */
export function seesWhole(d: WindowScope, repo: Extract<Located, { kind: 'repo' }>) {
  return d.owner || reachesAll(d, pinned(repo.env));
}
const reachesAll = (d: WindowScope, { commonDir, top }: PinnedRepo) =>
  isInsideAnyRealRoot(commonDir, d.roots()) || d.allow('machine.settings', top);

/** Both ways to give a commit other parents, which would make foreign commits part of the worktree's history. */
const ONLY_REAL_PARENTS = { GIT_NO_REPLACE_OBJECTS: '1', GIT_GRAFT_FILE: devNull };
async function localRepository(dir: string): Promise<Located> {
  const top = await locator.repoTopLevel(dir);
  return top ? { kind: 'repo', top, writeEnv: {}, env: {} } : { kind: 'none' };
}
/** `located`: told which dirs the reads are held to, before the first of them. */
export async function readRepository<T>(
  d: WindowScope,
  root: string,
  read: () => Promise<T>,
  located: (repo: PinnedRepo) => void = () => {},
) {
  if (d.owner) return read();
  const repo = await repository(d, root);
  if (repo.kind !== 'repo' || !samePlace(root, repo.top)) throw Error('No access');
  located(pinned(repo.env));
  return withRemoteGit(d, repo.env, () => permitted(d, root), read);
}
