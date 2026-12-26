// @vitest-environment jsdom
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { type FakeWindow, fakeWindow } from './motion.fake';
import { useSlidingStrip } from './strip';
import { useSwing } from './swing';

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

function Strip({ tabs }: { tabs: string[] }) {
  const row = useRef<HTMLDivElement>(null);
  useSlidingStrip(row, '[data-tabid]');
  return (
    <div ref={row}>
      {tabs.map((id, i) => (
        <span
          key={id}
          data-tabid={id}
          ref={(element) => {
            if (element) win.put(element, [i * 100, 0, i * 100 + 100, 30]);
          }}
        />
      ))}
    </div>
  );
}
const tab = (id: string) => host.querySelector<HTMLElement>(`[data-tabid="${id}"]`);
const offset = (id: string) => tab(id)?.style.getPropertyValue('translate');

it('slides the tabs that changed place, sideways, and leaves nothing behind', async () => {
  await act(async () => root.render(<Strip tabs={['a', 'b', 'c']} />));
  await act(async () => root.render(<Strip tabs={['b', 'c']} />));
  expect(offset('b')).toBe('100px');
  expect(offset('c')).toBe('100px');
  win.run(3000);
  expect(offset('b')).toBe('');
  expect(win.waiting).toBe(0);
});

it('moves nothing without motion', async () => {
  win.reduceMotion(true);
  await act(async () => root.render(<Strip tabs={['a', 'b']} />));
  await act(async () => root.render(<Strip tabs={['b', 'a']} />));
  expect(offset('a')).toBe('');
  expect(win.waiting).toBe(0);
});

function Mark({ count }: { count: number }) {
  const mark = useRef<HTMLSpanElement>(null);
  useSwing(mark, count);
  return <span ref={mark} />;
}

it('swings only when the count rises, and comes to rest', async () => {
  await act(async () => root.render(<Mark count={1} />));
  expect(win.waiting).toBe(0);
  await act(async () => root.render(<Mark count={2} />));
  win.frame();
  expect(host.querySelector('span')?.style.getPropertyValue('rotate')).not.toBe('');
  win.run(6000);
  expect(host.querySelector('span')?.style.getPropertyValue('rotate')).toBe('');
  expect(win.waiting).toBe(0);
});
