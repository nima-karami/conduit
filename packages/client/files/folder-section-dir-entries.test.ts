// @vitest-environment jsdom
import '../components/loading-dom.testing';
import { act, createElement, Profiler } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { folderKey } from '../../workspace/files/folder-key';
import { folderText } from '../../workspace/files/tree-text';
import type { HostToWebview, WebviewToHost } from '../../workspace/protocol';
import { untilSaid } from '../loading/said.testing';
import { createTreeStore } from '../prewarm/tree-store';
import { SettingsProvider } from '../settings/settings';
import { FolderSection } from './folder-section';

const posted = vi.hoisted(() => [] as WebviewToHost[]);
const listeners = vi.hoisted(() => new Set<(m: HostToWebview) => void>());
vi.mock('../bridge', async (orig) => ({
  ...(await orig<typeof import('../bridge')>()),
  subscribe: (cb: (m: HostToWebview) => void) => {
    listeners.add(cb);
    return () => listeners.delete(cb);
  },
  post: (m: WebviewToHost) => posted.push(m),
}));
const noop = () => {};
const pane = {
  draggedPaths: [],
  dropTargetPath: null,
  committing: false,
  hasClipboard: false,
  setDropTarget: noop,
  startDrag: noop,
  endDrag: noop,
  dropOn: noop,
  cut: noop,
  copy: noop,
  paste: noop,
  clearClipboard: noop,
  announce: noop,
  scrollTo: noop,
  openFolderMenu: noop,
  menuButton: null,
  closeMenu: noop,
};

let host: HTMLDivElement;
let root: Root | null = null;
let commits = 0;

const emit = (m: HostToWebview) =>
  act(async () => {
    for (const l of listeners) l(m);
  });
const entries = (names: string[]) => names.map((name) => ({ name, kind: 'dir' as const }));

async function render(path: string, trees = createTreeStore()) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const section = { path, key: folderKey(path), kind: 'home' as const, missing: false };
  await act(async () => {
    root?.render(
      createElement(
        SettingsProvider,
        null,
        createElement(
          Profiler,
          { id: 'section', onRender: () => commits++ },
          createElement(FolderSection, {
            section: { ...section, name: 'a', label: 'a' },
            pane,
            view: { scrollTop: 0, viewportHeight: 600, rowHeight: 22 },
            collapsed: false,
            onToggleCollapsed: noop,
            activeTarget: null,
            trees,
            rowChanges: new Map(),
            onPerf: noop,
            handleRef: noop,
            onOpenFile: noop,
            setMenu: noop,
            revealPath: noop,
            openExternalApp: noop,
            openWithChooser: noop,
            openAsSession: noop,
            copyToClipboard: noop,
            onDelete: noop,
            onRenamed: noop,
          }),
        ),
      ),
    );
  });
}

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host.remove();
  listeners.clear();
  posted.length = 0;
});

const row = (name: string) =>
  [...host.querySelectorAll<HTMLElement>('.filerow')].find((el) => el.textContent === name);
const click = (name: string) => act(async () => row(name)?.click());

describe('a folder that is already known', () => {
  function kept() {
    const trees = createTreeStore();
    const release = trees.hold('/w/a');
    trees.set('/w/a', '/w/a', entries(['src']));
    trees.set('/w/a', '/w/a/src', entries(['deep']));
    release();
    return trees;
  }

  it('is there at once when the panel opens, and is read again without a sign of loading', async () => {
    await render('/w/a', kept());
    expect(host.textContent).toContain('src');
    expect(host.textContent).not.toContain('Loading…');
    expect(posted).toEqual([{ type: 'readDir', path: '/w/a', auto: true }]);
  });

  it('is read again each time it is opened, and shows what changed since', async () => {
    await render('/w/a', kept());
    for (let i = 0; i < 2; i++) {
      posted.length = 0;
      await click('src');
      expect(host.textContent).toContain('deep');
      expect(posted).toEqual([{ type: 'readDir', path: '/w/a/src' }]);
      await click('src');
    }
    await click('src');
    await emit({ type: 'dirEntries', path: '/w/a/src', entries: entries(['deep', 'added']) });
    expect(host.textContent).toContain('added');
  });

  it('that can no longer be read is not kept as an empty one', async () => {
    const trees = kept();
    await render('/w/a', trees);
    await click('src');
    await emit({ type: 'dirEntries', path: '/w/a/src', entries: [], unread: true });
    expect(trees.entries('/w/a', '/w/a/src')).toBeUndefined();
    expect(host.textContent).not.toContain('deep');
  });
});

describe('FolderSection dirEntries', () => {
  it("another folder's replies never re-render this section (review S1)", async () => {
    await render('/w/a');
    await emit({ type: 'dirEntries', path: '/w/a', entries: entries(['src', 'lib']) });
    expect(host.textContent).toContain('src');
    commits = 0;
    for (let i = 0; i < 20; i++) {
      await emit({ type: 'dirEntries', path: `/w/b/d${i}`, entries: entries(['x']) });
      await emit({ type: 'dirEntries', path: '/w/b', entries: entries(['y']) });
    }
    expect(commits).toBe(0);
    await emit({ type: 'dirEntries', path: '/w/a', entries: entries(['src', 'lib', 'new']) });
    expect(commits).toBeGreaterThan(0);
    expect(host.textContent).toContain('new');
  });

  it('a sibling whose name extends the folder name is foreign too', async () => {
    await render('/w/a');
    await emit({ type: 'dirEntries', path: '/w/a', entries: entries(['src']) });
    commits = 0;
    await emit({ type: 'dirEntries', path: '/w/ab', entries: entries(['zz']) });
    expect(commits).toBe(0);
    expect(host.textContent).not.toContain('zz');
  });
});

describe('FolderSection with no first list', () => {
  it('shows why instead of loading for ever, until a list arrives', async () => {
    await render('/w/a');
    await untilSaid('Loading…');
    await emit({ type: 'dirEntries', path: '/w/a', entries: [], error: 'Can’t reach it.' });
    expect(host.textContent).toContain('Can’t reach it.');
    expect(host.textContent).not.toContain('Loading…');
    expect(host.textContent).not.toContain('No files');
    await emit({ type: 'dirEntries', path: '/w/a', entries: entries(['src']) });
    expect(host.textContent).toContain('src');
    expect(host.textContent).not.toContain('Can’t reach it.');
  });
});

describe('a list that was asked for before what a walk found', () => {
  it('does not replace it', async () => {
    const trees = createTreeStore();
    await render('/w/a', trees);
    const older = trees.now();
    await act(async () => {
      trees.fill('/w/a', [['', folderText(entries(['found']))]], trees.now());
    });
    await emit({ type: 'dirEntries', path: '/w/a', entries: entries(['old']), asked: older });
    expect(host.textContent).toContain('found');
    expect(host.textContent).not.toContain('old');
  });
});

describe('the first load of a folder', () => {
  const water = () => host.querySelector('.files__bar > .level-water');
  const arriving = () => host.querySelectorAll('.filerow.arriving-row').length;
  const names = entries(['src', 'lib']);

  it('waits in its heading, and its rows then arrive', async () => {
    // The loading look's test page draws in software, where nothing moves.
    delete document.documentElement.dataset.softwareRendering;
    await render('/w/a');
    expect(water()).not.toBeNull();
    expect(host.querySelector('.still-water__under')).toBeNull();
    await act(async () => void (await new Promise((done) => setTimeout(done, 250))));
    await emit({ type: 'dirEntries', path: '/w/a', entries: names });
    expect(arriving()).toBe(2);
    document.documentElement.dataset.softwareRendering = '';
  });

  it('moves nothing for a folder that is known', async () => {
    const trees = createTreeStore();
    const release = trees.hold('/w/a');
    trees.set('/w/a', '/w/a', names);
    release();
    await render('/w/a', trees);
    expect(water()).toBeNull();
    await emit({ type: 'dirEntries', path: '/w/a', entries: entries(['src', 'lib', 'new']) });
    expect(water()).toBeNull();
    expect(arriving()).toBe(0);
  });
});
