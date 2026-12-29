// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { McpSection } from '../agent-setup/mcp-section';
import { NavigationContext, NetworkStoreContext } from '../shell/seams';
import { createSignedOutNetwork } from '../shell/signed-out-network';
import { SettingsProvider } from './settings';
import { SettingsPage } from './settings-page';

vi.mock('../agent-setup/mcp-section', () => ({
  McpSection: ({ onOpenLibrary, onDirtyChange }: Parameters<typeof McpSection>[0]) => (
    <>
      <button type="button" onClick={() => onDirtyChange?.(true)}>
        Edit
      </button>
      <button type="button" onClick={onOpenLibrary}>
        Open Library
      </button>
    </>
  ),
}));

vi.mock('../dashboard/library/local-folders', () => ({
  LocalFolders: () => <section aria-label="Local folders" />,
}));

const go = vi.fn();
const close = vi.fn();
let unmount = async () => {};
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  go.mockClear();
  close.mockClear();
});
afterEach(() => unmount());
async function show(status: 'signed-out' | 'online', tab: 'permissions' | 'library') {
  const store = { ...createSignedOutNetwork(), status: () => status };
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  unmount = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  await act(async () =>
    root.render(
      <NavigationContext
        value={{ place: { view: 'editor', session: null }, go, back() {}, forward() {} }}
      >
        <NetworkStoreContext value={store}>
          <SettingsProvider>
            <SettingsPage
              agents={[]}
              initialTab={tab}
              initialPermissionsTab="roles"
              onClose={close}
              onSetChangesView={() => {}}
              signOut={() => {}}
            />
          </SettingsProvider>
        </NetworkStoreContext>
      </NavigationContext>,
    ),
  );
}
const press = (name: string) =>
  act(async () =>
    [...document.querySelectorAll('button')].find((el) => el.textContent === name)?.click(),
  );
const folders = () => document.querySelector('[aria-label="Local folders"]');

it('opens the Library page from Roles, and asks first when there is an edit to lose', async () => {
  await show('online', 'permissions');
  await press('Edit');
  await press('Open Library');
  expect(go).not.toHaveBeenCalled();
  await press('Discard changes');
  expect(close).toHaveBeenCalledTimes(1);
  expect(go).toHaveBeenCalledWith({ view: 'dashboard', section: 'library' });
});

it('signed in, a way to the Library page leads to the Dashboard at once', async () => {
  await show('online', 'library');
  expect(folders()).toBeNull();
  expect(close).toHaveBeenCalledTimes(1);
  expect(go).toHaveBeenCalledWith({ view: 'dashboard', section: 'library' });
});

// Without an account there is no Dashboard to go to.
it('signed out, the Library tab has the folders of this computer', async () => {
  await show('signed-out', 'library');
  await vi.waitFor(() => expect(folders()).not.toBeNull());
  expect(document.body.textContent).not.toContain('Open Library');
  expect(document.querySelector('.settings__navitem--active')?.textContent).toBe('Library');
});

it('signed out, Roles leads to the folders of this computer', async () => {
  await show('signed-out', 'permissions');
  await press('Edit');
  await press('Open Library');
  expect(folders()).toBeNull();
  await press('Discard changes');
  await vi.waitFor(() => expect(folders()).not.toBeNull());
  expect(close).not.toHaveBeenCalled();
  expect(go).not.toHaveBeenCalled();
});
