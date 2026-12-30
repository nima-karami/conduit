import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { mergeUnitReports } from './merge-unit-reports.mjs';

const root = resolve('checkout');
const files = ['a.test.ts', 'b.test.ts', 'c.test.ts', 'd.test.ts'];
const inventory = files.map((file) => ({ file: join(root, file) }));
const outcome = (file: string, status = 'passed') => ({ name: join(root, file), status });
const reports = Object.fromEntries(
  files.map((file, index) => [index + 1, { success: true, testResults: [outcome(file)] }]),
);

it('merges each discovered file exactly once and retains failures for shadow comparison', () => {
  const failed = outcome(files[2], 'failed');
  const merged = mergeUnitReports(
    inventory,
    { ...reports, 3: { success: false, testResults: [failed] } },
    root,
  );
  expect(merged.success).toBe(false);
  expect(mergeUnitReports(inventory, reports, root).success).toBe(true);
  expect(merged.testResults).toEqual([
    outcome(files[0]),
    outcome(files[1]),
    failed,
    outcome(files[3]),
  ]);
});

it('rejects missing or empty shards even if the remaining reports cover every file', () => {
  const { 4: _missing, ...others } = reports;
  const moved = {
    ...others,
    1: { success: true, testResults: [outcome(files[0]), outcome(files[3])] },
  };
  expect(() => mergeUnitReports(inventory, moved, root)).toThrow('Missing or empty unit report 4');
});

it('rejects repeated, unexpected, or undiscovered files', () => {
  expect(() => mergeUnitReports(inventory, { ...reports, 4: reports[1] }, root)).toThrow(
    'reported twice',
  );
  expect(() =>
    mergeUnitReports(
      inventory,
      {
        ...reports,
        4: { success: true, testResults: [outcome('extra.test.ts')] },
      },
      root,
    ),
  ).toThrow('Unexpected unit test file');
  expect(() =>
    mergeUnitReports([...inventory, { file: 'missing.test.ts' }], reports, root),
  ).toThrow('Missing unit test files: missing.test.ts');
});
