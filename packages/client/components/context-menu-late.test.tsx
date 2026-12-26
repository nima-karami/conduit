// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { ContextMenu, type MenuEntry, type MenuState } from './context-menu';

let resized: () => void = () => {};
beforeAll(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(done: () => void) {
        resized = done;
      }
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
  vi.restoreAllMocks();
});

const ran = vi.fn();
const entry = (label: string, more: Partial<MenuEntry> = {}) =>
  ({ label, onClick: () => ran(label), ...more }) as MenuEntry;
const MOVE = entry('Move to', {
  onClick: undefined,
  submenu: () => [{ label: 'shop', onClick() {} }],
});
const opening = {};
const menu = (items: MenuEntry[], more: Partial<MenuState> = {}): MenuState => ({
  x: 100,
  y: 100,
  keyboard: true,
  opening,
  items,
  ...more,
});
const show = (state: MenuState) =>
  act(async () => root.render(<ContextMenu menu={state} onClose={() => {}} />));
const press = (key: string) =>
  act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
const lit = () => document.querySelector('.ctxmenu__item--active')?.textContent;
const frame = () => document.querySelector<HTMLElement>('.ctxmenu');

it('keeps the highlight when an entry is added to an open menu', async () => {
  await show(menu([entry('Open'), entry('Rename'), entry('Stop')]));
  await press('ArrowDown');
  expect(lit()).toBe('Rename');
  await show(menu([entry('First'), entry('Open'), entry('Rename'), entry('Stop'), entry('Late')]));
  expect(lit()).toBe('Rename');
  await press('ArrowDown');
  expect(lit()).toBe('Stop');
});

it('highlights the nearest entry when the highlighted one goes away', async () => {
  await show(
    menu([entry('Open'), entry('Rename'), entry('Off', { disabled: true }), entry('Stop')]),
  );
  await press('End');
  expect(lit()).toBe('Stop');
  await show(menu([entry('Open'), entry('Rename'), entry('Off', { disabled: true })]));
  expect(lit()).toBe('Rename');
});

it('leaves an entry that can no longer be chosen for the nearest that can', async () => {
  await show(menu([entry('Open'), entry('Rename'), entry('Stop')]));
  await press('End');
  await show(menu([entry('Open'), entry('Rename'), entry('Stop', { disabled: true })]));
  expect(lit()).toBe('Rename');
});

it('goes on following a pointer that has already moved', async () => {
  const items = [entry('Open'), entry('Rename')];
  const move = (label: string, clientY: number) =>
    act(async () => {
      const row = [...document.querySelectorAll('.ctxmenu__item')].find(
        (el) => el.textContent === label,
      );
      row?.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 1, clientY }));
    });
  await show(menu(items, { keyboard: false }));
  await move('Open', 1);
  await move('Open', 2);
  expect(lit()).toBe('Open');
  await show(menu([...items, entry('Late')], { keyboard: false }));
  expect(frame()?.dataset.pointer).toBe('armed');
  await move('Rename', 30);
  expect(lit()).toBe('Rename');
});

it('highlights nothing new where nothing was', async () => {
  await show(menu([entry('Open')], { keyboard: false }));
  await show(menu([entry('Open'), entry('Late')], { keyboard: false }));
  expect(lit()).toBeUndefined();
});

it('keeps an open submenu, and closes it with its entry', async () => {
  await show(menu([entry('Open'), MOVE]));
  await press('ArrowDown');
  await press('ArrowRight');
  expect(document.querySelectorAll('.ctxmenu')).toHaveLength(2);
  await show(menu([entry('First'), entry('Open'), MOVE, entry('Late')]));
  expect(document.querySelectorAll('.ctxmenu')).toHaveLength(2);
  expect(document.querySelector('[aria-expanded="true"]')?.textContent).toContain('Move to');
  await show(menu([entry('Open'), entry('Late')]));
  expect(document.querySelectorAll('.ctxmenu')).toHaveLength(1);
});

it('starts over for a newly opened menu', async () => {
  await show(menu([entry('Open'), entry('Rename')]));
  await press('ArrowDown');
  await show(menu([entry('Open'), entry('Rename')], { opening: {} }));
  expect(lit()).toBe('Open');
  await press('ArrowDown');
  await show(menu([entry('Open'), entry('Rename')], { opening: undefined }));
  expect(lit()).toBe('Open');
});

it('stays where it is at the edge of the window, and scrolls instead', async () => {
  let height = 200;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const top = Number.parseFloat(this.style.top) || 0;
    return { left: 0, right: 184, width: 184, height, top, bottom: top + height } as DOMRect;
  });
  await show(menu([entry('Open')], { y: window.innerHeight }));
  await act(async () => resized());
  const top = window.innerHeight - 208;
  expect(frame()?.style.top).toBe(`${top}px`);
  await show(menu([entry('Open'), entry('Late')], { y: window.innerHeight }));
  // What the stylesheet limits the height by.
  expect(frame()?.style.getPropertyValue('--ctxmenu-top')).toBe(`${top}px`);
  height = 200;
  await act(async () => resized());
  expect(frame()?.style.top).toBe(`${top}px`);
  await show(menu([entry('Open')], { y: 40, opening: {} }));
  expect(frame()?.style.top).toBe('40px');
  expect(frame()?.style.getPropertyValue('--ctxmenu-top')).toBe('');
});
