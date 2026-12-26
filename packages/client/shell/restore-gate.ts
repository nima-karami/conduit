import type { PersistedDoc } from '@conduit/workspace/protocol';

/**
 * One tab restore per renderer load. The host answers every `ready` with `restoreDocs`, empty
 * when there is nothing to restore, so only the first answer counts: a later one carries what this
 * load has saved since, and applying it would replace the tabs open now with an older copy.
 */
export function createRestoreGate() {
  let answered = false;
  let pending: PersistedDoc[] | null = null;
  return {
    answer(docs: PersistedDoc[]) {
      if (answered) return;
      answered = true;
      if (docs.length > 0) pending = docs;
    },
    /** Waiting to restore: the tabs need this window's sessions before they can attach. */
    hasPending: () => pending !== null,
    take() {
      const docs = pending;
      pending = null;
      return docs;
    },
  };
}
