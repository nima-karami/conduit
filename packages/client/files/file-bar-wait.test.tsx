// @vitest-environment jsdom
import { qualify } from '@conduit/workspace/contracts/machine-id';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { FileBarWait } from './file-bar-wait';
import { reportFileBytes } from './file-progress';

const path = qualify('00000000-0000-4000-8000-000000000010', '/work/storefront.png');
let root: Root;
let host: HTMLElement;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
  vi.useFakeTimers();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  reportFileBytes(path, null);
  vi.useRealTimers();
});

const show = (waiting: boolean) =>
  act(async () => {
    root.render(<FileBarWait path={path} waiting={waiting} />);
  });
const pass = (ms: number) =>
  act(async () => {
    vi.advanceTimersByTime(ms);
  });
const MB = 1024 * 1024;

it('says how much of a file is here, after a second', async () => {
  await show(true);
  await act(async () => reportFileBytes(path, { loaded: 4.5 * MB, size: 12.6 * MB }));
  await pass(900);
  expect(host.textContent).toBe('');
  await pass(200);
  expect(host.textContent).toBe('4.5 of 12.6 MB');
  await act(async () => reportFileBytes(path, { loaded: 9 * MB, size: 12.6 * MB }));
  expect(host.textContent).toBe('9.0 of 12.6 MB');
  await show(false);
  expect(host.textContent).toBe('');
});

it('says no number while no size is known', async () => {
  await show(true);
  await pass(5000);
  expect(host.textContent).toBe('');
  expect(host.querySelector('.level-water')).not.toBeNull();
});
