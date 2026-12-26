import { mkdir, opendir, readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { runGitBin, withRemoteGitRequest } from '@conduit/git/git-exec';
import {
  FOLDER_CHILD_MS,
  FOLDER_PARALLEL,
  type FolderEntry,
  type FolderError,
  type FolderListing,
  type FolderReply,
} from '@conduit/protocol/network/folders';
import { folderKey } from '@conduit/workspace/folder-key';
import { repository, withRemoteGit } from '../git/repository';
import {
  codeOf,
  createFolder,
  createFolderReader,
  type FolderFiles,
  type FolderIo,
  type FolderResult,
  listFolders,
  mapParallel,
} from './list-folders';
import { searchFolders } from './search-folders';

/** Entry of the process that touches the disk for the folder browser: a dead mount can hold it, never the engine. */

export type FolderRequest = { profile: string; files: FolderFiles } & (
  | { op: 'list'; path: string | null; hidden: boolean; roots: readonly string[] | null }
  | { op: 'search'; under: string; text: string; hidden: boolean }
  | { op: 'create'; parent: string; name: string }
  /** `running`: the folders of each running agent, as they were given. */
  | { op: 'details'; paths: readonly string[]; running: readonly (readonly string[])[] }
  | { op: 'usable'; paths: readonly string[] }
);
export type FolderDetail = {
  path: string;
  access: FolderEntry['access'];
  branch: string | null;
  agents: number;
};
export interface FolderValues {
  list: FolderListing;
  search: { matches: FolderEntry[]; truncated: boolean };
  create: FolderEntry;
  details: FolderDetail[];
  /** The given paths that still open, or that may once their disk answers. */
  usable: string[];
}
export type FolderAnswer = FolderReply<unknown, FolderError | 'bad-name' | 'exists'>;
/** `fault` is a bug in this process. It carries no message, which could hold a path. */
export type FolderMessage = { reply: FolderAnswer; stuck: boolean } | { fault: string };

/** Git is one process for each folder, unlike the calls that only wait for the disk. */
const GIT_PARALLEL = 8;

const diskIo: Omit<FolderIo, 'profile'> = {
  home: homedir(),
  platform: process.platform,
  realpath: (p) => realpath(p),
  stat: (p) => stat(p),
  readdir: (p) => readdir(p, { withFileTypes: true }),
  open: async (p) => (await opendir(p)).close(),
  mkdir: (p) => mkdir(p),
};

async function branchOf(folder: string): Promise<string | null> {
  try {
    await stat(path.join(folder, '.git'));
  } catch (error) {
    codeOf(error);
    return null;
  }
  // The folder browser runs in a child process with no inherited request scope.
  const scope = { owner: false, roots: () => [folder], allow: () => true, emit: () => {} };
  const repo = await repository(scope, folder);
  if (repo.kind !== 'repo') return null;
  const head = await withRemoteGit(
    scope,
    repo.env,
    () => true,
    () =>
      runGitBin('git', ['symbolic-ref', '--short', '-q', 'HEAD'], {
        cwd: folder,
        timeoutMs: FOLDER_CHILD_MS,
      }),
  );
  return head.ok ? head.stdout.trim() || null : null;
}

async function accessOf(
  io: FolderIo,
  disk: ReturnType<typeof createFolderReader>,
  path: string,
): Promise<FolderEntry['access']> {
  try {
    return (await disk.within(io.open(path).then(() => 'ok' as const))) ?? 'denied';
  } catch (error) {
    codeOf(error);
    return 'denied';
  }
}

async function details(
  io: FolderIo,
  paths: readonly string[],
  running: readonly (readonly string[])[],
  files: FolderFiles,
): Promise<FolderResult<FolderDetail[]>> {
  const disk = createFolderReader(io, files);
  // An agent started through a link is in the folder the link leads to.
  const given = [...new Set(running.flat())];
  const keys = await mapParallel(given, FOLDER_PARALLEL, async (p) => {
    const opened = await disk.within(disk.target(p));
    return opened?.ok ? folderKey(opened.value) : null;
  });
  const keyOf = new Map(given.map((p, i) => [p, keys[i]]));
  const agentsIn = (real: string) =>
    running.filter((roots) => roots.some((p) => keyOf.get(p) === folderKey(real))).length;
  const value = await mapParallel(paths, GIT_PARALLEL, async (p) => {
    const opened = await disk.within(disk.target(p));
    if (!opened?.ok) {
      // A folder that has gone isn't shut: opening it says what happened.
      const error = opened ? opened.error : 'denied';
      const access = error === 'denied' || error === 'blocked' ? error : ('ok' as const);
      return { path: p, access, branch: null, agents: 0 };
    }
    // The list sends most folders unopened, so this is where one without permission shows.
    const access = await accessOf(io, disk, opened.value);
    const branch = await disk.within(branchOf(opened.value));
    return { path: p, access, branch, agents: agentsIn(opened.value) };
  });
  return { reply: { ok: true, value }, stuck: disk.stuck() };
}

async function usable(
  io: FolderIo,
  paths: readonly string[],
  files: FolderFiles,
): Promise<FolderResult<string[]>> {
  const disk = createFolderReader(io, files);
  const gone: readonly FolderError[] = ['not-found', 'not-a-folder', 'blocked'];
  const kept = await mapParallel(paths, paths.length, async (p) => {
    const opened = await disk.within(disk.target(p));
    return !opened || opened.ok || !gone.includes(opened.error);
  });
  return { reply: { ok: true, value: paths.filter((_, i) => kept[i]) }, stuck: disk.stuck() };
}

function answer(
  request: FolderRequest,
): Promise<FolderResult<unknown, FolderError | 'bad-name' | 'exists'>> {
  const io = { ...diskIo, profile: request.profile };
  switch (request.op) {
    case 'list':
      return listFolders(request, io);
    case 'search':
      return searchFolders(request, io);
    case 'create':
      return createFolder(request, io);
    case 'details':
      return details(io, request.paths, request.running, request.files);
    case 'usable':
      return usable(io, request.paths, request.files);
  }
}

const send = (message: FolderMessage) => process.send?.(message);
process.on('message', (request: FolderRequest) => {
  withRemoteGitRequest(() => answer(request)).then(send, (error: unknown) =>
    send({ fault: error instanceof Error ? error.name : 'unknown' }),
  );
});
// An ordinary exit waits for the file threads, and one of them may be held for good.
process.on('disconnect', () => process.kill(process.pid, 'SIGKILL'));
