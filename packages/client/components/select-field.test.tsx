// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, onTestFinished, vi } from 'vitest';
import { SelectField } from './select-field';

it('shows in its open menu that an option can be picked again', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  onTestFinished(async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  });
  const picked = vi.fn();
  const show = (disabled: boolean) =>
    act(async () =>
      root.render(
        <SelectField
          ariaLabel="Machine"
          value="here"
          options={[
            { value: 'here', label: 'This computer' },
            { value: 'there', label: 'Second computer', disabled },
          ]}
          onChange={picked}
        />,
      ),
    );
  const there = () =>
    [...document.querySelectorAll<HTMLElement>('.ctxmenu__item')].find((item) =>
      item.textContent?.includes('Second computer'),
    );
  await show(true);
  await act(async () => document.querySelector('button')?.click());
  await act(async () => there()?.click());
  expect(picked).not.toHaveBeenCalled();
  await show(false);
  await act(async () => there()?.click());
  expect(picked).toHaveBeenCalledWith('there');
});
