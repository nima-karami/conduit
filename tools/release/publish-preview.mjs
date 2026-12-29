import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO = process.env.GITHUB_REPOSITORY ?? '';
const runGh = (args) => execFileSync('gh', args, { encoding: 'utf8' });
const isFeed = (file) => /^latest.*\.yml$/.test(basename(file));

/**
 * Adds one system's files to a Preview. Whichever system is first makes the release. The update file goes last:
 * apps look for it, so none finds half a system. see docs/specs/2026-12-26-preview-and-stable.md §4
 * @param {{ version: string, commit: string, files: string[], notes: string }} preview
 */
export function publishPreview({ version, commit, files, notes }, gh = runGh) {
  if (!/^\d+\.\d+\.\d+-preview\.\d+$/.test(version)) throw Error(`${version} is not a Preview`);
  const feeds = files.filter(isFeed);
  if (feeds.length !== 1 || files.length < 2)
    throw Error(`Expected an app and one update file: ${files.map((f) => basename(f)).join(', ')}`);
  const tag = `v${version}`;
  const read = () =>
    JSON.parse(
      gh(['release', 'view', tag, '--repo', REPO, '--json', 'assets,isPrerelease,targetCommitish']),
    );
  let release;
  try {
    const title = `Conduit ${tag}`;
    gh([
      ...['release', 'create', tag, '--repo', REPO, '--target', commit, '--title', title],
      ...['--notes-file', notes, '--prerelease', '--latest=false'],
    ]);
  } catch (error) {
    // The other system may have made it, also at this very moment. Anything else shows in the next line.
    try {
      release = read();
    } catch {
      throw error;
    }
  }
  release ??= read();
  if (!release.isPrerelease || release.targetCommitish !== commit)
    throw Error(`${tag} belongs to something else: ${release.targetCommitish}`);
  if (release.assets.some((asset) => asset.name === basename(feeds[0])))
    throw Error(`${tag} already has ${basename(feeds[0])}; apps may have it`);
  const upload = (some, ...more) =>
    gh(['release', 'upload', tag, ...some, '--repo', REPO, ...more]);
  // A try that stopped half way may have left some, and no update file names them yet.
  upload(
    files.filter((file) => !isFeed(file)),
    '--clobber',
  );
  upload(feeds);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [version, commit, folder] = process.argv.slice(2);
  const all = readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
  const notes = all.find((file) => basename(file) === 'release-notes.md');
  if (!notes) throw Error('The release notes are missing');
  publishPreview({ version, commit, notes, files: all.filter((file) => file !== notes) });
  console.log(`Published ${version}`);
}
