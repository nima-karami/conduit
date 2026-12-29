// @vitest-environment jsdom
import '../components/loading-dom.testing';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type {
  LibraryConfig,
  LibrarySource,
  LibraryUiState,
} from '../../workspace/contracts/library';
import { LocalFolders } from '../dashboard/library/local-folders';
import type { pushToast as actualPushToast } from '../overlays/toast-store';

const { get, save, checkSource, preview, pick, pushToast, library } = vi.hoisted(() => {
  const api = { get: vi.fn(), save: vi.fn(), checkSource: vi.fn(), preview: vi.fn() };
  return { ...api, library: api, pick: vi.fn(), pushToast: vi.fn<typeof actualPushToast>() };
});
vi.mock('../bridge', () => ({
  getLibraryBridge: () => library,
  subscribe: () => () => {},
}));
vi.mock('../host-request', () => ({ requestHost: pick }));
vi.mock('../messages/use-conduit-mcp', () => ({
  useConduitMcp: () => ({ state: null }),
}));
vi.mock('../overlays/toast-store', () => ({ pushToast }));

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
      unobserve() {}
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
  await act(async () => root.render(<LocalFolders registerBack={vi.fn()} />));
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

it('leaves its title to a page that already has one', async () => {
  await mount();
  expect(document.querySelector('.library-page-heading h2')).not.toBeNull();
  await act(async () => root.render(<LocalFolders registerBack={vi.fn()} titled={false} />));
  expect(document.querySelector('.library-page-heading h2')).toBeNull();
});

it('uses the visible list for options and keeps collection actions outside every option', async () => {
  await mount();
  const listbox = host.querySelector('ul[role="listbox"]');
  expect(listbox?.classList.contains('library-collections')).toBe(true);
  expect(listbox?.classList.contains('sr-only')).toBe(false);
  expect(listbox?.hasAttribute('aria-owns')).toBe(false);
  expect(
    Array.from(listbox?.children ?? []).map((option) => [
      option.tagName,
      option.getAttribute('role'),
    ]),
  ).toEqual([['LI', 'option']]);
  const actions = button('Collection actions for Notes');
  expect(actions.closest('[role="listbox"], [role="option"]')).toBeNull();
  expect(actions.tabIndex).toBe(-1);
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

it('keeps expanded preview paths readable while renaming the collection', async () => {
  const refresh = Promise.withResolvers<void>();
  const renamed = Promise.withResolvers<void>();
  preview.mockImplementation(async (_collection, _source, rel) => {
    if (state.config.rev === 2) await refresh.promise;
    return { ok: true, value: rel ? [] : [{ rel: 'a.md', kind: 'doc' }] };
  });
  save.mockImplementationOnce(async (config: LibraryConfig) => {
    await renamed.promise;
    state = { ...state, config: { ...config, rev: 2 } };
    return { ok: true, rev: 2 };
  });
  await mount();
  const option = host.querySelector('[role="option"]');
  await act(async () =>
    option?.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true })),
  );
  const input = host.querySelector<HTMLInputElement>('input[aria-label="Collection name"]');
  if (!input) throw new Error('Missing collection name editor');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
      input,
      'Renamed',
    );
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () =>
    input.form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  const file = treeRow('a.md');
  expect(file.dataset.excluded).toBe('false');
  expect(file.querySelector('code')?.textContent).toBe('Renamed/Docs/a.md');
  await act(async () => renamed.resolve());
  expect(file.dataset.excluded).toBe('false');
  expect(file.querySelector('code')?.textContent).toBe('Renamed/Docs/a.md');
  expect(file.textContent).not.toContain('Checking…');
  await act(async () => refresh.resolve());
});

it('the link about who reads a collection opens the choice right there', async () => {
  await mount();
  await act(async () => host.querySelector<HTMLElement>('[role="option"]')?.click());
  const link = host.querySelector<HTMLButtonElement>('.library-readers button');
  expect(link?.textContent).toMatch(/^(Choose|Change) who reads it$/);
  expect(link?.getAttribute('aria-expanded')).toBe('false');
  await act(async () => link?.click());
  expect(link?.getAttribute('aria-expanded')).toBe('true');
  expect(
    host.querySelectorAll('.library-detail-title input[type="checkbox"]').length,
  ).toBeGreaterThan(0);
});
