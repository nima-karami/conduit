// @vitest-environment jsdom
import { act, useLayoutEffect, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setMotionSettings } from './allowed';
import { type FakeWindow, fakeWindow } from './motion.fake';
import { useUnfolding } from './unfolding';

const HEAD = 30;
const LINE = 20;
const GROUP = { blocks: '.group', lines: 'li', chevron: 'svg' };
let win: FakeWindow;
let root: Root;
let toggle: (id: string) => void;
/** For each commit, whether an effect after it would leave the rows alone. */
let took: boolean[] = [];

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(async () => {
  took = [];
  win = fakeWindow();
  vi.stubGlobal('innerHeight', 800);
  // One below another, as the page would lay them out.
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    let y = 0;
    for (const group of document.querySelectorAll('.group')) {
      const lines = [...group.querySelectorAll('li')];
      if (group === this) return new DOMRect(0, y, 300, HEAD + lines.length * LINE);
      const i = lines.indexOf(this as HTMLLIElement);
      if (i >= 0) return new DOMRect(0, y + HEAD + i * LINE, 300, LINE);
      y += HEAD + lines.length * LINE;
    }
    return new DOMRect(0, 0, 300, 0);
  });
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root.render(<Groups />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  setMotionSettings({ animationsEnabled: true, reduceMotion: false });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Groups() {
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<readonly string[]>([]);
  const unfolded = useUnfolding(list, open.join(), GROUP);
  useLayoutEffect(() => {
    took.push(unfolded());
  });
  toggle = (id) =>
    setOpen((now) => (now.includes(id) ? now.filter((each) => each !== id) : [...now, id]));
  return (
    <div ref={list} data-testid="list">
      {['a', 'b'].map((id) => (
        <div key={id} className="group" id={id}>
          <button type="button" aria-expanded={open.includes(id)} onClick={() => toggle(id)}>
            <svg aria-hidden="true" />
          </button>
          {open.includes(id) && (
            <ul>
              <li>one</li>
              <li>two</li>
            </ul>
          )}
        </div>
      ))}
    </div>
  );
}
const press = (id: string) =>
  act(async () => document.querySelector<HTMLElement>(`#${id} button`)?.click());
const group = (id: string) => document.getElementById(id);
const styled = () => document.querySelectorAll('[style*="translate"], [style*="clip-path"]').length;

it('opens at once for the keyboard and a reader, and uncovers its lines', async () => {
  await press('a');
  expect(group('a')?.querySelector('button')?.getAttribute('aria-expanded')).toBe('true');
  const [one] = document.querySelectorAll<HTMLElement>('li');
  expect(one.style.opacity).toBe('0');
  // Where it stood before.
  expect(group('b')?.style.translate).toBe('0 -40.0px');
  win.run(3000);
  expect(one.style.opacity).toBe('');
  expect(styled()).toBe(0);
  expect(win.waiting).toBe(0);
});

it('closes over a picture of its lines, which nobody can reach', async () => {
  await press('a');
  win.run(3000);
  await press('a');
  const picture = document.querySelector('[data-leaving]');
  expect(picture?.closest('[aria-hidden="true"]')).not.toBeNull();
  expect(document.querySelectorAll('.group:not([aria-hidden]) li')).toHaveLength(0);
  win.run(3000);
  expect(document.querySelector('[data-leaving]')).toBeNull();
  expect(styled()).toBe(0);
});

it('leaves nothing behind when another group is opened half-way', async () => {
  await press('a');
  win.run(80);
  await press('b');
  win.run(3000);
  expect(styled()).toBe(0);
  expect(document.querySelector('[data-leaving]')).toBeNull();
});

it('tells whether it moved the group, so nothing else moves the same rows', async () => {
  await press('a');
  expect(took.at(-1)).toBe(true);
  win.run(3000);
  await act(async () => toggle('a'));
  expect(took.at(-1)).toBe(false);
});

it('does not move what no person pressed', async () => {
  await act(async () => toggle('a'));
  expect(styled()).toBe(0);
  expect(win.waiting).toBe(0);
});

it('does not move where motion is off', async () => {
  setMotionSettings({ animationsEnabled: true, reduceMotion: true });
  await press('a');
  expect(document.querySelectorAll('li')).toHaveLength(2);
  expect(styled()).toBe(0);
  expect(win.waiting).toBe(0);
});
