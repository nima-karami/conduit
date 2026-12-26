import type { createDocuments } from './documents/window-documents';
import type { ClientPart } from './part';

/** Plans and their comments, for one client. */
export function createDocumentsPart(
  window: ReturnType<ReturnType<typeof createDocuments>['open']>,
): ClientPart {
  return { post: (message) => window.post(message), call: () => null, close: window.close };
}
