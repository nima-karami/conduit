import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bundleReport } from './bundle-report';

// The plugin as Vite calls it, on a module graph made here, so no Storybook build is needed.
describe('the story module report', () => {
  it("lists the files a story's stylesheets load, and what builds the stories", () => {
    const repo = mkdtempSync(join(tmpdir(), 'conduit-report-'));
    try {
      const file = (path: string, text = '') => {
        mkdirSync(join(repo, path, '..'), { recursive: true });
        writeFileSync(join(repo, path), text);
        return join(repo, path);
      };
      const story = file('tools/storybook/stories/a.stories.tsx');
      const sheet = file(
        'packages/client/a.css',
        '@font-face { src: url("../assets/fonts/a.ttf"); }',
      );
      file('packages/assets/fonts/a.ttf');
      file('tools/storybook/out/build-inputs.json', JSON.stringify(['tools/storybook/run.mjs']));
      const imports: Record<string, string[]> = { [story]: [sheet], [sheet]: [] };
      let emitted = '';
      const context = {
        getModuleIds: () => Object.keys(imports)[Symbol.iterator](),
        getModuleInfo: (id: string) => ({ importedIds: imports[id], dynamicallyImportedIds: [] }),
        emitFile: ({ source }: { source: string }) => {
          emitted = source;
        },
      };
      const hook = bundleReport(repo).generateBundle as unknown as (
        this: typeof context,
        options: unknown,
        bundle: unknown,
      ) => void;
      hook.call(context, {}, {});
      const report = JSON.parse(emitted);
      expect(report.stories['tools/storybook/stories/a.stories.tsx']).toEqual([
        'packages/assets/fonts/a.ttf',
        'packages/client/a.css',
        'tools/storybook/stories/a.stories.tsx',
      ]);
      expect(report.build).toEqual(['tools/storybook/run.mjs']);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
