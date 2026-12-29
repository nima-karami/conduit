// @vitest-environment jsdom
import type { HostToWebview } from '@conduit/workspace/protocol';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

const heard = vi.hoisted(() => new Set<(message: HostToWebview) => void>());
vi.mock('../bridge', () => ({
  post: () => {},
  subscribe(cb: (message: HostToWebview) => void) {
    heard.add(cb);
    return () => heard.delete(cb);
  },
}));

import { BranchSwitcherList } from './branch-switcher-menu';

it('Enter takes the branch that was chosen, also when the list came again with another one', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // The loading icon asks whether motion is allowed.
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  Element.prototype.scrollIntoView ??= () => {};
  const onSelect = vi.fn();
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <BranchSwitcherList
        sessionId="s"
        repoRoot="/r"
        switchable
        switching={false}
        onSelect={onSelect}
        onArrowUpFromFilter={() => {}}
      />,
    ),
  );
  const list = (...branches: string[]) =>
    act(async () => {
      for (const cb of heard)
        cb({
          type: 'git:refsResult',
          sessionId: 's',
          repoRoot: '/r',
          branches,
          current: 'main',
          remotes: [],
          tags: [],
        });
    });
  const press = (key: string) =>
    act(async () => {
      host
        .querySelector('input')
        ?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    });
  await list('main', 'b', 'c');
  await press('ArrowDown');
  await list('main', 'a', 'b', 'c');
  await press('Enter');
  expect(onSelect).toHaveBeenCalledExactlyOnceWith('c');
  await act(async () => root.unmount());
});
