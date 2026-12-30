// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { CommandPalette } from './command-palette';
import { NO_SEARCH } from './palette-search.testing';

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
  act(() => root?.render(<CommandPalette items={[]} search={NO_SEARCH} onClose={onClose} />));
  return document.querySelector<HTMLElement>('.palette');
}

describe('search and the app bar', () => {
  it('hangs from the app bar where there is one, with the field still taking the keyboard', () => {
    const bar = document.body.appendChild(document.createElement('header'));
    bar.className = 'topbar';
    vi.spyOn(bar, 'getBoundingClientRect').mockReturnValue({ bottom: 68, height: 56 } as DOMRect);
    const palette = open();
    expect(palette?.classList.contains('palette--hung')).toBe(true);
    expect(palette?.style.getPropertyValue('--palette-top')).toBe('25px');
    expect(palette?.style.getPropertyValue('--palette-head')).toBe('43px');
    expect(document.activeElement).toBe(palette?.querySelector('input'));
  });

  it('keeps its field at the height of the bar’s own', () => {
    const bar = document.body.appendChild(document.createElement('header'));
    bar.className = 'topbar';
    const own = bar.appendChild(document.createElement('button'));
    own.className = 'omnibar';
    vi.spyOn(bar, 'getBoundingClientRect').mockReturnValue({ bottom: 68, height: 56 } as DOMRect);
    vi.spyOn(own, 'getBoundingClientRect').mockReturnValue({ top: 20, height: 30 } as DOMRect);
    const palette = open();
    expect(palette?.style.getPropertyValue('--palette-top')).toBe('20px');
    expect(palette?.style.getPropertyValue('--palette-head')).toBe('48px');
  });

  it('floats on its own where there is no app bar', () => {
    expect(open()?.classList.contains('palette--hung')).toBe(false);
  });
});
