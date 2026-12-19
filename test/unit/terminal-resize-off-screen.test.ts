import { expect, it } from 'vitest';
import { keepScrollbarInStep } from '../../webview/terminal-resize-off-screen';

it('every resize changes an option and puts it back, so xterm updates its canvas size', () => {
  let resized = () => {};
  const changes: string[] = [];
  let wordSeparator = ' ()';
  const term = {
    onResize: (listener: () => void) => {
      resized = listener;
      return { dispose() {} };
    },
    options: {
      get wordSeparator() {
        return wordSeparator;
      },
      set wordSeparator(value: string) {
        // xterm ignores an option set to the value it already has.
        if (value !== wordSeparator) changes.push(value);
        wordSeparator = value;
      },
    },
  };
  keepScrollbarInStep(term as unknown as Parameters<typeof keepScrollbarInStep>[0]);
  expect(changes).toEqual([]);
  resized();
  expect(changes.length).toBeGreaterThan(0);
  expect(wordSeparator).toBe(' ()');
});
