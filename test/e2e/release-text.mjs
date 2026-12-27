import { readFileSync } from 'node:fs';

const read = (name) => readFileSync(new URL(`../../${name}`, import.meta.url), 'utf8');

/**
 * The release notes and version a person is shown. Like `checkoutFolder()`, it ties the scenario to
 * the whole tree. Not in harness.mjs: every platform job imports that, and would then run for each
 * edit to the notes.
 */
export function releaseText() {
  return { changelog: read('CHANGELOG.md'), version: JSON.parse(read('package.json')).version };
}
