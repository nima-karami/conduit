export function renderPoolSize(jobs, cpus) {
  return Math.min(jobs, 8, cpus);
}

export async function renderPool(jobs, workers, open, failure) {
  const results = new Array(jobs.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: workers }, async () => {
      let worker;
      try {
        for (let index = next++; index < jobs.length; index = next++) {
          const job = jobs[index];
          const started = performance.now();
          try {
            worker ??= await open();
            results[index] = await worker.visit(job);
          } catch (error) {
            results[index] = failure(job, error, performance.now() - started);
            if (worker) {
              const failed = worker;
              worker = undefined;
              try {
                await failed.close();
              } catch (closeError) {
                const message = error instanceof Error ? error.message : String(error);
                results[index] = failure(
                  job,
                  new Error(`${message}; page cleanup failed: ${closeError}`),
                  performance.now() - started,
                );
              }
            }
          }
        }
      } finally {
        await worker?.close();
      }
    }),
  );
  return results;
}
