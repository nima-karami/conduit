// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { nextOverlayId, registerOverlay, unregisterOverlay } from '../overlays/overlay-store';
import { RenameInput } from '../sessions/session-card';
import { useEditorDrawer } from './use-editor-drawer';

it.each(['toggle', 'menu', 'rename'] as const)('handles drawer dismissal with %s', async (mode) => {
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const before = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  vi.stubGlobal('requestAnimationFrame', (work: FrameRequestCallback) => {
    work(0);
    return 0;
  });
  const overlay = nextOverlayId();
  const dismissed = vi.fn(() => unregisterOverlay(overlay));
  const menuAction = vi.fn();
  function Editor() {
    const [name, setName] = useState('Original');
    const [renaming, setRenaming] = useState(true);
    const { drawer, open, close } = useEditorDrawer(true, true);
    return (
      <>
        <button
          type="button"
          data-editor-drawer-toggle
          onClick={(event) => open('sessions', event.currentTarget)}
        >
          Agents
        </button>
        <button
          type="button"
          data-right-view="files"
          onClick={(event) =>
            drawer === 'explorer' ? close() : open('explorer', event.currentTarget)
          }
        >
          Files
        </button>
        <button type="button" data-outside>
          Terminal
        </button>
        <button type="button" data-menu-item onClick={menuAction}>
          Menu action
        </button>
        {drawer && (
          <div data-compact-drawer={drawer}>
            {mode === 'rename' &&
              (renaming ? (
                <RenameInput
                  name={name}
                  onEnd={(draft) => {
                    if (draft !== null) setName(draft);
                    setRenaming(false);
                  }}
                />
              ) : (
                <span>{name}</span>
              ))}
            <button type="button" data-in-drawer>
              Row
            </button>
          </div>
        )}
      </>
    );
  }
  try {
    await act(async () => root.render(<Editor />));
    const agents = container.querySelector<HTMLButtonElement>('[data-editor-drawer-toggle]');
    const files = container.querySelector<HTMLButtonElement>('[data-right-view]');
    const outside = container.querySelector<HTMLButtonElement>('[data-outside]');
    const shown = () =>
      container.querySelector('[data-compact-drawer]')?.getAttribute('data-compact-drawer');
    await act(async () => agents?.click());
    expect(shown()).toBe('sessions');
    if (mode === 'menu') {
      registerOverlay(overlay, 'popover', dismissed);
      const item = container.querySelector<HTMLButtonElement>('[data-menu-item]');
      await act(async () => item?.dispatchEvent(new Event('pointerdown', { bubbles: true })));
      expect(shown()).toBe('sessions');
      expect(menuAction).not.toHaveBeenCalled();
      item?.click();
      expect(menuAction).toHaveBeenCalledOnce();
      const pressEscape = () =>
        window.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        );
      await act(async () => pressEscape());
      expect(dismissed).toHaveBeenCalledOnce();
      expect(shown()).toBe('sessions');
      await act(async () => pressEscape());
      expect(shown()).toBeUndefined();
      return;
    }
    if (mode === 'rename') {
      const input = container.querySelector('input');
      if (!input) throw new Error('Missing rename input');
      input.value = 'Half typed';
      await act(async () =>
        input.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        ),
      );
      expect(shown()).toBe('sessions');
      expect(input.isConnected).toBe(false);
      expect(container.textContent).toContain('Original');
      expect(container.textContent).not.toContain('Half typed');
      return;
    }
    await act(async () => files?.click());
    expect(shown()).toBe('explorer');
    container.querySelector<HTMLButtonElement>('[data-in-drawer]')?.focus();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(shown()).toBeUndefined();
    expect(document.activeElement).toBe(files);
    await act(async () => agents?.click());
    await act(async () => {
      outside?.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(shown()).toBeUndefined();
    expect(document.activeElement).toBe(agents);
  } finally {
    unregisterOverlay(overlay);
    await act(async () => root.unmount());
    container.remove();
    env.IS_REACT_ACT_ENVIRONMENT = before;
    vi.unstubAllGlobals();
  }
});
