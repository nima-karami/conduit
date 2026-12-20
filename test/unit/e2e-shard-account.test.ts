import { describe, expect, it } from 'vitest';
import { mergeResults } from '../e2e/ci-merge-results.mjs';
import { journalFiles, startedShards, withLostJournals } from '../e2e/ci-shard-account.mjs';

const job = (over = {}) => ({
  name: 'shard 1',
  status: 'completed',
  conclusion: 'failure',
  started_at: '2026-12-20T18:41:00Z',
  steps: [{ name: 'Run scenarios', conclusion: 'failure' }],
  ...over,
});
const step = (conclusion: string | null) => [{ name: 'Run scenarios', conclusion }];

describe('which shards began', () => {
  it('counts a shard whose scenarios ran, or that lost its step list', () => {
    expect(startedShards([job()])).toEqual([{ shard: 1, clean: false }]);
    expect(startedShards([job({ steps: step('success') })])).toEqual([{ shard: 1, clean: true }]);
    expect(startedShards([job({ steps: step('cancelled') })])).toEqual([
      { shard: 1, clean: false },
    ]);
    for (const steps of [[], undefined])
      expect(startedShards([job({ steps })])).toEqual([{ shard: 1, clean: false }]);
    expect(startedShards([job({ name: 'e2e / shard 12' })])).toEqual([{ shard: 12, clean: false }]);
  });

  it('leaves out one that stopped before them, is still going, or ran in an earlier attempt', () => {
    expect(startedShards([job({ steps: [{ name: 'npm ci', conclusion: 'failure' }] })])).toEqual(
      [],
    );
    expect(startedShards([job({ steps: step('skipped') })])).toEqual([]);
    expect(startedShards([job({ conclusion: 'skipped', steps: [] })])).toEqual([]);
    expect(startedShards([job({ status: 'in_progress' })])).toEqual([]);
    expect(startedShards([job({ name: 'report' })])).toEqual([]);
    expect(startedShards([job()], '2026-12-20T18:42:00Z')).toEqual([]);
  });
});

describe('what a shard accounts for', () => {
  const plan = {
    shards: [
      { index: 0, names: ['a', 'b'] },
      { index: 1, names: ['c'] },
    ],
  };
  const row = (name: string, status: string) => ({ name, status, seconds: 1, attempts: 1 });
  const meta = {
    sha: 'abc',
    nonce: 'n',
    selection: 'names',
    verify: 'skipped',
    prepare: 'success',
  };
  const merged = (journals: Parameters<typeof withLostJournals>[1], clean = false) =>
    mergeResults(
      plan,
      withLostJournals(plan, journals, [{ shard: 2, clean }]),
      meta as unknown as Parameters<typeof mergeResults>[2],
    );

  it('reads the newest attempt of each shard, whatever order the files come in', () => {
    const names = ['shard-1-attempt-1.json', 'shard-1-attempt-2.json', 'shard-2-attempt-1.json'];
    const newest = ['shard-1-attempt-2.json', 'shard-2-attempt-1.json'];
    expect(journalFiles(names).map(({ file }) => file)).toEqual(newest);
    expect(journalFiles([...names].reverse()).map(({ file }) => file)).toEqual(newest);
    expect(() => journalFiles(['notes.txt'])).toThrow('Unexpected results file');
  });

  it('fails a run whose scenario began and never ended', () => {
    const first = { shard: 1, results: [row('a', 'PASS'), row('b', 'UNFINISHED')] };
    const result = merged([first, { shard: 2, results: [row('c', 'PASS')] }]);
    expect(result.status).toBe('failed');
  });

  it('only a shard that never began leaves its scenarios to a rerun', () => {
    const first = { shard: 1, results: [row('a', 'PASS'), row('b', 'PASS')] };
    const statusOfC = (journals: typeof result) =>
      journals.results.find(({ name }) => name === 'c');
    const result = merged([first]);
    expect(statusOfC(result)).toMatchObject({ status: 'UNFINISHED' });
    expect(result.status).toBe('failed');
    // Its step passed, so what is missing is only the paperwork.
    expect(statusOfC(merged([first], true))).toMatchObject({ status: 'INFRA' });
  });
});
