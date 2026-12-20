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

/** Sizes come from the central directory: GitHub streams the zip, so local headers hold zeros. */
export function unzipEntry(zip, wanted) {
  const end = zip.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  if (end === -1) throw new Error('not a zip file');
  let at = zip.readUInt32LE(end + 16);
  for (let left = zip.readUInt16LE(end + 10); left > 0; left--) {
    const nameLength = zip.readUInt16LE(at + 28);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    if (name === wanted) {
      const local = zip.readUInt32LE(at + 42);
      const data = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const packed = zip.subarray(data, data + zip.readUInt32LE(at + 20));
      return zip.readUInt16LE(at + 10) === 0 ? packed : inflateRawSync(packed);
    }
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  throw new Error(`${wanted} is not in the artifact`);
}

/** By id, never by name: run attempts share artifact names, and a download by name picks one. */
export function readArtifactJson(repo, artifactId, file, gh = runGh) {
  const zip = gh(['api', `repos/${repo}/actions/artifacts/${artifactId}/zip`], { binary: true });
  return JSON.parse(unzipEntry(zip, file).toString('utf8'));
}

/** Unexpired artifacts with this exact name, newest first. */
export function artifactsNamed(repo, name, gh = runGh) {
  const pages = JSON.parse(
    gh([
      'api',
      '--paginate',
      '--slurp',
      `repos/${repo}/actions/artifacts?name=${name}&per_page=100`,
    ]),
  );
  return pages
    .flatMap((page) => page.artifacts)
    .filter((a) => !a.expired && a.name === name && a.workflow_run)
    .sort((a, b) => b.workflow_run.id - a.workflow_run.id);
}

export function requireTree(tree) {
  if (!/^[0-9a-f]{40}$/.test(tree)) throw new Error('Expected a Git tree SHA');
}
