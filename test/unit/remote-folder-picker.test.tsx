// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { RemoteFolderPicker } from '../../webview/components/remote-folder-picker';

it('opens the selected folder with Enter, goes up with Backspace, and handles Escape', async () => {
  const globals = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const old = globals.IS_REACT_ACT_ENVIRONMENT;
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const close = vi.fn();
  const list = vi.fn(async (path: string | null) =>
    path === '/work/src'
      ? { path: '/work/src', parent: '/work', names: [], truncated: false }
      : { path: '/work', parent: null, names: ['src'], truncated: false },
  );
  const press = async (key: string) =>
    act(async () => {
      host
        .querySelector('[role="listbox"]')
        ?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });
  try {
    await act(async () =>
      root.render(<RemoteFolderPicker list={list} onPick={vi.fn()} onClose={close} />),
    );
    await press('ArrowDown');
    await press('Enter');
    expect(list).toHaveBeenLastCalledWith('/work/src');
    await press('Backspace');
    expect(list).toHaveBeenLastCalledWith('/work');
    await press('Escape');
    expect(close).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    globals.IS_REACT_ACT_ENVIRONMENT = old;
  }
});
