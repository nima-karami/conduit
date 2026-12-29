// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { LoadingDialog } from './loading-dialog';

it('waits under the logo, which a failed load ends', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const show = (failed: boolean) =>
    act(async () =>
      root.render(<LoadingDialog failed={failed} onRetry={vi.fn()} onClose={vi.fn()} />),
    );
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
  await show(false);
  expect(dialog()?.getAttribute('aria-label')).toBe('Loading');
  expect(document.activeElement).toBe(dialog());
  expect(dialog()?.querySelector('.still-water--logo')).not.toBeNull();
  await show(true);
  expect(dialog()?.querySelector('.still-water--logo')).toBeNull();
  expect(dialog()?.getAttribute('aria-label')).toBe("This couldn't be loaded.");
  await act(async () => root.unmount());
  host.remove();
});
