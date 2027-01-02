// @vitest-environment jsdom
import type { CloudCaller } from '@conduit/protocol/network/cloud-caller';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createFakeNetwork } from '../dashboard/network.fake';
import { type NetworkStore, NetworkStoreContext } from '../shell/seams';
import { createSignedOutNetwork } from '../shell/signed-out-network';
import { SettingsProvider } from './settings';
import { SettingsPage } from './settings-page';

let root: Root;
const call = vi.fn();
const signOut = vi.fn();
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('isSecureContext', false);
  call.mockResolvedValue({ ok: false, error: 'cloud_unreachable' });
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});
const show = (network: NetworkStore) =>
  act(async () =>
    root.render(
      <NetworkStoreContext value={{ ...network, cloud: { call } as unknown as CloudCaller }}>
        <SettingsProvider>
          <SettingsPage
            agents={[]}
            initialTab="account"
            onClose={() => {}}
            onSetChangesView={() => {}}
            signOut={signOut}
          />
        </SettingsProvider>
      </NetworkStoreContext>,
    ),
  );
const nav = () =>
  [...document.querySelectorAll('.settings__navitem')].map((item) => item.textContent);
const press = (name: string) =>
  act(async () =>
    [...document.querySelectorAll('button')].find((b) => b.textContent === name)?.click(),
  );

it('Account comes first, and signing out is left to the app, which asks', async () => {
  call.mockResolvedValue({
    ok: true,
    value: { devices: [], passkeys: [], providers: [], owned: [] },
  });
  await show(createFakeNetwork().store);
  expect(nav()[0]).toBe('Account');
  // `.account` is the picture button's: a page under that name is drawn 34px wide.
  expect(document.querySelector('.account-page')).not.toBeNull();
  expect(document.querySelector('.account')).toBeNull();
  await press('Sign out');
  expect(signOut).not.toHaveBeenCalled();
  await press('Sign out?');
  expect(signOut).toHaveBeenCalledOnce();
  expect(call).not.toHaveBeenCalledWith('POST auth/sign-out');
});

it('signed out there is no account to show', async () => {
  await show(createSignedOutNetwork());
  expect(nav()).not.toContain('Account');
  expect(nav()[0]).toBe('General');
  expect(document.querySelector('.settings__navitem--active')?.textContent).toBe('General');
});
