import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bundleReport } from '../../storybook/plugins/bundle-report';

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
      const story = file('storybook/stories/a.stories.tsx');
      const sheet = file('webview/a.css', '@font-face { src: url("../assets/fonts/a.ttf"); }');
      file('assets/fonts/a.ttf');
      file('storybook/out/build-inputs.json', JSON.stringify(['storybook/run.mjs']));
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
      expect(report.stories['storybook/stories/a.stories.tsx']).toEqual([
        'assets/fonts/a.ttf',
        'storybook/stories/a.stories.tsx',
        'webview/a.css',
      ]);
      expect(report.build).toEqual(['storybook/run.mjs']);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
