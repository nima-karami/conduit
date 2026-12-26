// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Segmented } from './segmented';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const OPTIONS = [
  { id: 'off', label: 'Off' },
  { id: 'ask', label: 'Ask' },
];
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

const render = (value: string) =>
  act(() => root.render(<Segmented value={value} options={OPTIONS} onChange={() => {}} />));
const group = () => host.querySelector<HTMLElement>('.seg') as HTMLElement;

describe('the travelling fill', () => {
  it('follows the chosen segment', () => {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(64);
    vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.textContent === 'Ask' ? 67 : 3;
    });
    render('off');
    expect(group().dataset.fill).toBe('');
    expect(group().style.getPropertyValue('--seg-x')).toBe('3px');
    render('ask');
    expect(group().style.getPropertyValue('--seg-x')).toBe('67px');
    expect(group().style.getPropertyValue('--seg-w')).toBe('64px');
  });

  it('stays off where nothing can be measured, so the button keeps its own fill', () => {
    render('off');
    expect(group().dataset.fill).toBeUndefined();
    expect(host.querySelector('.seg__btn--active')?.textContent).toBe('Off');
  });
});
