// @vitest-environment jsdom
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ChangeDTO, WebviewToHost } from '../../workspace/protocol';
import type { RepoInfo } from '../../workspace/source-control/repo-scan';
import { ChangesView } from './changes-view';
import { changesModel } from './changes-view-model';

vi.mock('../settings/settings', () => ({
  useSettings: () => ({ settings: { iconPack: 'colored' } }),
}));
vi.mock('../bridge', async (orig) => ({
  ...(await orig<typeof import('../bridge')>()),
  isHosted: true,
  post: (_m: WebviewToHost) => {},
}));

const HOME = '/w/home';
const REF = '/w/ref';
const repos: RepoInfo[] = [
  { root: HOME, name: 'home', folder: HOME, tag: 'home' },
  { root: REF, name: 'ref', folder: REF, tag: 'attached' },
];
const change = (path: string, staged: boolean): ChangeDTO => ({
  path,
  kind: 'M',
  added: 4,
  removed: 2,
  staged,
});

let host: HTMLDivElement;
let slot: HTMLDivElement;
let root: Root | null = null;

type Props = ComponentProps<typeof ChangesView>;

async function render(over: Partial<Props> = {}) {
  const model = changesModel({
    session: { repos, roots: [REF], activeRepoRoot: HOME },
    repoChanges: repos.map((r) => ({
      root: r.root,
      name: r.name,
      tag: r.tag,
      changes: [change('src/a.ts', true), change('src/b.ts', false)],
      lines: true,
      refreshedAt: 1,
    })),
    view: 'all',
  });
  if (model.kind === 'no-session') throw new Error('no session');
  host = document.body.appendChild(document.createElement('div'));
  slot = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  const props: Props = {
    model,
    collapsedRepos: new Set(),
    activeTarget: null,
    reviewTitle: 'Review changes',
    onReview: vi.fn(),
    onRefresh: vi.fn(),
    onRetryRepo: vi.fn(),
    onSetView: vi.fn(),
    onOpenDiff: vi.fn(),
    onAction: vi.fn(async () => {}),
    onChangeContextMenu: vi.fn(),
    onRepoHeadContextMenu: vi.fn(),
    onRepoContext: vi.fn(),
    onPickActiveRepo: vi.fn(),
    onReviewScope: vi.fn(),
    renderChip: () => null,
    headSlot: slot,
    ...over,
  };
  await act(async () => root?.render(<ChangesView {...props} />));
  return props;
}

const click = (el: Element | null | undefined) =>
  act(async () => (el as HTMLElement | undefined)?.click());
const labels = () =>
  [...document.querySelectorAll('.ctxmenu [role^="menuitem"]')].map((e) => e.textContent?.trim());
const named = (within: ParentNode, name: string) =>
  within.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
const section = () => host.querySelector('.changes__section');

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
  document.body.innerHTML = '';
});

describe('the Changes head, in the panel’s title row', () => {
  it('holds the count, Filter, Review and Git actions, and none of it in the list', async () => {
    await render();
    expect(slot.querySelector('.changes__header-count')?.textContent).toBe('4 changes · 2 repos');
    for (const name of ['Filter', 'Review changes', 'Git actions'])
      expect(named(slot, name), name).not.toBeNull();
    expect(host.querySelector('.changes__header')).toBeNull();
  });

  it('Filter picks which repos are listed, and Git actions also reads them again', async () => {
    const props = await render();
    await click(named(slot, 'Filter'));
    expect(labels()).toEqual(['All repos', 'Active repo']);
    await click(document.querySelectorAll('.ctxmenu [role^="menuitem"]')[1]);
    expect(props.onSetView).toHaveBeenCalledWith('active');
    await click(named(slot, 'Git actions'));
    expect(labels()).toEqual([
      'Stage all',
      'Unstage all',
      'Stash changes',
      'Pop stash',
      'Discard all changes',
      'Refresh changes',
    ]);
    await click([...document.querySelectorAll('.ctxmenu [role="menuitem"]')].at(-1));
    expect(props.onRefresh).toHaveBeenCalled();
  });

  it('Review is pressed while Review is shown, and pressing again closes it', async () => {
    const onCloseReview = vi.fn();
    const props = await render({ reviewing: true, onCloseReview });
    const review = named(slot, 'Review changes');
    expect(review?.getAttribute('aria-pressed')).toBe('true');
    await click(review);
    expect(onCloseReview).toHaveBeenCalled();
    expect(props.onReview).not.toHaveBeenCalled();
  });
});

describe('a section of one repo', () => {
  it('names its count, folds, reviews its side and unstages the lot', async () => {
    const props = await render();
    expect(section()?.textContent).toBe('Staged1');
    await click(named(host, 'Review staged'));
    expect(props.onReviewScope).toHaveBeenCalledWith('staged', HOME);
    await click(named(host, 'Unstage all'));
    expect(props.onAction).toHaveBeenCalledWith({ op: 'unstageAll', repoRoot: HOME });
    const before = host.querySelectorAll('.change').length;
    await click(named(host, 'Collapse Staged'));
    expect(host.querySelectorAll('.change')).toHaveLength(before - 1);
    expect(named(host, 'Expand Staged')?.getAttribute('aria-expanded')).toBe('false');
  });
});

describe('a change row', () => {
  it('draws its status letter and offers its actions as named icons', async () => {
    const props = await render();
    const rows = host.querySelectorAll('.change');
    expect(rows[0].querySelector('.change__kind--M')?.textContent).toBe('M');
    expect(named(rows[0], 'Unstage this file')).not.toBeNull();
    expect(named(rows[1], 'Stage this file')).not.toBeNull();
    expect(named(rows[1], 'Discard changes')).not.toBeNull();
    await click(named(rows[1], 'More for b.ts'));
    expect(props.onChangeContextMenu).toHaveBeenCalledWith(
      expect.anything(),
      'src/b.ts',
      HOME,
      'unstaged',
    );
    expect(props.onOpenDiff).not.toHaveBeenCalled();
  });
});

describe('a repo heading', () => {
  it('has a menu button, no glyph and no tag, and says that it is attached', async () => {
    const props = await render();
    const heads = host.querySelectorAll('.repo-head');
    expect(heads[1].getAttribute('aria-label')).toBe('ref, Attached');
    expect(heads[1].getAttribute('title')).toBe(`Attached: ${REF}`);
    expect(host.querySelector('.repo-head__glyph, .repo-head__tag')).toBeNull();
    await click(named(heads[1], 'Repository actions for ref'));
    expect(props.onRepoHeadContextMenu).toHaveBeenCalledWith(expect.anything(), REF);
  });
});
