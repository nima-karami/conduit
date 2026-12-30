// @vitest-environment jsdom
import { SEARCH_PATTERNS_MAX, SEARCH_TEXT_MAX } from '@conduit/workspace/content-search';
import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { SearchPane, type SearchPaneHandle } from './search-pane';

const posted = vi.hoisted(() => vi.fn());
vi.mock('../bridge', () => ({ post: posted, subscribe: () => () => {} }));

let root: Root;
const pane = createRef<SearchPaneHandle>();

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  // The loading effect comes on demand, so it may or may not be there while a search waits.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
beforeEach(async () => {
  vi.useFakeTimers();
  posted.mockClear();
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () =>
    root.render(
      <SearchPane
        sessionId="s"
        folders={[{ key: '/w', path: '/w', label: 'w', missing: false } as never]}
        onOpenMatch={() => {}}
        paneRef={pane}
      />,
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  document.body.innerHTML = '';
});

const search = async (text: string) => {
  await act(async () => pane.current?.setQuery(text));
  await act(async () => vi.advanceTimersByTime(500));
};
const alert = () => document.querySelector('[role="alert"]')?.textContent;

it('says that a search text is too long, and sends nothing', async () => {
  await search('a'.repeat(SEARCH_TEXT_MAX + 1));
  expect(alert()).toBe('The search text is too long. Use up to 262,144 characters.');
  expect(posted).not.toHaveBeenCalled();
  await search('a'.repeat(SEARCH_TEXT_MAX));
  expect(alert()).toBeUndefined();
  expect(posted).toHaveBeenCalledTimes(1);
});

it('says that an include or exclude list is too long, and sends nothing', async () => {
  await act(async () =>
    document.querySelector<HTMLButtonElement>('.search__filterstoggle')?.click(),
  );
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  for (const field of document.querySelectorAll<HTMLInputElement>('.search__glob')) {
    await act(async () => {
      setValue?.call(field, 'a'.repeat(SEARCH_PATTERNS_MAX + 1));
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await search('needle');
    expect(alert()).toBe(
      'The include or exclude list is too long. Use up to 4,096 characters each.',
    );
    await act(async () => {
      setValue?.call(field, '');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
  expect(posted).not.toHaveBeenCalled();
});
