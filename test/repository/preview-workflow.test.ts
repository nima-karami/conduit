import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { PREVIEWS } from '../../tools/release/mac-environment.mjs';
import { jobRuns } from '../helpers/gh-expression';

const text = (name: string) =>
  readFileSync(join(__dirname, '../../.github/workflows', name), 'utf8');
const preview = parse(text('preview.yml'));
const system = parse(text('preview-system.yml'));
const mac = parse(text('preview-mac.yml'));

describe('preview.yml', () => {
  it('starts only by hand', () => {
    expect(Object.keys(preview.on)).toEqual(['workflow_dispatch']);
  });

  it('makes one at a time and never stops one', () => {
    expect(preview.concurrency).toEqual({ group: 'preview', 'cancel-in-progress': false });
  });

  it('publishes only when asked to, and only a commit on main whose checks have passed', () => {
    expect(preview.on.workflow_dispatch.inputs.publish.default).toBe(false);
    for (const job of ['windows', 'linux', 'windows-again', 'linux-again'])
      expect(preview.jobs[job].with.publish).toBe('${{ inputs.publish }}');
    const steps: { if?: string; run?: string }[] = preview.jobs.plan.steps;
    const gate = steps.findIndex((step) => step.if === 'inputs.publish');
    expect(steps[gate].run).toMatch(/refs\/heads\/main[\s\S]*verify\.yml.*--commit "\$GITHUB_SHA"/);
    expect(gate).toBeLessThan(steps.findIndex((step) => step.run?.includes('preview-version')));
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

describe('preview-mac.yml', () => {
  type Step = { run?: string; name?: string; if?: string };
  const { check, build, publish } = mac.jobs;
  const at = (part: string) => build.steps.findIndex((s: Step) => s.run?.includes(part));

  it('names the environment only after a job without one found it protected', () => {
    expect(check).not.toHaveProperty('environment');
    expect(check.steps.at(-1).run).toBe('node tools/release/mac-environment.mjs previews');
    expect(build.environment).toBe(PREVIEWS.name);
    expect(build.needs).toBe('check');
    const needs = (ready: string) => ({
      needs: { check: { result: 'success', outputs: { ready } } },
    });
    expect(jobRuns(build, needs('true'))).toBe(true);
    expect(jobRuns(build, needs('false'))).toBe(false);
    expect(jobRuns(build, needs(''))).toBe(false);
  });

  it('signs only a commit of main, the one that was checked', () => {
    const gate = check.steps.find((s: Step) => s.name?.startsWith('Only a Preview')).run;
    expect(gate).toMatch(/"\$GITHUB_REF" = refs\/heads\/main/);
    expect(gate).toMatch(/merge-base --is-ancestor "\$commit" HEAD/);
    expect(build.steps[0].with.ref).toBe('${{ needs.check.outputs.commit }}');
  });

  it('shows the certificate to one step, and drops the keychain before it opens the app', () => {
    const readers = build.steps.filter((s: Step) => JSON.stringify(s).includes('secrets.'));
    expect(readers.map((s: Step) => s.name)).toEqual(['Create the signing keychain']);
    expect(build.steps[at('mac-keychain.mjs delete')].if).toBe('always()');
    expect(at('mac-keychain.mjs delete')).toBeLessThan(at('playwright@'));
    expect(at('mac-signature.mjs')).toBeLessThan(at('packaged-opens.mjs'));
    for (const job of [check, publish]) expect(JSON.stringify(job)).not.toContain('secrets.');
  });

  it('may write only where nothing is built, after the app has opened', () => {
    expect(mac.permissions).toEqual({ contents: 'read', actions: 'read' });
    expect(build).not.toHaveProperty('permissions');
    expect(publish.permissions).toEqual({ contents: 'write' });
    expect(publish.needs).toContain('build');
  });
});
