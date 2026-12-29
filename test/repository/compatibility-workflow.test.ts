import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { parse } from 'yaml';

const text = readFileSync(join(__dirname, '../../.github/workflows/compatibility.yml'), 'utf8');

it('can be started alone, and can neither read a secret nor publish', () => {
  const workflow = parse(text);
  expect(Object.keys(workflow.on)).toEqual(
    expect.arrayContaining(['workflow_call', 'workflow_dispatch', 'push']),
  );
  expect(workflow.on.push).toEqual({ branches: ['ci/compatibility/**'] });
  expect(workflow.permissions).toEqual({ contents: 'read' });
  for (const job of Object.values<Record<string, unknown>>(workflow.jobs)) {
    expect(job).not.toHaveProperty('permissions');
    expect(job).not.toHaveProperty('environment');
  }
  expect(text).not.toMatch(/secrets[.[]|github\.token|GITHUB_TOKEN|gh release|git push/);
});

it('keeps only pictures, logs and results, never the data of the engines it started', () => {
  const steps: { uses?: string; with?: { path?: string } }[] = Object.values<{ steps: [] }>(
    parse(text).jobs,
  ).flatMap((job) => job.steps);
  const kept = steps
    .filter((step) => step.uses?.startsWith('actions/upload-artifact@'))
    .flatMap((step) => step.with?.path?.trim().split('\n') ?? []);
  expect(kept.map((path) => path.trim())).toEqual([
    '.autoloop/compatibility/run-*/manifest.json',
    '.autoloop/compatibility/run-*/web*/*.png',
    '.autoloop/compatibility/run-*/web*/proof.log',
  ]);
});
