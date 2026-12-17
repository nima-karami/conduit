import { describe, expect, it } from 'vitest';
import {
  judgeVisit,
  type StoryVisit,
  storiesToVisit,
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
