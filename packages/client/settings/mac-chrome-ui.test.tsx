// @vitest-environment jsdom
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { readStyles } from '../../../test/helpers/styles';
import type { HostToWebview } from '../../workspace/protocol';
import { UpdateCard, type UpdateStatus, updateCardVisible } from '../release-notes/update-card';
import { AppBar } from '../shell/app-bar';
import { NetworkStoreContext } from '../shell/seams';
import { createSignedOutNetwork } from '../shell/signed-out-network';
import {
  type WorkbenchChromeContextValue,
  WorkbenchChromeProvider,
} from '../shell/workbench-chrome-state';
import { SettingsProvider } from './settings';
import { SettingsPage } from './settings-page';

const bridge = vi.hoisted(() => ({
  listeners: new Set<(msg: HostToWebview) => void>(),
  openExternal: vi.fn((_url: string) => true),
}));
vi.mock('../bridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../bridge')>()),
  subscribe: (cb: (msg: HostToWebview) => void) => {
    bridge.listeners.add(cb);
    return () => bridge.listeners.delete(cb);
  },
  openExternal: bridge.openExternal,
  readLogTail: () => Promise.resolve({ off: true, tail: '' }),
}));

// What electron-updater throws for a missing feed, shortened.
const RAW_404 = `Cannot find latest-mac.yml in the latest release artifacts (https://github.com/nima-karami/conduit/releases/download/v1.4.0/latest-mac.yml): HttpError: 404
"method: GET url: https://github.com/nima-karami/conduit/releases/download/v1.4.0/latest-mac.yml"
Headers: {
  "content-security-policy": "default-src 'none'; base-uri 'self'; connect-src 'self'",
  "x-github-request-id": "C0DE:1234:ABCDEF"
}
    at createHttpError (/Applications/Conduit.app/Contents/Resources/app.asar/out/main.js:1:1)
    at ElectronHttpExecutor.handleResponse (/Applications/Conduit.app/Contents/Resources/app.asar/out/main.js:2:2)`;
const RELEASES = 'https://github.com/nima-karami/conduit/releases';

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

let root: Root | null = null;
const emit = (msg: HostToWebview) =>
  act(async () => {
    for (const listener of [...bridge.listeners]) listener(msg);
  });
async function unmount() {
  const current = root;
  root = null;
  if (current) await act(async () => current.unmount());
  document.body.innerHTML = '';
}
afterEach(async () => {
  await emit({ type: 'window:fullScreen', fullScreen: false });
  await unmount();
  bridge.openExternal.mockClear();
});

async function render(child: ReactElement) {
  if (!root) {
    const host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  }
  const r = root;
  await act(async () =>
    r.render(
      <NetworkStoreContext value={createSignedOutNetwork()}>
        <SettingsProvider>{child}</SettingsProvider>
      </NetworkStoreContext>,
    ),
  );
}

const noop = () => {};
const chrome: WorkbenchChromeContextValue = {
  rightOpen: true,
  rightTab: 'files',
  togglePanel: noop,
  openPanel: noop,
  status: {
    machine: 'This computer',
    branch: null,
    worktree: null,
    liveCount: 0,
    attentionCount: 0,
    firstAttention: null,
    showCommandHint: false,
    waitingUntil: null,
  },
  commandHint: '',
  presence: null,
  setAway: noop,
  focusAttention: noop,
  update: { status: null, dismissed: false, dismiss: noop, reveal: noop, openNotes: noop },
};

const topBar = (mac: boolean) => (
  <WorkbenchChromeProvider value={chrome}>
    <AppBar
      mac={mac}
      where={null}
      onSearch={noop}
      onBack={noop}
      onForward={noop}
      canBack={false}
      canForward={false}
    />
  </WorkbenchChromeProvider>
);
const settingsPage = (
  tab: 'general' | 'about',
  o: {
    mac?: boolean;
    updateStatus?: UpdateStatus;
    onCheckUpdate?: () => void;
    onRelaunch?: () => void;
  } = {},
) => (
  <SettingsPage
    mac={o.mac}
    updateStatus={o.updateStatus}
    onCheckUpdate={o.onCheckUpdate}
    onRelaunch={o.onRelaunch}
    initialTab={tab}
    agents={[]}
    onClose={noop}
    onSetChangesView={noop}
    signOut={noop}
  />
);
const st = (status: UpdateStatus['status'], extra: Partial<UpdateStatus> = {}): UpdateStatus => ({
  type: 'updateStatus',
  status,
  ...extra,
});
const bar = () => document.querySelector('.topbar');
const button = (name: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === name);
const updates = () => document.querySelector('.about__updatectl');

describe('top bar in macOS full screen (mac-app spec §4)', () => {
  it('drops the lights gap in full screen and restores it on exit', async () => {
    await render(topBar(true));
    expect(bar()?.className).toBe('topbar topbar--mac');
    await emit({ type: 'window:fullScreen', fullScreen: true });
    expect(bar()?.className).toBe('topbar topbar--mac topbar--fullscreen');
    await emit({ type: 'window:fullScreen', fullScreen: false });
    expect(bar()?.className).toBe('topbar topbar--mac');
  });

  it('knows about full screen reported before it mounted', async () => {
    await emit({ type: 'window:fullScreen', fullScreen: true });
    await render(topBar(true));
    expect(bar()?.className).toContain('topbar--fullscreen');
  });

  it('never changes on other platforms', async () => {
    await render(topBar(false));
    await emit({ type: 'window:fullScreen', fullScreen: true });
    expect(bar()?.className).toBe('topbar');
    expect(document.querySelector('.winctl')).not.toBeNull();
  });

  it('animates the gap only when motion is allowed', () => {
    const css = readStyles();
    expect(css).toMatch(
      /\.topbar--mac \.topbar__left \{[^}]*padding-left: 76px;[^}]*transition: padding-left/,
    );
    expect(css).toMatch(
      /\.topbar--mac\.topbar--fullscreen \.topbar__left \{\s*padding-left: 0;\s*\}/,
    );
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.topbar--mac \.topbar__left \{\s*transition: none;/,
    );
    expect(css).toMatch(
      /:root\[data-reduce-motion="true"\] \.topbar--mac \.topbar__left \{\s*transition: none;/,
    );
  });
});

describe('update card: a refused update (mac-app spec §1)', () => {
  const card = (status: UpdateStatus) => (
    <UpdateCard status={status} dismissed={false} onDismiss={noop} onWhatsNew={noop} />
  );

  it('says what happened and links to the releases page', async () => {
    await render(card(st('refused', { version: '1.4.0' })));
    const el = document.querySelector('.update-card');
    expect(el?.getAttribute('data-update-state')).toBe('refused');
    expect(el?.querySelector('[role="status"]')?.textContent).toBe(
      'macOS refused the update to v1.4.0. Your installed version still works.',
    );
    expect(el?.querySelector('.update-card__action')).toBeNull();
    const link = el?.querySelector<HTMLAnchorElement>('a');
    expect(link?.textContent).toBe('Releases page');
    await act(async () => link?.click());
    expect(bridge.openExternal).toHaveBeenCalledExactlyOnceWith(RELEASES);
  });

  it('raises no card for a build that cannot update: About says so', () => {
    expect(updateCardVisible(st('unsupported'), false)).toBe(false);
    expect(updateCardVisible(st('refused'), false)).toBe(true);
    expect(updateCardVisible(st('refused'), true)).toBe(false);
  });
});

describe('update card: an install that failed (mac-app spec §1)', () => {
  const INSTALL_FAILED = "Conduit couldn't install the update. The details are in the log.";
  const failed = (extra: Partial<UpdateStatus> = {}) =>
    st('error', { installing: true, version: '1.4.0', message: INSTALL_FAILED, ...extra });

  it('says what happened, links to the releases page and can be dismissed', async () => {
    const dismiss = vi.fn();
    await render(
      <UpdateCard status={failed()} dismissed={false} onDismiss={dismiss} onWhatsNew={noop} />,
    );
    const el = document.querySelector('.update-card');
    expect(el?.getAttribute('data-update-state')).toBe('error');
    expect(el?.querySelector('[role="status"]')?.textContent).toBe(INSTALL_FAILED);
    expect(el?.querySelector('.update-card__action')).toBeNull();
    await act(async () => el?.querySelector('a')?.click());
    expect(bridge.openExternal).toHaveBeenCalledExactlyOnceWith(RELEASES);
    await act(async () => el?.querySelector<HTMLButtonElement>('.update-card__dismiss')?.click());
    expect(dismiss).toHaveBeenCalledTimes(1);
  });

  it('names the version itself when the host gave no message', async () => {
    const status = failed({ message: undefined });
    await render(
      <UpdateCard status={status} dismissed={false} onDismiss={noop} onWhatsNew={noop} />,
    );
    expect(document.querySelector('.update-card [role="status"]')?.textContent).toBe(
      "Couldn't install the update to v1.4.0.",
    );
  });

  it('reads well with no version or message', async () => {
    const status = failed({ version: undefined, message: undefined });
    await render(
      <UpdateCard status={status} dismissed={false} onDismiss={noop} onWhatsNew={noop} />,
    );
    expect(document.querySelector('.update-card [role="status"]')?.textContent).toBe(
      "Couldn't install the update.",
    );
  });

  it('leaves background failures to About, and manual installs to their own toast', () => {
    expect(updateCardVisible(failed(), false)).toBe(true);
    expect(updateCardVisible(failed(), true)).toBe(false);
    expect(updateCardVisible(failed({ installing: false }), false)).toBe(false);
    expect(updateCardVisible(failed({ installing: undefined }), false)).toBe(false);
    expect(updateCardVisible(failed({ command: 'sudo apt install x' }), false)).toBe(false);
  });
});

describe('About update states (mac-app spec §1)', () => {
  it('checks, retries and reloads from About in a browser tab', async () => {
    const { installBrowserShell } = await import('../bridge');
    const dispose = installBrowserShell('1.0.0');
    const onCheckUpdate = vi.fn();
    const onRelaunch = vi.fn();
    try {
      await render(settingsPage('about', { onCheckUpdate }));
      act(() => button('Check now')?.click());
      await render(settingsPage('about', { updateStatus: st('error'), onCheckUpdate }));
      act(() => button('Retry')?.click());
      expect(onCheckUpdate).toHaveBeenCalledTimes(2);
      expect(updates()?.querySelector('a')).toBeNull();
      await render(
        settingsPage('about', { updateStatus: st('ready', { version: '1.4.0' }), onRelaunch }),
      );
      expect(button('Relaunch')).toBeUndefined();
      act(() => button('Reload tab')?.click());
      expect(onRelaunch).toHaveBeenCalledOnce();
    } finally {
      dispose();
    }
  });

  it('unsupported: the reason and the releases link, with no Check now', async () => {
    await render(
      settingsPage('about', {
        updateStatus: st('unsupported', { message: 'Move Conduit to Applications to update.' }),
      }),
    );
    expect(updates()?.textContent).toContain('Move Conduit to Applications to update.');
    expect(updates()?.textContent).not.toContain('Check failed');
    expect(button('Check now')).toBeUndefined();
    expect(button('Retry')).toBeUndefined();
    const link = updates()?.querySelector<HTMLAnchorElement>('a');
    await act(async () => link?.click());
    expect(bridge.openExternal).toHaveBeenCalledExactlyOnceWith(RELEASES);
  });

  it('unsupported without a reason still says what is wrong', async () => {
    await render(settingsPage('about', { updateStatus: st('unsupported') }));
    expect(updates()?.textContent).toContain("Updates aren't available in this build.");
  });

  it('refused: what happened, the releases link, and another check', async () => {
    await render(settingsPage('about', { updateStatus: st('refused', { version: '1.4.0' }) }));
    expect(updates()?.textContent).toContain('macOS refused the update to v1.4.0.');
    expect(updates()?.querySelector('a')?.getAttribute('href')).toBe(RELEASES);
    expect(button('Check now')).toBeDefined();
  });

  it('error: its message, falling back to Check failed', async () => {
    await render(settingsPage('about', { updateStatus: st('error', { message: 'No network.' }) }));
    expect(updates()?.textContent).toContain('No network.');
    expect(button('Retry')).toBeDefined();
    await render(settingsPage('about', { updateStatus: st('error') }));
    expect(updates()?.textContent).toContain('Check failed');
  });
});

describe('a long, multi-line updater message', () => {
  it('is clamped in About and in the card, with the full text on hover', async () => {
    const status = st('error', { installing: true, version: '1.4.0', message: RAW_404 });
    await render(settingsPage('about', { updateStatus: status }));
    const row = updates()?.querySelector('.about__updatestatus--wrap');
    expect(row?.getAttribute('title')).toBe(RAW_404);
    expect(button('Retry')).toBeDefined();
    await unmount();
    await render(
      <UpdateCard status={status} dismissed={false} onDismiss={noop} onWhatsNew={noop} />,
    );
    const text = document.querySelector('.update-card__text--wrap');
    expect(text?.getAttribute('title')).toContain(RAW_404);
    expect(document.querySelector('.update-card a')).not.toBeNull();
    const css = readStyles();
    for (const selector of ['.update-card__text--wrap', '.about__updatestatus--wrap']) {
      const rule = css.split(`\n${selector} {`)[1]?.split('}')[0];
      expect(rule, selector).toMatch(/-webkit-line-clamp: 4;/);
      expect(rule, selector).toMatch(/overflow: hidden;/);
      expect(rule, selector).toMatch(/overflow-wrap: anywhere;/);
    }
  });
});

describe('General settings by platform (mac-app spec §5, §7)', () => {
  const toggle = () =>
    document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Show in menu bar"]');

  it('on a Mac: a working Show in menu bar row, and Dock bounce', async () => {
    await render(settingsPage('general', { mac: true }));
    expect(toggle()?.getAttribute('aria-checked')).toBe('true');
    await act(async () => toggle()?.click());
    expect(toggle()?.getAttribute('aria-checked')).toBe('false');
    expect(document.body.textContent).toContain('Dock bounce and system notification');
    expect(document.body.textContent).not.toMatch(/taskbar/i);
  });

  it('elsewhere: no such row, and the taskbar wording as before', async () => {
    await render(settingsPage('general', { mac: false }));
    expect(toggle()).toBeNull();
    expect(document.body.textContent).toContain(
      'Taskbar flash and system notification when a session completes while the window is not focused',
    );
    expect(document.body.textContent).not.toContain('Dock bounce');
  });
});
