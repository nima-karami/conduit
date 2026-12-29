// Node's own key objects can be exported, so the keys of a connection are in one file, and only what opens a key file
// may ask it for them.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, it } from 'vitest';

const root = join(__dirname, '../..');
const sources = ['apps', 'packages'].flatMap((folder) =>
  readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' })
    .map((path) => relative(root, join(root, folder, path)).replaceAll('\\', '/'))
    .filter(
      (path) => /\.(ts|tsx|mjs)$/.test(path) && !/\.test\.|node_modules|test-support/.test(path),
    ),
);
const naming = (pattern: RegExp) =>
  sources.filter((path) => pattern.test(readFileSync(join(root, path), 'utf8'))).sort();

it('are made in as few files as possible', () => {
  expect(naming(/\b(KeyObject|createPrivateKey|createSecretKey|generateKeyPair(Sync)?)\b/)).toEqual(
    [
      // The Cloud's own signing key, and the older direct connection.
      'apps/cloud/identity/devices.ts',
      'apps/engine/network/pairing/identity.ts',
      'packages/node-support/frame-keys.ts',
    ],
  );
  expect(naming(/\bnodeFrameKeys\b/)).toEqual([
    'apps/desktop/main/network/desktop-keys.ts',
    'apps/engine/network/identity/key-store.ts',
    'packages/node-support/frame-keys.ts',
  ]);
});
