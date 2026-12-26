// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { App } from '../../app';
// The bridge loads it on the first message, which may come after the test has ended.
import '../../host/fake-shell';
import { SettingsProvider } from '../../settings/settings';
import { createFakeNetwork, demoCloud } from '../network.fake';
// Loaded with the file, so the first paint doesn't wait on a transform.
import '../../settings/settings-page';
import './add-folder';
import './browse';
import './changes';
import './friction';
import './history';
import './item';
import './machines';
import './pick-folder';
import './review';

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
  Element.prototype.scrollIntoView ??= () => {};
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

async function click(selector: string, text?: string) {
  // Outside act: React holds its renders back until act returns.
  const target = await vi.waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>(selector)].find(
      (element) => text === undefined || element.textContent === text,
    );
    if (!found) throw Error(`Missing ${text ?? selector}.`);
    return found;
  });
  await act(async () => target.click());
}
const read = () => document.querySelector('.lib-node[aria-current="true"]')?.textContent;

it('comes back from Settings to what was being read in the Library', async () => {
  const answers: Record<string, unknown> = {
    'GET account': { name: 'Alex', providers: ['github'], passkeys: [], devices: [] },
    'GET collections': [
      { id: 'a', name: 'Shop', paths: ['shop'], spaces: [], agentRoles: [], people: [] },
    ],
    'GET networks/:id/roles': [],
    'GET versions/:n/tree': ['payment-rules.md', 'test-accounts.md'].map((name) => ({
      path: `shop/${name}`,
      kind: 'doc',
      oid: name,
    })),
  };
  const { store } = createFakeNetwork({
    cloud: (route, request) =>
      route in answers ? { ok: true, value: answers[route] } : demoCloud(route, request),
  });
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () =>
    root.render(
      <SettingsProvider>
        <App network={store} />
      </SettingsProvider>,
    ),
  );
  await click('button, a', 'Library');
  await click('.lib-leaf', 'test-accounts.md');
  expect(read()).toBe('test-accounts.md');
  await click('button.account');
  await click('[role="menuitem"]', 'Settings');
  await click('.settings-page__back');
  expect(document.querySelector('.settings-page')).toBeNull();
  expect(read()).toBe('test-accounts.md');
});
