// @vitest-environment jsdom
import { webcrypto } from 'node:crypto';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { App } from './app';
// The bridge loads it on the first message, which may come after the test has ended.
import './host/fake-shell';
import { reviewDigest } from './dashboard/library/approval';
import { reviewUrl } from './dashboard/library/browser-review';
import { createFakeNetwork, demoCloud, demoDirectory } from './dashboard/network.fake';
import { SettingsProvider } from './settings/settings';

let root: Root;
beforeAll(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('PublicKeyCredential', { parseRequestOptionsFromJSON() {} });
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
  history.replaceState(null, '', '/');
});

async function start(answers: Record<string, unknown> = {}) {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  const { store } = createFakeNetwork({
    cloud: (route, request) =>
      route in answers
        ? { ok: true, value: answers[route] }
        : route === 'GET account'
          ? { ok: true, value: { name: 'Alex', providers: ['github'], passkeys: [], devices: [] } }
          : demoCloud(route, request),
  });
  await act(async () =>
    root.render(
      <SettingsProvider>
        <App network={store} />
      </SettingsProvider>,
    ),
  );
}

it('a review link from a machine opens the changes of the Library', async () => {
  const link = reviewUrl('http://localhost:3000', {
    network: demoDirectory.networks[0].id,
    action: 'approve',
    id: '00000000-0000-4000-8000-000000000099',
    digest: 'a'.repeat(43),
  });
  history.replaceState(null, '', `/${new URL(link).hash}`);
  await start();
  expect(location.hash).toBe('');
  expect(document.querySelector('.location')?.textContent).toContain('Changes');
});

it('Agents offers a passkey to a person without one', async () => {
  await start();
  await vi.waitFor(() => expect(document.querySelector('.passkey-offer__add')).not.toBeNull());
});

it('approves a change of the Library with the passkey of this browser', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const options = { challenge: 'for this change' };
  const get = vi.fn(async () => ({ toJSON: () => ({ signed: true }) }));
  vi.stubGlobal('PublicKeyCredential', { parseRequestOptionsFromJSON: (json: unknown) => json });
  Object.defineProperty(navigator, 'credentials', { configurable: true, value: { get } });
  const content = {
    base: 1,
    files: [{ kind: 'put' as const, path: 'a.md', previous: null, content: { text: 'new' } }],
  };
  const digest = await reviewDigest(content);
  const id = '00000000-0000-4000-8000-000000000099';
  const change = {
    ...content,
    id,
    digest,
    at: 1,
    reason: 'edit',
    state: 'pending',
    author: { kind: 'person', id: demoDirectory.me },
  };
  const approved = vi.fn();
  history.replaceState(
    null,
    '',
    `/${
      new URL(
        reviewUrl('http://localhost:3000', {
          network: demoDirectory.networks[0].id,
          action: 'approve',
          id,
          digest,
        }),
      ).hash
    }`,
  );
  await start({
    'GET account': { name: 'Alex', providers: ['github'], passkeys: [{}], devices: [] },
    'GET current': { n: 1, parent: 0, author: change.author, approvedBy: null, at: 1, note: '' },
    'GET versions/:n/tree': [],
    'GET changes': [{ ...change, files: undefined, names: ['a.md'], count: 1 }],
    'GET collections': [],
    'GET networks/:id/roles': [],
    'GET changes/:id': change,
    'POST changes/:id/approve-options': { digest, options },
    get 'POST changes/:id/approve'() {
      approved();
      return {};
    },
  });
  const approve = () =>
    [...document.querySelectorAll('button')].find((b) => b.textContent === 'Approve');
  // The page loads on demand, which can take long on a busy machine.
  await vi.waitFor(() => expect(approve()?.disabled).toBe(false), 15_000);
  await act(async () => approve()?.click());
  await vi.waitFor(() => expect(get).toHaveBeenCalled());
  expect(approved).toHaveBeenCalled();
  expect(get).toHaveBeenCalledWith({ publicKey: options });
  expect(document.body.textContent).not.toContain('Passkeys are unavailable here.');
});
