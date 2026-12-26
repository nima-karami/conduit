import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { matchesGlob } from 'node:path';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';
import packaging from '../../apps/desktop/packaging/electron-builder.json';
import { webBuild } from '../../tools/build/esbuild.mjs';

const normalize = (file: string) => file.replaceAll('\\', '/');

describe('Storybook isolation', () => {
  it('the Storybook bundle holds exactly one React, the app’s', () => {
    const report = 'tools/storybook/out/site/story-modules.json';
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

  it('excludes separately deployed Web and Cloud builds from desktop installs', () => {
    for (const output of ['out/client/client.js', 'out/network/server.mjs']) {
      const included = packaging.files.reduce((keep, pattern) => {
        const exclude = pattern.startsWith('!');
        return matchesGlob(output, exclude ? pattern.slice(1) : pattern) ? !exclude : keep;
      }, false);
      expect(included, output).toBe(false);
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
    const included = packaging.files.filter((pattern) => !pattern.startsWith('!'));
    for (const path of [
      'tools/storybook/main.ts',
      'tools/storybook/out/site/index.html',
      'node_modules/@storybook/react-vite/index.js',
    ]) {
      expect(included.some((pattern) => matchesGlob(path, pattern))).toBe(false);
    }
  }, 30_000);
});
