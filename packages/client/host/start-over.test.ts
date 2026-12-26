// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { rememberWith, startOver } from './start-over';

const reload = vi.fn();
const remember = vi.fn();
beforeEach(() => {
  vi.stubGlobal('location', { pathname: '/', reload });
  rememberWith(remember);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('loads the page anew once the server answers, with the place kept', async () => {
  // As the Cloud does.
  vi.stubGlobal(
    'fetch',
    async (_: string, { method = 'GET' }: RequestInit) =>
      new Response(null, { status: method === 'GET' ? 200 : 403 }),
  );
  await startOver();
  expect(remember).toHaveBeenCalledBefore(reload);
  expect(reload).toHaveBeenCalledTimes(1);
});

it.each([
  ['cannot be reached', async () => Promise.reject(new TypeError('Failed to fetch'))],
  ['is failing', async () => new Response(null, { status: 502 })],
])('keeps the page while the server %s', async (_, fetch) => {
  vi.stubGlobal('fetch', fetch);
  await startOver();
  expect(reload).not.toHaveBeenCalled();
  expect(remember).not.toHaveBeenCalled();
});
