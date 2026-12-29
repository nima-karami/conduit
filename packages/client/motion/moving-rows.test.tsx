// @vitest-environment jsdom
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { Loading } from '../loading/loading';
import { setMotionSettings } from './allowed';
import { type FakeWindow, fakeWindow } from './motion.fake';
import { type Removes, useMovingRows } from './moving-rows';
import { type Removing, takeRemovals } from './removals';

const HEIGHT = 30;
const VIEW = 800;
const taker = {
  drain: vi.fn((_: Removing) => true),
  restore: vi.fn(() => true),
};
let win: FakeWindow;
let root: Root;
let removes: Removes;
let release: () => void;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
  win = fakeWindow();
  vi.stubGlobal('innerHeight', VIEW);
  const top = (row: HTMLElement) =>
    row.parentElement ? [...row.parentElement.children].indexOf(row) * HEIGHT : 0;
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return top(this);
  });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(HEIGHT);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(200);
  release = takeRemovals(taker);
  taker.drain.mockClear();
  taker.restore.mockClear();
  const app = document.body.appendChild(document.createElement('div'));
  root = createRoot(app);
});
afterEach(async () => {
  await act(async () => root.unmount());
  release();
  document.body.replaceChildren();
  setMotionSettings({ animationsEnabled: true, reduceMotion: false });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function List({ rows, loads }: { rows: readonly string[]; loads?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  removes = useMovingRows(ref, rows, (element) => element.dataset.row ?? null, false);
  const list = rows.map((row) => (
    <div key={row} data-row={row}>
      {row}
    </div>
  ));
  return (
    <div ref={ref}>
      {loads ? (
        <Loading ready kind="rows" label="Loading">
          {list}
        </Loading>
      ) : (
        list
      )}
    </div>
  );
}
const show = (rows: readonly string[]) => act(async () => root.render(<List rows={rows} />));
const at = (row: string) => {
  const element = document.querySelector<HTMLElement>(`[data-row="${row}"]`);
  return Number.parseFloat(element?.style.translate.split(' ')[1] ?? '') || 0;
};
const moving = () => document.querySelectorAll('[data-row][style*="translate"]').length;
const ROWS = ['a', 'b', 'c', 'd'];

it('a row that a person removes drains, and the others close up in a wave', async () => {
  await show(ROWS);
  const removal = removes('b');
  await show(['a', 'c', 'd']);
  expect(taker.drain).toHaveBeenCalledOnce();
  expect(taker.drain.mock.calls[0][0]).toMatchObject({ removal, box: [0, 30, 200, 60] });
  expect(document.querySelector('[aria-hidden]')).toBeNull();
  expect([at('a'), at('c'), at('d')]).toEqual([0, HEIGHT, HEIGHT]);
  win.run(200);
  expect(at('c')).toBeLessThan(at('d'));
  win.run(3000);
  expect(moving()).toBe(0);
});

it('a row that somebody else removes only fades while the others close up', async () => {
  await show(ROWS);
  await show(['a', 'c', 'd']);
  expect(taker.drain).not.toHaveBeenCalled();
  expect(document.querySelectorAll('[aria-hidden]')).toHaveLength(1);
  win.run(100);
  expect(at('c')).toBeLessThan(at('d'));
  win.run(3000);
  expect(document.querySelector('[aria-hidden]')).toBeNull();
});

it('finds its rows inside a loading wrapper too', async () => {
  await act(async () => root.render(<List rows={ROWS} loads />));
  await act(async () => root.render(<List rows={['a', 'c', 'd']} loads />));
  win.run(100);
  expect(at('c')).toBeGreaterThan(0);
});

it('a removal that was refused does not drain the row when somebody else removes it later', async () => {
  await show(ROWS);
  removes('b');
  win.run(11_000);
  await show(['a', 'c', 'd']);
  expect(taker.drain).not.toHaveBeenCalled();
});

it('gives the row that is undone back to its drop', async () => {
  await show(ROWS);
  const removal = removes('b');
  await show(['a', 'c', 'd']);
  win.run(3000);
  await show(ROWS);
  expect(taker.restore).toHaveBeenCalledWith(removal?.id, [0, 30, 200, 60], 0);
  const row = document.querySelector<HTMLElement>('[data-row="b"]');
  expect(row?.style.opacity).toBe('0');
  win.run(3000);
  expect(row?.style.opacity).toBe('');
});

it('moves only the rows that can be seen', async () => {
  const many = Array.from({ length: 400 }, (_, i) => `r${i}`);
  await show(many);
  removes('r0');
  await show(many.slice(1));
  expect(moving()).toBeLessThanOrEqual(VIEW / HEIGHT + 1);
  expect(moving()).toBeGreaterThan(20);
});

it('is in its place at once where motion is off', async () => {
  setMotionSettings({ animationsEnabled: true, reduceMotion: true });
  await show(ROWS);
  expect(removes('b')).toBeUndefined();
  await show(['a', 'c', 'd']);
  expect(moving()).toBe(0);
  expect(document.querySelector('[aria-hidden]')).toBeNull();
  expect(win.waiting).toBe(0);
});
