import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { matchesGlob } from 'node:path';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';
import { webBuild } from '../../esbuild.mjs';
import pkg from '../../package.json';

const normalize = (file: string) => file.replaceAll('\\', '/');

describe('Storybook isolation', () => {
  it('the Storybook bundle holds exactly one React, the app’s', () => {
    const report = 'storybook/out/site/story-modules.json';
    expect(existsSync(report), 'run npm run storybook:build').toBe(true);
    const { modules }: { modules: string[] } = JSON.parse(readFileSync(report, 'utf8'));
    const depRoot = normalize(realpathSync('node_modules'));
    for (const name of ['react', 'react-dom', 'scheduler']) {
      const roots = new Set(
        modules.flatMap((id) => {
          const anchor = `/node_modules/${name}/`;
          const end = id.lastIndexOf(anchor);
          return end >= 0 ? [id.slice(0, end + anchor.length - 1)] : [];
        }),
      );
      expect([...roots], `the built bundle must use the app's ${name}`).toEqual([
        `${depRoot}/${name}`,
      ]);
    }
  });

  it('the app bundle and package hold no story or Storybook module', async () => {
    const { metafile } = await build({
      ...webBuild(),
      logLevel: 'silent',
      write: false,
      metafile: true,
    });
    const forbidden = /(^|\/)(storybook\/|node_modules\/@storybook\/)|\.stories\.[^/]+$/;
    expect(
      Object.keys(metafile.inputs)
        .map(normalize)
        .filter((id) => forbidden.test(id)),
    ).toEqual([]);
    const included = pkg.build.files.filter((pattern) => !pattern.startsWith('!'));
    for (const path of [
      'storybook/main.ts',
      'storybook/out/site/index.html',
      'node_modules/@storybook/react-vite/index.js',
    ]) {
      expect(included.some((pattern) => matchesGlob(path, pattern))).toBe(false);
    }
  }, 30_000);
});
