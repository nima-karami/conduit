// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { useMenuButton } from '../components/menu-button';
import { BAR_INSET, BarOutline } from './bar-menu';

let root: Root;
let host: HTMLElement;
beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.classList.contains('topbar')) return new DOMRect(12, 12, 1000, 57);
    if (this.classList.contains('ctxmenu')) return new DOMRect(0, 0, 220, 135);
    return new DOMRect(900, 28, 26, 26);
  });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Button({ inBar }: { inBar?: string }) {
  const { pressed, menu } = useMenuButton(() => [{ label: 'Settings', onClick: () => {} }], inBar);
  return (
    <>
      <button type="button" {...pressed} />
      {menu}
    </>
  );
}
const open = async (inBar: string | undefined, bar: boolean) => {
  await act(async () =>
    root.render(
      <div className={bar ? 'topbar' : 'phone'}>
        <Button inBar={inBar} />
      </div>,
    ),
  );
  await act(async () => host.querySelector('button')?.click());
  return document.querySelector<HTMLElement>('.ctxmenu');
};

it('hangs from the bar: under its edge and inside its right end', async () => {
  const menu = await open('account', true);
  expect(menu?.classList.contains('ctxmenu--hung')).toBe(true);
  expect(menu?.style.left).toBe('780px');
  expect(menu?.style.top).toBe('69px');
  expect(menu?.querySelector('.bar-outline')?.getAttribute('aria-hidden')).toBe('true');
});

it('is an ordinary menu where there is no bar, or for a button that does not ask', async () => {
  expect((await open('account', false))?.classList.contains('ctxmenu--hung')).toBe(false);
  await act(async () => root.render(null));
  expect((await open(undefined, true))?.classList.contains('ctxmenu--hung')).toBe(false);
});

it('runs into the bar end where there is no room for a curve', async () => {
  await act(async () => root.render(<BarOutline end={BAR_INSET} />));
  const [start, end] = [...host.querySelectorAll('.bar-outline__line')].map((path) =>
    path.getAttribute('d'),
  );
  expect(start).toBe('M-26 0Q0 0 0 26V27');
  expect(end).not.toBe(start);
});
