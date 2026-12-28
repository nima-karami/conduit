import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { runGitBin, withGitEnv } from '@conduit/git/git-exec';
import type { fileContent, treeEntry } from '@conduit/protocol/network/library';
import type { z } from 'zod';
export type Entry = z.infer<typeof treeEntry>;
export type Tree = Map<string, Entry>;
export type Content = z.infer<typeof fileContent>;
export function bytes(content: Content) {
  return 'text' in content ? Buffer.from(content.text) : Buffer.from(content.base64, 'base64');
}
async function createRepository(directory: string, gitBin = 'git') {
  const cwd = resolve(directory);
  await mkdir(cwd, { recursive: true, mode: 0o700 });
  const env = {
    GIT_DIR: cwd,
    GIT_COMMON_DIR: cwd,
    GIT_OBJECT_DIRECTORY: join(cwd, 'objects'),
    GIT_ALTERNATE_OBJECT_DIRECTORIES: '',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_COUNT: '0',
    GIT_CONFIG_PARAMETERS: '',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_NO_LAZY_FETCH: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_NAMESPACE: '',
    GIT_SHALLOW_FILE: join(cwd, 'shallow'),
  };
  function run(
    args: string[],
    { stdin, index, maxBuffer = 4096 }: { stdin?: string; index?: string; maxBuffer?: number } = {},
  ) {
    return withGitEnv({ ...env, GIT_INDEX_FILE: index ?? join(cwd, 'index') }, () =>
      runGitBin(
        gitBin,
        [
          '-c',
          'core.hooksPath=/dev/null',
          '-c',
          'core.fsync=all',
          '-c',
          'core.fsyncMethod=fsync',
          '-c',
          'gc.auto=0',
          ...args,
        ],
        { cwd, timeoutMs: args[0] === 'gc' ? 300000 : 15000, maxBuffer, stdin },
      ),
    );
  }

  const init = await run([
    'init',
    '--bare',
    '--object-format=sha256',
    '--initial-branch=approved',
    '--template=',
  ]);
  const [bare, version] = await Promise.all([
    run(['config', '--bool', '--get', 'core.bare']),
    run(['rev-parse', '--show-object-format']),
  ]);
  if (
    !init.ok ||
    !bare.ok ||
    bare.stdout.trim() !== 'true' ||
    !version.ok ||
    version.stdout.trim() !== 'sha256'
  ) {
    throw new Error('Could not open a bare SHA-256 Library repository');
  }

  async function requireOutput(
    args: string[],
    options?: Parameters<typeof run>[1],
  ): Promise<Buffer> {
    const outcome = await run(args, options);
    if (!outcome.ok) {
      // Git diagnostics can contain absolute paths or file names.
      const diagnostic = outcome.stderr.includes('cannot lock ref')
        ? 'cannot lock ref'
        : outcome.timedOut
          ? 'timed out'
          : 'git operation failed';
      throw Object.assign(new Error(diagnostic), {
        code: outcome.code,
        // A commit sets its author with `-c` before the command's name.
        operation: args[0] === '-c' ? 'commit-tree' : args[0],
        diagnostic,
      });
    }
    return outcome.stdoutBuffer;
  }

  return { run, requireOutput };
}
export async function createVersionGit(cwd: string) {
  const { requireOutput: git } = await createRepository(cwd);
  await rm(join(cwd, 'refs', 'heads', 'approved.lock'), { force: true });
  for (const name of await readdir(cwd))
    if (name.startsWith('write-')) await rm(join(cwd, name), { recursive: true, force: true });
  async function tree(commit?: string): Promise<Tree> {
    const result: Tree = new Map();
    if (!commit) return result;
    const listing = await git(['ls-tree', '-rlz', commit], { maxBuffer: 96 * 1024 * 1024 });
    for (const line of listing.toString().split('\0')) {
      if (!line) continue;
      const [meta, path] = line.split('\t');
      const [mode, type, oid, size] = meta.split(/ +/);
      if (mode !== '100644' || type !== 'blob' || !path) throw Error('Invalid tree');
      const name = path.split('/').at(-1)?.toLowerCase();
      result.set(path, {
        path,
        oid,
        size: Number(size),
        kind:
          name === 'skill.md'
            ? 'skill'
            : name === 'agents.md' || name === 'claude.md'
              ? 'instructions'
              : /\.(md|txt|rst|mdx)$/i.test(path)
                ? 'doc'
                : 'other',
      });
    }
    return result;
  }
  async function read(oid: string): Promise<Content> {
    const data = await git(['cat-file', 'blob', oid], { maxBuffer: 1024 * 1024 });
    const text = data.toString();
    return !text.includes('\0') && Buffer.from(text).equals(data)
      ? { text }
      : { base64: data.toString('base64') };
  }
  async function commit(
    parent: string | undefined,
    entries: Tree,
    puts: Map<string, Buffer>,
    n: number,
  ) {
    const temp = await mkdtemp(join(cwd, 'write-'));
    try {
      const index = join(temp, 'index');
      const paths = [...puts.keys()];
      if (paths.length) {
        const names: string[] = [];
        for (const [i, path] of paths.entries()) {
          const file = join(temp, String(i));
          await writeFile(file, puts.get(path) as Buffer, { mode: 0o600 });
          names.push(file);
        }
        const ids = (
          await git(['hash-object', '-w', '--no-filters', '--stdin-paths'], {
            stdin: `${names.join('\n')}\n`,
            maxBuffer: paths.length * 66,
          })
        )
          .toString()
          .trim()
          .split('\n');
        paths.forEach((path, i) => {
          const entry = entries.get(path);
          if (!entry || !ids[i]) throw Error('Missing blob');
          entry.oid = ids[i];
        });
      }
      await git(['read-tree', '--empty'], { index });
      if (entries.size)
        await git(['update-index', '-z', '--index-info'], {
          index,
          stdin: [...entries.values()].map((e) => `100644 ${e.oid}\t${e.path}\0`).join(''),
        });
      const root = (await git(['write-tree'], { index })).toString().trim();
      return (
        await git([
          '-c',
          'user.name=Conduit',
          '-c',
          'user.email=library@localhost',
          'commit-tree',
          root,
          ...(parent ? ['-p', parent] : []),
          '-m',
          `Version ${n}`,
        ])
      )
        .toString()
        .trim();
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }
  async function publish(head: string, prune: boolean) {
    await git(['update-ref', 'refs/heads/approved', head]);
    if (prune) {
      await git(['reflog', 'expire', '--expire=now', '--all']);
      await git(['gc', '--prune=now']);
    }
  }
  return { tree, read, commit, publish };
}
export type VersionGit = Awaited<ReturnType<typeof createVersionGit>>;
