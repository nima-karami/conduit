import * as path from 'node:path';
import { Worker } from 'node:worker_threads';
import type {
  ContentSearchCaps,
  ContentSearchResponse,
  SearchQuery,
} from '@conduit/workspace/content-search';

export interface RegexSearchRequest {
  root: string;
  query: SearchQuery;
  files?: { abs: string; rel: string; place?: number }[];
  limits?: SearchLimits;
}

/** For a search that isn't of one folder. `deadlineMs` ends the worker, `caps` what it looks for. */
export interface SearchLimits {
  deadlineMs: number;
  caps: ContentSearchCaps;
}

interface SearchJob {
  person?: string;
  start: () => void;
}

const MAX_WORKERS = 2;
const MAX_QUEUED = 8;
// One person may not keep the others waiting, however many devices they search from.
const MAX_QUEUED_PER_PERSON = 2;
// The core's 2 s search budget plus 500 ms for worker startup; queue time counts too.
const DEADLINE_MS = 2500;
const CANCEL_POLL_MS = 50;
export function createRegexSearch() {
  const queued: SearchJob[] = [];
  let active = 0;
  const searching = new Set<string>();
  const free = (person?: string) =>
    active < MAX_WORKERS && (person === undefined || !searching.has(person));

  function drain(): void {
    for (;;) {
      const at = queued.findIndex(({ person }) => free(person));
      if (at < 0) return;
      queued.splice(at, 1)[0].start();
    }
  }

  return function runRegexSearch(
    request: RegexSearchRequest,
    isCancelled?: () => boolean,
    /** Who searches, when that can be several people. */
    person?: string,
  ): Promise<ContentSearchResponse> {
    if (isCancelled?.()) return Promise.resolve({ files: [], truncated: true });
    const waiting = queued.filter((job) => person !== undefined && job.person === person).length;
    if (!free(person) && (queued.length >= MAX_QUEUED || waiting >= MAX_QUEUED_PER_PERSON)) {
      return Promise.resolve({
        files: [],
        truncated: true,
        error: 'Too many searches are running.',
      });
    }
    return new Promise((resolve) => {
      let worker: Worker | undefined;
      let running = false;
      let settled = false;
      const job: SearchJob = { person, start };
      const deadline = setTimeout(() => {
        finish({
          files: [],
          truncated: true,
          truncatedBy: 'time',
          error: 'Search exceeded its time limit.',
        });
      }, request.limits?.deadlineMs ?? DEADLINE_MS);
      const cancellation = isCancelled
        ? setInterval(() => {
            if (isCancelled()) finish({ files: [], truncated: true });
          }, CANCEL_POLL_MS)
        : undefined;

      function release(result: ContentSearchResponse): void {
        if (running) {
          active--;
          if (person !== undefined) searching.delete(person);
        }
        resolve(result);
        drain();
      }

      function finish(result: ContentSearchResponse): void {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        if (cancellation) clearInterval(cancellation);
        const index = queued.indexOf(job);
        if (index >= 0) queued.splice(index, 1);
        if (worker) {
          void worker.terminate().then(
            () => release(result),
            () => release(result),
          );
        } else release(result);
      }

      function start(): void {
        if (settled) return;
        running = true;
        active++;
        if (person !== undefined) searching.add(person);
        try {
          worker = new Worker(path.join(__dirname, 'content-search-worker.js'), {
            workerData: request,
          });
          worker.on('message', (result: ContentSearchResponse) => finish(result));
          worker.on('error', (error: unknown) =>
            finish({
              files: [],
              truncated: false,
              error: error instanceof Error ? error.message : String(error),
            }),
          );
          worker.on('exit', () => {
            if (!settled)
              finish({
                files: [],
                truncated: false,
                error: 'Search worker exited without results.',
              });
          });
        } catch (error) {
          finish({
            files: [],
            truncated: false,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }

      if (free(person)) start();
      else queued.push(job);
    });
  };
}
