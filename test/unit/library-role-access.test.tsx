// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BUILT_IN_PROFILES } from '../../src/conduit-mcp/policy-profiles';
import type { LibraryConfig, LibraryUiState, SaveResult } from '../../src/contracts/library';
import type { HostToWebview } from '../../src/protocol';
import { PermissionsRoleDrawer } from '../../webview/components/permissions-role-drawer';
import { LIBRARY_STR as S } from '../../webview/library-strings';

const { api, listeners, pushToast } = vi.hoisted(() => ({
  pushToast: vi.fn(),
  listeners: new Set<(message: HostToWebview) => void>(),
  api: {
    get: vi.fn<() => Promise<LibraryUiState>>(),
    save: vi.fn<(config: LibraryConfig) => Promise<SaveResult>>(),
  },
}));
vi.mock('../../webview/bridge', () => ({
  getLibraryBridge: () => api,
  subscribe: (listener: (message: HostToWebview) => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
}));

vi.mock('../../webview/network-store', () => ({ useNetworkState: () => ({ selfName: 'Awby' }) }));
vi.mock('../../webview/toast-store', () => ({ pushToast }));

const worker = BUILT_IN_PROFILES.find((profile) => profile.id === 'worker');
const writing = 'c-11111111';
const release = 'c-22222222';
const config: LibraryConfig = {
  rev: 1,
  collections: [
    { id: writing, name: 'Writing', sources: [] },
    { id: release, name: 'Release notes', sources: [] },
  ],
  roleCollections: { worker: [writing], lead: [release] },
};
const snapshot = (next: LibraryConfig): LibraryUiState => ({
  config: next,
  sources: {},
});

let host: HTMLElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function mount(onOpenLibrary = vi.fn(), libraryDisabled = false) {
  if (!worker) throw new Error('Worker role missing from built-in profiles');
  await act(async () =>
    root.render(
      <PermissionsRoleDrawer
        profile={worker}
        used={0}
        readOnly
        onClose={vi.fn()}
        onDuplicate={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onViewAgents={vi.fn()}
        onOpenLibrary={onOpenLibrary}
        libraryDisabled={libraryDisabled}
      />,
    ),
  );
}

async function clickControl(selector: string) {
  const element = host.querySelector<HTMLElement>(selector);
  expect(element).not.toBeNull();
  await act(async () => element?.click());
}

const writingBox = 'input[aria-label="Writing"]';
const releaseBox = 'input[aria-label="Release notes"]';
const checked = (selector: string) => host.querySelector<HTMLInputElement>(selector)?.checked;

it('saves a built-in role checkbox and restores that role on Undo', async () => {
  api.get
    .mockResolvedValueOnce(snapshot(config))
    .mockResolvedValueOnce(
      snapshot({
        ...config,
        rev: 2,
        roleCollections: { ...config.roleCollections, worker: [writing, release] },
      }),
    )
    .mockResolvedValueOnce(snapshot({ ...config, rev: 3 }));
  api.save.mockResolvedValueOnce({ ok: true, rev: 2 }).mockResolvedValueOnce({ ok: true, rev: 3 });
  await mount();
  const field = host.querySelector('section[aria-labelledby]');
  expect(field?.textContent).toContain(S.roleCollectionsTitle);
  expect(field?.textContent).toContain(S.roleCollectionsHint('Awby'));
  expect(field?.textContent).toContain('Guests never read the Library.');
  expect(field?.nextElementSibling?.textContent).toContain("Built-in tool rules can't be edited.");
  expect(checked(writingBox)).toBe(true);
  await clickControl(releaseBox);
  expect(api.save).toHaveBeenNthCalledWith(1, {
    ...config,
    roleCollections: { lead: [release], worker: [writing, release] },
  });
  expect(checked(releaseBox)).toBe(true);
  const toast = pushToast.mock.calls[0][0];
  expect(toast.message).toBe('Worker can now read Release notes.');
  await act(async () => toast.action.run());
  expect(api.save).toHaveBeenNthCalledWith(2, { ...config, rev: 2 });
  expect(checked(releaseBox)).toBe(false);
});

it('reloads a stale Library edit in the role drawer', async () => {
  api.get.mockResolvedValueOnce(snapshot(config)).mockResolvedValueOnce(
    snapshot({
      ...config,
      rev: 2,
      roleCollections: { lead: [release], worker: [] },
    }),
  );
  api.save.mockResolvedValueOnce({ ok: false, reason: 'stale_rev', message: 'Conflict' });
  await mount();
  await clickControl(releaseBox);
  expect(api.get).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain(S.conflict);
  expect(checked(writingBox)).toBe(false);
  expect(checked(releaseBox)).toBe(false);
});

it('links to Settings Library when there are no collections', async () => {
  api.get.mockResolvedValueOnce(snapshot({ ...config, collections: [], roleCollections: {} }));
  const open = vi.fn();
  await mount(open);
  expect(host.textContent).toContain(S.noCollectionsYet);
  expect(host.querySelector('input[type="checkbox"]')).toBeNull();
  await clickControl('.permissions-drawer__link');
  expect(open).toHaveBeenCalledOnce();
});

it('updates checkboxes from a higher-revision broadcast without replacing the status region', async () => {
  api.get.mockResolvedValueOnce(snapshot(config));
  await mount();
  const status = host.querySelector('[role="status"]');
  expect(status).not.toBeNull();
  await act(async () => {
    for (const listener of listeners)
      listener({
        type: 'library:state',
        state: snapshot({
          ...config,
          rev: 2,
          roleCollections: { ...config.roleCollections, worker: [release] },
        }),
      });
  });
  expect(checked(writingBox)).toBe(false);
  expect(checked(releaseBox)).toBe(true);
  expect(host.querySelector('[role="status"]')).toBe(status);
});

it('rolls back a failed removal and offers Retry', async () => {
  api.get.mockResolvedValueOnce(snapshot(config));
  const pending = Promise.withResolvers<SaveResult>();
  api.save.mockReturnValueOnce(pending.promise);
  await mount();
  await clickControl(writingBox);
  expect(checked(writingBox)).toBe(false);
  await act(async () => pending.resolve({ ok: false, reason: 'invalid', message: 'Disk full' }));
  expect(checked(writingBox)).toBe(true);
  const alert = host.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain('Disk full');
  expect(alert?.querySelector('button')?.textContent).toBe(S.retry);
});

it('keeps the checklist disabled when disconnected', async () => {
  api.get.mockResolvedValueOnce(snapshot(config));
  await mount(vi.fn(), true);
  expect(host.querySelector<HTMLInputElement>(writingBox)?.disabled).toBe(true);
  await clickControl(writingBox);
  expect(api.save).not.toHaveBeenCalled();
});

it('reports a pending-save Undo and lets the user retry after the save settles', async () => {
  const pending = Promise.withResolvers<SaveResult>();
  api.get
    .mockResolvedValueOnce(snapshot(config))
    .mockResolvedValueOnce(
      snapshot({
        ...config,
        rev: 2,
        roleCollections: { lead: [release], worker: [writing, release] },
      }),
    )
    .mockResolvedValueOnce(
      snapshot({ ...config, rev: 3, roleCollections: { lead: [release], worker: [release] } }),
    )
    .mockResolvedValueOnce(
      snapshot({ ...config, rev: 4, roleCollections: { lead: [release], worker: [] } }),
    );
  api.save
    .mockResolvedValueOnce({ ok: true, rev: 2 })
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ ok: true, rev: 4 });
  await mount();
  await clickControl(releaseBox);
  const firstUndo = pushToast.mock.calls[0][0].action;
  await clickControl(writingBox);
  await act(async () => firstUndo.run());
  expect(api.save).toHaveBeenCalledTimes(2);
  expect(pushToast.mock.calls.at(-1)?.[0].message).toBe(S.undoRetry);
  const retry = pushToast.mock.calls.at(-1)?.[0].action;
  await act(async () => pending.resolve({ ok: true, rev: 3 }));
  await act(async () => retry.run());
  expect(checked(releaseBox)).toBe(false);
  expect(checked(writingBox)).toBe(false);
});
