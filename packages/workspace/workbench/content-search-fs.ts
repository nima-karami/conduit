import * as fs from 'node:fs';
import {
  type AsyncContentSearchDeps,
  type ContentSearchResponse,
  type SearchQuery,
  searchContentAsync,
} from '@conduit/workspace/content-search';
import { readRegular } from '../files/open-regular';
import { createRegexSearch, type SearchLimits } from './content-search-runner';

/**
 * Host-side wiring of the pure content-search core against the real filesystem. Kept
 * separate from packages/workspace/files/content-search.ts so the core stays node-free (the renderer preview
 * imports the core directly with an in-memory `deps`).
 *
 * Uses the ASYNC core so the walk never blocks the Electron main process: without this a
 * multi-second walk froze IPC, PTY byte-forwarding for every terminal, and all windows.
 * `fs.promises` + a `setImmediate` yield keep the event loop breathing; `stat` gates each
 * file's size before its body is read so a giant file is never slurped into memory. The
 * walker takes forward-slash paths; node's fs accepts those on every platform.
 */
export const hostAsyncDeps = (
  isCancelled?: () => boolean,
  files?: { abs: string; rel: string; place?: number }[],
): AsyncContentSearchDeps => ({
  readdir: (p) => fs.promises.readdir(p, { withFileTypes: true }),
  fileSize: async (p) => (await fs.promises.stat(p)).size,
  readFile: (p) => readRegular(p),
  now: () => Date.now(),
  yieldToEventLoop: () => new Promise((resolve) => setImmediate(resolve)),
  isCancelled,
  files,
});

/**
 * Run a project-wide content search off the main thread's critical path. `isCancelled`
 * lets the caller abort an in-flight walk once a newer query supersedes it. When `files`
 * is given (the caller's gitignore-respecting set), those are searched instead of walking
 * the tree; otherwise the core falls back to the bounded BFS walk (non-git roots).
 */
function createContentSearch() {
  const runRegexSearch = createRegexSearch();
  return function searchContentFs(
    root: string,
    query: SearchQuery,
    isCancelled?: () => boolean,
    files?: { abs: string; rel: string; place?: number }[],
    person?: string,
    limits?: SearchLimits,
  ): Promise<ContentSearchResponse> {
    if (query.regex) return runRegexSearch({ root, query, files, limits }, isCancelled, person);
    return searchContentAsync(root, query, hostAsyncDeps(isCancelled, files), limits?.caps);
  };
}
/** The process has one, so its limits hold for all who search. */
export const searchContentFs = createContentSearch();
