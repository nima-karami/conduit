// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

type Heard = (message: { type: string; command?: string }, machine: null) => void;
const heard = new Set<Heard>();
// These never arrive: what the tests are about is the time before they do.
vi.doMock('./navigation/command-palette', () => new Promise(() => {}));
vi.doMock('./new-session/new-session-modal', () => new Promise(() => {}));
vi.doMock('./bridge', async (original) => ({
  ...(await original<typeof import('./bridge')>()),
  subscribe(cb: Heard) {
    heard.add(cb);
    return () => heard.delete(cb);
  },
  isDesktop: true,
}));

let root: Root;
beforeAll(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  heard.clear();
});

/** The app as it is on this platform, which it reads as it loads. */
function appOn(platform: string) {
  let load: () => Promise<void>;
  // Loading the whole app is slow on a busy machine, and not what the tests are about.
  beforeAll(async () => {
    vi.resetModules();
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
    const [{ App }, { createFakeNetwork }, { SettingsProvider }] = await Promise.all([
      import('./app'),
      import('./dashboard/network.fake'),
      import('./settings/settings'),
    ]);
    load = () => {
      root = createRoot(document.body.appendChild(document.createElement('div')));
      return act(async () =>
        root.render(
          <SettingsProvider>
            <App network={createFakeNetwork().store} />
          </SettingsProvider>,
        ),
      );
    };
  }, 120_000);
  return () => load();
}
const dialogs = () => document.querySelectorAll('[role="dialog"]').length;
const press = (key: string, held: KeyboardEventInit) =>
  act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...held }),
    );
  });

describe('while a dialog is still loading', () => {
  const start = appOn('Win32');
  it('no shortcut reaches past it', async () => {
    await start();
    await press('n', { ctrlKey: true });
    expect(dialogs()).toBe(1);
    await press('Escape', {});
    expect(dialogs()).toBe(0);

    await press('p', { ctrlKey: true });
    expect(dialogs()).toBe(1);
    await press('n', { ctrlKey: true });
    expect(dialogs()).toBe(1);
  });
});

describe('while a dialog is still loading on a Mac', () => {
  const start = appOn('MacIntel');
  it('no command of the menu reaches past it', async () => {
    await start();
    const newAgent = () =>
      act(async () => {
        for (const hear of heard) hear({ type: 'menu:command', command: 'newSession' }, null);
      });
    await newAgent();
    expect(dialogs()).toBe(1);
    await press('Escape', {});

    await press('p', { metaKey: true });
    expect(dialogs()).toBe(1);
    await newAgent();
    expect(dialogs()).toBe(1);
  });
});
