// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { folderKey } from '../../workspace/files/folder-key';
import type { HostToWebview, WebviewToHost } from '../../workspace/protocol';
import { createTreeStore } from '../prewarm/tree-store';
import { SettingsProvider } from '../settings/settings';
import { FilesView } from './files-view';

const listeners = vi.hoisted(() => new Set<(m: HostToWebview) => void>());
const posted = vi.hoisted((): WebviewToHost[] => []);
vi.hoisted(() => {
  Object.defineProperty(globalThis.navigator, 'platform', {
    value: 'Win32',
    configurable: true,
  });
});
vi.mock('../bridge', async (orig) => ({
  ...(await orig<typeof import('../bridge')>()),
  isHosted: true,
  subscribe: (cb: (m: HostToWebview) => void) => {
    listeners.add(cb);
    return () => listeners.delete(cb);
  },
  post: (m: WebviewToHost) => posted.push(m),
}));

const noop = () => {};
const HOME = '/w/home';
let host: HTMLDivElement;
let root: Root | null = null;

const emit = (m: HostToWebview) =>
  act(async () => {
    for (const l of [...listeners]) l(m);
  });

async function render() {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(
      createElement(
        SettingsProvider,
        null,
        createElement(FilesView, {
          sessionId: 's1',
          sections: [
            {
              path: HOME,
              key: folderKey(HOME),
              kind: 'home',
              missing: false,
              name: 'home',
              label: 'home',
            },
          ],
          rowChanges: new Map(),
          osDropSeam: false,
          folderUi: { trees: createTreeStore(), collapsed: new Set<string>() },
          activeTarget: null,
          onOpenFile: noop,
          onOpenMatch: noop,
          setMenu: noop,
          revealPath: noop,
          openExternalApp: noop,
          openWithChooser: noop,
          openAsSession: noop,
          copyToClipboard: noop,
          filesPaneRef: { current: null },
          onDelete: noop,
          onRenamed: noop,
          searchPaneRef: { current: null },
        }),
      ),
    );
  });
  await emit({
    type: 'dirEntries',
    path: HOME,
    entries: [
      { name: 'a.txt', kind: 'file' },
      { name: 'b.txt', kind: 'file' },
      { name: 'docs', kind: 'dir' },
    ],
  });
}

function row(path: string): HTMLElement {
  const el = host.querySelector<HTMLElement>(`[data-path="${path}"]`);
  if (!el) throw new Error(`no row for ${path}`);
  return el;
}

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

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host.remove();
  listeners.clear();
  posted.length = 0;
});

describe('FilesView OS clipboard copy', () => {
  it('Ctrl+C posts fs:copyToOsClipboard and announces before any reply', async () => {
    await render();
    const a = `${HOME}/a.txt`;
    await act(async () => {
      row(a).click();
    });
    const tree = host.querySelector<HTMLElement>('[role="tree"]');
    if (!tree) throw new Error('no tree');
    await act(async () => {
      tree.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true, cancelable: true }),
      );
    });
    const sent = posted.filter(
      (m): m is Extract<WebviewToHost, { type: 'fs:copyToOsClipboard' }> =>
        m.type === 'fs:copyToOsClipboard',
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ sessionId: 's1', paths: [a] });
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Copied 1 item');
  });

  it('Ctrl+C under Caps Lock (key "C") still copies', async () => {
    await render();
    const a = `${HOME}/a.txt`;
    await act(async () => {
      row(a).click();
    });
    await act(async () => {
      host.querySelector('[role="tree"]')?.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'C',
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(posted.filter((m) => m.type === 'fs:copyToOsClipboard')).toHaveLength(1);
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Copied 1 item');
  });

  it('Ctrl+Shift+C is not Copy', async () => {
    await render();
    await act(async () => {
      row(`${HOME}/a.txt`).click();
    });
    await act(async () => {
      host.querySelector('[role="tree"]')?.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'C',
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(posted.some((m) => m.type === 'fs:copyToOsClipboard')).toBe(false);
  });

  it('Cut never writes the OS clipboard (D5)', async () => {
    await render();
    await act(async () => {
      row(`${HOME}/a.txt`).click();
    });
    await act(async () => {
      host.querySelector('[role="tree"]')?.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'x',
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Cut 1 item');
    expect(posted.some((m) => m.type === 'fs:copyToOsClipboard')).toBe(false);
  });
});

/** jsdom has no DataTransfer; React reads the native event's. */
function dragStart(el: HTMLElement) {
  const data = new Map<string, string>();
  const dt = {
    effectAllowed: 'uninitialized',
    dropEffect: 'none',
    setData: (t: string, v: string) => data.set(t, v),
    getData: (t: string) => data.get(t) ?? '',
    get types() {
      return [...data.keys()];
    },
  };
  const ev = new Event('dragstart', { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'dataTransfer', { value: dt });
  el.dispatchEvent(ev);
  return { ev, data };
}

const nativeRequests = () => posted.filter((m) => m.type === 'fs:startNativeDrag');

describe('FilesView native drag', () => {
  it.each(['a.txt', 'docs'])(
    'starts a native drag for %s and cancels the HTML drag',
    async (name) => {
      await render();
      const path = `${HOME}/${name}`;
      await act(async () => {
        expect(dragStart(row(path)).ev.defaultPrevented).toBe(true);
      });
      expect(nativeRequests()).toMatchObject([{ sessionId: 's1', paths: [path] }]);
      expect(posted.some((m) => m.type === 'fs:armDragDownload')).toBe(false);
    },
  );

  it('sends all selected top-level files and folders', async () => {
    await render();
    const a = `${HOME}/a.txt`;
    const docs = `${HOME}/docs`;
    await act(async () => {
      row(a).click();
    });
    await act(async () => {
      row(docs).dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
    });
    await act(async () => {
      dragStart(row(docs));
    });
    expect(nativeRequests()).toMatchObject([{ sessionId: 's1', paths: [a, docs] }]);
  });
});
