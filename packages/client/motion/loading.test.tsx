// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { Loading } from './loading';
import { type FakeWindow, fakeWindow } from './motion.fake';

// jsdom has no animations, and React then listens for the prefixed names of old browsers.
vi.hoisted(() => vi.stubGlobal('AnimationEvent', Event));

let win: FakeWindow;
let root: Root;
let host: HTMLElement;
beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
  win = fakeWindow();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const show = (ready: boolean) =>
  act(async () => root.render(<Loading ready={ready}>{ready && <p>Rows</p>}</Loading>));
const fire = (type: string, selector: string) =>
  act(async () => {
    host.querySelector(selector)?.dispatchEvent(new Event(type, { bubbles: true }));
  });
const phase = () => host.querySelector<HTMLElement>('.loading')?.dataset.phase;
const bars = () => host.querySelectorAll('.bones').length;

it('uncovers the content over the bars, and then has none', async () => {
  await show(false);
  expect(host.querySelector('.loading')?.getAttribute('aria-busy')).toBe('true');
  await fire('animationstart', '.bones');
  await show(true);
  expect(phase()).toBe('uncovering');
  expect(host.textContent).toBe('Rows');
  // An animation of the content's own says nothing about it.
  await fire('animationend', 'p');
  expect(phase()).toBe('uncovering');
  await fire('animationend', '.loading__content');
  expect(phase()).toBe('ready');
  expect(bars()).toBe(0);
});

it('shows what loads at once, or where nothing may move, without uncovering it', async () => {
  await show(false);
  await show(true);
  expect(phase()).toBe('ready');
  await show(false);
  await fire('animationstart', '.bones');
  win.reduceMotion(true);
  await show(true);
  expect(phase()).toBe('ready');
});
