// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { CommandPalette } from './command-palette';

let root: Root | null = null;

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});

function open(onClose = () => {}) {
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  act(() => root?.render(<CommandPalette items={[]} placeholder="Search" onClose={onClose} />));
  return document.querySelector<HTMLElement>('.palette');
}

describe('search and the app bar', () => {
  it('hangs from the app bar where there is one, with the field still taking the keyboard', () => {
    const bar = document.body.appendChild(document.createElement('header'));
    bar.className = 'topbar';
    vi.spyOn(bar, 'getBoundingClientRect').mockReturnValue({ bottom: 68, height: 56 } as DOMRect);
    const palette = open();
    expect(palette?.classList.contains('palette--hung')).toBe(true);
    expect(palette?.style.getPropertyValue('--palette-bar')).toBe('68px');
    expect(document.activeElement).toBe(palette?.querySelector('input'));
  });

  it('floats on its own where there is no app bar', () => {
    expect(open()?.classList.contains('palette--hung')).toBe(false);
  });
});
