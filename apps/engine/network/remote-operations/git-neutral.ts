import path from 'node:path';
import { runGit, withGitEnv } from '@conduit/git/git-exec';
import { GIT_REF_READ_ATTEMPTS, GIT_TIMEOUT } from '@conduit/protocol/git';
import { createGitProtection, gitInclude, gitPathSteps } from '@conduit/workspace/network/fs-deny';
import { isInsideRoot } from '@conduit/workspace/path-guard';
import { placeOf } from '@conduit/workspace/place';

// B runs its git reads on a repo the session can write (CON-45 G1 re-review, findings 1 and 2).
// Every spawn is pinned to the dirs checked by the repository guard, so a `.git` file, a `commondir` or a
// `core.worktree` written later can't move it, and every config key that names a program git would
// run during status, numstat, log or show is overridden to nothing. The race between the check and
// the spawn stays open; see docs/plans/2026-11-16-remote-ssh-git.plan.md "Accepted residual".

/** The real dirs checked by the repository guard for one request. */
export interface PinnedRepo {
  gitDir: string;
  commonDir: string;
  top: string;
}

export type NeutralEnv =
  | { ok: true; writeEnv: Readonly<Record<string, string>>; env: Readonly<Record<string, string>> }
  | { ok: false; reason: string; file?: string };

/** Program keys per driver section; a driver's name is the repo's choice, so each is found by listing. */
const DRIVER_PROGRAM_KEYS: Readonly<Record<string, readonly string[]>> = {
  hook: ['enabled'],
  merge: ['driver'],
  filter: ['clean', 'smudge', 'process'],
  diff: ['textconv', 'command'],
};

/**
 * Repository extensions that change only how git reads its own files. Any other one (e.g.
 * `partialclone`, which fetches missing objects from a remote) may make a read reach out, so it is
 * refused rather than guessed at.
 */
const KNOWN_EXTENSIONS = new Set([
  'objectformat',
  'compatobjectformat',
  'refstorage',
  'worktreeconfig',
  'preciousobjects',
]);

/** Overrides that hold for every repo. `log.showSignature` is what starts `gpg.program`. */
const FIXED_OVERRIDES: readonly (readonly [string, string])[] = [
  ['core.fsmonitor', 'false'],
  ['core.hooksPath', '/dev/null'],
  ['log.showSignature', 'false'],
  // An image diff reads LFS objects in Node from `lfs.storage`, which may name any folder; empty
  // makes it the repo's own `<common dir>/lfs`, which the symlink walk has checked (re-review N2).
  ['lfs.storage', ''],
];

/** The env that pins a spawn to the checked dirs, before any config is known. */
function pinnedEnv(repo: PinnedRepo): Record<string, string> {
  return {
    GIT_DIR: repo.gitDir,
    GIT_COMMON_DIR: repo.commonDir,
    GIT_WORK_TREE: repo.top,
    // A missing object must never be fetched from a promisor remote during a read.
    GIT_NO_LAZY_FETCH: '1',
    GIT_TERMINAL_PROMPT: '0',
  };
}

/** `git config --list -z`: `key\nvalue\0` per entry, or a bare `key\0` for a valueless one. */
export function parseConfigList(stdout: string): string[] {
  return stdout
    .split('\0')
    .filter((entry) => entry !== '')
    .map((entry) => {
      const nl = entry.indexOf('\n');
      return nl === -1 ? entry : entry.slice(0, nl);
    });
}

/** Section, subsection and variable of a listed key; git lowercases the section and variable. */
function splitKey(key: string): { section: string; sub: string | null; name: string } {
  const first = key.indexOf('.');
  const last = key.lastIndexOf('.');
  if (first === -1) return { section: key, sub: null, name: '' };
  return {
    section: key.slice(0, first),
    sub: first === last ? null : key.slice(first + 1, last),
    name: key.slice(last + 1),
  };
}

/** The env for one repo's reads, from the keys its effective config lists. */
export function neutralEnv(repo: PinnedRepo, keys: readonly string[]): NeutralEnv {
  const overrides: [string, string][] = FIXED_OVERRIDES.map(([k, v]) => [k, v]);
  const seen = new Set<string>();
  for (const key of keys) {
    const { section, sub, name } = splitKey(key);
    if (section === 'extensions' && !KNOWN_EXTENSIONS.has(name))
      return { ok: false, reason: `extension_${name}` };
    const programKeys = DRIVER_PROGRAM_KEYS[section];
    if (programKeys === undefined || sub === null) continue;
    if (sub.includes('=')) return { ok: false, reason: 'invalid_driver' };
    const driver = `${section}.${sub}`;
    if (seen.has(driver)) continue;
    seen.add(driver);
    for (const k of programKeys)
      overrides.push([`${driver}.${k}`, section === 'hook' ? 'false' : '']);
    // A required filter with no program fails the read instead of passing the content through.
    if (section === 'filter') overrides.push([`${driver}.required`, 'false']);
  }
  return {
    ok: true,
    env: environment(repo, overrides),
    writeEnv: environment(repo, [
      // Keep the programs disabled even if attributes change after check-attr.
      ...overrides.map(([key, value]): [string, string] => [
        key,
        key.startsWith('filter.') && key.endsWith('.required') ? 'true' : value,
      ]),

      ['submodule.recurse', 'false'],
    ]),
  };
}
function environment(repo: PinnedRepo, overrides: [string, string][]) {
  const env: Record<string, string> = {
    ...pinnedEnv(repo),
    GIT_CONFIG_COUNT: String(overrides.length),
  };
  overrides.forEach(([k, v], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = k;
    env[`GIT_CONFIG_VALUE_${i}`] = v;
  });
  return env;
}

// An empty or absent include contributes no origin. Check the directive as well.
async function fromOrigins(
  repo: PinnedRepo,
  roots: readonly string[],
  stdout: string,
): Promise<NeutralEnv> {
  const fields = stdout.split('\0');
  const invalid = { ok: false as const, reason: 'config_unreadable' };
  if (fields.pop() !== '' || fields.length % 2 !== 0) return invalid;
  // Settings in a folder without a place count as shared too, by its name.
  const shared = [repo.top, ...roots.map((root) => placeOf(root) ?? root)];
  const policy = createGitProtection();
  const files = new Set<string>();
  const keys: string[] = [];
  for (let i = 0; i < fields.length; i += 2) {
    const origin = fields[i],
      entry = fields[i + 1];
    const source = origin.startsWith('file:') ? origin.slice(5) : undefined;
    if (!source && origin !== 'command line:') return invalid;
    const file = source && !path.isAbsolute(source) ? repo.top + path.sep + source : source;
    if (file) files.add(file);
    const [key] = parseConfigList(entry);
    if (!key) return invalid;
    keys.push(key);
    const { section, name } = splitKey(key);
    if ((section !== 'include' && section !== 'includeif') || name !== 'path') continue;
    const target = gitInclude(file, entry.slice(key.length + 1));
    if (!target) return invalid;
    files.add(target);
  }
  let loaded = false;
  for (const file of files) {
    for (const step of gitPathSteps(file)) {
      if (!shared.some((root) => isInsideRoot(step, root)) || policy.protectedPath(step)) continue;
      if (!loaded) {
        await policy.includes();
        loaded = true;
      }
      if (!policy.protectedPath(step))
        return { ok: false, reason: 'shared_config', file: path.basename(step) };
    }
  }
  return neutralEnv(repo, keys);
}

/** Lists the repo's effective config (listing runs nothing) and builds the env for its reads. */
export async function readNeutralEnv(
  repo: PinnedRepo,
  roots: readonly string[] | (() => readonly string[]) = [],
): Promise<NeutralEnv> {
  const list = () =>
    withGitEnv(pinnedEnv(repo), () =>
      runGit(['config', '--list', '--includes', '--show-origin', '-z'], {
        cwd: repo.top,
        timeoutMs: GIT_TIMEOUT.metadata,
      }),
    );
  // A busy machine can be slow to start git. A refusal here raises a dialog.
  let listed = await list();
  for (let attempt = 1; listed.timedOut && attempt < GIT_REF_READ_ATTEMPTS; attempt++)
    listed = await list();
  if (!listed.ok || listed.truncated) return { ok: false, reason: 'config_unreadable' };
  try {
    return await fromOrigins(repo, typeof roots === 'function' ? roots() : roots, listed.stdout);
  } catch {
    return { ok: false, reason: 'config_unreadable' };
  }
}
