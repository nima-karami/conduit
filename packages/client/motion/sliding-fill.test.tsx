// @vitest-environment jsdom
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { type FakeWindow, fakeWindow } from './motion.fake';
import { useSlidingFill } from './sliding-fill';

let win: FakeWindow;
let root: Root;
let host: HTMLElement;
beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
  win = fakeWindow();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function List({ selected }: { selected: number }) {
  const list = useRef<HTMLUListElement>(null);
  useSlidingFill(list, '[aria-current]');
  return (
    <ul ref={list}>
      {[0, 1, 2].map((i) => (
        <li
          key={i}
          aria-current={i === selected || undefined}
          ref={(element) => {
            if (element) win.put(element, [0, i * 32, 200, i * 32 + 32]);
          }}
        />
      ))}
    </ul>
  );
}
const select = (selected: number) => act(async () => root.render(<List selected={selected} />));
const fills = () => host.querySelectorAll('[data-sliding-fill]').length;
const colours = () => [...host.querySelectorAll('li')].map(({ style }) => style.backgroundColor);

it('slides one fill, in place of the item’s own, and leaves nothing behind', async () => {
  await select(0);
  expect(fills()).toBe(0);
  await select(2);
  expect(fills()).toBe(1);
  expect(colours()).toEqual(['', '', 'transparent']);
  win.run(100);
  await select(1);
  expect(fills()).toBe(1);
  expect(colours()).toEqual(['', 'transparent', '']);
  win.run(2000);
  expect(fills()).toBe(0);
  expect(win.waiting).toBe(0);
  expect(host.querySelectorAll('[style*="background"], [style*="isolation"]')).toHaveLength(0);
});

it('keeps the fill clear of a jump when the list is drawn again mid-slide', async () => {
  await select(0);
  await select(2);
  win.run(50);
  await select(2);
  expect(fills()).toBe(1);
  win.run(2000);
  expect(fills()).toBe(0);
});

it('does not slide where nothing may move', async () => {
  win.reduceMotion(true);
  await select(0);
  await select(2);
  expect(fills()).toBe(0);
  expect(win.waiting).toBe(0);
});
