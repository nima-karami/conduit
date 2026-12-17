// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ConflictLine } from '../../webview/components/conflict-line';

it('offers both ways to resolve a conflict and retries an unsaved value', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const apply = vi.fn();
  const use = vi.fn();
  const retry = vi.fn();
  const click = (text: string) =>
    act(async () => {
      [...host.querySelectorAll('button')].find((btn) => btn.textContent === text)?.click();
    });
  try {
    await act(async () =>
      root.render(
        <ConflictLine
          machine="Laptop"
          state={{
            kind: 'stale',
            current: 'Ask me',
            onApplyMine: apply,
            onUseTheirs: use,
          }}
        />,
      ),
    );
    expect(host.textContent).toContain('Changed on Laptop: Ask me');
    await click('Apply mine');
    await click('Use Laptop’s');
    expect(apply).toHaveBeenCalledOnce();
    expect(use).toHaveBeenCalledOnce();
    await act(async () =>
      root.render(
        <ConflictLine
          machine="Laptop"
          state={{
            kind: 'unsaved',
            message: 'Timed out',
            onTryAgain: retry,
          }}
        />,
      ),
    );
    expect(host.textContent).toContain('Timed out');
    await click('Try again');
    expect(retry).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
