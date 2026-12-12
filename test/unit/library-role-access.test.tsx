// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BUILT_IN_PROFILES } from '../../src/conduit-mcp/policy-profiles';
import type { LibraryConfig, LibraryUiState, SaveResult } from '../../src/contracts/library';
import type { HostToWebview } from '../../src/protocol';
import { PermissionsRoleDrawer } from '../../webview/components/permissions-role-drawer';
import { LIBRARY_STR as S } from '../../webview/library-strings';

const { api, listeners } = vi.hoisted(() => ({
  listeners: new Set<(message: HostToWebview) => void>(),
  api: {
    get: vi.fn<() => Promise<LibraryUiState>>(),
    save: vi.fn<(config: LibraryConfig) => Promise<SaveResult>>(),
  },
}));
vi.mock('../../webview/bridge', () => ({
  libraryBridge: api,
  subscribe: (listener: (message: HostToWebview) => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
}));

const worker = BUILT_IN_PROFILES.find((profile) => profile.id === 'worker');
const writing = 'c-11111111';
const release = 'c-22222222';
const config: LibraryConfig = {
  rev: 1,
  collections: [
    { id: writing, name: 'Writing', sources: [] },
    { id: release, name: 'Release notes', sources: [] },
  ],
  machineDefaults: {},
  roleCollections: { worker: [writing], lead: [release] },
};
const snapshot = (next: LibraryConfig): LibraryUiState => ({
  config: next,
  sources: {},
  usage: {},
  ceilings: {},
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

it('edits Library chips on built-in Worker and preserves every other role', async () => {
  api.get
    .mockResolvedValueOnce(snapshot(config))
    .mockResolvedValueOnce(
      snapshot({
        ...config,
        rev: 2,
        roleCollections: { ...config.roleCollections, worker: [writing, release] },
      }),
    )
    .mockResolvedValueOnce(
      snapshot({
        ...config,
        rev: 3,
        roleCollections: { ...config.roleCollections, worker: [release] },
      }),
    );
  api.save.mockResolvedValueOnce({ ok: true, rev: 2 }).mockResolvedValueOnce({ ok: true, rev: 3 });
  await mount();
  const field = host.querySelector('section[aria-labelledby]');
  expect(field?.textContent).toContain(S.roleCollectionsTitle);
  expect(field?.textContent).toContain(S.roleCollectionsHint);
  expect(field?.nextElementSibling?.textContent).toContain("Built-in tool rules can't be edited.");
  expect(host.querySelector('button[aria-label="Remove Writing"]')).not.toBeNull();
  await clickControl('[role="combobox"]');
  await clickControl('[role="option"]');
  expect(api.save).toHaveBeenNthCalledWith(1, {
    ...config,
    roleCollections: { lead: [release], worker: [writing, release] },
  });
  await clickControl('button[aria-label="Remove Writing"]');
  expect(api.save).toHaveBeenNthCalledWith(2, {
    ...config,
    rev: 2,
    roleCollections: { lead: [release], worker: [release] },
  });
  expect(host.querySelector('button[aria-label="Remove Writing"]')).toBeNull();
  expect(host.querySelector('button[aria-label="Remove Release notes"]')).not.toBeNull();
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
  await clickControl('[role="combobox"]');
  await clickControl('[role="option"]');
  expect(api.get).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain(S.conflict);
  expect(host.textContent).toContain(S.noRoleCollections);
  expect(host.querySelector('button[aria-label="Remove Release notes"]')).toBeNull();
});

it('links to Settings Library when there are no collections', async () => {
  api.get.mockResolvedValueOnce(snapshot({ ...config, collections: [], roleCollections: {} }));
  const open = vi.fn();
  await mount(open);
  expect(host.textContent).toContain(S.noCollectionsYet);
  expect(host.querySelector('[role="combobox"]')).toBeNull();
  await clickControl('.permissions-drawer__link');
  expect(open).toHaveBeenCalledOnce();
});

it('updates chips from a higher-revision broadcast without replacing the status region', async () => {
  api.get.mockResolvedValueOnce(snapshot(config));
  await mount();
  const status = host.querySelector('[role="status"]');
  expect(status).not.toBeNull();
  await act(async () => {
    for (const listener of listeners) {
      listener({
        type: 'library:state',
        state: snapshot({
          ...config,
          rev: 2,
          roleCollections: { ...config.roleCollections, worker: [release] },
        }),
      });
    }
  });
  expect(host.querySelector('button[aria-label="Remove Writing"]')).toBeNull();
  expect(host.querySelector('button[aria-label="Remove Release notes"]')).not.toBeNull();
  expect(host.querySelector('[role="status"]')).toBe(status);
});

it('rolls back a failed removal and offers Retry', async () => {
  api.get.mockResolvedValueOnce(snapshot(config));
  const pending = Promise.withResolvers<SaveResult>();
  api.save.mockReturnValueOnce(pending.promise);
  await mount();
  await clickControl('button[aria-label="Remove Writing"]');
  expect(host.querySelector('button[aria-label="Remove Writing"]')).toBeNull();
  await act(async () => pending.resolve({ ok: false, reason: 'invalid', message: 'Disk full' }));
  expect(host.querySelector('button[aria-label="Remove Writing"]')).not.toBeNull();
  const alert = host.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain('Disk full');
  expect(alert?.querySelector('button')?.textContent).toBe(S.retry);
});

it('describes an empty selection of deleted ids and keeps a disabled combobox closed', async () => {
  api.get.mockResolvedValueOnce(
    snapshot({
      ...config,
      roleCollections: { ...config.roleCollections, worker: ['c-33333333'] },
    }),
  );
  await mount(vi.fn(), true);
  const combo = host.querySelector<HTMLInputElement>('[role="combobox"]');
  expect(combo?.getAttribute('aria-disabled')).toBe('true');
  const descriptions = combo
    ?.getAttribute('aria-describedby')
    ?.split(' ')
    .map((id) => document.getElementById(id)?.textContent);
  expect(descriptions).toEqual([S.roleCollectionsHint, S.noRoleCollections]);
  await act(async () => {
    combo?.focus();
    combo?.click();
  });
  expect(combo?.getAttribute('aria-expanded')).toBe('false');
  expect(host.querySelector('[role="listbox"]')).toBeNull();
});
