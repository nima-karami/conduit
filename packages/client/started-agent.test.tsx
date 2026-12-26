// @vitest-environment jsdom
import { qualify } from '@conduit/workspace/contracts/machine-id';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';

const asked = vi.hoisted(() => ({
  attach: vi.fn(async (_id: string, _by?: string) => false),
  started: '',
}));
vi.mock('./bridge', async (original) => ({
  ...(await original<typeof import('./bridge')>()),
  attachSession: asked.attach,
}));
vi.mock('./new-session/new-session-modal', () => ({
  NewSessionModal: ({ onStarted }: { onStarted(id: string, dropped: []): void }) => (
    <button type="button" onClick={() => onStarted(asked.started, [])}>
      Start it
    </button>
  ),
}));

import { App } from './app';
// The bridge loads it on the first message, which may come after the test has ended.
import './host/fake-shell';
import { createFakeNetwork } from './dashboard/network.fake';
import { SettingsProvider } from './settings/settings';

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
});
const button = (name: string) =>
  [...document.querySelectorAll('button')].find(
    (b) => b.getAttribute('aria-label') === name || b.textContent === name,
  );

it('opens an agent it started on another machine, which nothing else brings here', async () => {
  asked.started = qualify('624c3b8c-5f8f-4a91-a6eb-e0b678233347', 'fresh');
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () =>
    root.render(
      <SettingsProvider>
        <App network={createFakeNetwork().store} />
      </SettingsProvider>,
    ),
  );
  await vi.waitFor(() => expect(button('New agent')).toBeDefined());
  await act(async () => button('New agent')?.click());
  await vi.waitFor(() => expect(button('Start it')).toBeDefined());
  await act(async () => button('Start it')?.click());
  expect(asked.attach).toHaveBeenCalledWith(asked.started, 'person');
});
