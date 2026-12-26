// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { WebviewToHost } from '../../workspace/protocol';
import { DocTabs } from './doc-tabs';
import type { OpenDoc } from './docs';

vi.mock('../settings/settings', () => ({
  useSettings: () => ({ settings: { shortcuts: {} } }),
}));

vi.mock('../bridge', async (orig) => ({
  ...(await orig<typeof import('../bridge')>()),
  isHosted: true,
  post: (_m: WebviewToHost) => {},
}));

const docs: OpenDoc[] = [
  { id: 'file:/w/a.ts', kind: 'file', path: '/w/a.ts', title: 'a.ts', sessionId: 'S' },
  { id: 'file:/w/b.ts', kind: 'file', path: '/w/b.ts', title: 'b.ts', sessionId: 'S' },
];
let host: HTMLDivElement;
let root: Root | null = null;

async function render(
  activeId: string | null = null,
  shown: OpenDoc[] = docs,
  onClose: (id: string, byKey?: boolean) => unknown = () => {},
  terminalState?: 'needs_you',
) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(
      createElement(DocTabs, {
        group: 1,
        groupActive: true,
        showTerminal: true,
        split: { disabledReason: null, onSplit: () => {} },
        docs: shown,
        activeId,
        previewIds: new Set<string>(),
        terminalLabel: 'Terminal',
        terminalIcon: { type: 'lucide', name: 'terminal' },
        terminalState,
        onSelect: () => {},
        onClose,
        onReorder: () => {},
      }),
    );
  });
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
  if (!globalThis.CSS?.escape) vi.stubGlobal('CSS', { escape: (s: string) => s });
  Element.prototype.scrollIntoView = () => {};
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host.remove();
});

// see split-editor spec §9 (amended in the review round)
describe('DocTabs tablist', () => {
  it('owns only the doc tabs; the Terminal is a plain button beside it in the strip', async () => {
    await render();
    const tablist = host.querySelector('[role="tablist"]');
    expect(tablist?.getAttribute('aria-label')).toBe('Left editor group tabs');
    const terminal = host.querySelector('[data-tabid="__terminal__"]');
    expect(terminal?.tagName).toBe('BUTTON');
    expect(terminal?.getAttribute('role')).toBeNull();
    expect(tablist?.contains(terminal ?? null)).toBe(false);
    expect(terminal?.parentElement?.classList.contains('tabbar')).toBe(true);
    expect(
      [...(tablist?.querySelectorAll('[data-tabid]') ?? [])].map((e) => e.getAttribute('role')),
    ).toEqual(['tab', 'tab']);
  });

  it('is a tablist only while it holds a doc tab, and keeps its element either way', async () => {
    await render(null, []);
    expect(host.querySelector('[role="tablist"]')).toBeNull();
    const empty = host.querySelector('.tabbar__tabs');
    expect(empty).not.toBeNull();
    expect(empty?.getAttribute('aria-label')).toBeNull();
  });

  it('marks the Terminal button pressed only while it is the shown tab', async () => {
    await render(null);
    const terminal = () => host.querySelector('[data-tabid="__terminal__"]');
    expect(terminal()?.getAttribute('type')).toBe('button');
    expect(terminal()?.getAttribute('aria-pressed')).toBe('true');
    await act(async () => root?.unmount());
    host.remove();
    await render('file:/w/a.ts');
    expect(terminal()?.getAttribute('type')).toBe('button');
    expect(terminal()?.getAttribute('aria-pressed')).toBe('false');
  });
});

describe('focus after closing a tab from the keyboard', () => {
  const three: OpenDoc[] = [
    ...docs,
    { id: 'file:/w/c.ts', kind: 'file', path: '/w/c.ts', title: 'c.ts', sessionId: 'S' },
  ];
  const tab = (name: string) =>
    host.querySelector<HTMLElement>(`[data-tabid="file:/w/${name}.ts"]`) as HTMLElement;
  const pressDelete = async (name: string) => {
    tab(name).focus();
    await act(async () => {
      tab(name).dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    });
  };

  it.each([
    ['b', 'the tab after it', 'c'],
    ['c', 'the tab before it when it was last', 'b'],
  ])('closing %s focuses %s', async (closed, _which, expected) => {
    const onClose = vi.fn(async () => true);
    await render(null, three, onClose);
    await pressDelete(closed);
    expect(onClose).toHaveBeenCalledWith(`file:/w/${closed}.ts`, true);
    expect(document.activeElement).toBe(tab(expected));
  });

  it('keeps focus on the tab when the close is cancelled', async () => {
    // The unsaved-changes dialog holds focus until it answers.
    await render(null, three, async () => {
      (document.activeElement as HTMLElement).blur();
      return false;
    });
    await pressDelete('b');
    expect(document.activeElement).toBe(tab('b'));
  });

  it('the shown agent’s mark has its state and adds nothing to the button’s name', async () => {
    await render(null, docs, () => {}, 'needs_you');
    const mark = host.querySelector('[data-tabid="__terminal__"] .live-mark');
    expect(mark?.getAttribute('data-state')).toBe('needs_you');
    expect(mark?.getAttribute('aria-hidden')).toBe('true');
  });
});
