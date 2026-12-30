import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { fakeGh } from '../../helpers/ci-artifact-fixture';
import {
  checksArtifactName,
  checksRefusal,
  findChecksProof,
  storyNeed,
} from './ci-checks-proof.mjs';

const repo = 'owner/repo';
const tree = 'a'.repeat(40);
// Oldest first. `previousRelease` is the last tag; `lastPush` is main before the push under test.
const [older, previousRelease, lastPush, side] = ['0', '1', '2', 'f'].map((c) => c.repeat(40));
const order = [older, previousRelease, lastPush];
const ancestor = (a: string, b: string) =>
  order.includes(a) && order.includes(b) && order.indexOf(a) <= order.indexOf(b);
const toolchain = { node: '22.22.2', os: 'ubuntu26' };

const run = {
  id: 7,
  path: '.github/workflows/verify.yml',
  event: 'push',
  head_branch: 'main',
  head_sha: 'tested',
  run_attempt: 1,
  head_repository: { full_name: repo },
  head_commit: { tree_id: tree },
  html_url: 'https://x/runs/7',
};
const jobs = {
  static: 'success',
  unit: 'success',
  'unit-results': 'success',
  storybook: 'success',
  'storybook-browser': 'success',
  stories: 'success',
};
const record = {
  schema: 2,
  coverage: 'complete',
  tree,
  sha: 'tested',
  runId: 7,
  attempt: 1,
  jobs,
  stories: { base: previousRelease, selected: 12 },
  toolchain: { ...toolchain, image: '20261214.36.1' },
};
const refusal = (runPatch = {}, recordPatch = {}, need = previousRelease) =>
  checksRefusal(
    { ...run, ...runPatch },
    { ...record, ...recordPatch },
    { repo, tree, need, toolchain },
    ancestor,
  );

describe('reusing the Linux checks', () => {
  it('accepts a pass on main, in a dispatched gate and in the nightly', () => {
    expect(refusal()).toBeNull();
    const branch = { event: 'workflow_dispatch', head_branch: 'ci/e2e/x' };
    expect(refusal({ ...branch, path: '.github/workflows/e2e.yml' })).toBeNull();
    expect(refusal(branch)).toBeNull();
    expect(refusal({ event: 'schedule' })).toBeNull();
  });

  it.each([
    ['another workflow', { path: '.github/workflows/mac-e2e.yml' }, 'another workflow'],
    ['a fork', { head_repository: { full_name: 'fork/repo' } }, 'another repository'],
    ['a deleted fork', { head_repository: null }, 'another repository'],
    ['a pull request from a fork', { event: 'pull_request' }, 'not accepted'],
    ['a push to another branch', { head_branch: 'feature' }, 'not accepted'],
    ['another tree', { head_commit: { tree_id: 'b'.repeat(40) } }, 'another tree'],
    ['a second attempt', { run_attempt: 2 }, 'second attempt'],
  ])('rejects %s', (_, patch, reason) => {
    expect(refusal(patch)).toContain(reason);
  });

  it.each([
    ['no record', null, 'another tree'],
    ['a record of another tree', { tree: 'b'.repeat(40) }, 'another tree'],
    ["another run's record", { runId: 8 }, "isn't that run's own"],
    ["another commit's record", { sha: 'other' }, "isn't that run's own"],
    ['an unknown record format', { schema: 1 }, "isn't that run's own"],
    ['a record from a second attempt', { attempt: 2 }, 'second attempt'],
    ['selected unit coverage', { coverage: 'selected' }, 'complete unit coverage'],
    ['missing unit coverage', { coverage: undefined }, 'complete unit coverage'],
    ['a failed job', { jobs: { ...jobs, static: 'failure' } }, 'static'],
    ['missing unit results', { jobs: { ...jobs, 'unit-results': undefined } }, 'unit-results'],
    ['a cancelled job', { jobs: { ...jobs, storybook: 'cancelled' } }, 'storybook'],
    ['a skipped job', { jobs: { ...jobs, 'storybook-browser': 'skipped' } }, 'storybook-browser'],
    ['a missing job', { jobs: { static: 'success' } }, 'storybook'],
    ['no jobs', { jobs: undefined }, 'static'],
    ['failed stories', { jobs: { ...jobs, stories: 'failure' } }, 'stories did not pass'],
    ['stories skipped despite a selection', { jobs: { ...jobs, stories: 'skipped' } }, 'stories'],
    ['no story selection', { stories: undefined }, 'which stories'],
    ['another Node', { toolchain: { ...toolchain, node: '22.23.0' } }, 'node 22.23.0'],
    ['another OS', { toolchain: { ...toolchain, os: 'ubuntu24' } }, 'os ubuntu24'],
  ])('rejects %s', (_, patch, reason) => {
    const bad = patch && { ...record, ...patch };
    const expected = { repo, tree, need: previousRelease, toolchain };
    expect(checksRefusal(run, bad, expected, ancestor)).toContain(reason);
  });

  it('accepts skipped stories when nothing was affected', () => {
    const none = { base: previousRelease, selected: 0 };
    expect(refusal({}, { stories: none, jobs: { ...jobs, stories: 'skipped' } })).toBeNull();
  });
});

describe('what the rendered stories prove', () => {
  const rendered = (base: string, need: string) =>
    refusal({}, { stories: { base, selected: 12 } }, need);

  it('covers a later starting point, never an earlier or unrelated one', () => {
    expect(rendered('all', previousRelease)).toBeNull();
    expect(rendered(older, previousRelease)).toBeNull();
    expect(rendered(previousRelease, lastPush)).toBeNull();
    expect(rendered(side, previousRelease)).toContain('only rendered stories changed since');
    expect(rendered(previousRelease, 'all')).toContain('did not render every story');
    expect(rendered('all', 'all')).toBeNull();
  });

  it("a tag doesn't pass on a push that left out a story the push before it failed", () => {
    // That story changed before `lastPush` and failed there. This push passed without selecting it.
    const push = storyNeed(
      { event: 'push', refType: 'branch', before: lastPush },
      { resolve: (rev) => rev },
    );
    const tag = storyNeed(
      { event: 'push', refType: 'tag', refName: 'v1.1.0' },
      { resolve: (rev) => rev, previousRelease: () => previousRelease },
    );
    expect(rendered(push, push)).toBeNull();
    expect(rendered(push, tag)).toContain('only rendered stories changed since 2222222');
  });
});

describe('what a run has to render', () => {
  const git = {
    resolve: (rev: string) => (rev === 'missing' ? null : `sha of ${rev}`),
    previousRelease: (tag: string) => (tag === 'v0.0.1' ? null : `before ${tag || 'HEAD'}`),
  };
  const push = { event: 'push', refType: 'branch', refName: 'main' };
  it.each([
    ['every story at night', { event: 'schedule' }, 'all'],
    ['every story on request', { event: 'workflow_dispatch', stories: 'all' }, 'all'],
    ['a pull request', { event: 'pull_request', baseRef: 'main' }, 'sha of origin/main'],
    ['a push', { ...push, before: 'old' }, 'sha of old'],
    ['a push over lost history', { ...push, before: 'missing' }, 'before HEAD'],
    ['a dispatch with a base', { event: 'workflow_dispatch', base: 'b' }, 'sha of b'],
    ['a dispatch without one', { event: 'workflow_dispatch' }, 'before HEAD'],
    ['a tag', { event: 'push', refType: 'tag', refName: 'v2.0.0', before: 'x' }, 'before v2.0.0'],
    ['the first release', { event: 'push', refType: 'tag', refName: 'v0.0.1' }, 'all'],
  ])('%s', (_, trigger, need) => {
    expect(storyNeed(trigger, git)).toBe(need);
  });

  it('refuses a base it cannot find instead of choosing another', () => {
    expect(() => storyNeed({ event: 'workflow_dispatch', base: 'missing' }, git)).toThrow(
      'missing',
    );
    expect(() =>
      storyNeed({ event: 'pull_request', baseRef: 'x' }, { ...git, resolve: () => null }),
    ).toThrow('Unknown base branch');
  });
});

describe('looking the evidence up', () => {
  const stored = (runId: number, content: unknown, expired = false) => ({
    id: runId,
    name: checksArtifactName(tree),
    runId,
    file: 'checks.json',
    content,
    expired,
  });
  const find = (artifacts: ReturnType<typeof stored>[], runs: Record<number, unknown>) =>
    findChecksProof(
      repo,
      { tree, need: previousRelease, toolchain },
      fakeGh(artifacts, runs),
      ancestor,
    );

  it('passes over expired, unreadable and refused evidence to a good run, and says why', () => {
    const found = find(
      [
        stored(11, record, true),
        stored(10, new Error('HTTP 503')),
        stored(9, { ...record, runId: 9, jobs: { ...jobs, 'unit-results': 'failure' } }),
        stored(7, record),
      ],
      { 11: { ...run, id: 11 }, 10: { ...run, id: 10 }, 9: { ...run, id: 9 }, 7: run },
    );
    expect(found.run?.id).toBe(7);
    expect(found.refused).toEqual([
      expect.stringContaining('run 10: could not be read (HTTP 503)'),
      expect.stringContaining('run 9: these jobs did not pass: unit-results'),
    ]);
  });

  it('finds nothing when the only evidence is missing, expired or unreadable', () => {
    expect(find([], {}).run).toBeNull();
    expect(find([stored(7, record, true)], { 7: run }).run).toBeNull();
    expect(find([stored(7, record)], {}).run).toBeNull();
  });
});

describe('verify.yml', () => {
  const { on, jobs: workflow } = parse(readFileSync('.github/workflows/verify.yml', 'utf8'));
  const script = (job: string) =>
    workflow[job].steps.map((step: { run?: string }) => step.run ?? '').join('\n');

  it('never skips the audit, Semgrep and the secret scan', () => {
    expect(workflow.fresh.if).toBeUndefined();
    expect(workflow.fresh.needs).toBeUndefined();
    for (const check of ['npm run audit', 'semgrep scan', 'gitleaks git .'])
      expect(script('fresh')).toContain(check);
  });

  it('skips the other checks only on reused evidence, which it records only after they all pass', () => {
    const unlessReused = "needs.evidence.outputs.reused != 'true'";
    expect(workflow.static.if).toBe(unlessReused);
    expect(workflow.storybook.if).toBe(unlessReused);
    for (const job of ['static', 'unit', 'unit-results', 'storybook', 'storybook-browser'])
      expect(workflow.record.if).toContain(`needs.${job}.result == 'success'`);
    expect(workflow.record.needs).toEqual(
      expect.arrayContaining([
        'static',
        'unit',
        'unit-results',
        'storybook',
        'storybook-browser',
        'stories',
      ]),
    );
  });

  it('runs what the local gate runs', () => {
    const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'));
    const everything = Object.keys(workflow)
      .filter((job) => workflow[job].steps)
      .map(script)
      .join('\n');
    const local = scripts.verify.split(' && ') as string[];
    // CI runs the two scanners behind `security` directly, as asserted above.
    for (const command of local.filter((name) => name !== 'npm run security'))
      expect(everything).toContain(command);
  });

  it('renders every story nightly', () => {
    expect(on.schedule).toHaveLength(1);
  });
});
