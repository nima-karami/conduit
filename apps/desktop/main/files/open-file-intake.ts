// Finder opens on macOS: Electron emits one `open-file` per path, and the first can come before
// `ready`. See docs/specs/archive/2026-12-18-mac-app.md §6.

export interface OpenFileIntake {
  push(path: string): void;
  /** Starts delivery, with everything buffered so far as the first open. */
  connect(open: (paths: string[]) => void): void;
}

/** `defer` ends the burst of events one Finder selection makes, so it opens as one job. */
export function createOpenFileIntake(d: { defer(fn: () => void): void }): OpenFileIntake {
  const pending = new Set<string>();
  let open: ((paths: string[]) => void) | null = null;
  let scheduled = false;
  const schedule = () => {
    if (!open || scheduled || pending.size === 0) return;
    scheduled = true;
    d.defer(() => {
      scheduled = false;
      const paths = [...pending];
      pending.clear();
      open?.(paths);
    });
  };
  return {
    push(path) {
      pending.add(path);
      schedule();
    },
    connect(fn) {
      open = fn;
      schedule();
    },
  };
}
