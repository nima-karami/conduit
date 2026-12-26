// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

const { load } = vi.hoisted(() => ({ load: vi.fn<() => Promise<Record<string, unknown>>>() }));
vi.mock('../icons', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../icons')>()),
  everyIcon: { load, now: () => null, subscribe: () => () => {} },
}));
vi.mock('../host/start-over', () => ({ startOver: async () => {} }));
vi.mock('../log', () => ({ log: { error: vi.fn() } }));

import { IconPickerModal } from './icon-picker-modal';

it('says when the icons cannot be loaded, and tries again', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  load.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  load.mockResolvedValueOnce({ Rocket: () => null });
  const root = createRoot(document.createElement('div'));
  const props = { currentIcon: undefined, onSelect() {}, onClear() {}, onClose() {} };
  await act(async () => root.render(<IconPickerModal {...props} />));
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("couldn't be loaded");
  const again = [...document.querySelectorAll('button')].find(
    (one) => one.textContent === 'Try again',
  );
  await act(async () => again?.click());
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Search icons');
  await act(async () => root.unmount());
});
