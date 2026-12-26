import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { runGit } from '@conduit/git/git-exec';
import { GIT_TIMEOUT } from '@conduit/protocol/git';
import { gitWriteDenied } from '@conduit/workspace/network/fs-deny';
import {
  executeGitAction,
  type GitActionRequest,
  type GitActionResult,
} from '@conduit/workspace/workbench/git-actions';
import { writablePaths } from './bulk-paths';

const refused = 'Cannot apply this Git change remotely.';
const filtered = 'This operation may affect files with Git filters. Run it locally.';

async function read(cwd: string, args: string[], stdin?: string) {
  const r = await runGit(args, { cwd, timeoutMs: GIT_TIMEOUT.diff, stdin });
  if (!r.ok || r.truncated) throw Error(refused);
  return r.stdout;
}
async function paths(root: string, args: string[]) {
  return (await read(root, args)).split('\0').filter(Boolean);
}
async function hasFilter(root: string, files: string[]) {
  if (!files.length) return false;
  const stdin = `${files.join('\0')}\0`;
  for (const extra of [[], ['--cached']]) {
    const data = await read(root, ['check-attr', ...extra, '-z', '--stdin', 'filter'], stdin);
    let offset = 0;
    for (let i = 0; i < files.length; i++) {
      if (i && i % 2048 === 0) await setImmediate();
      const prefix = `${files[i]}\0filter\0`;
      if (!data.startsWith(prefix, offset)) return true;
      offset += prefix.length;
      const end = data.indexOf('\0', offset);
      if (end < 0) return true;
      const value = data.slice(offset, end);
      if (value !== 'unspecified' && value !== 'unset') return true;
      offset = end + 1;
    }
    if (offset !== data.length) return true;
  }
  return false;
}
const changed = (root: string, a: string, b: string) =>
  paths(root, ['diff', '--ignore-submodules=all', '--no-renames', '--name-only', '-z', a, b, '--']);

// Checkout and stash may refresh the whole index. A new attributes file could also
// introduce a filter that neither the current index nor the worktree describes.
async function wholeTreeFiltered(root: string, changes: string[]) {
  const files = new Set<string>();
  for (const [i, file] of changes.entries()) {
    if (i && i % 2048 === 0) await setImmediate();
    if (path.basename(file) === '.gitattributes') return true;
    files.add(file);
  }
  const tracked = await paths(root, ['ls-files', '-z']);
  for (const [i, file] of tracked.entries()) {
    if (i && i % 2048 === 0) await setImmediate();
    files.add(file);
  }
  return hasFilter(root, [...files]);
}
export async function switchRefusal(root: string, ref: string, allowed: (file: string) => boolean) {
  try {
    if (!ref || ref.startsWith('-')) return refused;
    const files = await changed(root, 'HEAD', ref);
    const denies = await gitWriteDenied();
    if (
      (await writablePaths(root, files, (file) => allowed(file) && !denies(file))).length !==
      files.length
    )
      return refused;
    return (await wholeTreeFiltered(root, files)) ? filtered : null;
  } catch {
    return refused;
  }
}
async function stashPaths(root: string) {
  const stash = 'refs/stash';
  const parents = (await read(root, ['rev-parse', `${stash}^@`])).trim().split('\n');
  if (parents.length < 2 || parents.length > 3) throw Error(refused);
  return [
    ...(await changed(root, `${stash}^1`, stash)),
    ...(await changed(root, `${stash}^1`, `${stash}^2`)),
    ...(parents.length === 3
      ? await paths(root, ['ls-tree', '-rz', '--name-only', `${stash}^3`])
      : []),
  ];
}

// Remove selected index entries first so file/directory transitions work in either direction.
// --index-info accepts ls-tree records verbatim, including modes, links and unusual names.
async function unstageInput(root: string, files: string[]) {
  const head = await runGit(['rev-parse', '--verify', '--quiet', 'HEAD'], {
    cwd: root,
    timeoutMs: GIT_TIMEOUT.metadata,
  });
  if (!head.ok && head.code !== 1) throw Error(refused);
  const oid = head.ok
    ? head.stdout.trim()
    : (await read(root, ['hash-object', '--stdin'], '')).trim();
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(oid)) throw Error(refused);
  const zero = '0'.repeat(oid.length);
  const selected = new Set<string>();
  const records: string[] = [];
  for (let i = files.length - 1; i >= 0; i--) {
    if (i % 2048 === 0) await setImmediate();
    selected.add(files[i]);
    records.push(`0 ${zero}\t${files[i]}\0`);
  }
  if (head.ok) {
    const tree = await paths(root, ['ls-tree', '-rz', oid]);
    for (const [i, entry] of tree.entries()) {
      if (i % 2048 === 0) await setImmediate();
      const tab = entry.indexOf('\t');
      if (tab < 0) throw Error(refused);
      if (selected.has(entry.slice(tab + 1))) records.push(entry, '\0');
    }
  }
  return records.join('');
}

export async function remoteAction(
  req: GitActionRequest,
  write: (valid: () => boolean, run: () => Promise<GitActionResult>) => Promise<GitActionResult>,
  canApply: (files: string[]) => boolean,
  allow: (file: string) => boolean,
  report: (count: number) => void,
): Promise<GitActionResult> {
  const { root, op } = req;
  const fail = { ok: false as const, error: refused };
  const relative = (file: string) =>
    path.relative(root, path.resolve(root, file)).split(path.sep).join('/');
  let files: string[];
  let skipped = 0;
  const stash = op === 'stashPush' || op === 'stashPop';
  const denies = stash || op.startsWith('discard') ? await gitWriteDenied() : null;
  const writable = (file: string) => allow(file) && !denies?.(file);
  if (req.path !== undefined) {
    files = [relative(req.path)];
    if (!canApply(files) || denies?.(path.join(root, files[0]))) return fail;
    // A literal directory pathspec still recurses into its children.
    const stat = await lstat(path.join(root, files[0])).catch((e) => {
      if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw e;
      return null;
    });
    if (
      stat?.isDirectory() ||
      (!stat &&
        (await paths(root, ['--literal-pathspecs', 'ls-files', '-z', '--', files[0]])).some(
          (name) => name !== files[0],
        ))
    )
      return fail;
  } else {
    const status = await read(root, [
      'status',
      '--porcelain',
      '--no-renames',
      '--ignore-submodules=all',
      '--untracked-files=all',
      '-z',
    ]);
    const requested = req.paths && new Set<string>();
    if (req.paths && requested)
      for (const [i, file] of req.paths.entries()) {
        if (i && i % 512 === 0) await setImmediate();
        requested.add(relative(file));
      }
    files = [];
    // With --no-renames each porcelain record is XY, a space, and one NUL-terminated name.
    let records = 0;
    for (let i = 0; i < status.length; ) {
      if (++records % 2048 === 0) await setImmediate();
      const end = status.indexOf('\0', i);
      if (end < i + 4 || status[i + 2] !== ' ') return fail;
      const x = status[i],
        y = status[i + 1],
        p = status.slice(i + 3, end);
      i = end + 1;
      if (requested && !requested.has(p)) continue;
      if (!stash && (op === 'stageAll' ? y === ' ' : x === ' ' || x === '?')) continue;
      files.push(p);
    }
    if (op === 'stashPop') files = files.concat(await stashPaths(root));
    const count = files.length;
    files = await writablePaths(root, files, writable);
    skipped = count - files.length;
    if (stash && skipped) return fail;
    if (!stash && !files.length) {
      if (skipped) report(skipped);
      return { ok: true };
    }
  }
  if (!canApply([])) return fail;
  if (await (stash ? wholeTreeFiltered(root, files) : hasFilter(root, files)))
    return { ok: false, error: filtered };
  const reset = op === 'unstageAll' ? await unstageInput(root, files) : undefined;
  const bulk = req.path === undefined;
  if (bulk && (await writablePaths(root, files, writable)).length !== files.length) return fail;
  // Restoring a child can remove a file that now occupies a parent directory.
  const targets = bulk ? [] : [...files];
  if (op === 'discardTracked') {
    for (let parent = path.dirname(files[0]); parent !== '.'; parent = path.dirname(parent)) {
      targets.push(parent);
    }
  }
  const recheck = () => canApply(targets);
  if (!recheck()) return fail;
  const result = await write(recheck, async (): Promise<GitActionResult> => {
    if (op === 'stageAll' || op === 'unstageAll') {
      // Exact index names avoid Git matching each pathspec against every worktree entry.
      const args =
        op === 'stageAll'
          ? ['update-index', '--add', '--remove', '-z', '--stdin']
          : ['update-index', '-z', '--index-info'];
      const r = await runGit(args, { cwd: root, stdin: reset ?? `${files.join('\0')}\0` });
      return r.ok ? { ok: true } : fail;
    }
    return executeGitAction(req, recheck);
  });
  if (!result.ok && op === 'stashPop')
    return {
      ok: false,
      error: 'Could not apply the stash. Check the working tree for conflicts before trying again.',
    };
  if (!result.ok)
    return result.error === 'no-hunk' || result.error === 'apply-failed'
      ? { ok: false, error: result.error }
      : fail;
  if (skipped) report(skipped);
  return result;
}
