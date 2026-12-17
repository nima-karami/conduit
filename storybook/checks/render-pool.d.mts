export function renderPoolSize(jobs: number, cpus: number): number;

export function renderPool<Job, Result, Failure>(
  jobs: Job[],
  workers: number,
  open: () => Promise<{ visit(job: Job): Promise<Result>; close(): Promise<void> }>,
  failure: (job: Job, error: unknown, duration: number) => Failure,
): Promise<(Result | Failure)[]>;
