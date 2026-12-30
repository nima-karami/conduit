import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { freshScope } from '../../tools/verification/fresh-scope.mjs';
import { UNIT_PARTS } from '../../tools/verification/merge-unit-reports.mjs';
import { reusableChecks } from '../e2e/ci/ci-checks-proof.mjs';
import { type ReleaseDecision, releaseInventory } from '../e2e/ci/ci-full-proof.mjs';
import { gate } from '../e2e/ci/ci-release-gate.mjs';
import { fakeGh, runWithGh, type Stored } from '../helpers/ci-artifact-fixture';
import { jobRuns } from '../helpers/gh-expression';

interface Step {
  id?: string;
  name?: string;
  uses?: string;
  run?: string;
  if?: string;
  env?: Record<string, string>;
  with?: Record<string, string | number>;
  'continue-on-error'?: boolean;
  'timeout-minutes'?: number;
}
interface Job {
  needs?: string | string[];
  if?: string;
  uses?: string;
  with?: Record<string, unknown>;
  steps: Step[];
  strategy?: { matrix: Record<string, unknown> };
  'timeout-minutes'?: number;
  'continue-on-error'?: boolean;
}
const jobsOf = (name: string): Record<string, Job> =>
  parse(readFileSync(join(__dirname, '../../.github/workflows', name), 'utf8')).jobs;
const results = (jobs: Record<string, string>, outputs: Record<string, object> = {}) => ({
  needs: Object.fromEntries(
    Object.entries(jobs).map(([job, result]) => [job, { result, outputs: outputs[job] ?? {} }]),
  ),
});
const NOT_PASSED = ['failure', 'cancelled', 'skipped'];

describe('verify.yml', () => {
  const jobs = jobsOf('verify.yml');
  const reused = (value: string, shards = '[]') => ({
    evidence: { reused: value },
    storybook: { shards },
  });
  const broad = {
    static: 'success',
    unit: 'success',
    'unit-results': 'success',
    storybook: 'success',
    'storybook-browser': 'success',
    stories: 'success',
  };

  it('skips a check only for reused evidence or an empty selection', () => {
    for (const job of ['static', 'unit', 'storybook']) {
      expect(jobRuns(jobs[job], results({ evidence: 'success' }, reused('false')))).toBe(true);
      expect(jobRuns(jobs[job], results({ evidence: 'success' }, reused('true')))).toBe(false);
    }
    const planned = (shards: string) =>
      results({ storybook: 'success' }, { storybook: { shards } });
    expect(jobRuns(jobs.stories, planned('["1/1"]'))).toBe(true);
    expect(jobRuns(jobs.stories, planned('[]'))).toBe(false);
    expect(jobRuns(jobs['storybook-browser'], planned('[]'))).toBe(true);
    expect(jobRuns(jobs.fresh, {})).toBe(true);
  });

  it('records evidence only when every check passed', () => {
    const records = (patch = {}, evidence = 'false', shards = '[]') =>
      jobRuns(
        jobs.record,
        results({ evidence: 'success', ...broad, ...patch }, reused(evidence, shards)),
      );
    expect(records()).toBe(true);
    expect(records({ stories: 'skipped' })).toBe(true);
    expect(records({ stories: 'skipped' }, 'false', '["1/1"]')).toBe(false);
    expect(records({}, 'true')).toBe(false);
    for (const result of ['failure', 'cancelled']) expect(records({ stories: result })).toBe(false);
    for (const job of Object.keys(broad).filter((job) => job !== 'stories'))
      for (const result of NOT_PASSED) expect(records({ [job]: result }), job).toBe(false);
  });

  it('ends with one check that passes only when all the others did', () => {
    const last = jobs['all-checks'];
    expect([...(last.needs ?? [])].sort()).toEqual(
      Object.keys(jobs)
        .filter((job) => job !== 'all-checks')
        .sort(),
    );
    expect(last.if).toBe('always()');
    expect(last.steps[0].run).toContain('[ "$PASSED" = true ]');
    const all = {
      ...broad,
      evidence: 'success',
      fresh: 'success',
      deployment: 'success',
      record: 'success',
    };
    const passes = (patch = {}, evidence = 'false') =>
      jobRuns({ if: last.steps[0].env?.PASSED }, results({ ...all, ...patch }, reused(evidence)));
    expect(passes()).toBe(true);
    const reusedJobs = Object.fromEntries(
      [...Object.keys(broad), 'record'].map((name) => [name, 'skipped']),
    );
    expect(passes(reusedJobs, 'true')).toBe(true);
    for (const job of Object.keys(all).filter((job) => job !== 'stories')) {
      for (const result of [...NOT_PASSED, undefined])
        expect(passes({ [job]: result }), job).toBe(false);
    }
    for (const job of ['evidence', 'fresh', 'deployment', 'unit', 'unit-results'])
      for (const result of ['failure', 'cancelled'])
        expect(passes({ ...reusedJobs, [job]: result }, 'true'), job).toBe(false);
  });

  it('requires a readable PR plan and every job it selected', () => {
    const github = { event_name: 'pull_request' };
    const all = {
      ...broad,
      evidence: 'success',
      fresh: 'success',
      deployment: 'success',
      record: 'success',
    };
    const gate = { if: jobs['all-checks'].steps[0].env?.PASSED };
    const names = ['installation', 'linux-native'];
    const context = (result: string, output: string, selected: string) => ({
      github,
      ...results(
        { ...all, plan: result, installation: selected, 'linux-native': selected },
        { plan: Object.fromEntries(names.map((name) => [name, output])) },
      ),
    });
    expect(jobRuns(gate, context('success', 'true', 'success'))).toBe(true);
    expect(jobRuns(gate, context('success', 'false', 'skipped'))).toBe(true);
    for (const name of names) {
      expect(jobRuns(jobs[name], context('failure', '', 'skipped'), { cancelled: true })).toBe(
        false,
      );
      for (const outcome of NOT_PASSED) {
        const selected = context('success', 'true', 'success');
        selected.needs[name].result = outcome;
        expect(jobRuns(gate, selected), name).toBe(false);
      }
      expect(jobRuns(jobs[name], context('success', 'false', 'skipped'))).toBe(false);
      for (const [result, output] of [
        ['failure', 'false'],
        ['cancelled', 'false'],
        ['success', ''],
      ]) {
        const missing = context(result, output, 'skipped');
        expect(jobRuns(jobs[name], missing)).toBe(true);
        expect(jobRuns(gate, missing)).toBe(false);
      }
      for (const event_name of [
        'push',
        'schedule',
        'workflow_dispatch',
        'workflow_call',
        'merge_group',
      ])
        expect(
          jobRuns(jobs[name], { ...context('success', 'true', 'success'), github: { event_name } }),
        ).toBe(false);
    }
  });

  it('reports a failed main verify gate without masking its exit status', () => {
    const { steps } = jobs['all-checks'];
    expect(steps[0].id).toBe('verdict');
    expect(steps[0].run).toContain('[ "$PASSED" = true ]');
    const reporter = steps.find(({ run }) => run?.includes('ci-main-health.mjs failure verify'));
    expect(reporter?.if).toBe(
      "failure() && steps.verdict.outcome == 'failure' && github.event_name == 'push' && github.ref == 'refs/heads/main'",
    );
    expect(reporter?.['continue-on-error']).toBe(true);
  });

  it('only lets advisory steps fail without failing the gate', () => {
    for (const [name, job] of Object.entries(jobs)) {
      expect(job['continue-on-error'], name).toBeUndefined();
      for (const step of job.steps ?? []) {
        if (
          name === 'all-checks' &&
          ['Check out main health reporter', 'Warn if main is red'].includes(step.name ?? '')
        ) {
          expect(step['continue-on-error']).toBe(true);
          expect(step.if).toContain("github.event_name == 'pull_request'");
          continue;
        }
        if (
          name === 'all-checks' &&
          ['Check out main failure reporter', 'Report failing main checks'].includes(
            step.name ?? '',
          )
        ) {
          expect(step['continue-on-error']).toBe(true);
          expect(step.if).toContain("github.ref == 'refs/heads/main'");
          continue;
        }
        const advisory = step.run === 'npx fallow health';
        expect(step['continue-on-error'], step.name ?? step.run).toBe(advisory || undefined);
        // The one step a change may skip: see "what the fresh job of verify.yml checks".
        const when =
          step.run === 'npm run audit' ? "steps.scope.outputs.audit == 'true'" : undefined;
        if (step.run) expect(step.if, step.run).toBe(when);
      }
    }
  });

  it('gives every runner its own share, and checks the shares before it records them', () => {
    expect(jobs.stories.strategy?.matrix).toEqual({
      shard: expect.stringContaining('fromJSON(needs.storybook.outputs.shards)'),
    });
    const render = jobs.stories.steps.find(({ run }) => run?.includes('render.mjs'));
    expect(render?.env?.SHARD).toBe('$' + '{{ matrix.shard }}');
    expect(render?.run).toContain('--plan plan.json --shard "$SHARD" --report');
    const steps = jobs.record.steps.map(({ run }) => run ?? '');
    const merge = steps.findIndex((run) => run.includes('--merge reports --plan plan.json'));
    expect(merge).toBeGreaterThan(-1);
    expect(steps.findIndex((run) => run.includes('ci-checks-proof.mjs record'))).toBeGreaterThan(
      merge,
    );
  });
});

describe('what the fresh job of verify.yml checks', () => {
  const BASE = 'a'.repeat(40);
  const HEAD = 'b'.repeat(40);
  const everything = { range: '', audit: true };
  const scope = (
    eventName: string,
    refType: string,
    event: object,
    { changed = ['CHANGELOG.md'], known = [BASE, HEAD] } = {},
  ) =>
    freshScope(
      { eventName, refType, event },
      { hasCommit: (sha) => known.includes(sha), changedFiles: () => changed },
    );
  const push = { before: BASE, after: HEAD };
  const pull = { pull_request: { base: { sha: BASE }, head: { sha: HEAD } } };

  it('a release tag scans the full history', () => {
    expect(scope('push', 'tag', push)).toEqual(everything);
  });

  it('a run started by hand, the nightly and the merge queue scan the full history', () => {
    for (const event of ['workflow_dispatch', 'schedule', 'merge_group'])
      expect(scope(event, 'branch', {})).toEqual(everything);
  });

  it('a pull request and a pushed branch answer for their own commits', () => {
    const own = { range: `${BASE}..${HEAD}`, audit: false };
    expect(scope('pull_request', 'branch', pull)).toEqual(own);
    expect(scope('push', 'branch', push)).toEqual(own);
  });

  it('audits a change to the dependencies or to the approved exceptions', () => {
    for (const file of [
      'package-lock.json',
      'tools/storybook/package-lock.json',
      'audit-exceptions.json',
    ])
      expect(scope('pull_request', 'branch', pull, { changed: [file] }).audit).toBe(true);
  });

  it('checks everything when the pushed range is unknown', () => {
    const created = { before: '0'.repeat(40), after: HEAD };
    expect(scope('push', 'branch', created)).toEqual(everything);
    expect(scope('push', 'branch', push, { known: [HEAD] })).toEqual(everything);
  });

  it('hands the scope to the audit and the secret scan, and to nothing else', () => {
    const { steps } = jobsOf('verify.yml').fresh;
    const using = steps.filter((step) => JSON.stringify(step).includes('steps.scope.outputs'));
    expect(steps.find((step) => step.id === 'scope')?.run).toBe(
      'node tools/verification/fresh-scope.mjs',
    );
    expect(
      using.map(({ run, if: when, env }) => [run?.includes('gitleaks git'), when, env]),
    ).toEqual([
      [false, "steps.scope.outputs.audit == 'true'", undefined],
      [true, undefined, { RANGE: '${{ steps.scope.outputs.range }}' }],
    ]);
  });
});

it('builds every unit shard and keeps the broad verdict independent of the shadow selector', () => {
  const jobs = jobsOf('verify.yml');
  expect(jobs.unit.strategy?.matrix).toEqual({ part: UNIT_PARTS });
  const script = jobs.unit.steps.map((step) => step.run ?? '');
  const test = script.findIndex((run) => run.includes('npm run test:unit -- --shard="$PART/4"'));
  expect(test).toBeGreaterThan(-1);
  expect(script.slice(0, test)).toEqual(
    expect.arrayContaining([
      'npm run build',
      'npm run build:network:server && npm run build:network:client',
      'npm run storybook:build',
    ]),
  );
  const upload = jobs.unit.steps.find(({ uses }) => uses?.startsWith('actions/upload-artifact'));
  expect(upload?.if).toBe('always()');
  expect(upload?.with?.['if-no-files-found']).toBe('error');
  const merger = jobs['unit-results'].steps.find(({ run }) => run?.includes('merge-unit-reports'));
  expect(merger?.run).toContain('npx vitest list --filesOnly --json');
  expect(merger?.run).toContain('if ! npm test -- --changed --base "$BASE" --shadow');
  expect(merger?.run?.trimEnd()).toMatch(/\[ "\$UNIT_RESULT" = success \]$/);
  expect(merger?.run).toContain('jq -e .success');
  expect(merger?.env?.UNIT_RESULT).toContain('needs.unit.result');
});

describe('e2e.yml', () => {
  const jobs = jobsOf('e2e.yml');
  const at = (job: string, match: (step: Step) => boolean) => {
    const index = jobs[job].steps.findIndex(match);
    expect(index).toBeGreaterThan(-1);
    return index;
  };

  it('leaves a marker for the release gate before any shard can start', () => {
    const plan = jobs.prepare.steps[at('prepare', ({ id }) => id === 'plan')];
    expect(plan.run).toContain(
      'echo "marker=e2e-ran-$(git rev-parse \'HEAD^{tree}\')" >> "$GITHUB_OUTPUT"',
    );
    expect(plan.run).toContain(
      'writeFileSync("ran.json", JSON.stringify({ runId: Number(process.env.GITHUB_RUN_ID), plan }))',
    );
    const upload = at('prepare', ({ with: w }) => w?.path === 'ran.json');
    expect(upload).toBeGreaterThan(at('prepare', ({ id }) => id === 'plan'));
    const marker = jobs.prepare.steps[upload];
    expect(marker.uses).toMatch(/^actions\/upload-artifact@/);
    expect(marker.if).toBe("steps.plan.outputs.marker != ''");
    expect(marker.with).toMatchObject({
      name: '$' + '{{ steps.plan.outputs.marker }}',
      'if-no-files-found': 'error',
    });
    // As long as the Mac gate looks back, and longer than any release takes.
    expect(Number(marker.with?.['retention-days'])).toBeGreaterThanOrEqual(90);
    expect(marker['continue-on-error']).toBeUndefined();
    expect([jobs.shard.needs].flat()).toContain('prepare');
  });

  it("keeps each attempt's journal, with time left to upload it after a hang", () => {
    const run = jobs.shard.steps[at('shard', ({ name }) => name === 'Run scenarios')];
    expect(run.run).toContain('shard-$env:SHARD-attempt-$env:GITHUB_RUN_ATTEMPT.json');
    expect(run['timeout-minutes']).toBeLessThan(Number(jobs.shard['timeout-minutes']) - 5);
    const upload = at('shard', ({ with: w }) => String(w?.name).startsWith('e2e-results-'));
    expect(jobs.shard.steps[upload].if).toBe('always()');
  });

  it('reports the shards that lost their journal', () => {
    const merge = jobs.report.steps[at('report', ({ name }) => name === 'Merge results')];
    expect(merge.run).toMatch(/shardFiles = withLostJournals\(plan, journals, started\)/);
    expect(merge.run).toMatch(/attempts\/\$GITHUB_RUN_ATTEMPT\/jobs.*> jobs\.json/);
  });
});

describe('mac-update.yml', () => {
  // ci-mac-proof.mjs counts every job of mac-update.yml, and in release.yml the jobs of its call.
  it('is called from release.yml as `mac-update`, the name the Mac gate reads', () => {
    expect(jobsOf('release.yml')['mac-update'].uses).toBe('./.github/workflows/mac-update.yml');
    const text = readFileSync(join(__dirname, '../e2e/ci/ci-mac-proof.mjs'), 'utf8');
    expect(text).toContain("job.name.startsWith('mac-update / ')");
  });

  it('cancels a running test only for a newer push to the same pull request', () => {
    const { concurrency } = parse(
      readFileSync(join(__dirname, '../../.github/workflows/mac-update.yml'), 'utf8'),
    );
    const cancels = (event_name: string) =>
      jobRuns({ if: String(concurrency['cancel-in-progress']) }, { github: { event_name } });
    expect(cancels('pull_request')).toBe(true);
    for (const event of ['schedule', 'workflow_dispatch', 'push', 'workflow_call'])
      expect(cancels(event), event).toBe(false);
  });

  it('runs the test in one job with no matrix', () => {
    const jobs = jobsOf('mac-update.yml');
    expect(Object.keys(jobs)).toEqual(['mac-update']);
    expect(jobs['mac-update'].strategy).toBeUndefined();
  });
});

it.each([
  ['linux', 'linux-native'],
  ['macos', 'mac-e2e'],
  ['mac-remote', 'mac-remote'],
  ['mac-update', 'mac-update'],
])('isolates the test-plan %s job from canonical concurrency', (job, workflow) => {
  const { concurrency, on } = parse(
    readFileSync(join(__dirname, `../../.github/workflows/${workflow}.yml`), 'utf8'),
  );
  expect(concurrency.group).toBe(
    `\${{ inputs.isolated && 'test-plan-' || '' }}${workflow}-\${{ github.ref }}\${{ github.event_name == 'push' && '-push' || '' }}`,
  );
  expect(on.workflow_call.inputs.isolated.default).toBe(false);
  expect(jobsOf('test-plan.yml')[job].with?.isolated).toBe(true);
});

describe('release.yml', () => {
  const jobs = jobsOf('release.yml');

  it('leaves out the tag of a Preview, which has a workflow of its own', () => {
    const { on } = parse(
      readFileSync(join(__dirname, '../../.github/workflows/release.yml'), 'utf8'),
    );
    // The last pattern that fits decides, so the exception comes after the rule.
    expect(on.push.tags).toEqual(['v*', '!v*-preview.*']);
  });

  it('allows a release only after its own suite passed, or with an earlier proof', () => {
    const verdict = (e2e: string, reused: string, check = 'success') =>
      jobRuns(
        jobs['e2e-verdict'],
        results(
          { 'release-notes-check': check, e2e },
          { 'release-notes-check': { 'reused-e2e': reused } },
        ),
      );
    expect(verdict('success', 'false')).toBe(true);
    expect(verdict('skipped', 'true')).toBe(true);
    expect(verdict('skipped', 'false')).toBe(false);
    expect(verdict('skipped', '')).toBe(false);
    for (const reused of ['true', 'false']) {
      expect(verdict('failure', reused)).toBe(false);
      expect(verdict('cancelled', reused)).toBe(false);
      expect(verdict('success', reused, 'failure')).toBe(false);
    }
    const proof = (reused: string) =>
      results(
        { 'release-notes-check': 'success' },
        {
          'release-notes-check': { 'reused-e2e': reused },
        },
      );
    expect(jobRuns(jobs.e2e, proof('false'))).toBe(true);
    expect(jobRuns(jobs.e2e, proof(''))).toBe(true);
    expect(jobRuns(jobs.e2e, proof('true'))).toBe(false);
  });

  it('publishes nothing unless both gates passed', () => {
    const publishes = (gateResult: string, verdict: string) =>
      jobRuns(jobs['build-and-publish'], results({ gate: gateResult, 'e2e-verdict': verdict }));
    expect(publishes('success', 'success')).toBe(true);
    for (const bad of NOT_PASSED) {
      expect(publishes(bad, 'success')).toBe(false);
      expect(publishes('success', bad)).toBe(false);
    }
  });

  it('holds back only the Mac files for the signed update test', () => {
    const verdict = (update: string, reused: string, check = 'success') =>
      jobRuns(
        jobs['mac-update-verdict'],
        results(
          { 'mac-update-check': check, 'mac-update': update },
          { 'mac-update-check': { reused } },
        ),
      );
    const publishes = (result: string, ready = 'true') =>
      jobRuns(
        jobs['build-mac'],
        results(
          { 'mac-signing-check': 'success', 'mac-update-verdict': result },
          { 'mac-signing-check': { ready } },
        ),
      );
    const mac = (update: string, reused: string, check = 'success', ready = 'true') =>
      verdict(update, reused, check) && publishes('success', ready);
    expect(publishes('success')).toBe(true);
    for (const result of NOT_PASSED) expect(publishes(result)).toBe(false);
    expect(mac('success', 'false')).toBe(true);
    expect(mac('skipped', 'true')).toBe(true);
    expect(mac('skipped', 'false')).toBe(false);
    expect(mac('failure', 'false')).toBe(false);
    expect(mac('failure', 'true')).toBe(false);
    expect(mac('cancelled', 'false')).toBe(false);
    expect(mac('success', 'false', 'failure')).toBe(false);
    expect(mac('success', 'false', 'success', 'false')).toBe(false);
    for (const [name, job] of Object.entries(jobs)) {
      if (/mac/.test(name)) continue;
      for (const need of [job.needs ?? []].flat()) expect(need, name).not.toMatch(/mac/);
    }
  });
});

describe('the README badges', () => {
  it('keep a red nightly visible beside a green push', () => {
    const badges = [...readFileSync('README.md', 'utf8').matchAll(/badge\.svg(\?[^"]*)?"/g)];
    expect(badges.map(([, query]) => query)).toEqual([
      '?branch=main&event=push',
      '?event=schedule',
    ]);
  });
});

describe('what a verify run may reuse', () => {
  const tree = 'a'.repeat(40);
  const run = {
    id: 7,
    path: '.github/workflows/verify.yml',
    event: 'push',
    head_branch: 'main',
    head_sha: 'tested',
    run_attempt: 1,
    head_repository: { full_name: 'owner/repo' },
    head_commit: { tree_id: tree },
  };
  const passed = {
    static: 'success',
    unit: 'success',
    'unit-results': 'success',
    storybook: 'success',
    'storybook-browser': 'success',
  };
  const find = (env: object, toolchain: object) =>
    reusableChecks(
      {
        GITHUB_REPOSITORY: 'owner/repo',
        GITHUB_EVENT_NAME: 'push',
        ImageOS: 'ubuntu26',
        ...env,
      },
      { tree, need: 'all' },
      fakeGh(
        [
          {
            id: 1,
            name: `checks-${tree}`,
            runId: 7,
            file: 'checks.json',
            content: {
              schema: 2,
              coverage: 'complete',
              tree,
              sha: 'tested',
              runId: 7,
              attempt: 1,
              jobs: { ...passed, stories: 'success' },
              stories: { base: 'all', selected: 3 },
              toolchain,
            },
          },
        ],
        { 7: run },
      ),
    ).run?.id;
  const here = { node: process.versions.node, os: 'ubuntu26' };

  it('needs the Node and OS it is running on, and is never a pull request', () => {
    expect(find({}, here)).toBe(7);
    expect(find({}, { ...here, node: '1.0.0' })).toBeUndefined();
    expect(find({}, { ...here, os: 'ubuntu24' })).toBeUndefined();
    expect(find({ ImageOS: 'ubuntu28' }, here)).toBeUndefined();
    expect(find({ GITHUB_EVENT_NAME: 'pull_request' }, here)).toBeUndefined();
  });
});

describe('the e2e gate of a tag', () => {
  const run = { id: 1, html_url: 'https://x/1' };
  const proven: ReleaseDecision = { status: 'proven', kind: 'full', run, reruns: [], supplied: [] };
  const blocked: ReleaseDecision = { status: 'blocked', blockers: [] };
  const unreadable: ReleaseDecision = { status: 'unreadable', unreadable: [] };
  const missing: ReleaseDecision = { status: 'missing', partial: null };

  it('skips the suite only with proof, and lets nothing else through after it', () => {
    expect(gate('before', proven)).toEqual({ refused: false, reused: true });
    expect(gate('before', blocked)).toEqual({ refused: true, reused: false });
    for (const decision of [unreadable, missing])
      expect(gate('before', decision)).toEqual({ refused: false, reused: false });
    expect(gate('after', proven).refused).toBe(false);
    for (const decision of [blocked, unreadable, missing])
      expect(gate('after', decision).refused).toBe(true);
  });

  // The command release.yml runs, beside a `gh` that answers from a file.
  it.skipIf(process.platform === 'win32')(
    'exits and reports accordingly',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'conduit-gate-'));
      try {
        const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim();
        const rows = [...releaseInventory()].map(([name, kind]) =>
          kind === 'excluded'
            ? { name, status: 'EXCLUDED', attempts: 0 }
            : { name, status: 'PASS', attempts: 1 },
        );
        const suite = { selection: 'full', status: 'passed', runId: 5, runAttempt: 1, sha: 'tag' };
        const tagRun = {
          id: 5,
          path: '.github/workflows/release.yml',
          event: 'push',
          run_attempt: 1,
          head_sha: 'tag',
          head_repository: { full_name: 'owner/repo' },
          head_commit: { tree_id: tree },
          html_url: 'https://x/5',
        };
        const report = (results: object[] | Error): Stored => ({
          id: 1,
          name: `e2e-tree-${tree}`,
          runId: 5,
          file: 'result.json',
          content: results instanceof Error ? results : { ...suite, results },
        });
        const command = (phase: string, artifacts: Stored[]) => {
          const list = (name: string) =>
            `repos/owner/repo/actions/artifacts?name=${name}-${tree}&per_page=100`;
          return runWithGh(
            ['test/e2e/ci/ci-release-gate.mjs', phase],
            fakeGh(artifacts, { 5: tagRun }, { releases: [[]] }),
            [
              'repos/owner/repo/releases?per_page=100',
              list('e2e-tree'),
              list('e2e-ran'),
              list('e2e-full'),
              'repos/owner/repo/actions/runs/5',
              'repos/owner/repo/actions/artifacts/1/zip',
            ],
            { GITHUB_REF_NAME: 'v999.0.0', GITHUB_RUN_ID: '5' },
          );
        };
        const broken = rows.find(({ status }) => status === 'PASS');
        const failed = rows.map((row) => (row === broken ? { ...row, status: 'FAIL' } : row));
        expect(command('before', [report(rows)])).toEqual([0, 'reused=true']);
        expect(command('before', [])).toEqual([0, 'reused=false']);
        expect(command('before', [report(new Error('gone'))])).toEqual([0, 'reused=false']);
        expect(command('before', [report(failed)])).toEqual([1, '']);
        expect(command('after', [report(rows)])).toEqual([0, '']);
        expect(command('after', [])).toEqual([1, '']);
        expect(command('after', [report(new Error('gone'))])).toEqual([1, '']);
        expect(command('after', [report(failed)])).toEqual([1, '']);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    30_000,
  );
});
