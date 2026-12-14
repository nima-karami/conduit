// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type {
  LibraryConfig,
  LibraryUiState,
  SaveResult,
  SourceCheck,
} from '../../src/contracts/library';
import type { HostToWebview } from '../../src/protocol';
import { useLibraryState } from '../../webview/library-state';
import { LIBRARY_STR as S } from '../../webview/library-strings';
import { __resetToastsForTest, getToastsSnapshot } from '../../webview/toast-store';

const bridge = vi.hoisted(() => ({ listeners: new Set<(message: HostToWebview) => void>() }));
vi.mock('../../webview/bridge', () => ({
  subscribe: (listener: (message: HostToWebview) => void) => {
    bridge.listeners.add(listener);
    return () => bridge.listeners.delete(listener);
  },
}));

const empty = (rev: number): LibraryUiState => ({
  config: { rev, collections: [], roleCollections: {} },
  sources: {},
});
const add = (config: LibraryConfig): LibraryConfig => ({
  ...config,
  collections: [...config.collections, { id: 'c-12345678', name: 'Notes', sources: [] }],
});
const makeApi = () => ({
  get: vi.fn<() => Promise<LibraryUiState>>().mockResolvedValue(empty(1)),
  save: vi.fn<(draft: LibraryConfig) => Promise<SaveResult>>(),
  checkSource: vi.fn<(path: string) => Promise<SourceCheck>>(),
  preview: vi.fn(),
});

let root: ReturnType<typeof createRoot>;
let current: ReturnType<typeof useLibraryState>;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  root = createRoot(document.createElement('div'));
  __resetToastsForTest();
});
afterEach(async () => act(() => root.unmount()));

async function mount(api: ReturnType<typeof makeApi>) {
  function Probe() {
    current = useLibraryState(api);
    return null;
  }
  await act(async () => root.render(<Probe />));
}

it('saves with the displayed revision and accepts the authoritative broadcast', async () => {
  const api = makeApi();
  api.save.mockImplementation(async (config) => {
    const state = { ...empty(2), config: { ...config, rev: 2 } };
    for (const listener of bridge.listeners) listener({ type: 'library:state', state });
    return { ok: true, rev: 2 };
  });
  await mount(api);
  await act(async () => expect(await current.save(add)).toBe(true));
  expect(api.save).toHaveBeenCalledWith(add(empty(1).config));
  expect(api.get).toHaveBeenCalledTimes(1);
  expect(current.config).toEqual(add(empty(2).config));
});

it('reloads a stale edit and announces that another window changed the Library', async () => {
  const api = makeApi();
  api.get.mockResolvedValueOnce(empty(1)).mockResolvedValueOnce(empty(2));
  api.save.mockResolvedValue({ ok: false, reason: 'stale_rev', message: 'Stale revision' });
  await mount(api);
  await act(async () => expect(await current.save(add)).toBe(false));
  expect(current.config).toEqual(empty(2).config);
  expect(current.notice).toBe(S.conflict);
});

it('rolls back a rejected optimistic edit and exposes its cause', async () => {
  const api = makeApi();
  let settle: (result: SaveResult) => void = () => {};
  api.save.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        settle = resolve;
      }),
  );
  await mount(api);
  await act(async () => {
    void current.save(add);
  });
  expect(current.config).toEqual(add(empty(1).config));
  expect(current.saving).toBe(true);
  await act(async () => settle({ ok: false, reason: 'invalid', message: 'Duplicate name' }));
  expect(current.saving).toBe(false);
  expect(current.config).toEqual(empty(1).config);
  expect(current.error).toBe('Duplicate name');
  expect(current.retry).toBeTypeOf('function');
});

it('keeps warnings available for confirmation and surfaces refusals without a save', async () => {
  const api = makeApi();
  api.checkSource
    .mockResolvedValueOnce({ verdict: 'ok', kind: 'file', files: 1 })
    .mockResolvedValueOnce({ verdict: 'warning', kind: 'folder', files: 2, message: 'Shares home' })
    .mockResolvedValueOnce({ verdict: 'refused', message: 'Private directory' });
  await mount(api);
  await act(async () =>
    expect(await current.checkSource('/notes.md')).toMatchObject({ verdict: 'ok' }),
  );
  await act(async () =>
    expect(await current.checkSource('/home')).toMatchObject({
      verdict: 'warning',
      message: 'Shares home',
    }),
  );
  await act(async () => expect(await current.checkSource('/private')).toBeNull());
  expect(current.error).toBe('Private directory');
  expect(api.save).not.toHaveBeenCalled();
});

it('ignores an older-revision broadcast after newer state', async () => {
  const api = makeApi();
  await mount(api);
  await act(async () => {
    for (const listener of bridge.listeners) {
      listener({
        type: 'library:state',
        state: { ...empty(4), sources: { notes: { state: 'ok', files: 4, capped: false } } },
      });
      listener({
        type: 'library:state',
        state: { ...empty(3), sources: { notes: { state: 'ok', files: 3, capped: false } } },
      });
    }
  });
  expect(current.state?.config.rev).toBe(4);
  expect(current.state?.sources.notes?.files).toBe(4);
});

it('discards a same-revision get reply that lands after a broadcast', async () => {
  const api = makeApi();
  let settle: (state: LibraryUiState) => void = () => {};
  api.get.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        settle = resolve;
      }),
  );
  await mount(api);
  await act(async () => {
    for (const listener of bridge.listeners) {
      listener({
        type: 'library:state',
        state: { ...empty(1), sources: { notes: { state: 'ok', files: 2, capped: false } } },
      });
    }
    settle({ ...empty(1), sources: { notes: { state: 'ok', files: 1, capped: false } } });
  });
  expect(current.state?.sources.notes?.files).toBe(2);
});

it('reports a successful save even when refreshing the authoritative state fails', async () => {
  const api = makeApi();
  api.get.mockResolvedValueOnce(empty(1)).mockRejectedValueOnce(new Error('Offline'));
  api.save.mockResolvedValueOnce({ ok: true, rev: 2 });
  await mount(api);
  await act(async () => expect(await current.save(add)).toBe(true));
  expect(current.config).toEqual(add(empty(2).config));
  expect(current.error).toBe(`${S.savedRefreshFailed} Offline`);
});

const removedSource = {
  id: 's-12345678',
  name: 'Notes',
  kind: 'folder' as const,
  path: '/notes',
  exclude: [],
};

it('shows informational feedback and no retry if Undo targets a deleted collection', async () => {
  const api = makeApi();
  await mount(api);
  await act(async () => current.restoreSource('c-12345678', removedSource));
  expect(api.save).not.toHaveBeenCalled();
  expect(getToastsSnapshot()).toMatchObject([{ variant: 'info', message: S.collectionGone }]);
  expect(getToastsSnapshot()[0].action).toBeUndefined();
});

it('shows an error toast if Undo cannot start while another save is pending', async () => {
  const api = makeApi();
  const pending = Promise.withResolvers<SaveResult>();
  api.save.mockReturnValueOnce(pending.promise);
  await mount(api);
  await act(async () => {
    void current.save(add);
  });
  await act(async () => current.restoreSource('c-12345678', removedSource));
  expect(api.save).toHaveBeenCalledTimes(1);
  expect(getToastsSnapshot()).toMatchObject([
    { variant: 'error', message: S.undoRetry, action: { label: S.retry } },
  ]);
  await act(async () =>
    pending.resolve({ ok: false, reason: 'invalid', message: 'Test save ended' }),
  );
});

it('does not retry an Undo after the source is already restored', async () => {
  const api = makeApi();
  api.get.mockResolvedValueOnce({
    ...empty(1),
    config: {
      ...empty(1).config,
      collections: [{ id: 'c-12345678', name: 'Notes', sources: [removedSource] }],
    },
  });
  await mount(api);
  await act(async () => current.restoreSource('c-12345678', removedSource));
  expect(api.save).not.toHaveBeenCalled();
  expect(getToastsSnapshot()).toMatchObject([{ variant: 'info', message: S.sourceRestored }]);
  expect(getToastsSnapshot()[0].action).toBeUndefined();
});
