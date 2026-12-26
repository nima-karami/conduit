// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { LocalFolders } from '../../../packages/client/dashboard/library/local-folders';
import { installUnclaimedDropGuard } from '../../../packages/client/drag-drop/unclaimed-drop-guard';
import type { LibraryUiState } from '../../../packages/workspace/contracts/library';

const state: LibraryUiState = {
  config: {
    rev: 1,
    collections: [{ id: 'c-11111111', name: 'Notes', sources: [] }],
    roleCollections: {},
  },
  sources: {},
};
const library = { get: async () => state };
vi.mock('../../../packages/client/bridge', () => ({
  getLibraryBridge: () => library,
  subscribe: () => () => {},
}));
vi.mock('../../../packages/client/messages/use-conduit-mcp', () => ({
  useConduitMcp: () => ({ state: null }),
}));

function dragOver(target: Element, types: string[]) {
  const event = new Event('dragover', { bubbles: true, cancelable: true });
  const dataTransfer = { types, dropEffect: 'none' };
  Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
  target.dispatchEvent(event);
  return { prevented: event.defaultPrevented, effect: dataTransfer.dropEffect };
}

it('claims native Files drags over the collection list and tree with the drop guard installed', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const uninstall = installUnclaimedDropGuard(window);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  try {
    await act(async () => root.render(<LocalFolders registerBack={vi.fn()} />));
    for (const selector of ['.library-sidebar', '.library-tree-scroll']) {
      const target = host.querySelector(selector);
      if (!target) throw new Error(`Missing Library drop target ${selector}`);
      await act(async () => {
        expect(dragOver(target, ['text/plain'])).toEqual({ prevented: false, effect: 'none' });
        expect(dragOver(target, ['Files'])).toEqual({ prevented: true, effect: 'copy' });
      });
    }
  } finally {
    await act(async () => root.unmount());
    host.remove();
    uninstall();
  }
});
