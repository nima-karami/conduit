import { describe, expect, it } from 'vitest';
import {
  indexedStoryIds,
  judgeVisit,
  type StoryVisit,
  storiesToVisit,
  visitProblemDetail,
} from '../../storybook/checks/render-judge.mjs';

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

it.each([
  'storybook/main.ts',
  'storybook/checks/render.mjs',
  'storybook/checks/render-judge.mjs',
  'storybook/checks/render-plan.mjs',
  'storybook/checks/ink-clip.mjs',
  'storybook/checks/control-font.mjs',
  'assets/icon.png',
  'assets/icon-dev.png',
  'storybook/.npmrc',
  'storybook/plugins/component-marks.ts',
  'package-lock.json',
  'storybook/package-lock.json',
  'webview/ts.worker.ts',
  'storybook/run.mjs',
  'storybook/checks/components.mjs',
])('visits every story when %s changes', (file) => {
  expect(storiesToVisit({ ...selection, changed: [file] })).toEqual(
    Object.keys(selection.stories).sort(),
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
