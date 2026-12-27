// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AboutInfo, WebviewToHost } from '../../workspace/protocol';
import type { UpdateStatus } from '../release-notes/update-card';
import { NetworkStoreContext } from '../shell/seams';
import { createSignedOutNetwork } from '../shell/signed-out-network';
import { SettingsProvider } from './settings';
import { SettingsPage } from './settings-page';

const bridge = vi.hoisted(() => ({
  posted: [] as WebviewToHost[],
  openExternal: vi.fn((_url: string) => true),
}));
vi.mock('../bridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../bridge')>()),
  isDesktop: true,
  post: (msg: WebviewToHost) => void bridge.posted.push(msg),
  openExternal: bridge.openExternal,
  readLogTail: () => Promise.resolve({ off: true, tail: '' }),
}));

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
});

let root: Root;
let host: HTMLElement;
beforeEach(() => {
  localStorage.clear();
  bridge.posted.length = 0;
  bridge.openExternal.mockClear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const noop = () => {};
const show = (version: string, status?: Omit<UpdateStatus, 'type'>) =>
  act(async () =>
    root.render(
      <NetworkStoreContext value={createSignedOutNetwork()}>
        <SettingsProvider>
          <SettingsPage
            about={{ version } as AboutInfo}
            updateStatus={status && { type: 'updateStatus', ...status }}
            initialTab="about"
            agents={[]}
            onClose={noop}
            onSetChangesView={noop}
            signOut={noop}
          />
        </SettingsProvider>
      </NetworkStoreContext>,
    ),
  );
const option = (name: string) =>
  [...host.querySelectorAll<HTMLButtonElement>('.about__channel [role="radio"]')].find(
    (o) => o.textContent === name,
  ) as HTMLButtonElement;
const pick = (name: string) => act(async () => option(name).click());
const said = () => host.querySelector('.about__channel [role="status"]')?.textContent;
const saved = () =>
  bridge.posted.flatMap((m) => (m.type === 'updateSettings' ? [m.settings.updateChannel] : []));

describe('Stable or Preview, in Settings → About', () => {
  it('is Stable at first, and saves a choice', async () => {
    await show('0.84.0');
    expect(option('Stable').getAttribute('aria-checked')).toBe('true');
    await pick('Preview');
    expect(option('Preview').getAttribute('aria-checked')).toBe('true');
    await vi.waitFor(() => expect(saved().at(-1)).toBe('preview'));
  });

  it('changes nothing while an arrow key only walks to the other choice', async () => {
    await show('0.84.0');
    await act(async () => {
      option('Stable').focus();
      option('Stable').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
      );
    });
    expect(document.activeElement).toBe(option('Preview'));
    expect(option('Stable').getAttribute('aria-checked')).toBe('true');
  });

  it('labels the version of an installed Preview, and no other', async () => {
    await show('0.85.0-preview.3');
    expect(host.querySelector('.about__version')?.textContent).toBe('v0.85.0-preview.3Preview');
    await show('0.85.0');
    expect(host.querySelector('.about__version')?.textContent).toBe('v0.85.0');
  });

  it('never says up to date while a newer Preview is not ready', async () => {
    await show('0.85.0-preview.11', { status: 'up-to-date', notReady: '0.85.0-preview.12' });
    await pick('Preview');
    expect(said()).toBe("Preview 12 isn't ready for this system yet");
    expect(host.querySelector('.about__updatectl')?.textContent).not.toContain('Up to date');
  });

  it('says that there is no Preview yet', async () => {
    await show('0.84.0', { status: 'no-preview' });
    expect(host.querySelector('.about__updatectl')?.textContent).toContain('No Preview yet');
  });

  it('links to the steps for returning to Stable from an installed Preview', async () => {
    await show('0.85.0-preview.3', { status: 'preview-kept' });
    expect(said()).toMatch(/You keep this Preview/);
    await act(async () => host.querySelector<HTMLAnchorElement>('.about__channellinks a')?.click());
    expect(bridge.openExternal).toHaveBeenCalledWith(
      'https://github.com/nima-karami/conduit/blob/main/docs/release/going-back.md',
    );
  });

  it('says that macOS still installs what it already has', async () => {
    await show('0.84.0', { status: 'up-to-date', willInstall: '0.85.0-preview.3' });
    expect(said()).toMatch(/already has v0\.85\.0-preview\.3/);
  });
});
