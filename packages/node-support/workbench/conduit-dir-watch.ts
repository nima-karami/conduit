// Shared `.conduit/` directory watch primitive: an `fs.watch` on a project's `.conduit/` (or a
// subdirectory), filtered to the caller's filenames and debounced, so each watcher only supplies
// WHAT it watches and HOW it reacts on settle.

import * as path from 'node:path';
import { type DirWatch, watchDirWhilePresent } from '../watch-dir';
import { conduitDir } from './conduit-fs';

const DEFAULT_DEBOUNCE_MS = 250;

/**
 * Called for each raw fs event with the touched filename (null = platform gave none).
 * Return `false` to IGNORE this event entirely (don't (re)schedule the debounce) — e.g. an
 * event for an unrelated file in `.conduit/`. Return `true` (or void) to accept it.
 */
export type OnDirEvent = (filename: string | null) => boolean | undefined;

/**
 * A debounced watch on one project's `.conduit/` directory, or a subdirectory of it
 * (`{ subdir: 'plans' }` — the plan watcher's whole tree of interest). `start` attaches the watch
 * — or, while the dir is missing, waits for it to appear (watching must never create the committed
 * dir), and does so again whenever it is deleted and recreated; `stop` tears it down and clears the
 * debounce. The owner passes an `onEvent` that runs on each raw fs event (to accumulate state) and
 * an `onSettle` that runs once the debounce elapses. Filtering by filename is the owner's job
 * inside `onEvent`.
 */
export class ConduitDirWatch {
  private watch: DirWatch | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly debounceMs: number = DEFAULT_DEBOUNCE_MS,
    private readonly label = 'conduit-dir-watch',
  ) {}

  /**
   * Attach to `<projectRoot>/.conduit/<subdir>`. Replaces any prior watch. A debounce pending when
   * the directory vanishes or the watch errors still settles (the events for its entries arrive
   * before the vanish).
   */
  start(
    projectRoot: string,
    onEvent: OnDirEvent,
    onSettle: () => void,
    opts?: { subdir?: string },
  ): void {
    this.stop();
    const dir = path.join(conduitDir(projectRoot), opts?.subdir ?? '');
    this.watch = watchDirWhilePresent(
      dir,
      { log: (message) => console.warn(`[${this.label}] ${message}`) },
      (_event, filename) => {
        if (onEvent(filename) === false) return; // event vetoed (unrelated file)
        this.schedule(onSettle);
      },
    );
  }

  /** Detach the watch and cancel any pending debounce. */
  stop(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.watch?.close();
    this.watch = null;
  }

  private schedule(onSettle: () => void): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      try {
        onSettle();
      } catch {
        // A document that can't be opened. Nobody asked for it just now, and the next request for it says so.
        console.warn(`[${this.label}] settle failed`);
      }
    }, this.debounceMs);
  }
}
