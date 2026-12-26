// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useStillWhilePressed } from './use-still-while-pressed';

let root: Root;
let box: HTMLElement;
const draw = (rows: string) => act(() => root.render(<List rows={rows} />));
const press = () =>
  act(() => void box.firstElementChild?.dispatchEvent(new Event('pointerdown', { bubbles: true })));
const settle = () => act(() => void vi.runAllTimers());

function List({ rows }: { rows: string }) {
  const { shown, onPointerDown } = useStillWhilePressed(rows);
  return <div onPointerDown={onPointerDown}>{shown}</div>;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  box = document.body.appendChild(document.createElement('div'));
  root = createRoot(box);
  draw('a b');
});
afterEach(() => {
  act(() => root.unmount());
  box.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('shows the latest list until it is pressed', () => {
  draw('b a');
  expect(box.textContent).toBe('b a');
});

it.each(['pointerup', 'pointercancel', 'blur'])(
  'stays still until %s, and past its click',
  (end) => {
    press();
    draw('b a');
    expect(box.textContent).toBe('a b');
    act(() => void window.dispatchEvent(new Event(end)));
    expect(box.textContent).toBe('a b');
    settle();
    expect(box.textContent).toBe('b a');
  },
);

it('lets go when the mouse comes back with no button down', () => {
  press();
  draw('b a');
  act(() => void window.dispatchEvent(new MouseEvent('pointermove', { buttons: 1 })));
  settle();
  expect(box.textContent).toBe('a b');
  act(() => void window.dispatchEvent(new MouseEvent('pointermove', { buttons: 0 })));
  settle();
  expect(box.textContent).toBe('b a');
});
