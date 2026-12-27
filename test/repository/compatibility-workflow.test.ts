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
