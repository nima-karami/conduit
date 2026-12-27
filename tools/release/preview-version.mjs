import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const STABLE = /^v(\d+)\.(\d+)\.(\d+)$/;
const PREVIEW = /^v(\d+\.\d+\.\d+)-preview\.(\d+)$/;

/**
 * The next Preview belongs to the minor version after the newest Stable, which is also what it is checked
 * against. see docs/specs/2026-12-26-preview-and-stable.md §3
 * @param {string[]} tags
 */
export function nextPreview(tags) {
  const stables = tags
    .map((tag) => STABLE.exec(tag))
    .filter((match) => match !== null)
    .map((match) => match.slice(1).map(Number))
    .sort((a, b) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2]);
  if (!stables.length) throw Error('No Stable tag found; fetch the tags first');
  const [major, minor, patch] = stables[0];
  const base = `${major}.${minor + 1}.0`;
  const used = tags
    .map((tag) => PREVIEW.exec(tag))
    .filter((match) => match?.[1] === base)
    .map((match) => Number(match?.[2]));
  return {
    version: `${base}-preview.${Math.max(0, ...used) + 1}`,
    stable: `v${major}.${minor}.${patch}`,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // From the remote: a checkout may lack a tag, and a number must never be used twice.
  const tags = execFileSync('git', ['ls-remote', '--tags', '--refs', 'origin'], {
    encoding: 'utf8',
  })
    .split('\n')
    .map((line) => line.split('refs/tags/')[1] ?? '');
  const { version, stable } = nextPreview(tags);
  console.log(`${version}, checked against ${stable}`);
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\nstable=${stable}\n`);
}
