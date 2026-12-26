import type { Handle, MessageKind, Priority } from '@conduit/workspace/conduit-mcp/types';
import type { PersonMessageFile } from './person-message';

export type ComposeAttempt = { key: string; message: string; expiresAt: number };
export type ComposeDraft = {
  to: Handle[];
  attachments: PersonMessageFile[];
  subject: string;
  body: string;
  priority: Priority;
  kind: MessageKind;
  sentThreadId: string | null;
  attempts: Map<Handle, ComposeAttempt>;
  personRecipients: Set<Handle>;
};

/** One renderer owns one set of drafts. A different app window or browser tab has its own. */
const drafts = new Map<string | null, ComposeDraft>();
let generation = 0;

export function readComposeDraft(key: string | null) {
  return { draft: drafts.get(key), generation };
}

export function keepComposeDraft(key: string | null, draft: ComposeDraft, version: number) {
  if (version === generation) drafts.set(key, draft);
}

/** A late send completion can clear only the draft its composer saved. */
export function clearComposeDraft(
  key: string | null,
  version: number,
  saved: ComposeDraft | undefined,
) {
  if (saved && version === generation && drafts.get(key) === saved) drafts.delete(key);
}

export function forgetComposeDrafts() {
  generation++;
  drafts.clear();
}

export function forgetPersonMailReceipts(person: string) {
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith('["conduit-mail",')) continue;
      const scope: unknown = JSON.parse(key.slice(0, key.lastIndexOf('/')));
      if (Array.isArray(scope) && scope[2] === person) localStorage.removeItem(key);
    }
  } catch {
    // Storage may already have been cleared by the browser.
  }
}
