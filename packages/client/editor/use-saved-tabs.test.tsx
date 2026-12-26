// @vitest-environment jsdom
import type { PersistedDoc } from '@conduit/workspace/protocol';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useSavedTabs } from './use-saved-tabs';

let root: Root;
let flush: () => void;
let restoring: boolean;
const save = vi.fn();
const tabs = (path: string) => [{ path }] as PersistedDoc[];

function Tabs({ docs }: { docs: PersistedDoc[] }) {
  flush = useSavedTabs(docs, save, () => restoring);
  return null;
}
const show = (docs: PersistedDoc[]) => act(() => root.render(<Tabs docs={docs} />));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  save.mockClear();
  restoring = false;
  root = createRoot(document.createElement('div'));
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('saves once, after the last of several changes', () => {
  show(tabs('a'));
  show(tabs('b'));
  expect(save).not.toHaveBeenCalled();
  vi.runAllTimers();
  expect(save.mock.calls).toEqual([[tabs('b')]]);
});

it('saves a waiting change at once when asked, and not again', () => {
  show(tabs('a'));
  flush();
  expect(save.mock.calls).toEqual([[tabs('a')]]);
  vi.runAllTimers();
  flush();
  expect(save).toHaveBeenCalledTimes(1);
});

it('saves nothing while the last run’s tabs are still to come', () => {
  restoring = true;
  show(tabs('a'));
  flush();
  vi.runAllTimers();
  expect(save).not.toHaveBeenCalled();
});
