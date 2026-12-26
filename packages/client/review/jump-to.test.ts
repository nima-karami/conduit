// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { jumpTo } from './jump-to';

afterEach(() => document.body.replaceChildren());

describe('jumpTo', () => {
  it('lays the list out without its box before it sets the place', () => {
    const list = document.createElement('div');
    list.style.display = 'grid';
    document.body.append(list);
    const steps: string[] = [];
    vi.spyOn(list, 'getBoundingClientRect').mockImplementation(() => {
      steps.push(`layout ${list.style.display}`);
      return new DOMRect();
    });
    Object.defineProperty(list, 'scrollTop', {
      set: (top: number) => steps.push(`${top} ${list.style.display}`),
    });
    jumpTo(list, 465);
    expect(steps).toEqual(['layout none', '465 grid']);
  });
});
