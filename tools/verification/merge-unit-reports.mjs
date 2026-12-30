import { readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

export const UNIT_PARTS = [1, 2, 3, 4];

function testPath(file, root) {
  if (typeof file !== 'string' || !file.trim()) throw Error('Missing Vitest file name');
  const path = relative(root, isAbsolute(file) ? file : join(root, file));
  if (!path || path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path))
    throw Error(`Vitest file is outside the checkout: ${file}`);
  return path.split(sep).join('/');
}

export function mergeUnitReports(inventory, reports, root = process.cwd()) {
  if (!Array.isArray(inventory) || !inventory.length) throw Error('Empty Vitest file inventory');
  const expected = new Set(inventory.map(({ file }) => testPath(file, root)));
  if (expected.size !== inventory.length) throw Error('Duplicate file in Vitest inventory');

  const observed = new Map();
  let success = true;
  for (const part of UNIT_PARTS) {
    const report = reports[part];
    const results = report?.testResults;
    if (!Array.isArray(results) || !results.length)
      throw Error(`Missing or empty unit report ${part}`);
    if (typeof report.success !== 'boolean') throw Error(`Missing unit result for part ${part}`);
    if (!report.success) success = false;
    for (const { name, status } of results) {
      const file = testPath(name, root);
      if (!expected.has(file)) throw Error(`Unexpected unit test file: ${file}`);
      if (observed.has(file)) throw Error(`Unit test file was reported twice: ${file}`);
      if (typeof status !== 'string' || !status) throw Error(`Missing unit test status: ${file}`);
      observed.set(file, { name: join(root, file), status });
    }
  }
  const missing = [...expected].filter((file) => !observed.has(file));
  if (missing.length) throw Error(`Missing unit test files: ${missing.sort().join(', ')}`);
  return { success, testResults: [...observed.values()] };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [inventoryFile, directory, output] = process.argv.slice(2);
  const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
  const reports = Object.fromEntries(
    UNIT_PARTS.map((part) => [part, read(join(directory, `unit-${part}.json`))]),
  );
  const merged = mergeUnitReports(read(inventoryFile), reports);
  writeFileSync(output, JSON.stringify(merged));
  console.log(
    `All ${merged.testResults.length} Vitest files accounted for across ${UNIT_PARTS.length} reports`,
  );
}
