/**
 * Fails unless every scenario of a platform job passed. The runner counts SKIP as green, because the
 * Windows suite skips other platforms' scenarios; on their own platform a SKIP is missing coverage.
 *   node test/e2e/platform-results.mjs <results.json> <scenario>...
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/**
 * @param {{ name: string, status: string }[]} rows the runner's `--json` output
 * @param {string[]} names the scenarios the job has to prove
 * @returns {string[]} one line per scenario that did not pass
 */
export function notPassed(rows, names) {
  return names.flatMap((name) => {
    const status = rows.find((row) => row.name === name)?.status ?? 'no result';
    return status === 'PASS' ? [] : [`${name}: ${status}`];
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file, ...names] = process.argv.slice(2);
  if (!file || names.length === 0) throw new Error('Name a results file and its scenarios');
  const missing = notPassed(JSON.parse(readFileSync(file, 'utf8')), names);
  for (const line of missing) console.log(`::error::${line}`);
  if (missing.length > 0) process.exit(1);
  console.log(`All ${names.length} scenarios ran and passed`);
}
