// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { Travel } from './travel';
import { markOf, openFrom, travellers } from './travellers';

const place = (element: HTMLElement, left: number, top: number, size: number) => {
  element.getBoundingClientRect = () => new DOMRect(left, top, size, size);
  return element;
};
const row = (key: string, left: number, top: number) => {
  const element = place(document.createElement('div'), left, top, 40);
  const mark = place(document.createElement('i'), left, top, 18);
  mark.className = 'live-mark';
  element.append(mark);
  element.dataset.traveller = key;
  travellers.set(element, key);
  return element;
};
afterEach(() => {
  travellers.clear();
  document.body.replaceChildren();
});

it('sends nothing to a page that is going, though its marks are visible for a moment yet', () => {
  const editor = document.createElement('div');
  const tab = row(markOf('one'), 300, 90);
  editor.append(tab, row('one', 20, 320));
  document.body.append(editor);
  const travel = new Travel(new WeakMap());
  // Opened once more while its page already stood.
  openFrom('one');
  travel.leaving(editor);
  travel.turn();
  expect(travel.moving).toBe(false);
  expect(tab.style.opacity).toBe('');
});
