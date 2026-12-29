// @vitest-environment jsdom
import type { RepoChanges, RepoInfo } from '@conduit/workspace/protocol';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { SettingsProvider } from '../settings/settings';
import { ChangesView } from './changes-view';
import { changesModel } from './changes-view-model';

const repo: RepoInfo = { root: '/w', folder: '/w', name: 'w', tag: 'home' };
let root: Root;
let host: HTMLElement;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const noop = () => {};
async function show(repoChanges: RepoChanges[] | undefined) {
  const model = changesModel({
    session: { repos: [repo], roots: ['/w'] },
    repoChanges,
    view: 'all',
  });
  if (model.kind === 'no-session') throw Error('no session');
  await act(async () => {
    root.render(
      <SettingsProvider>
        <ChangesView
          model={model}
          collapsedRepos={new Set()}
          activeTarget={null}
          reviewTitle="Review changes"
          onReview={noop}
          onRefresh={noop}
          onRetryRepo={noop}
          onSetView={noop}
          onOpenDiff={noop}
          onAction={async () => {}}
          onChangeContextMenu={noop}
          onRepoHeadContextMenu={noop}
          onRepoContext={noop}
          onPickActiveRepo={noop}
          renderChip={() => null}
        />
      </SettingsProvider>,
    );
  });
}
const changes: RepoChanges[] = [
  {
    ...repo,
    changes: [{ path: 'a.ts', kind: 'M', staged: false, added: 1, removed: 0 }],
    lines: true,
    refreshedAt: 1,
  },
];

it('waits in the repository head, and the list then arrives', async () => {
  await show(undefined);
  expect(host.querySelector('.repo-head > .level-water:first-child')).not.toBeNull();
  await act(async () => {
    vi.advanceTimersByTime(600);
  });
  await show(changes);
  expect(host.querySelector('.change')?.classList).toContain('arriving-row');
  await act(async () => {
    vi.advanceTimersByTime(1000);
  });
  expect(host.querySelector('.arriving-row')).toBeNull();
  // A change that comes later moves nothing.
  await show([{ ...changes[0], changes: [] }]);
  await show(changes);
  expect(host.querySelector('.arriving-row')).toBeNull();
});
