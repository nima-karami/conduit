// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { Segmented, type SegmentedProps } from './segmented';

let root: Root;
let host: HTMLElement;
beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const OPTIONS = [
  { id: 'a', label: 'A' },
  { id: 'b', label: 'B', disabled: true },
  { id: 'c', label: 'C', count: 3 },
];
const render = (props: Partial<SegmentedProps<string>>) =>
  act(() =>
    root.render(
      <Segmented label="Pick" value="a" options={OPTIONS} onChange={() => {}} {...props} />,
    ),
  );
const buttons = () => [...host.querySelectorAll('button')];
const press = (key: string) =>
  act(() => {
    buttons()[0].dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  });

it('is one tab stop, and arrows walk past a disabled option', () => {
  const onChange = vi.fn();
  render({ onChange });
  expect(buttons().map((b) => b.tabIndex)).toEqual([0, -1, -1]);
  press('ArrowRight');
  expect(onChange).toHaveBeenCalledWith('c');
});

it('only moves focus on an arrow where the choice is not selected by walking', () => {
  const onChange = vi.fn();
  render({ onChange, selectOnArrow: false });
  press('End');
  expect(onChange).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(buttons()[2]);
});

it('names a counted option and keeps a tab stop when nothing is selected', () => {
  render({ value: null, variant: 'tabs' });
  expect(buttons()[2].getAttribute('aria-label')).toBe('C (3)');
  expect(buttons().map((b) => b.getAttribute('aria-selected'))).toEqual([
    'false',
    'false',
    'false',
  ]);
  expect(buttons()[0].tabIndex).toBe(0);
});
