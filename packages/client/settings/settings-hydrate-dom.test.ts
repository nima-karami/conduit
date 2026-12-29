// @vitest-environment jsdom
import type { ServerSettings } from '@conduit/workspace/contracts/server-protocol';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { type AppSettings, DEFAULT_SETTINGS } from '../../workspace/settings';
import { SettingsProvider, useSettings } from './settings';

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

let host: HTMLDivElement;
let root: Root | null = null;

afterEach(async () => {
  const r = root;
  root = null;
  if (r) await act(async () => r.unmount());
  host?.remove();
  const el = document.documentElement;
  el.removeAttribute('style');
  for (const key of Object.keys(el.dataset)) delete el.dataset[key];
});

async function mount() {
  const seen: {
    hydrate?: (s: AppSettings) => void;
    update?: (p: Partial<AppSettings>) => void;
    flush?: () => void;
    settleServerPatch?: (id: number, ok: boolean, server: ServerSettings) => void;
    renders: number;
    settings?: AppSettings;
  } = {
    renders: 0,
  };
  function Probe() {
    const ctx = useSettings();
    seen.hydrate = ctx.hydrate;
    seen.update = ctx.update;
    seen.flush = ctx.flushPending;
    seen.settleServerPatch = ctx.settleServerPatch;
    seen.settings = ctx.settings;
    seen.renders += 1;
    return createElement('output', null, ctx.settings.conduitMcp ? 'Enabled' : 'Disabled');
  }
  host = document.createElement('div');
  document.body.append(host);
  const r = createRoot(host);
  root = r;
  await act(async () => {
    r.render(createElement(SettingsProvider, null, createElement(Probe)));
  });
  return seen;
}

const rootVar = (name: string) => document.documentElement.style.getPropertyValue(name);
// What PanelFrame does on every pointermove of a resize drag.
const dragTo = (px: number) => document.documentElement.style.setProperty('--right-w', `${px}px`);
const clone = (s: AppSettings): AppSettings => JSON.parse(JSON.stringify(s));

describe('SettingsProvider hydrate vs live DOM', () => {
  it('a broadcast carrying identical settings neither re-renders nor rewrites --right-w', async () => {
    const seen = await mount();
    expect(rootVar('--right-w')).toBe(`${DEFAULT_SETTINGS.rightWidth}px`);
    const before = seen.settings;
    const renders = seen.renders;
    dragTo(DEFAULT_SETTINGS.rightWidth - 120);

    await act(async () => seen.hydrate?.(clone(DEFAULT_SETTINGS)));

    expect(seen.settings).toBe(before);
    expect(seen.renders).toBe(renders);
    expect(rootVar('--right-w')).toBe(`${DEFAULT_SETTINGS.rightWidth - 120}px`);
  });

  it('a rejected server patch cannot keep the UI settings echo gate closed', async () => {
    const seen = await mount();
    await act(async () => seen.update?.({ conduitMcp: false }));
    await act(async () => seen.settleServerPatch?.(1, false, DEFAULT_SETTINGS));
    await act(async () => seen.hydrate?.({ ...clone(DEFAULT_SETTINGS), conduitMcp: true }));
    expect(seen.settings?.conduitMcp).toBe(true);
  });

  it('keeps an edit of a server setting while a state from before it arrives', async () => {
    const seen = await mount();
    await act(async () => seen.hydrate?.({ ...clone(DEFAULT_SETTINGS), conduitMcp: false }));
    await act(async () => seen.update?.({ conduitMcp: true }));
    await act(async () =>
      seen.hydrate?.({ ...clone(DEFAULT_SETTINGS), conduitMcp: false, sidebarCollapsed: true }),
    );
    expect(seen.settings).toMatchObject({ conduitMcp: true, sidebarCollapsed: true });
  });

  it('mixed patch rejection settles independently and later host changes still hydrate', async () => {
    const seen = await mount();
    await act(async () => seen.update?.({ conduitMcp: false, sidebarCollapsed: true }));
    await act(async () => seen.flush?.());
    await act(async () => seen.settleServerPatch?.(1, false, DEFAULT_SETTINGS));
    expect(seen.settings?.conduitMcp).toBe(true);
    await act(async () =>
      seen.hydrate?.({ ...clone(DEFAULT_SETTINGS), conduitMcp: true, sidebarCollapsed: true }),
    );
    expect(seen.settings?.conduitMcp).toBe(true);
    await act(async () => seen.hydrate?.({ ...clone(DEFAULT_SETTINGS), theme: 'nord' }));
    expect(seen.settings?.theme).toBe('nord');
  });

  it('restores the last host value on screen when a server patch is refused', async () => {
    const seen = await mount();
    await act(async () => seen.hydrate?.({ ...clone(DEFAULT_SETTINGS), conduitMcp: false }));
    await act(async () => seen.update?.({ conduitMcp: true }));
    expect(host.textContent).toBe('Enabled');
    await act(async () => seen.settleServerPatch?.(1, false, DEFAULT_SETTINGS));
    expect(host.textContent).toBe('Disabled');
  });

  it('remembers a confirmed edit while a newer edit is pending', async () => {
    const seen = await mount();
    const hostSettings = { ...clone(DEFAULT_SETTINGS), conduitMcp: false };
    await act(async () => seen.hydrate?.(hostSettings));
    await act(async () => seen.update?.({ conduitMcp: true }));
    await act(async () => seen.update?.({ conduitMcp: false }));
    await act(async () => seen.settleServerPatch?.(1, true, DEFAULT_SETTINGS));
    expect(host.textContent).toBe('Disabled');
    await act(async () => seen.settleServerPatch?.(2, false, hostSettings));
    expect(host.textContent).toBe('Enabled');
  });

  it('restores the host value when the browser refuses the edit synchronously', async () => {
    const bridge = await import('../bridge');
    const dispose = bridge.installBrowserShell('1');
    try {
      const seen = await mount();
      const unsubscribe = bridge.subscribe((message) => {
        if (message.type === 'serverSettings:result')
          seen.settleServerPatch?.(message.requestId, message.ok, message.settings);
      });
      try {
        await act(async () => seen.hydrate?.({ ...clone(DEFAULT_SETTINGS), conduitMcp: false }));
        await act(async () => seen.update?.({ conduitMcp: true }));
        expect(host.textContent).toBe('Disabled');
      } finally {
        unsubscribe();
      }
    } finally {
      dispose();
    }
  });

  it('identical settings in a different key order are still equal', async () => {
    const seen = await mount();
    const before = seen.settings;
    const reordered = Object.fromEntries(
      Object.entries(clone(DEFAULT_SETTINGS)).reverse(),
    ) as unknown as AppSettings;

    await act(async () => seen.hydrate?.(reordered));

    expect(seen.settings).toBe(before);
  });

  it('a drag-in-progress width survives a broadcast that changes an unrelated setting', async () => {
    const seen = await mount();
    dragTo(DEFAULT_SETTINGS.rightWidth - 120);

    await act(async () => seen.hydrate?.({ ...clone(DEFAULT_SETTINGS), codeOpacity: 0.33 }));

    expect(rootVar('--code-alpha')).toBe('0.33');
    expect(rootVar('--right-w')).toBe(`${DEFAULT_SETTINGS.rightWidth - 120}px`);
  });

  it('a broadcast that changes rightWidth itself still applies it', async () => {
    const seen = await mount();
    dragTo(DEFAULT_SETTINGS.rightWidth - 120);

    await act(async () =>
      seen.hydrate?.({ ...clone(DEFAULT_SETTINGS), rightWidth: DEFAULT_SETTINGS.rightWidth + 40 }),
    );

    expect(rootVar('--right-w')).toBe(`${DEFAULT_SETTINGS.rightWidth + 40}px`);
  });
});

it('flushes a browser edit before pagehide tears down the root even without beforeunload', async () => {
  const bridge = await import('../bridge');
  const person = 'pagehide';
  const dispose = bridge.installBrowserShell('1', { person });
  // The web entry point registers its teardown before the provider's effect runs.
  const close = () => {
    root?.unmount();
    root = null;
  };
  window.addEventListener('pagehide', close, { once: true });
  try {
    const seen = await mount();
    await act(async () => seen.update?.({ shortcuts: { settings: 'Ctrl+K' } }));
    await act(async () => {
      window.dispatchEvent(new Event('pagehide'));
    });
    expect(bridge.initialSettings.shortcuts).toEqual({ settings: 'Ctrl+K' });
    const saved = await import('../host/browser-settings');
    expect(saved.browserSettings(person).load().shortcuts).toEqual({ settings: 'Ctrl+K' });
  } finally {
    window.removeEventListener('pagehide', close);
    dispose();
    localStorage.clear();
  }
});

it('keeps what another tab of the browser has changed since', async () => {
  const { browserSettings } = await import('../host/browser-settings');
  const mine = browserSettings('two tabs');
  try {
    const before = mine.load();
    mine.save({ ...before, sidebarCollapsed: true }, ['sidebarCollapsed']);
    mine.save({ ...before, terminalFontSize: 19 }, ['terminalFontSize']);
    expect(mine.load()).toMatchObject({ sidebarCollapsed: true, terminalFontSize: 19 });
  } finally {
    localStorage.clear();
  }
});
