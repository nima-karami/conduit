import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  everyStoryReason,
  indexedStoryIds,
  judgeVisit,
  type StoryVisit,
  storiesToVisit,
  visitProblemDetail,
} from '../../storybook/checks/render-judge.mjs';
import { stylesheetFiles } from '../../storybook/plugins/bundle-report';

const visit: StoryVisit = {
  id: 'primitives-toggle--off',
  theme: 'neon',
  ready: true,
  storyError: null,
  consoleErrors: [],
  pageErrors: [],
  foreignRequests: [],
  faults: [],
  expectedErrors: [],
};

const selection = {
  stories: {
    'toggle.stories.tsx': ['toggle.tsx'],
    'slider.stories.tsx': ['slider.tsx'],
  },
  preview: ['styles.css'],
  build: ['storybook/run.mjs'],
  all: false,
};

describe('Storybook render check', () => {
  it('fails and names the story for a thrown error, a logged error, a network request and an unknown message', () => {
    const failures: Partial<StoryVisit>[] = [
      { ready: false, storyError: 'thrown', pageErrors: ['thrown'] },
      { consoleErrors: ['logged'] },
      { foreignRequests: ['https://example.com'] },
      {
        faults: [{ kind: 'message', name: 'unknown' }],
        consoleErrors: ['[story host] unhandled message: unknown'],
      },
    ];
    for (const failure of failures) {
      const problems = judgeVisit({ ...visit, ...failure });
      expect(problems).toHaveLength(1);
      expect(problems[0]).toMatch(/^primitives-toggle--off \[neon\]/);
    }
  });

  it('selects every story for a file the preview loads', () => {
    expect(storiesToVisit({ ...selection, changed: ['styles.css'] })).toEqual([
      'slider.stories.tsx',
      'toggle.stories.tsx',
    ]);
  });

  it('selects only the stories importing a changed component', () => {
    expect(storiesToVisit({ ...selection, changed: ['toggle.tsx'] })).toEqual([
      'toggle.stories.tsx',
    ]);
  });

  it('fails when an expected error never happens', () => {
    expect(judgeVisit({ ...visit, expectedErrors: ['story: planned error'] })).toEqual([
      expect.stringContaining('expected error did not occur: story: planned error'),
    ]);
    expect(
      judgeVisit({
        ...visit,
        consoleErrors: ['Error: story: planned error\n    at ThrowingChild'],
        expectedErrors: ['story: planned error'],
      }),
    ).toEqual([]);
  });
});

it.each([
  [{ pageErrors: ['uncaught'] }, 'uncaught'],
  [{ ready: false }, 'story never became ready'],
  [{ storyError: 'failed render' }, 'failed render'],
  [{ consoleErrors: ['one\ntwo'] }, 'one two'],
])('reports an isolated render failure %o', (patch, detail) => {
  expect(judgeVisit({ ...visit, ...patch })).toEqual([`primitives-toggle--off [neon] ${detail}`]);
});

describe('what the built Storybook says reaches every story', () => {
  const report = 'storybook/out/site/story-modules.json';
  const built = () => {
    expect(existsSync(report), 'run npm run storybook:build').toBe(true);
    return JSON.parse(readFileSync(report, 'utf8'));
  };

  it.each([
    'storybook/main.ts',
    'storybook/checks/render.mjs',
    'storybook/checks/render-judge.mjs',
    'storybook/checks/render-plan.mjs',
    'storybook/checks/ink-clip.mjs',
    'storybook/checks/control-font.mjs',
    'storybook/checks/components.mjs',
    'storybook/plugins/component-marks.ts',
    'storybook/plugins/bundle-report.ts',
    'storybook/run.mjs',
    'storybook/.npmrc',
    'storybook/package-lock.json',
    'storybook/tsconfig.json',
    'test/e2e/load-playwright.mjs',
    'test/e2e/visual/text-fit.mjs',
    'assets/icon.png',
    'assets/icon-dev.png',
    'assets/fonts/figtree-variable.ttf',
    'assets/fonts/jetbrains-mono-variable.ttf',
    'package.json',
    'package-lock.json',
    'tsconfig.json',
    'tsconfig.webview.json',
    'webview/fonts.css',
    'webview/ts.worker.ts',
    'webview/ts-worker-names.ts',
    '.github/workflows/verify.yml',
    'webview/data-nobody-listed.bin',
    'a-new-folder/file.ts',
  ])('%s', (file) => {
    expect(everyStoryReason({ ...built(), changed: [file] })).toContain(file);
  });

  it.each([
    'CHANGELOG.md',
    'docs/specs/INDEX.md',
    'electron/main.ts',
    'server/main.ts',
    'test/e2e/run-smoke.mjs',
    'test/unit/launch-args.test.ts',
    'tools/release.mjs',
    '.github/workflows/release.yml',
    'storybook/checks/behavior.mjs',
  ])('not %s', (file) => {
    expect(storiesToVisit({ ...built(), all: false, changed: [file] })).toEqual([]);
  });

  it('only the stories that import it, for a component', () => {
    const { stories, preview, build } = built();
    const file = 'webview/components/choice-row.tsx';
    const visited = storiesToVisit({ stories, preview, build, all: false, changed: [file] });
    expect(visited.length).toBeGreaterThan(0);
    expect(visited.length).toBeLessThan(Object.keys(stories).length);
  });
});

it('an unused module selects nothing, and a file nobody can place selects everything', () => {
  expect(storiesToVisit({ ...selection, changed: ['webview/unused.tsx'] })).toEqual([]);
  for (const file of [
    'webview/unused.woff2',
    'assets/fonts/new.ttf',
    'assets/theme.css',
    'assets/loader.ts',
  ])
    expect(storiesToVisit({ ...selection, changed: [file] }), file).toHaveLength(2);
});

it('follows a stylesheet to its fonts, images and imports', () => {
  const sheets: Record<string, string> = {
    [join('/r', 'a', 'main.css')]: `@import "./more.css"; @import url('other.css');
      /* url(commented.png) */
      @font-face { src: url( "../fonts/x.ttf?v=1#f" ) format("truetype"), url(y.woff2); }
      .a { background: url("data:image/svg+xml,%3Csvg"); mask: url(#m); b: url(https://x/z.png); }`,
    [join('/r', 'a', 'more.css')]: '.b { background: url(deep.png); }',
    [join('/r', 'a', 'other.css')]: '@import "./main.css";',
  };
  const path = (...parts: string[]) => join('/r', ...parts);
  expect(stylesheetFiles(path('a', 'main.css'), (file) => sheets[file]).sort()).toEqual(
    [
      path('a', 'deep.png'),
      path('a', 'main.css'),
      path('a', 'more.css'),
      path('a', 'other.css'),
      path('a', 'y.woff2'),
      path('fonts', 'x.ttf'),
    ].sort(),
  );
});

it('honors --all and direct story file changes', () => {
  expect(storiesToVisit({ ...selection, all: true, changed: [] })).toHaveLength(2);
  expect(storiesToVisit({ ...selection, changed: ['toggle.stories.tsx'] })).toEqual([
    'toggle.stories.tsx',
  ]);
});

it('rejects missing and inconsistent manifests', () => {
  const entry = { id: 'demo--on', type: 'story', importPath: './stories/demo.stories.tsx' };
  const path = 'storybook/stories/demo.stories.tsx';
  expect(() => indexedStoryIds({}, [], [], true)).toThrow(/no stories/i);
  expect(() => indexedStoryIds({ demo: entry }, [], [], true)).toThrow(/module entry/i);
  expect(() => indexedStoryIds({}, [path], [path], false)).toThrow(/index entry/i);
  expect(indexedStoryIds({ demo: entry }, [path], [path], true)).toEqual(['demo--on']);
});

it.each(['Page crashed', 'visit exceeded 20 seconds'])(
  'keeps collected diagnostics when the visit ends with %s',
  (reason) => {
    expect(
      visitProblemDetail(
        {
          ...visit,
          ready: false,
          consoleErrors: ['console error'],
          pageErrors: ['uncaught'],
          faults: [{ kind: 'message', name: 'unknown' }],
        },
        reason,
      ),
    ).toBe(`console error; uncaught; ${reason}; unhandled host message: unknown`);
  },
);
