import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { runWithGh } from '../../helpers/ci-artifact-fixture';
import { MAX_RESTARTS } from './ci-mac-restart.mjs';
import { printMainHealth, reportFailure, workflowHealth } from './ci-main-health.mjs';

const repo = 'owner/repo';
const workflow = 'mac-e2e';
const run = (id: number, conclusion: string | null) => ({
  id,
  run_attempt: 1,
  status: conclusion ? 'completed' : 'queued',
  conclusion,
  head_sha: String(id).repeat(40),
  html_url: `https://example.org/runs/${id}`,
  head_repository: { full_name: repo },
});
const [green, first, failed, replaced, noMac, latest] = [
  run(1, 'success'),
  run(2, 'cancelled'),
  run(3, 'failure'),
  run(4, 'cancelled'),
  run(5, 'failure'),
  run(6, null),
];
const firstTitle = 'Merge pull request #25 from topic%one';
const failedTitle = 'Merge pull request #27 from topic-two';
const firstLabel = `${first.head_sha.slice(0, 10)} ${firstTitle}`;
const failedLabel = `${failed.head_sha.slice(0, 10)} ${failedTitle}`;
const api =
  (runs: ReturnType<typeof run>[], broken = false) =>
  (args: string[]) => {
    const request = args.at(-1) ?? '';
    if (request.includes('/workflows/')) return JSON.stringify({ workflow_runs: runs });
    if (request.includes('/compare/')) {
      return JSON.stringify([
        {
          commits: [
            {
              sha: first.head_sha,
              parents: [{ sha: green.head_sha }],
              commit: { message: `${firstTitle}\n\nMore detail` },
            },
            {
              sha: failed.head_sha,
              parents: [{ sha: first.head_sha }],
              commit: { message: failedTitle },
            },
          ],
        },
      ]);
    }
    if (request.endsWith('/runs/3')) return JSON.stringify(failed);
    const jobs = request.includes('/3/')
      ? [{ conclusion: 'failure' }]
      : broken
        ? []
        : [{ conclusion: 'cancelled', runner_id: 0, steps: [], labels: ['macos-latest'] }];
    return JSON.stringify([{ jobs }]);
  };
const inspect = (runs: ReturnType<typeof run>[], broken = false) =>
  workflowHealth(repo, workflow, api(runs, broken));

it('reports the commits since green when a later job really failed', () => {
  expect(inspect([latest, noMac, replaced, failed, first, green])).toEqual({
    state: 'red',
    run: failed,
    commits: [firstLabel, failedLabel],
  });
});

it('ignores a replaced run and treats a job waiting for a Mac as pending', () => {
  expect(inspect([replaced, green])).toEqual({ state: 'green', run: green });
  expect(inspect([noMac, replaced, green])).toEqual({ state: 'running', run: noMac });
  expect(inspect([latest, noMac, replaced, green])).toEqual({ state: 'running', run: latest });
});

it('reports no result when a Mac run has exhausted its restarts', () => {
  const exhausted = { ...noMac, run_attempt: MAX_RESTARTS + 1 };
  expect(inspect([exhausted, green])).toEqual({
    state: 'no result',
    run: exhausted,
    reason: 'no machine took the Mac job',
  });
  expect(inspect([{ ...noMac, run_attempt: MAX_RESTARTS }, green]).state).toBe('running');

  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    expect(printMainHealth(repo, { gh: api([exhausted, green]) })).toBe(2);
    expect(printMainHealth(repo, { warn: true, gh: api([exhausted, green]) })).toBe(2);
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining(
        '::warning::mac-e2e: no result at 5555555555 https://example.org/runs/5 (no machine took the Mac job)',
      ),
    );
    expect(printMainHealth(repo, { gh: api([exhausted, failed, green]) })).toBe(1);
  } finally {
    log.mockRestore();
  }
});

it('does not expect a restart when a newer run already took its place', () => {
  const newer = { ...replaced, id: noMac.id + 1 };
  expect(inspect([newer, noMac, green]).state).toBe('no result');
});

it('cannot report green when a failed run did not return its jobs', () => {
  expect(() => inspect([noMac, green], true)).toThrow('No jobs listed');
});

it('warns when the Actions API cannot be read', () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    expect(
      printMainHealth(repo, {
        warn: true,
        gh: () => {
          throw Error('service unavailable');
        },
      }),
    ).toBe(2);
    expect(log).toHaveBeenCalledTimes(6);
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('::warning::mac-e2e: main health could not be read'),
    );
  } finally {
    log.mockRestore();
  }
});

it('reports a red verify even when other workflows are unreadable', () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const gh = (args: string[]) => {
    if (/\/workflows\/(?!verify\.yml)/.test(args.at(-1) ?? '')) throw Error('unavailable');
    return api([failed, green])(args);
  };
  try {
    expect(printMainHealth(repo, { gh })).toBe(1);
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining(`since ${firstLabel}, ${failedLabel}`),
    );
    expect(printMainHealth(repo, { warn: true, gh })).toBe(1);
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining(
        '::warning::main is red since 2222222222 Merge pull request #25 from topic%25one: verify',
      ),
    );
    expect(log).toHaveBeenCalledWith(expect.stringContaining(`Other commits: ${failedLabel}`));
    expect(printMainHealth(repo, { gh: api([]) })).toBe(2);
    expect(printMainHealth(repo, { gh: api([green]) })).toBe(0);
  } finally {
    log.mockRestore();
  }
});

it('escapes merge titles in the verify error annotation and writes the summary', () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const dir = mkdtempSync(join(tmpdir(), 'conduit-main-health-'));
  try {
    const summary = join(dir, 'summary.md');
    reportFailure(repo, 'verify', '3', summary, api([failed, green]));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('::error::verify failed on main'));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('topic%25one'));
    expect(readFileSync(summary, 'utf8')).toContain(`${firstLabel}, ${failedLabel}`);
  } finally {
    log.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
});

it.skipIf(process.platform === 'win32')(
  'sets command exit codes for red, unreadable and advisory runs',
  () => {
    const entry = 'test/e2e/ci/ci-main-health.mjs';
    const paths = [
      `repos/${repo}/actions/workflows/verify.yml/runs?branch=main&event=push&per_page=30&page=1`,
      `repos/${repo}/actions/runs/3/jobs?per_page=100`,
      `repos/${repo}/compare/${green.head_sha}...${failed.head_sha}?per_page=100`,
    ];
    const gh = api([failed, green]);
    expect(runWithGh([entry, 'status'], gh, paths)[0]).toBe(1);
    expect(runWithGh([entry, 'status'], gh, [])[0]).toBe(2);
    expect(runWithGh([entry, 'warn'], gh, paths)[0]).toBe(0);
  },
);
