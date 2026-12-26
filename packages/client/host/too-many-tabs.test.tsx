// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { TooManyTabs, tooManyTabs } from './too-many-tabs';

it('says so over everything, with one way on, and Escape does not close it', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const again = vi.fn();
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render(<TooManyTabs again={again} />));
  const dialog = () => document.querySelector('[role="alertdialog"]');
  expect(dialog()).toBeNull();
  await act(async () => tooManyTabs());
  expect(dialog()?.textContent).toBe('Too many tabs are openTry again');
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
  });
  const button = dialog()?.querySelector('button');
  expect(document.activeElement).toBe(button);
  button?.click();
  expect(again).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});
