// @vitest-environment jsdom
// A last line with no newline is its own input to Review's hunk split; the bytes it produces
// are held by test/integration/desktop/git-actions-integration.test.ts, this holds what Review offers.
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ConfirmState } from '../../client/components/confirm-dialog';
import { createHunkActionHost } from '../../client/review/hunk-action-host';
import { setHunkActionHost } from '../../client/review/hunk-actions';
import { ReviewView } from '../../client/review/review-view';
import { SettingsProvider } from '../../client/settings/settings';
import type { RepoChanges } from '../protocol';
import type { RepoInfo } from '../source-control/repo-scan';
import type { GitActionRequest, GitActionResult } from './git-actions';

const requests = vi.hoisted(() => [] as GitActionRequest[]);
vi.mock('../../client/bridge', async (original) => ({
  ...(await original<typeof import('../../client/bridge')>()),
  gitAction: (req: GitActionRequest) => {
    requests.push(req);
    return new Promise<GitActionResult>(() => {});
  },
}));

const REPO = '/r';
const FILE = `${REPO}/noeof.txt`;
let root: Root | null = null;
let host: HTMLDivElement;
let dialog: ConfirmState | undefined;

function Harness({ head, work }: { head: string; work: string }) {
  const repos = [{ root: REPO, name: '.', folder: REPO, tag: 'home' }] as RepoInfo[];
  const repoChanges: RepoChanges[] = [
    {
      root: REPO,
      name: '.',
      tag: 'home',
      changes: [{ path: 'noeof.txt', added: 1, removed: 1, kind: 'M', staged: false }],
      lines: true,
      refreshedAt: 1,
    },
  ];
  useEffect(() =>
    setHunkActionHost(
      createHunkActionHost({
        repos,
        fallbackRoot: REPO,
        repoChanges,
        showConfirm: (state) => {
          dialog = state;
        },
        refreshChanges: () => {},
        setDiffs: () => {},
        rereadOpenDiffs: () => {},
      }),
    ),
  );
  return (
    <SettingsProvider>
      <ReviewView
        reviewRepos={repos}
        repoChanges={repoChanges}
        repoGit={undefined}
        fallbackRoot={REPO}
        home={REPO}
        diffs={new Map([[FILE, { path: FILE, head, work, binary: false }]])}
        onRequestDiff={() => {}}
        onJumpToHunk={() => {}}
        onClose={() => {}}
        source={{ kind: 'working' }}
        onSetSource={() => {}}
        onOpenCompare={() => {}}
        paneTab="changes"
        explorerCollapsed={false}
        onTogglePanel={() => {}}
        onShowChanges={() => {}}
      />
    </SettingsProvider>
  );
}

beforeEach(() => {
  requests.length = 0;
  dialog = undefined;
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
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(100);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([
  ['an edited last line', 'alpha\nbeta\ngamma', 'alpha\nbeta\nGAMMA', { new: [3, 3], old: [3, 3] }],
  [
    'an added last line',
    'alpha\nbeta\ngamma',
    'alpha\nbeta\ngamma\ndelta',
    { new: [4, 4], old: [4, 3] },
  ],
])(
  'Review offers Discard on %s with no newline after it, over its own lines',
  async (_, head, work, range) => {
    await act(async () => root?.render(<Harness head={head} work={work} />));
    const hunks = host.querySelectorAll('.rcard .rhunk');
    expect(hunks).toHaveLength(1);
    const discard = [...hunks[0].querySelectorAll<HTMLButtonElement>('.rhunk__act')].find(
      (b) => b.textContent?.trim() === 'Discard',
    );
    expect(discard?.disabled).toBe(false);
    await act(async () => discard?.click());
    await act(async () => dialog?.onConfirm());
    expect(requests).toEqual([
      expect.objectContaining({ op: 'discardHunk', root: REPO, path: 'noeof.txt', range }),
    ]);
  },
);
