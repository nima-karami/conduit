import { qualify, split } from '@conduit/workspace/contracts/machine-id';
import { normalizeRoot } from '@conduit/workspace/review-marks';
import type { SaveKind } from './auto-save-policy';
import { setDocumentDirty } from './dirty-store';
import type { DocumentDraft } from './document-draft';
import type { FileSaveStatus } from './file-save-controller';

const active = new Set<string>();
const drafts = new Map<
  string,
  {
    root: string;
    status(): FileSaveStatus;
    save(kind: SaveKind): Promise<boolean>;
    discard(): void;
  }
>();
const listeners = new Set<() => void>();

export function registerDocumentDraft<T, V>(
  root: string,
  file: string,
  draft: DocumentDraft<T, V>,
) {
  const { machine, id } = split(root);
  const path = `${id.replace(/[\\/]$/, '')}/.conduit/${file}`;
  const key = machine ? qualify(machine, path) : path;
  const update = () => {
    const { edit } = draft.snapshot();
    if (edit) {
      active.add(key);
      setDocumentDirty(key, true);
    } else if (drafts.get(key) === entry) {
      active.delete(key);
      setDocumentDirty(key, false);
    }
    listeners.forEach((listener) => {
      listener();
    });
  };
  const entry = {
    root,
    status(): FileSaveStatus {
      const { edit, saving, conflict, error } = draft.snapshot();
      return {
        edited: edit !== undefined,
        conflict: conflict ? 'changed' : null,
        phase: conflict
          ? 'conflict'
          : saving
            ? 'saving'
            : error
              ? 'failed'
              : edit
                ? 'dirty'
                : 'clean',
        error,
      };
    },
    save(kind: SaveKind) {
      return new Promise<boolean>((resolve) => {
        const finish = (ok: boolean) => {
          clearTimeout(timer);
          unsubscribe();
          resolve(ok);
        };
        const check = () => {
          const state = draft.snapshot();
          if (!state.edit) finish(true);
          else if (state.conflict || state.error) finish(false);
        };
        const unsubscribe = draft.subscribe(check);
        const timer = setTimeout(() => finish(false), 5_000);
        if (kind === 'force') draft.keep();
        else draft.flush();
        check();
      });
    },
    discard: draft.discard,
  };
  drafts.set(key, entry);
  draft.subscribe(update);
}

export function documentRoot(root: string) {
  const { machine, id } = split(root);
  return qualify(machine, normalizeRoot(id));
}

export function draftPaths(root: string) {
  const canonical = documentRoot(root);
  return [...active].filter((path) => documentRoot(drafts.get(path)?.root ?? '') === canonical);
}

export function discardDrafts(paths: readonly string[]) {
  for (const path of paths) drafts.get(path)?.discard();
}

export const unsavedDrafts = {
  getStatus: (key: string) => drafts.get(key)?.status(),
  save: (key: string, kind: SaveKind) => drafts.get(key)?.save(kind),
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};
