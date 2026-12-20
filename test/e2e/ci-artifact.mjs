import { execFileSync } from 'node:child_process';
import { inflateRawSync } from 'node:zlib';

/** @param {string[]} args @param {{ binary?: boolean }} [options] */
export const runGh = (args, { binary = false } = {}) =>
  execFileSync('gh', args, {
    encoding: binary ? 'buffer' : 'utf8',
    maxBuffer: 1 << 28,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

export const actionsApi = (repo, path, gh = runGh) =>
  JSON.parse(gh(['api', `repos/${repo}/${path}`]));

/**
 * Files in a zip, by name. Sizes come from the central directory: GitHub streams the zip, so local
 * headers hold zeros.
 */
export function unzip(zip) {
  const end = zip.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  if (end === -1) throw new Error('not a zip file');
  const files = new Map();
  let at = zip.readUInt32LE(end + 16);
  for (let left = zip.readUInt16LE(end + 10); left > 0; left--) {
    const nameLength = zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42);
    const data = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const packed = zip.subarray(data, data + zip.readUInt32LE(at + 20));
    files.set(
      zip.toString('utf8', at + 46, at + 46 + nameLength),
      zip.readUInt16LE(at + 10) === 0 ? packed : inflateRawSync(packed),
    );
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return files;
}

/** By id, never by name: run attempts share artifact names, and a download by name picks one. */
export const readArtifact = (repo, artifactId, gh = runGh) =>
  unzip(gh(['api', `repos/${repo}/actions/artifacts/${artifactId}/zip`], { binary: true }));

export function readArtifactJson(repo, artifactId, file, gh = runGh) {
  const content = readArtifact(repo, artifactId, gh).get(file);
  if (!content) throw new Error(`${file} is not in the artifact`);
  return JSON.parse(content.toString('utf8'));
}

/** Every item of a paginated list, whose pages hold it under `key` (or are the list themselves). */
export function allPages(repo, path, key, gh = runGh) {
  const joint = path.includes('?') ? '&' : '?';
  const pages = JSON.parse(
    gh(['api', '--paginate', '--slurp', `repos/${repo}/${path}${joint}per_page=100`]),
  );
  return pages.flatMap((page) => (key ? page[key] : page));
}

/** Unexpired artifacts with this exact name, newest first. */
export function artifactsNamed(repo, name, gh = runGh) {
  return allPages(repo, `actions/artifacts?name=${name}`, 'artifacts', gh)
    .filter((a) => !a.expired && a.name === name && a.workflow_run)
    .sort((a, b) => b.workflow_run.id - a.workflow_run.id);
}

export function requireTree(tree) {
  if (!/^[0-9a-f]{40}$/.test(tree)) throw new Error('Expected a Git tree SHA');
}
