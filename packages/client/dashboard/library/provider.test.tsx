// @vitest-environment jsdom
import { act, useContext } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { NavigationContext, NetworkStoreContext } from '../../shell/seams';
import { createSignedOutNetwork } from '../../shell/signed-out-network';
import { parseTarget, returnKey } from './browser-review';
import { LibraryBridge } from './machine';
import { LibraryProvider } from './provider';

const { signInAgain } = vi.hoisted(() => ({
  signInAgain: vi.fn(async () => ({ ok: true, value: undefined })),
}));
vi.mock('../../shell/passkey', () => ({
  enroll: async () => ({ ok: false, error: 'sign_in_again' }),
  signInAgain,
}));
it('preserves the erase selection and waits for a click before reauthentication', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const target = {
    network: crypto.randomUUID(),
    action: 'erase' as const,
    path: 'guide',
    paths: ['guide', 'copy'],
  };
  function Trigger() {
    const bridge = useContext(LibraryBridge);
    return <button onClick={() => void bridge.enroll?.(target).catch(() => {})}>Review</button>;
  }
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <NavigationContext.Provider
          value={{
            place: { view: 'dashboard', section: 'library' },
            go: vi.fn(),
            back: vi.fn(),
            forward: vi.fn(),
          }}
        >
          <NetworkStoreContext.Provider value={createSignedOutNetwork()}>
            <LibraryProvider>
              <Trigger />
            </LibraryProvider>
          </NetworkStoreContext.Provider>
        </NavigationContext.Provider>,
      ),
    );
    await act(async () => host.querySelector('button')?.click());
    expect(signInAgain).not.toHaveBeenCalled();
    const signIn = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'Sign in',
    );
    expect(signIn).toBeDefined();
    await act(async () => signIn?.click());
    expect(signInAgain).toHaveBeenCalledWith({
      view: 'dashboard',
      section: 'library',
      page: 'history',
    });
    expect(parseTarget(sessionStorage.getItem(returnKey) ?? '')).toEqual(target);
  } finally {
    await act(async () => root.unmount());
    sessionStorage.removeItem(returnKey);
    vi.unstubAllGlobals();
  }
});
