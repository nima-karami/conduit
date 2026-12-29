import type { ChildProcess } from 'node:child_process';
import { spawn } from '@conduit/node-support/start-process';
import type { FolderAnswer, FolderMessage, FolderRequest } from './folder-process';

export type FolderOutcome = FolderAnswer | 'timeout' | 'cancelled';
export interface FolderRunner {
  /** Rejects when the process fails, which is a bug and not a state of the disk. */
  run(
    request: FolderRequest,
    options: { person: string; timeoutMs: number; signal?: AbortSignal },
  ): Promise<FolderOutcome>;
  close(): void;
}

const LIMIT = 8;
/** Of those, so one person's dead drive never keeps everyone else waiting. */
const PER_PERSON = 2;
const IDLE_MS = 30_000;
/** Above what one listing can lose to folders that never answer: FOLDER_PARALLEL a second, for five seconds. */
const FILE_THREADS = '256';

/** `ended`: killed, but not gone. A process stuck in the disk can outlive its kill, and still holds its place. */
type Worker = {
  child: ChildProcess;
  job: Job | null;
  person: string | null;
  idle?: NodeJS.Timeout;
  ended?: boolean;
};
type Job = {
  person: string;
  request: FolderRequest;
  worker: Worker | null;
  settle(result: FolderOutcome | Error): void;
};

/** Runs each request in a process of its own, and ends that process when it doesn't answer. */
export function createFolderRunner(o: {
  entry: string;
  limit?: number;
  spawn?: () => ChildProcess;
}): FolderRunner {
  const limit = o.limit ?? LIMIT;
  const workers = new Set<Worker>();
  const queue: Job[] = [];
  let closed = false;

  const end = (worker: Worker) => {
    clearTimeout(worker.idle);
    worker.ended = true;
    worker.job = null;
    worker.child.kill('SIGKILL');
  };

  const launch =
    o.spawn ??
    (() =>
      spawn(process.execPath, [o.entry], {
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        env: { ...process.env, UV_THREADPOOL_SIZE: FILE_THREADS },
        windowsHide: true,
      }));

  const start = (): Worker => {
    const child = launch();
    const worker: Worker = { child, job: null, person: null };
    workers.add(worker);
    const failed = (reason: string) => {
      const job = worker.job;
      end(worker);
      job?.settle(new Error(`The folder process ${reason}`));
      pump();
    };
    child.on('error', (error) => {
      // One that never started has no exit to wait for.
      if (child.pid === undefined) workers.delete(worker);
      failed(`failed: ${error.name}`);
    });
    child.on('exit', () => {
      workers.delete(worker);
      if (worker.ended) pump();
      else failed('ended');
    });
    child.on('message', (message: FolderMessage) => {
      const job = worker.job;
      if (!job) return;
      if ('fault' in message) return failed(`faulted: ${message.fault}`);
      worker.job = null;
      if (message.stuck) end(worker);
      else {
        worker.person = null;
        rest(worker);
      }
      job.settle(message.reply);
      pump();
    });
    return worker;
  };

  /** One stays warm, because starting a process is most of the time a small listing takes. */
  const rest = (worker: Worker) => {
    if ([...workers].some((w) => w !== worker && !w.job && !w.ended)) return end(worker);
    worker.idle = setTimeout(() => end(worker), IDLE_MS);
    worker.idle.unref();
  };

  const pump = () => {
    while (!closed && queue.length > 0) {
      const free = [...workers].find((w) => !w.job && !w.ended);
      if (!free && workers.size >= limit) return;
      const held = (person: string) => [...workers].filter((w) => w.person === person).length;
      const at = queue.findIndex((j) => held(j.person) < PER_PERSON);
      if (at < 0) return;
      const [job] = queue.splice(at, 1);
      const worker = free ?? start();
      clearTimeout(worker.idle);
      worker.job = job;
      worker.person = job.person;
      job.worker = worker;
      // A failed send also ends the process, and its exit is what settles the job.
      worker.child.send(job.request, (error) => error && worker.child.kill('SIGKILL'));
    }
  };

  /** The job is over before its process answered. */
  const abandon = (job: Job, outcome: 'timeout' | 'cancelled') => {
    if (job.worker) end(job.worker);
    else queue.splice(queue.indexOf(job), 1);
    job.settle(outcome);
    pump();
  };

  return {
    run: (request, { person, timeoutMs, signal }) =>
      new Promise((resolve, reject) => {
        if (closed || signal?.aborted) return resolve('cancelled');
        const cancel = () => abandon(job, 'cancelled');
        const timer = setTimeout(() => abandon(job, 'timeout'), timeoutMs);
        const job: Job = {
          person,
          request,
          worker: null,
          settle(result) {
            clearTimeout(timer);
            signal?.removeEventListener('abort', cancel);
            if (result instanceof Error) reject(result);
            else resolve(result);
          },
        };
        signal?.addEventListener('abort', cancel);
        queue.push(job);
        pump();
      }),
    close() {
      closed = true;
      const jobs = [...queue.splice(0), ...[...workers].flatMap((w) => w.job ?? [])];
      for (const worker of workers) end(worker);
      for (const job of jobs) job.settle('cancelled');
    },
  };
}
