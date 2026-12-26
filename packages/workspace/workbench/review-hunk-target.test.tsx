// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfirmState } from '../../client/components/confirm-dialog';
import { createHunkActionHost } from '../../client/review/hunk-action-host';
import { setHunkActionHost } from '../../client/review/hunk-actions';
import { ReviewView } from '../../client/review/review-view';
import { SettingsProvider } from '../../client/settings/settings';
import type { FileDiffDTO, RepoChanges } from '../protocol';
import { contentHash } from '../review/review-marks';
import type { RepoInfo } from '../source-control/repo-scan';
import type { GitActionRequest, GitActionResult } from './git-actions';

const git = vi.hoisted(() => ({
  requests: [] as unknown[],
  settle: undefined as ((r: { ok: true }) => void) | undefined,
}));
vi.mock('../../client/bridge', async (original) => ({
  ...(await original<typeof import('../../client/bridge')>()),
  gitAction: (req: GitActionRequest) => {
    git.requests.push(req);
    return new Promise<GitActionResult>((resolve) => {
      git.settle = resolve;
    });
  },
}));

const source = { kind: 'working' } as const;
// The same file name in both repos: only the root tells them apart.
const fileIn = (root: string) => `${root}/same.txt`;
const diffOf = (root: string, work: string): FileDiffDTO => ({
  path: fileIn(root),
  head: 'one\ntwo\nthree\n',
  work,
  binary: false,
});

let root: Root | null = null;
let host: HTMLDivElement;
let dialog: ConfirmState | undefined;
let invalidated: string[];

/** App's part: the active repo's files and diffs, and the hunk host published from them. */
function Harness({ repo, work }: { repo: string; work: string }) {
  const repos = [{ root: repo, name: '.', folder: repo, tag: 'home' }] as RepoInfo[];
  const repoChanges: RepoChanges[] = [
    {
      root: repo,
      name: '.',
      tag: 'home',
      changes: [{ path: 'same.txt', added: 1, removed: 1, kind: 'M', staged: false }],
      lines: true,
      refreshedAt: 1,
    },
  ];
  useEffect(() =>
    setHunkActionHost(
      createHunkActionHost({
        repos,
        fallbackRoot: repo,
        repoChanges,
        showConfirm: (state) => {
          dialog = state;
        },
        refreshChanges: () => {},
        setDiffs: () => {},
        rereadOpenDiffs: (match) => {
          for (const r of ['/a', '/b'])
            if (match({ path: fileIn(r) } as Parameters<typeof match>[0])) invalidated.push(r);
        },
      }),
    ),
  );
  return (
    <SettingsProvider>
      <ReviewView
        reviewRepos={repos}
        repoChanges={repoChanges}
        repoGit={undefined}
        fallbackRoot={repo}
        home={repo}
        diffs={new Map([[fileIn(repo), diffOf(repo, work)]])}
        onRequestDiff={() => {}}
        onJumpToHunk={() => {}}
        onClose={() => {}}
        source={source}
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

const show = (repo: string, work: string) =>
  act(async () => root?.render(<Harness repo={repo} work={work} />));
const click = async (label: string) => {
  const button = [...host.querySelectorAll<HTMLButtonElement>('.rhunk__act')].find(
    (b) => b.textContent?.trim() === label,
  );
  if (!button) throw new Error(`no "${label}" button`);
  await act(async () => button.click());
};

beforeEach(() => {
  git.requests.length = 0;
  git.settle = undefined;
  dialog = undefined;
  invalidated = [];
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

const ORIGINAL = 'one\nTWO\nthree\n';
const asked = (op: string) => ({
  op,
  root: '/a',
  path: 'same.txt',
  expect: {
    head: contentHash(diffOf('/a', ORIGINAL).head),
    work: contentHash(ORIGINAL),
  },
});

describe('a hunk action in Review keeps the target it was asked for', () => {
  it('discards in the repo, file and diff the dialog was opened on', async () => {
    await show('/a', ORIGINAL);
    await click('Discard');
    expect(dialog).toBeDefined();
    await show('/a', 'one\nTWO again\nthree\nfour\n');
    await show('/b', 'other\ntwo\nthree\n');
    expect(git.requests).toEqual([]);
    await act(async () => dialog?.onConfirm());
    expect(git.requests).toEqual([expect.objectContaining(asked('discardHunk'))]);
    await act(async () => git.settle?.({ ok: true }));
    expect(invalidated).toEqual(['/a']);
  });

  it('refreshes the file it staged when the list changes while git runs', async () => {
    await show('/a', ORIGINAL);
    await click('Stage');
    expect(git.requests).toEqual([expect.objectContaining(asked('stageHunk'))]);
    await show('/b', 'other\ntwo\nthree\n');
    await act(async () => git.settle?.({ ok: true }));
    expect(invalidated).toEqual(['/a']);
  });

  it('uses the diff on screen when that changed before the click', async () => {
    await show('/a', ORIGINAL);
    const newer = 'one\nTWO again\nthree\nfour\n';
    await show('/a', newer);
    await click('Stage');
    expect(git.requests).toEqual([
      expect.objectContaining({
        root: '/a',
        expect: { head: asked('').expect.head, work: contentHash(newer) },
      }),
    ]);
  });
});
