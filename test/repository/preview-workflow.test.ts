import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { jobRuns } from '../helpers/gh-expression';

const text = (name: string) =>
  readFileSync(join(__dirname, '../../.github/workflows', name), 'utf8');
const preview = parse(text('preview.yml'));
const system = parse(text('preview-system.yml'));

describe('preview.yml', () => {
  const plans = (event_name: string, run?: { conclusion: string; event: string }) =>
    jobRuns(preview.jobs.plan, { github: { event_name, event: { workflow_run: run } } });

  it('starts for a commit pushed to main whose checks passed, and by hand', () => {
    expect(preview.on.workflow_run).toMatchObject({ workflows: ['verify'], branches: ['main'] });
    expect(plans('workflow_run', { conclusion: 'success', event: 'push' })).toBe(true);
    expect(plans('workflow_run', { conclusion: 'failure', event: 'push' })).toBe(false);
    // The nightly run, and a pull request from a fork's main.
    expect(plans('workflow_run', { conclusion: 'success', event: 'pull_request' })).toBe(false);
    expect(plans('workflow_dispatch')).toBe(true);
  });

  it('makes one at a time and never stops one', () => {
    expect(preview.concurrency).toEqual({ group: 'preview', 'cancel-in-progress': false });
  });

  it('publishes a run started by hand only when asked to', () => {
    expect(preview.on.workflow_dispatch.inputs.publish.default).toBe(false);
    for (const job of ['windows', 'linux', 'windows-again', 'linux-again'])
      expect(preview.jobs[job].with.publish).toBe(
        "${{ github.event_name == 'workflow_run' || inputs.publish }}",
      );
  });

  it('gives no system a Preview that failed against the last Stable', () => {
    for (const name of ['windows', 'linux']) {
      const needs = (compatibility: string) => ({
        needs: { plan: { result: 'success' }, compatibility: { result: compatibility } },
      });
      expect(jobRuns(preview.jobs[name], needs('success'))).toBe(true);
      expect(jobRuns(preview.jobs[name], needs('failure'))).toBe(false);
      expect(jobRuns(preview.jobs[name], needs('cancelled'))).toBe(false);
    }
  });

  it('tries a failed system once more, and holds the other up for neither', () => {
    for (const [name, other] of [
      ['windows', 'linux'],
      ['linux', 'windows'],
    ]) {
      const again = preview.jobs[`${name}-again`];
      const ended = (result: string) => ({ needs: { [name]: { result } } });
      expect(jobRuns(again, ended('failure'))).toBe(true);
      expect(jobRuns(again, ended('success'))).toBe(false);
      expect(jobRuns(again, ended('skipped'))).toBe(false);
      expect(again.with).toEqual(preview.jobs[name].with);
      expect([...preview.jobs[name].needs, ...again.needs]).not.toContain(other);
    }
  });
});

describe('preview-system.yml', () => {
  const runs = system.jobs.build.steps.map((step: { run?: string }) => step.run ?? '');
  const at = (part: string) => runs.findIndex((run: string) => run.includes(part));

  it('sets the version before it builds, and opens the app before it hands it over', () => {
    expect(at('npm version')).toBeGreaterThan(-1);
    expect(at('npm version')).toBeLessThan(at('npm run build'));
    expect(runs.filter((run: string) => run.includes('packaged-opens.mjs'))).toHaveLength(2);
    expect(system.jobs.publish.needs).toBe('build');
    expect(system.jobs.publish.if).toBe('inputs.publish');
  });

  it('may write only where nothing is built', () => {
    expect(system.permissions).toEqual({ contents: 'read' });
    expect(system.jobs.build).not.toHaveProperty('permissions');
    expect(system.jobs.publish.permissions).toEqual({ contents: 'write' });
    expect(JSON.stringify(system.jobs.publish)).not.toMatch(/npm|npx/);
    expect(text('preview.yml') + text('preview-system.yml')).not.toMatch(/secrets[.[]/);
  });
});
