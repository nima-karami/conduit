/**
 * What each shard of an e2e run accounts for. A shard's journal (run-smoke.mjs `--json`) is the only
 * witness of a scenario that started, so a shard that lost its journal is not read as one that never ran.
 */

const STEP = 'Run scenarios';

/** The newest attempt's journal of each shard: `shard-<n>-attempt-<k>.json`. */
export function journalFiles(names) {
  const latest = new Map();
  for (const file of names) {
    const match = /^shard-(\d+)-attempt-(\d+)\.json$/.exec(file);
    if (!match) throw new Error(`Unexpected results file: ${file}`);
    const [shard, attempt] = [Number(match[1]), Number(match[2])];
    if (!(latest.get(shard)?.attempt >= attempt)) latest.set(shard, { shard, attempt, file });
  }
  return [...latest.values()].sort((a, b) => a.shard - b.shard);
}

/**
 * Shards whose scenarios began, from a run attempt's jobs. GitHub copies the jobs an attempt didn't
 * repeat into it with their old times, so `since` (the attempt's start) leaves those out.
 *
 * @returns {{ shard: number, clean: boolean }[]}
 */
export function startedShards(jobs, since) {
  const started = [];
  for (const job of jobs) {
    const shard = /(?:^|\/ )shard (\d+)$/.exec(job.name)?.[1];
    if (!shard || job.status !== 'completed') continue;
    if (since && Date.parse(job.started_at) < Date.parse(since)) continue;
    const step = job.steps?.find(({ name }) => name === STEP);
    if (job.conclusion === 'skipped' || step?.conclusion === 'skipped') continue;
    // A lost runner can leave a job with no steps listed, and then nothing says it hadn't begun.
    if (!step && job.steps?.length) continue;
    started.push({ shard: Number(shard), clean: step?.conclusion === 'success' });
  }
  return started;
}

/** Journals plus, for a shard that began and left none, a row per scenario that says so. */
export function withLostJournals(plan, journals, started) {
  const have = new Set(journals.map(({ shard }) => shard));
  // A clean step means every scenario in it passed, so there is no failure to lose.
  const lost = started.filter(({ shard, clean }) => !clean && !have.has(shard));
  return [
    ...journals,
    ...lost.map(({ shard }) => ({
      shard,
      results: (plan.shards.find(({ index }) => index + 1 === shard)?.names ?? []).map((name) => ({
        name,
        status: 'UNFINISHED',
        seconds: 0,
        attempts: 1,
      })),
    })),
  ];
}
