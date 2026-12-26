import { describe, expect, it } from 'vitest';
import {
  CONDUIT_VERSION,
  readReviewNotesArtifact,
  serializeReviewNotesArtifact,
} from './conduit-store';

describe('conduit-store envelope', () => {
  it('serializes a review-notes envelope with conduit version, kind, updatedAt, and data', () => {
    const json = serializeReviewNotesArtifact({ version: 1, notes: [] }, 3000);
    const parsed = JSON.parse(json);
    expect(parsed.conduit).toBe(CONDUIT_VERSION);
    expect(parsed.kind).toBe('review-notes');
    expect(parsed.updatedAt).toBe(3000);
    expect(parsed.data).toEqual({ version: 1, notes: [] });
  });

  it('reads an absent blob as empty, a bare or newer envelope as its payload, and refuses the rest', () => {
    const empty = { version: 1, notes: [] };
    expect(readReviewNotesArtifact(undefined)).toEqual(empty);
    expect(readReviewNotesArtifact(JSON.stringify(empty))).toEqual(empty);
    const newer = { conduit: 999, kind: 'other', updatedAt: 1, data: empty };
    expect(readReviewNotesArtifact(JSON.stringify(newer))).toEqual(empty);
    expect(() => readReviewNotesArtifact('not json')).toThrow('not valid JSON');
    for (const invalid of ['{}', '[]', 'null'])
      expect(() => readReviewNotesArtifact(invalid), invalid).toThrow();
  });
});
