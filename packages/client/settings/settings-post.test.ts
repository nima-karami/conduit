// @vitest-environment jsdom
import { type AppSettings, DEFAULT_SETTINGS } from '@conduit/workspace/settings';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const posts = vi.hoisted(() => [] as { settings: AppSettings; changed?: string[] }[]);
vi.mock('../bridge', async (original) => ({
  ...(await original<typeof import('../bridge')>()),
  post: (message: { type: string; settings: AppSettings; changed?: string[] }) => {
    if (message.type === 'updateSettings') posts.push(message);
  },
}));

import { SettingsProvider, useSettings } from './settings';

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.createElement('div'));
});
afterEach(async () => {
  await act(async () => root.unmount());
  posts.length = 0;
  vi.unstubAllGlobals();
});
async function mount() {
  const seen: Partial<ReturnType<typeof useSettings>> & { flush?: () => void } = {};
  function Probe() {
    const ctx = useSettings();
    Object.assign(seen, ctx, { flush: ctx.flushPending });
    return null;
  }
  await act(async () => root.render(createElement(SettingsProvider, null, createElement(Probe))));
  return seen;
}
const clone = (s: AppSettings): AppSettings => JSON.parse(JSON.stringify(s));

it('names only its own change, not what another window changed before', async () => {
  const seen = await mount();
  const theirs = { ...clone(DEFAULT_SETTINGS), rightWidth: 444 };
  await act(async () => seen.hydrate?.(theirs));
  await act(async () => seen.update?.({ sidebarCollapsed: true }));
  await act(async () => seen.flush?.());
  expect(posts.map(({ changed }) => changed)).toEqual([['sidebarCollapsed']]);
  expect(posts[0].settings.rightWidth).toBe(444);
});
it('posts a change once, and keeps it while a state from before it arrives', async () => {
  const seen = await mount();
  const before = clone(DEFAULT_SETTINGS);
  await act(async () => seen.hydrate?.(before));
  await act(async () => seen.update?.({ sidebarCollapsed: true }));
  await act(async () => seen.flush?.());
  await act(async () => seen.flush?.());
  expect(posts).toHaveLength(1);
  await act(async () => seen.hydrate?.(clone(before)));
  expect(seen.settings?.sidebarCollapsed).toBe(true);
  await act(async () => seen.hydrate?.({ ...clone(before), sidebarCollapsed: true }));
  // Confirmed, so the host may change it again.
  await act(async () => seen.hydrate?.(clone(before)));
  expect(seen.settings?.sidebarCollapsed).toBe(false);
});
it('is not stuck after an edit that was taken back before it was posted', async () => {
  const seen = await mount();
  const before = clone(DEFAULT_SETTINGS);
  await act(async () => seen.hydrate?.(before));
  await act(async () => seen.update?.({ sidebarCollapsed: true }));
  await act(async () => seen.flush?.());
  await act(async () => seen.hydrate?.({ ...clone(before), sidebarCollapsed: true }));
  await act(async () => seen.hydrate?.(clone(before)));
  await act(async () => seen.update?.({ rightWidth: 401 }));
  await act(async () => seen.update?.({ rightWidth: before.rightWidth }));
  await act(async () => seen.flush?.());
  expect(posts).toHaveLength(1);
  await act(async () => seen.hydrate?.({ ...clone(before), rightWidth: 402 }));
  expect(seen.settings?.rightWidth).toBe(402);
});
it('follows the host again when a newer edit was taken back after the older one was confirmed', async () => {
  const seen = await mount();
  const before = clone(DEFAULT_SETTINGS);
  await act(async () => seen.hydrate?.(before));
  await act(async () => seen.update?.({ rightWidth: 401 }));
  await act(async () => seen.flush?.());
  await act(async () => seen.update?.({ rightWidth: 402 }));
  await act(async () => seen.hydrate?.({ ...clone(before), rightWidth: 401 }));
  await act(async () => seen.update?.({ rightWidth: 401 }));
  await act(async () => seen.flush?.());
  expect(posts).toHaveLength(1);
  await act(async () => seen.hydrate?.({ ...clone(before), rightWidth: 500 }));
  expect(seen.settings?.rightWidth).toBe(500);
});
