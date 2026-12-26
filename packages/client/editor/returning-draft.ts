import { FILE_GONE } from '@conduit/workspace/file-gone';
import { requestHostUntilAbort } from '../host-request';
import type { FileSaves } from './file-save-controller';

function waitForSave(saves: FileSaves, path: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    function check() {
      if (!signal.aborted && saves.getStatus(path)?.phase === 'saving') return;
      unsubscribe();
      signal.removeEventListener('abort', check);
      resolve();
    }
    const unsubscribe = saves.subscribe(check);
    signal.addEventListener('abort', check, { once: true });
    check();
  });
}

/** Check the retained buffer against the returning machine without using an older watcher reply. */
export async function checkReturningDraft(saves: FileSaves, path: string, signal: AbortSignal) {
  const draft = () => saves.unsavedTexts().find((file) => file.path === path);
  while (!signal.aborted) {
    if (saves.getStatus(path)?.phase === 'saving') await waitForSave(saves, path, signal);
    if (signal.aborted) return;
    const before = draft();
    if (!before) return;
    const reply = await requestHostUntilAbort(
      (requestId) => ({ type: 'readFile', path, auto: true, requestId }),
      ['fileContent'],
      AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    );
    if (!reply || signal.aborted) return;
    const { doc } = reply;
    if (doc.path !== path || (doc.error !== undefined && doc.error !== FILE_GONE)) return;
    const after = draft();
    if (!after) return;
    if (after.baseline !== before.baseline || saves.getStatus(path)?.phase === 'saving') continue;
    if (doc.error === FILE_GONE) saves.markConflict(path, 'deleted');
    else if (doc.binary || doc.truncated || doc.content !== after.baseline)
      saves.markConflict(path, 'changed', doc.hash);
    return;
  }
}
