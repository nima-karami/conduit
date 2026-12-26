// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  focusOpened,
  focusWithoutRing,
  isMouseClick,
  quietPointerFocus,
} from './dashboard-pointer-focus';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function clicked() {
  act(() =>
    root.render(
      <div {...quietPointerFocus}>
        <button type="button">
          <span>shop</span>
        </button>
      </div>,
    ),
  );
  const button = host.querySelector('button') as HTMLButtonElement;
  act(() => {
    host.querySelector('span')?.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    button.focus();
  });
  return button;
}

const press = (el: Element, key: string) =>
  act(() => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  });
const quiet = (el: Element) => el.hasAttribute('data-pointer-focus');

it('keeps the ring back after a click, whatever is held down or captured', () => {
  const button = clicked();
  for (const key of ['Shift', 'Meta', 'PrintScreen', 's']) press(button, key);
  expect(quiet(button)).toBe(true);
});

it.each(['Tab', 'ArrowDown', 'Enter', 'F10'])('lets %s bring the ring', (key) => {
  const button = clicked();
  press(button, key);
  expect(quiet(button)).toBe(false);
});

it('forgets the click once the button is left', () => {
  const button = clicked();
  act(() => button.blur());
  expect(quiet(button)).toBe(false);
});

it('holds it back for a row that takes focus without being a button', () => {
  act(() =>
    root.render(
      <div {...quietPointerFocus}>
        <div role="treeitem" tabIndex={0}>
          <span>notes.md</span>
        </div>
      </div>,
    ),
  );
  const row = host.querySelector('[role="treeitem"]') as HTMLDivElement;
  act(() => {
    host.querySelector('span')?.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  });
  expect(quiet(row)).toBe(true);
});

it('keeps a pane the app focused quiet while it is used, and forgets it once left', () => {
  act(() =>
    root.render(
      <div {...quietPointerFocus}>
        <div tabIndex={-1}>
          <span>diff</span>
        </div>
      </div>,
    ),
  );
  const pane = host.querySelector('[tabindex]') as HTMLDivElement;
  act(() => focusWithoutRing(pane));
  act(() => {
    host.querySelector('span')?.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  });
  press(pane, 'ArrowDown');
  expect(quiet(pane)).toBe(true);
  act(() => pane.blur());
  expect(quiet(pane)).toBe(false);
});

it('a field opened with the mouse holds its ring back while it has the focus, one opened by key does not', () => {
  act(() =>
    root.render(
      <div {...quietPointerFocus}>
        <input />
      </div>,
    ),
  );
  const field = host.querySelector('input') as HTMLInputElement;
  act(() => focusOpened(field, isMouseClick({ detail: 1 })));
  expect(document.activeElement).toBe(field);
  expect(quiet(field)).toBe(true);
  act(() => field.blur());
  expect(quiet(field)).toBe(false);
  act(() => focusOpened(field, isMouseClick({ detail: 0 })));
  expect(document.activeElement).toBe(field);
  expect(quiet(field)).toBe(false);
});
