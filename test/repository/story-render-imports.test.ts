import { join } from 'node:path';
import { build } from 'esbuild';
import { expect, it } from 'vitest';

it('renders the built Storybook site without installed packages', async () => {
  const { metafile } = await build({
    absWorkingDir: join(__dirname, '../..'),
    entryPoints: ['tools/storybook/checks/render.mjs'],
    bundle: true,
    metafile: true,
    write: false,
    platform: 'node',
    packages: 'external',
    format: 'esm',
  });
  const packages = Object.values(metafile.outputs).flatMap(({ imports }) =>
    imports
      .filter(({ external, path }) => external && !path.startsWith('node:'))
      .map(({ path }) => path),
  );
  expect(packages, 'Bundle browser-side dependencies into the built site').toEqual([]);
});
