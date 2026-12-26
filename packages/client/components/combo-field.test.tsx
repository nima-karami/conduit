// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ComboField } from './combo-field';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    disconnect() {}
  },
);

// jsdom has no layout, so nothing to scroll.
Element.prototype.scrollIntoView = () => {};

function Field() {
  const [value, set] = useState('');
  return (
    <ComboField
      aria-label="Machine"
      value={value}
      options={[
        { value: 'm1', label: 'Desk' },
        { value: 'm2', label: 'Workshop' },
      ]}
      onChange={set}
    />
  );
}

it('keeps free text, narrows the list by it, and picks with the keyboard', async () => {
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  await act(async () => root.render(<Field />));
  const input = host.querySelector('input') as HTMLInputElement;
  const names = () => [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent);
  const key = (name: string) =>
    act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
    });
  const type = (text: string) =>
    act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      set?.call(input, text);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });

  await type('work');
  expect(names()).toEqual(['Workshop']);
  await key('ArrowDown');
  await key('Enter');
  expect(input.value).toBe('m2');
  expect(names()).toEqual([]);

  await type('elsewhere');
  expect(names()).toEqual([]);
  expect(input.value).toBe('elsewhere');
  await act(async () => root.unmount());
  host.remove();
});
