// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PanelFrame } from './panel-frame';

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

let host: HTMLDivElement;
let root: Root | null = null;

afterEach(async () => {
  const r = root;
  root = null;
  if (r) await act(async () => r.unmount());
  host?.remove();
  document.documentElement.removeAttribute('style');
});

const dock = { isOver: false, onDragStart: () => {}, onDragEnd: () => {} };

async function render({ compact = false } = {}) {
  host = document.createElement('div');
  document.body.append(host);
  document.documentElement.style.setProperty('--right-w', '340px');
  const onWidthCommit = vi.fn();
  const onClose = vi.fn();
  root = createRoot(host);
  await act(async () =>
    root?.render(
      <PanelFrame
        region="explorer"
        title="Explorer"
        widthVar="--right-w"
        width={340}
        standardWidth={385}
        edge="left"
        compact={compact}
        onWidthCommit={onWidthCommit}
        onClose={onClose}
        dock={dock}
      >
        <div />
      </PanelFrame>,
    ),
  );
  return { onWidthCommit, onClose };
}

async function pointer(type: string, clientX: number, buttons = 1) {
  const separator = host.querySelector('[role="separator"]');
  if (!separator) throw new Error('no separator');
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, buttons });
  Object.defineProperty(event, 'pointerId', { value: 1 });
  await act(async () => void separator.dispatchEvent(event));
}

const width = () => document.documentElement.style.getPropertyValue('--right-w');

describe('PanelFrame divider', () => {
  it('moves the width var while dragged and saves the width once, at the end', async () => {
    const { onWidthCommit } = await render();
    await pointer('pointerdown', 900);
    await pointer('pointermove', 940);
    expect(width()).toBe('300px');
    expect(onWidthCommit).not.toHaveBeenCalled();
    await pointer('pointerup', 940, 0);
    expect(onWidthCommit).toHaveBeenCalledExactlyOnceWith(300);
  });

  it('shows that it will close, then closes and keeps the earlier width', async () => {
    const { onWidthCommit, onClose } = await render();
    await pointer('pointerdown', 900);
    await pointer('pointermove', 1141);
    expect(host.querySelector('.panel')?.hasAttribute('data-shutting')).toBe(true);
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Close');
    await pointer('pointerup', 1141, 0);
    expect(onClose).toHaveBeenCalledOnce();
    expect(onWidthCommit).not.toHaveBeenCalled();
    expect(width()).toBe('340px');
    expect(host.querySelector('.panel')?.hasAttribute('data-shutting')).toBe(false);
  });

  it('has no divider where the panel has a set width', async () => {
    await render({ compact: true });
    expect(host.querySelector('[role="separator"]')).toBeNull();
  });
});
