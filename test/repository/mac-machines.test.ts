import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { jobRuns } from '../helpers/gh-expression';

interface Concurrency {
  group: string;
  queue?: string;
  'cancel-in-progress'?: unknown;
}
interface Job {
  'runs-on'?: string;
  uses?: string;
  if?: string;
  environment?: unknown;
  permissions?: Record<string, string>;
  strategy?: { 'fail-fast'?: boolean; matrix: { os?: string[]; exclude?: string } };
  concurrency?: Concurrency;
  steps?: { uses?: string; run?: string; with?: Record<string, unknown> }[];
}
interface Workflow {
  name: string;
  on: Record<string, unknown> & {
    schedule?: { cron: string }[];
    workflow_run?: { workflows: string[]; types: string[] };
  };
  permissions?: Record<string, string>;
  concurrency?: Concurrency;
  jobs: Record<string, Job>;
}
const dir = join(__dirname, '../../.github/workflows');
const all = new Map(
  readdirSync(dir).map((file) => [file, parse(readFileSync(join(dir, file), 'utf8')) as Workflow]),
);
const read = (file: string) => {
  const found = all.get(file);
  if (!found) throw new Error(`no ${file}`);
  return found;
};
const onMac = (job: Job) =>
  /^macos-/.test(job['runs-on'] ?? '') || job.strategy?.matrix.os?.some((os) => /^macos-/.test(os));
const macFiles = [...all].filter(([, { jobs }]) => Object.values(jobs).some(onMac));

describe('restart-mac-jobs.yml', () => {
  const restart = read('restart-mac-jobs.yml');
  const job = restart.jobs.restart;

  it('watches every workflow that uses a Mac, itself or through one it calls', () => {
    const calls = macFiles.map(([file]) => `./.github/workflows/${file}`);
    const users = [...all.values()].filter(({ jobs }) =>
      Object.values(jobs).some(
        (j) =>
          onMac(j) ||
          (calls.includes(j.uses ?? '') &&
            !(
              j.uses === './.github/workflows/network-install.yml' &&
              j.if?.includes("github.event_name == 'pull_request'")
            )),
      ),
    );
    expect(users.length).toBeGreaterThan(5);
    expect(Object.keys(restart.on)).toEqual(['workflow_run']);
    expect(restart.on.workflow_run?.types).toEqual(['completed']);
    expect([...(restart.on.workflow_run?.workflows ?? [])].sort()).toEqual(
      users.map(({ name }) => name).sort(),
    );
  });

  it("runs only main's own script, with the right to restart and nothing else", () => {
    expect(Object.keys(restart.jobs)).toEqual(['restart']);
    expect(restart.permissions).toEqual({});
    expect(job.permissions).toEqual({ contents: 'read', actions: 'write' });
    expect(job.environment).toBeUndefined();
    expect(job.if).toBe("github.event.workflow_run.conclusion == 'failure'");
    const checkout = job.steps?.find(({ uses }) => uses?.startsWith('actions/checkout@'));
    expect(checkout?.with).toEqual({ 'persist-credentials': false });
    expect(job.steps?.flatMap(({ run }) => run ?? [])).toEqual([
      'node test/e2e/ci/ci-mac-restart.mjs',
    ]);
  });

  // A matrix that stops its other jobs would leave a Mac job that looks as if it got no machine.
  it('can trust that a Mac job without a machine was not stopped by a failure beside it', () => {
    for (const [file, { jobs }] of macFiles)
      for (const [name, j] of Object.entries(jobs))
        if (onMac(j) && j.strategy) expect(j.strategy['fail-fast'], `${file} ${name}`).toBe(false);
  });
});

describe('the Mac jobs of one commit', () => {
  const REF = '$' + '{{ github.ref }}';

  it.each(['mac-e2e', 'mac-remote', 'mac-update'])('%s waits its turn in one queue', (name) => {
    const { jobs, concurrency } = read(`${name}.yml`);
    // `queue: max`: by default a third job would cancel the second instead of waiting.
    expect(jobs[name].concurrency).toEqual({ group: `mac-machine-${REF}`, queue: 'max' });
    // The same group on the workflow would make it wait for itself.
    expect(concurrency?.group).not.toContain('mac-machine');
  });

  it('network-install.yml queues its Mac there too, and no other system', () => {
    const { concurrency, strategy } = read('network-install.yml').jobs.installation;
    expect(strategy?.matrix.os).toEqual(['ubuntu-22.04', 'macos-latest', 'windows-latest']);
    expect(strategy?.matrix.exclude).toContain(
      `github.event_name == 'pull_request' && '[{"os":"macos-latest"}]' || '[]'`,
    );
    expect(concurrency?.queue).toBe('max');
    expect(concurrency?.group).toBe(
      '$' +
        "{{ matrix.os == 'macos-latest' && format('mac-machine-{0}', github.ref) || format('network-install-{0}-{1}', github.run_id, matrix.os) }}",
    );
  });

  it.each(['linux-native', 'network-install', 'mac-e2e', 'mac-remote', 'mac-update'])(
    'keeps the running main check when %s gets a newer push',
    (name) => {
      const workflow = read(`${name}.yml`);
      expect(workflow.on.push).toEqual({ branches: ['main'] });
      expect(workflow.on.pull_request).toBeUndefined();
      expect(workflow.concurrency?.queue).toBeUndefined();
      expect(workflow.concurrency?.group).toContain(`${name}-${REF}`);
      expect(workflow.concurrency?.group).toContain("github.event_name == 'push' && '-push'");
      const condition = String(workflow.concurrency?.['cancel-in-progress']);
      expect(jobRuns({ if: condition }, { github: { event_name: 'push' } })).toBe(false);
    },
  );

  it('starts the nightly ones at least two hours apart, before test-plan.yml looks for them', () => {
    const minutes = (file: string) => {
      const [minute, hour, ...days] = (read(file).on.schedule?.[0]?.cron ?? '').split(' ');
      expect(days).toEqual(['*', '*', '*']);
      return Number(hour) * 60 + Number(minute);
    };
    const nightly = macFiles.filter(([, { on }]) => on.schedule).map(([file]) => file);
    expect(nightly).toHaveLength(3);
    const times = [...nightly.map(minutes), minutes('test-plan.yml')];
    const sorted = [...times].sort((a, b) => a - b);
    expect(sorted.at(-1)).toBe(times.at(-1));
    for (const [at, time] of sorted.entries())
      if (at > 0) expect(time - sorted[at - 1]).toBeGreaterThanOrEqual(120);
  });
});
