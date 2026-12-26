// Host-side live watcher for a project's `.conduit/review-notes.json`. It exists for ONE reason:
// picking up an EXTERNAL (agent) edit (spec 2026-08-27-review-supercharge §2 Lane F). Every change
// the app itself makes reaches the other window by broadcast, not by the filesystem — which is why
// the app's own write is suppressed here and why `.conduit/` is out of `fsChanged` entirely
// (packages/workspace/files/watch-filter.ts).
import { readReviewNotesArtifact } from '@conduit/workspace/conduit-store';
import { notesFingerprint, type ReviewNotesData } from '@conduit/workspace/review-notes';
import { ConduitDirWatch } from '../files/conduit-dir-watch';
import { REVIEW_NOTES_FILE_NAME, readReviewNotesBlob } from '../files/conduit-fs';

export type OnExternalNotes = (notes: ReviewNotesData) => void;

export class NotesWatcher {
  private readonly watch_: ConduitDirWatch;
  private root = '';
  private onChange: OnExternalNotes | null = null;
  private lastWritten: string | undefined;

  constructor(debounceMs = 250) {
    this.watch_ = new ConduitDirWatch(debounceMs, 'notes-watcher');
  }

  /** Start watching `<projectRoot>/.conduit/review-notes.json`; replaces any prior watch. */
  watch(projectRoot: string, onChange: OnExternalNotes): void {
    this.stop();
    if (!projectRoot) return;
    this.root = projectRoot;
    this.onChange = onChange;
    this.watch_.start(
      projectRoot,
      (filename) => !filename || filename === REVIEW_NOTES_FILE_NAME,
      () => this.readbackAndEmit(),
    );
  }

  /** Fingerprint of the notes the app is about to write, so the imminent FS event is its own echo. */
  recordWrite(fingerprint: string): void {
    this.lastWritten = fingerprint;
  }

  /** Also drops the recorded fingerprint, so it never leaks across projects. */
  stop(): void {
    this.watch_.stop();
    this.root = '';
    this.onChange = null;
    this.lastWritten = undefined;
  }

  private readbackAndEmit(): void {
    if (!this.root || !this.onChange) return;
    let notes: ReviewNotesData;
    try {
      const blob = readReviewNotesBlob(this.root);
      if (blob === undefined) return;
      notes = readReviewNotesArtifact(blob);
    } catch {
      // Mid-write, locked (common on Windows during an external writer's rename) or corrupt. An empty list would go
      // over the user's notes.
      return;
    }
    if (notesFingerprint(notes) === this.lastWritten) return;
    this.onChange(notes);
  }
}
