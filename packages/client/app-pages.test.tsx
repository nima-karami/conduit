// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

type Heard = (message: { type: string; [field: string]: unknown }, machine: null) => void;
const place = vi.hoisted(() => ({
  desktop: false,
  heard: new Set<Heard>(),
}));
vi.mock('./bridge', async (original) => ({
  ...(await original<typeof import('./bridge')>()),
  subscribe(cb: Heard) {
    place.heard.add(cb);
    return () => place.heard.delete(cb);
  },
  get isDesktop() {
    return place.desktop;
  },
}));

import { App } from './app';
// The bridge loads it on the first message, which may come after the test has ended.
import './host/fake-shell';
import { createFakeNetwork } from './dashboard/network.fake';
import { createNetworkStore } from './host/network-store';
import { startOver } from './host/start-over';
import { ENTRY_STR } from './pages/entry-strings';
// Desktop has all its code before it first draws (on-demand.test.tsx), so here the card's is there too.
import './requests/approval-card';
import { requestAskFocus } from './requests/mcp-ask-store';
import { SettingsProvider } from './settings/settings';
import { takeReturnPlace } from './shell/passkey';

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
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
let root: Root;
let host: HTMLElement;
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  history.replaceState(null, '', '/');
  place.desktop = false;
  sessionStorage.clear();
});

const signedOut = (error: string) =>
  createNetworkStore(
    { call: vi.fn(async () => ({ ok: false, error })) } as never,
    null,
    undefined,
    'http://127.0.0.1',
  );
async function show(path: string, error = 'signed_out') {
  history.replaceState(null, '', path);
  await act(async () =>
    root.render(
      <SettingsProvider>
        <App network={signedOut(error)} />
      </SettingsProvider>,
    ),
  );
  return host.querySelector('h1')?.textContent;
}

it.each(['/', '/sign-in', '/somewhere/else'])(
  'a signed-out browser gets the sign-in page at %s',
  async (path) => {
    expect(await show(path)).toBe(ENTRY_STR.signIn.title);
    expect(host.querySelector('.workbench')).toBeNull();
  },
);

it('a page with an address of its own opens there', async () => {
  await show('/join/ABCD-EFGH', 'cloud_unreachable');
  await vi.waitFor(() => expect(host.querySelector('h1')).not.toBeNull());
  const title = host.querySelector('h1')?.textContent;
  expect(title).toBeTruthy();
  expect(title).not.toBe(ENTRY_STR.signIn.title);
  expect(host.querySelector('.workbench')).toBeNull();
});

it('stays on its page when that page gives up its address', async () => {
  await show('/invite/secret', 'cloud_unreachable');
  await vi.waitFor(() => expect(host.querySelector('.entry')).not.toBeNull());
  expect(await show('/', 'cloud_unreachable')).not.toBe(ENTRY_STR.signIn.title);
  expect(host.querySelector('.entry')).not.toBeNull();
  expect(host.querySelector('.workbench')).toBeNull();
});

it('signed-out Desktop keeps working as before', async () => {
  place.desktop = true;
  await show('/');
  expect(host.querySelector('.workbench')).not.toBeNull();
});

it('an error of the host has one button', async () => {
  place.desktop = true;
  await show('/');
  await act(async () => {
    for (const hear of place.heard) hear({ type: 'error', message: 'Disk is full' }, null);
  });
  const dialog = document.querySelector('[role="alertdialog"]');
  expect(dialog?.textContent).toContain('Disk is full');
  expect([...(dialog?.querySelectorAll('button') ?? [])].map((b) => b.textContent)).toEqual([
    'Dismiss',
  ]);
});

it('an agent that asks for approval gets its card at once, and the shortcut lands on it', async () => {
  place.desktop = true;
  await show('/');
  expect(document.querySelector('.askcard')).toBeNull();
  await act(async () => {
    for (const hear of place.heard)
      hear(
        {
          type: 'mcp:ask',
          askId: 'ask-1',
          callerSessionId: 's1',
          callerHandle: 'claude-7',
          tool: 'open_session',
          summary: { tool: 'open_session', path: '/work', agent: 'codex', focus: false },
          args: {},
          source: { kind: 'default' },
          grantable: false,
        },
        null,
      );
  });
  // No waiting here: a card that is still on its way could also never come.
  const card = document.querySelector('.askcard');
  expect(card?.textContent).toContain('claude-7');
  act(() => requestAskFocus());
  expect(document.activeElement).toBe(card);
});

it('comes back to the page of Settings that left for a sign-in', async () => {
  place.desktop = true;
  sessionStorage.setItem(
    'conduit.return-place',
    JSON.stringify({ view: 'settings', section: 'account' }),
  );
  await act(async () =>
    root.render(
      <SettingsProvider>
        <App network={createFakeNetwork().store} />
      </SettingsProvider>,
    ),
  );
  await vi.waitFor(
    () => expect(document.querySelector('.settings__navitem--active')?.textContent).toBe('Account'),
    { timeout: 15_000 },
  );
});

it('comes back to where the person was after the page had to be loaded anew', async () => {
  await act(async () =>
    root.render(
      <SettingsProvider>
        <App network={createFakeNetwork().store} />
      </SettingsProvider>,
    ),
  );
  const people = [...document.querySelectorAll('nav button')].find((b) =>
    b.textContent?.startsWith('People'),
  ) as HTMLButtonElement;
  await act(async () => people.click());
  // jsdom doesn't navigate, so the page goes by hand.
  vi.stubGlobal('fetch', async () => new Response(null, { status: 200 }));
  await startOver();
  dispatchEvent(new Event('pagehide'));
  expect(takeReturnPlace()).toEqual({ view: 'dashboard', section: 'people' });
});
