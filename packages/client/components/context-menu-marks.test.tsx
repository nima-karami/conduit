// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ContextMenu, type MenuState } from './context-menu';

let root: Root | null = null;

beforeAll(() => {
  Object.assign(globalThis, {
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
  });
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
});

function open(items: MenuState['items']) {
  root = createRoot(document.createElement('div'));
  act(() => root?.render(<ContextMenu menu={{ x: 0, y: 0, items }} onClose={() => {}} />));
  return [...document.querySelectorAll<HTMLButtonElement>('.ctxmenu__item')];
}

describe('ContextMenu row marks', () => {
  it('marks the chosen row for the eye and for assistive tech', () => {
    const [chosen, other] = open([
      { label: 'Recent', radio: true, checked: true, onClick: () => {} },
      { label: 'Name', radio: true, checked: false, onClick: () => {} },
    ]);
    expect(chosen.getAttribute('aria-checked')).toBe('true');
    expect(chosen.querySelector('.ctxmenu__check')).not.toBeNull();
    expect(other.getAttribute('aria-checked')).toBe('false');
    expect(other.querySelector('.ctxmenu__check')).toBeNull();
  });

  it('keeps a submenu row named by its label alone', () => {
    const [row] = open([{ label: 'Move to', submenu: () => [] }]);
    expect(row.getAttribute('aria-haspopup')).toBe('menu');
    expect(row.textContent).toBe('Move to');
  });
});
