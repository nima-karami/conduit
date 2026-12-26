import { deepStrictEqual } from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [dir, tag] = process.argv.slice(2);
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
if (!dir || tag !== `v${version}`) throw Error('The release tag must match package.json');
const files = {};
for (const platform of ['linux-x64', 'darwin-arm64', 'win32-x64']) {
  const name = `conduit-lite-${version}-${platform}.tar.gz`;
  const sha256 = createHash('sha256')
    .update(readFileSync(join(dir, name)))
    .digest('hex');
  const part = JSON.parse(readFileSync(join(dir, `conduit-lite-${platform}.json`), 'utf8'));
  deepStrictEqual(part, { version, files: { [platform]: { name, sha256 } } });
  files[platform] = { name, sha256 };
}
deepStrictEqual(
  readdirSync(dir)
    .filter((name) => name.endsWith('.tar.gz'))
    .sort(),
  Object.values(files)
    .map((f) => f.name)
    .sort(),
);
writeFileSync(join(dir, 'conduit-lite.json'), `${JSON.stringify({ version, files })}\n`, {
  flag: 'wx',
});
