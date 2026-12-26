/** The most one answer holds, so a terminal and a person's own requests go between two of them. */
export const TREE_PART_BYTES = 32 * 1024;

/** The most folders one request can name. */
export const TREE_FIRST_MAX = 500;

/** The shape of a project in parts: see docs/specs/2026-12-26-session-prewarm.md §3. */
export type ReadTreeRequest =
  | {
      /** A folder to walk down from. */
      path: string;
      /** Counted as `folderCost` does. */
      maxBytes: number;
      /** Folders below it that come before the others. */
      first?: string[];
      /** Those folders alone, and nothing below them. */
      only?: true;
    }
  /** The next part of a walk. */
  | { path: string; walk: string };

export type ReadTreeResult =
  | {
      ok: true;
      /** The path below `path` and its `folderText`. A folder in neither list was not reached. */
      folders: [string, string][];
      /** Folders that can't be read, or that hold too much to send. */
      left: string[];
      /** Asks for the next part. Absent after the last one. */
      walk?: string;
    }
  | { ok: false; error: string };
