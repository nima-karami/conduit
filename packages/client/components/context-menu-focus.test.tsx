// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { ContextMenu } from './context-menu';

beforeAll(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
});
let root: Root;
beforeEach(() => {
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

/** jsdom moves no focus by itself, so this asks what a browser asks before it does. */
const takesFocus = (label: string) => {
  const item = [...document.querySelectorAll('.ctxmenu__item')].find((el) =>
    el.textContent?.startsWith(label),
  );
  if (!item) throw new Error(`no ${label}`);
  return item.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
};

it('a press on an entry, also of a submenu, leaves the focus with what opened the menu', async () => {
  const items = [
    { label: 'Stop', onClick() {} },
    { label: 'Off', disabled: true, onClick() {} },
    { label: 'Move to', submenu: () => [{ label: 'shop', onClick() {} }] },
  ];
  await act(async () =>
    root.render(<ContextMenu menu={{ x: 0, y: 0, items }} onClose={() => {}} />),
  );
  expect(takesFocus('Stop')).toBe(false);
  expect(takesFocus('Off')).toBe(false);
  await act(async () => {
    [...document.querySelectorAll<HTMLElement>('.ctxmenu__item')]
      .find((el) => el.textContent?.startsWith('Move to'))
      ?.click();
  });
  expect(takesFocus('shop')).toBe(false);
});

it('a press beside the menu still moves the focus there', async () => {
  const items = [{ label: 'Stop', onClick() {} }];
  await act(async () =>
    root.render(<ContextMenu menu={{ x: 0, y: 0, items }} onClose={() => {}} />),
  );
  const beside = document.body.appendChild(document.createElement('button'));
  const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
  expect(beside.dispatchEvent(press)).toBe(true);
});
