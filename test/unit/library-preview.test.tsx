// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { LIBRARY_LIMITS } from '../../src/contracts/library';
import { LibraryPreview } from '../../webview/components/library-preview';

const preview = vi.hoisted(() => vi.fn());

vi.mock('../../webview/bridge', () => ({ libraryBridge: { preview } }));

it('bounds a directory and keeps one tab stop as focus moves through its rows', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const entries = Array.from({ length: LIBRARY_LIMITS.browsePage + 7 }, (_, i) => ({
    rel: `file-${i}.md`,
    kind: 'doc',
  }));
  preview.mockResolvedValueOnce({ ok: true, value: entries });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <LibraryPreview
          revision={1}
          collection={{
            id: 'c-12345678',
            name: 'Notes',
            sources: [
              { id: 's-12345678', name: 'Docs', kind: 'folder', path: '/docs', exclude: [] },
            ],
          }}
        />,
      ),
    );
    const nodes = host.querySelectorAll<HTMLButtonElement>('[role="treeitem"]');
    const tabStops = () => Array.from(nodes).filter((node) => node.tabIndex === 0);
    expect(nodes).toHaveLength(LIBRARY_LIMITS.browsePage + 1);
    expect(host.textContent).toContain('+7 more');
    expect(tabStops()).toEqual([nodes[0]]);
    await act(async () => {
      nodes[0].focus();
      nodes[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    expect(document.activeElement).toBe(nodes[1]);
    expect(tabStops()).toEqual([nodes[1]]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
