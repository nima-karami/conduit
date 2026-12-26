// The `.conduit/` artifact format: a thin, versioned envelope wrapping a domain payload. Pure +
// unit-tested; see docs/adr/0002-conduit-artifact-format.md. Host FS wiring lives in
// apps/desktop/main/files/conduit-fs.ts — this module never touches the disk.

import {
  emptyNotesData,
  type ReviewNotesData,
  restoreNotes,
  serializeNotes,
} from '../review/review-notes';

/** Envelope (wrapper) format version. Bumped only if the wrapper shape changes — the
 *  payload self-versions via `data.version`, so this is NOT the schema version. */
export const CONDUIT_VERSION = 1;

/** Which artifact an envelope carries. */
export type ConduitKind =
  // Line-anchored review notes, in-project because the agent is meant to read them (spec
  // 2026-08-27-review-supercharge §2 Lane F).
  | 'review-notes'
  // Block-anchored comments on one interactive plan document, a sidecar next to the `.md`
  // (spec 2026-09-19-interactive-plan §3).
  | 'plan-comments';

interface ConduitEnvelope<T> {
  conduit: number;
  kind: ConduitKind;
  /** Epoch ms of the last write — provenance, not load-bearing. */
  updatedAt: number;
  data: T;
}

export function wrap<T>(kind: ConduitKind, data: T, updatedAt: number): ConduitEnvelope<T> {
  return { conduit: CONDUIT_VERSION, kind, updatedAt, data };
}

/** Serialize review notes as a `.conduit/review-notes.json` envelope (Lane F). */
export function serializeReviewNotesArtifact(
  data: ReviewNotesData,
  updatedAt: number = Date.now(),
): string {
  const payload = JSON.parse(serializeNotes(data)) as ReviewNotesData;
  return JSON.stringify(wrap('review-notes', payload, updatedAt), null, 2);
}

/** The payload of a conduit envelope, or of a bare (un-enveloped) document. `undefined` for an
 *  absent or empty blob. Bad JSON throws, and the error says nothing of the content. */
export function unwrapPayload(blob: string | undefined): unknown {
  if (!blob?.trim()) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(blob);
  } catch {
    throw new Error('it is not valid JSON');
  }
  if (parsed && typeof parsed === 'object' && 'conduit' in parsed && 'data' in parsed) {
    // Any `conduit` version: whether the payload can be read is for its own reader to say.
    return (parsed as ConduitEnvelope<unknown>).data;
  }
  return parsed;
}

/**
 * An absent document is `none`. One that is there and makes no sense throws: a person may have
 * saved half an edit, and taken for empty it would be replaced by the next save.
 */
function readArtifact<T>(
  blob: string | undefined,
  none: T,
  holds: (payload: object) => boolean,
  restore: (text: string) => T,
): T {
  const payload = unwrapPayload(blob);
  if (payload === undefined) return none;
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload) || !holds(payload))
    throw new Error(NOT_THIS_KIND);
  return restore(JSON.stringify(payload));
}
export const NOT_THIS_KIND = 'it does not hold what it should';

/** Read a review-notes envelope (or a bare `ReviewNotesData`); EMPTY when absent. */
export function readReviewNotesArtifact(blob: string | undefined): ReviewNotesData {
  return readArtifact(
    blob,
    emptyNotesData(),
    (payload) =>
      'version' in payload &&
      payload.version === 1 &&
      'notes' in payload &&
      Array.isArray(payload.notes),
    restoreNotes,
  );
}
