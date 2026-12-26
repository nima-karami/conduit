import { folderKey } from '@conduit/workspace/folder-key';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { ownGitDirs } from '../../network/remote-operations/git-guard';
import type { PinnedRepo } from '../../network/remote-operations/git-neutral';
import { readRepository } from './repository';
import type { WindowScope } from './scope';

export interface Reader {
  scope: WindowScope;
  may(root: string): boolean;
}
type Kind = 'info' | 'changes';
const foldersOf = ({ scope }: Reader) => JSON.stringify([...scope.roots()].sort());

/**
 * Git runs once for all who look at a repository, held to the folders of one of them. What it read goes only to those
 * who could have read it too: someone who may write to a folder can point it at a repository that only others may read.
 */
export function createSharedReads(readersOf: (root: string) => Reader[]) {
  /** By the folders someone has: whether they may have what was read last. */
  const checked = new Map<string, Map<string, boolean>>();
  const at = (root: string, kind: Kind) => kind + folderKey(root);

  /** All who have the same folders, as one: it goes on while any of them is left. */
  function together(root: string, folders: string): WindowScope {
    const members = () => readersOf(root).filter((reader) => foldersOf(reader) === folders);
    return {
      owner: false,
      roots: (id) => members()[0]?.scope.roots(id) ?? [],
      allow: (action, file, id) => members().some(({ scope }) => scope.allow(action, file, id)),
      emit(message: HostToWebview) {
        for (const { scope } of members()) scope.emit(message);
      },
    };
  }

  return {
    /**
     * `failed`: whether a result says that nothing could be read. Everyone then still has what was read last, so it
     * goes only to those who were allowed to have that.
     */
    async run<T>(
      root: string,
      kind: Kind,
      read: (owner: boolean) => Promise<T>,
      failed: (result: T) => boolean,
    ): Promise<T> {
      const owner = readersOf(root).find(({ scope }) => scope.owner);
      if (owner) return read(true);
      const before = checked.get(at(root, kind));
      const answers = new Map<string, boolean>();
      const tried = new Set<string>();
      const present = () => [...new Set(readersOf(root).map(foldersOf))];
      const next = () => present().find((folders) => !tried.has(folders));
      let failure: { value: T } | undefined;
      for (let folders = next(); folders !== undefined; folders = next()) {
        tried.add(folders);
        const group = together(root, folders);
        const others = () => present().filter((other) => other !== folders && !answers.has(other));
        const early = new Map<string, boolean>();
        let repo: PinnedRepo | undefined;
        async function owned(other: string) {
          const roots: string[] = JSON.parse(other);
          return !!repo && (await ownGitDirs(repo, roots).catch(() => false));
        }
        const result = await readRepository(
          group,
          root,
          async () => {
            // Also before: the repository could be theirs again by the end of the read.
            for (const other of others()) early.set(other, await owned(other));
            return read(false);
          },
          (found) => {
            repo = found;
          },
        ).then(
          (value) => ({ value }),
          () => null,
        );
        if (!result || !present().includes(folders)) {
          answers.set(folders, false);
          continue;
        }
        if (failed(result.value)) {
          failure ??= result;
          continue;
        }
        answers.set(folders, true);
        for (let [other] = others(); other !== undefined; [other] = others())
          answers.set(other, early.get(other) !== false && (await owned(other)));
        checked.set(at(root, kind), answers);
        return result.value;
      }
      if (failure)
        for (const folders of present())
          if (!answers.has(folders)) answers.set(folders, !before || before.get(folders) === true);
      checked.set(at(root, kind), answers);
      if (failure) return failure.value;
      throw Error('No access');
    },
    /** `orNothing`: also when nothing was read yet. */
    gave(root: string, kind: Kind, reader: Reader, orNothing = false) {
      if (reader.scope.owner) return true;
      const answers = checked.get(at(root, kind));
      return answers ? answers.get(foldersOf(reader)) === true : orNothing;
    },
    unchecked(root: string, reader: Reader) {
      if (reader.scope.owner) return false;
      return (['info', 'changes'] as const).some((kind) => {
        const answers = checked.get(at(root, kind));
        return !!answers && !answers.has(foldersOf(reader));
      });
    },
    forget(root: string) {
      for (const kind of ['info', 'changes'] as const) checked.delete(at(root, kind));
    },
  };
}
