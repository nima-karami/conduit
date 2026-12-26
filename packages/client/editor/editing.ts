import { onDemand } from '../on-demand';
import type { FileSaves } from './file-save-controller';
import { unsavedDrafts } from './unsaved-drafts';

/** Without this code no file is open in an editor, so nothing is unsaved and nothing is indexed. */
export const editing = onDemand(() => import('./editing-code').then((m) => m.editingCode));

type Saves = Pick<FileSaves, 'getStatus' | 'isPartial' | 'save' | 'subscribe'>;
/** Unsaved buffers for the close dialogs, whether or not there are any editors yet. */
export const unsaved: Saves = {
  getStatus: (key) => {
    const draft = unsavedDrafts.getStatus(key);
    return draft?.edited ? draft : (editing.now()?.fileSaves.getStatus(key) ?? draft);
  },
  isPartial: (key) => editing.now()?.fileSaves.isPartial(key) ?? false,
  save: async (key, kind) =>
    (await (unsavedDrafts.getStatus(key)?.edited
      ? unsavedDrafts.save(key, kind)
      : editing.now()?.fileSaves.save(key, kind))) ?? false,
  subscribe(listener) {
    const files = editing.now()?.fileSaves.subscribe(listener);
    const drafts = unsavedDrafts.subscribe(listener);
    return () => {
      files?.();
      drafts();
    };
  },
};

/** What quitting waits for. */
export const savesBeforeQuit: Pick<FileSaves, 'flushAll' | 'whenIdle' | 'setToastsSuppressed'> = {
  flushAll: async (trigger) => editing.now()?.fileSaves.flushAll(trigger),
  whenIdle: async () => editing.now()?.fileSaves.whenIdle(),
  setToastsSuppressed: (on) => editing.now()?.fileSaves.setToastsSuppressed(on),
};
