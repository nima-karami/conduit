// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LibraryConfig, LibrarySource, LibraryUiState } from '../../src/contracts/library';
import { LibrarySettings } from '../../webview/components/library-settings';
import type { pushToast as actualPushToast } from '../../webview/toast-store';

const { get, save, checkSource, preview, pick, pushToast } = vi.hoisted(() => ({
  get: vi.fn(),
  save: vi.fn(),
  checkSource: vi.fn(),
  preview: vi.fn(),
  pick: vi.fn(),
  pushToast: vi.fn<typeof actualPushToast>(),
}));
vi.mock('../../webview/bridge', () => ({
  libraryBridge: { get, save, checkSource, preview },
  subscribe: () => () => {},
}));
vi.mock('../../webview/host-request', () => ({ requestHost: pick }));
vi.mock('../../webview/network-store', () => ({ useNetworkState: () => null }));
vi.mock('../../webview/use-conduit-mcp', () => ({ useConduitMcp: () => ({ state: null }) }));
vi.mock('../../webview/toast-store', () => ({ pushToast }));

const source: LibrarySource = {
  id: 's-11111111',
  name: 'Docs',
  kind: 'folder',
  path: '/old',
  exclude: ['**/*.tmp'],
};
const other: LibrarySource = {
  id: 's-22222222',
  name: 'Other',
  kind: 'folder',
  path: '/other',
  exclude: [],
};
const collectionId = 'c-11111111';
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let state: LibraryUiState;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  state = {
    config: {
      rev: 1,
      collections: [{ id: collectionId, name: 'Notes', sources: [source, other] }],
      roleCollections: {},
    },
    sources: {},
  };
  get.mockImplementation(async () => state);
  save.mockImplementation(async (config: LibraryConfig) => {
    state = { config: { ...config, rev: config.rev + 1 }, sources: {} };
    return { ok: true, rev: state.config.rev };
  });
  preview.mockResolvedValue({ ok: true, value: [] });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function mount() {
  await act(async () =>
    root.render(
      <LibrarySettings onManageAccess={vi.fn()} onActivity={vi.fn()} registerBack={vi.fn()} />,
    ),
  );
}
function button(label: string) {
  const match = [...document.querySelectorAll('button')].find(
    (item) =>
      item.getAttribute('aria-label') === label ||
      item.textContent?.trim().replace(/\s/g, '') === label.replace(/\s/g, ''),
  );
  if (!match) throw new Error(`Missing button ${label}`);
  return match;
}
async function click(label: string) {
  await act(async () => button(label).click());
}
function treeRow(rel: string) {
  const match = [...host.querySelectorAll<HTMLTableRowElement>('[data-tree-row]')].find(
    (row) => row.dataset.treeRow === `${collectionId}/${source.id}/${rel}`,
  );
  if (!match) throw new Error(`Missing tree row ${rel}`);
  return match;
}
async function key(target: HTMLTableRowElement, key: string, shiftKey = false) {
  await act(async () =>
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }),
    ),
  );
}

it('exposes only options through the listbox and keeps collection actions outside it', async () => {
  await mount();
  const listbox = host.querySelector('[role="listbox"]');
  const owned = listbox
    ?.getAttribute('aria-owns')
    ?.split(' ')
    .map((id) => document.getElementById(id));
  expect(owned?.map((option) => option?.getAttribute('role'))).toEqual(['option']);
  expect(listbox?.contains(button('Collection actions for Notes'))).toBe(false);
});

it('rejects Locate replacements with the wrong kind or another source path', async () => {
  state.sources[source.id] = { state: 'missing', files: 0, capped: false };
  pick.mockResolvedValueOnce({ path: '/file' }).mockResolvedValueOnce({ path: other.path });
  checkSource
    .mockResolvedValueOnce({ verdict: 'ok', kind: 'file', files: 1 })
    .mockResolvedValueOnce({ verdict: 'ok', kind: 'folder', files: 1 });
  await mount();
  await click('Locate…');
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('same type');
  await click('Locate…');
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    'Already included through Other',
  );
  expect(save).not.toHaveBeenCalled();
});

it('honors Pick another and preserves identity, excludes and row focus on Locate', async () => {
  state.sources[source.id] = { state: 'missing', files: 0, capped: false };
  pick.mockResolvedValueOnce({ path: '/home' }).mockResolvedValueOnce({ path: '/moved' });
  checkSource
    .mockResolvedValueOnce({
      verdict: 'warning',
      kind: 'folder',
      files: 10,
      message: 'Home folder',
    })
    .mockResolvedValueOnce({ verdict: 'ok', kind: 'folder', files: 1 });
  await mount();
  await click('Locate…');
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain('Home folder');
  await click('Pick another');
  expect(checkSource).toHaveBeenNthCalledWith(2, '/moved');
  expect(save).toHaveBeenCalledTimes(1);
  expect(state.config.collections[0].sources).toEqual([{ ...source, path: '/moved' }, other]);
  expect(document.activeElement).toBe(treeRow(''));
});

it('navigates the tree and keeps expansion and row focus through exclusion and Undo', async () => {
  const pages = new Map([
    ['', [{ rel: 'a', kind: 'folder' }]],
    ['a', [{ rel: 'a/b', kind: 'folder' }]],
    ['a/b', [{ rel: 'a/b/c', kind: 'doc' }]],
  ]);
  const refresh = Promise.withResolvers<void>();
  preview.mockImplementation(async (_collection, _source, rel) => {
    if (state.config.rev === 2) await refresh.promise;
    const value = pages.get(rel) ?? [];
    return {
      ok: true,
      value: value.map((entry) =>
        entry.rel === 'a/b/c' && state.config.collections[0].sources[0].exclude.includes('/a/b/c')
          ? { ...entry, excluded: 'excluded' }
          : entry,
      ),
    };
  });
  await mount();
  const start = treeRow('');
  expect(start.tabIndex).toBe(0);
  await act(async () => start.focus());
  await key(start, 'ArrowRight');
  const a = treeRow('a');
  expect(document.activeElement).toBe(a);
  await key(a, 'ArrowRight');
  await key(a, 'ArrowDown');
  const b = treeRow('a/b');
  expect(document.activeElement).toBe(b);
  await key(b, 'Enter');
  await key(b, 'ArrowRight');
  const c = treeRow('a/b/c');
  expect(document.activeElement).toBe(c);
  await key(c, 'ArrowLeft');
  expect(document.activeElement).toBe(b);
  await key(b, 'ArrowDown');
  await key(c, 'F10', true);
  await click('Exclude this file/a/b/c');
  expect(state.config.collections[0].sources[0].exclude).toEqual(['**/*.tmp', '/a/b/c']);
  expect(treeRow('a/b/c')).toBe(c);
  expect(document.activeElement).toBe(c);
  expect(c.dataset.excluded).toBe('true');
  expect(c.querySelector('code')?.textContent).toBe('—');
  expect(c.textContent).toContain('Checking…');
  await act(async () => refresh.resolve());
  expect(treeRow('a/b/c')).toBe(c);
  expect(c.dataset.excluded).toBe('true');
  await act(async () => pushToast.mock.calls.at(-1)?.[0].action?.run());
  expect(state.config.collections[0].sources[0].exclude).toEqual(source.exclude);
  expect(c.dataset.excluded).toBe('false');
  expect(document.activeElement).toBe(c);
});
