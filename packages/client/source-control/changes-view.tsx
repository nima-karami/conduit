import { folderKey } from '@conduit/workspace/folder-key';
import { countNoun } from '@conduit/workspace/menu-selection';
import type { ChangeDTO, DiffTabScope } from '@conduit/workspace/protocol';
import type { RepoInfo } from '@conduit/workspace/repo-scan';
import type { ChangesViewMode } from '@conduit/workspace/settings';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { ActiveTarget } from '../active-target';
import { ContextMenu, type MenuItem, type MenuState } from '../components/context-menu';
import { EmptyState } from '../components/empty-state';
import type { OpenMode } from '../editor/docs';
import { stampFileDrag } from '../files/file-drag-data';
import { FileTypeIcon } from '../files/file-icons';
import { joinPath } from '../files/file-tree';
import { TreeChevronSpacer } from '../files/tree-chevron';
import { IconMore, IconRefresh } from '../icons';
import { type RowArrival, useArrivingRows } from '../loading/arriving-rows';
import { LevelWater } from '../loading/level-water';
import { Awaited, IconWorking } from '../loading/loading';
import { middleClickProps } from '../middle-click';
import { liftGhost } from '../motion/drag-ghost';
import { useSlidingFill } from '../motion/sliding-fill';
import { type Group, useUnfolding } from '../motion/unfolding';
import { relativeTime } from '../relative-time';
import { useSettings } from '../settings/settings';
import { triggerMenu } from '../workbench/menu-position';
import { menuToggleIntent } from '../workbench/menu-toggle';
import { highlightedChange, highlightId } from './change-highlight';
import { type BulkScope, buildBulkMenuItems, rowActionsFor } from './changes-actions';
import type { ChangesModel, RepoHeadModel } from './changes-view-model';
import { changeRowTooltip, diffScopeForChange } from './diff-tab-scope';
import { gitErrorText } from './git-error-text';
import type { GitActionIntent } from './git-intent';
import { HeaderDiffstat, headerStat, headerStatText, LinesPending } from './lines-pending';
import { repoLabel, repoSub } from './repo-display';
import { RepoHead } from './repo-head';
import '../components/loading-places.css';

/** A repository folds its list, and those below ride. */
const REPOS: Group = {
  blocks: '.repo-head, .repo-head__list',
  lines:
    '.repo-head__list .change, .repo-head__list [class^="changes__section"], .repo-head__list [class^="repo-head__"]',
  chevron: '.repo-head__chev .treechev',
};

const STR = {
  loading: 'Loading…',
  noChanges: 'No changes',
  changes: (n: number) => countNoun(n, 'change', 'changes'),
  repos: (n: number) => countNoun(n, 'repo', 'repos'),
  review: 'Review',
  reviewName: 'Review changes',
  refresh: 'Refresh changes',
  actions: 'Git actions',
  viewAll: 'All repos',
  viewActive: 'Active repo',
  staged: 'Staged',
  unstaged: 'Changes',
  noRepos: 'No git repos',
  retry: 'Retry',
  updating: 'Updating…',
  lastRead: (ago: string) => `last read ${ago}`,
} as const;

/** A parked snapshot is being re-read; its age is worth saying only once it is no longer fresh
 *  (engine runtime QA1). */
export function staleRowText(refreshedAt: number, now: number): string {
  return now - refreshedAt >= 60_000
    ? `${STR.updating} · ${STR.lastRead(relativeTime(refreshedAt, now))}`
    : STR.updating;
}

export interface ChangesViewProps {
  model: Exclude<ChangesModel, { kind: 'no-session' }>;
  /** Collapsed repos, keyed by folderKey(root). Owned and mutated in place so it outlives this
   *  view (RightPane holds it, like FolderUiCache). */
  collapsedRepos: Set<string>;
  activeTarget: ActiveTarget | null;
  /** `Review changes (<combo>)`. */
  reviewTitle: string;
  onReview: () => void;
  onRefresh: () => void;
  onRetryRepo: (root: string) => void;
  onSetView: (view: ChangesViewMode) => void;
  onOpenDiff: (
    repoRoot: string,
    relPath: string,
    diffScope: DiffTabScope | undefined,
    mode?: OpenMode,
  ) => void;
  onAction: (intent: GitActionIntent) => Promise<void>;
  onChangeContextMenu: (e: React.MouseEvent, relPath: string, repoRoot: string) => void;
  onRepoHeadContextMenu: (e: React.MouseEvent | React.KeyboardEvent, repoRoot: string) => void;
  onRepoContext: (repoRoot: string) => void;
  onPickActiveRepo: (root: string | null) => void;
  renderChip: (repo: RepoInfo, headName: string) => React.ReactNode;
  /** The branch is offered elsewhere, so the session's one home repo needs no head. */
  bareRepo?: boolean;
}

function ChangeRow({
  arrives,
  change,
  repoRoot,
  lines,
  active,
  solo,
  named,
  onOpenDiff,
  onAction,
  onChangeContextMenu,
  onRepoContext,
}: {
  arrives: RowArrival;
  change: ChangeDTO;
  repoRoot: string;
  lines: boolean;
  active: boolean;
  /** No repo head above, so no chevron column to line up with. */
  solo: boolean;
  /** No other row has this file name, so the folder need not be drawn. */
  named: boolean;
  onOpenDiff: ChangesViewProps['onOpenDiff'];
  onAction: ChangesViewProps['onAction'];
  onChangeContextMenu: ChangesViewProps['onChangeContextMenu'];
  onRepoContext: ChangesViewProps['onRepoContext'];
}) {
  const { settings } = useSettings();
  const parts = change.path.split('/');
  const file = parts.pop() ?? change.path;
  const dir = parts.join('/');
  const actions = rowActionsFor(change);
  const open = (mode?: OpenMode) => {
    onRepoContext(repoRoot);
    onOpenDiff(repoRoot, change.path, diffScopeForChange(change), mode);
  };
  return (
    <div
      className={`${active ? 'change change--active' : 'change'} ${arrives.className}`}
      style={arrives.style}
      aria-current={active ? 'true' : undefined}
      onClick={() => open()}
      {...middleClickProps(() => open('background'))}
      onContextMenu={(e) => onChangeContextMenu(e, change.path, repoRoot)}
      title={changeRowTooltip(change)}
      // A deleted file has nothing on disk to hand out.
      draggable={change.kind !== 'D'}
      onDragStart={(e) => {
        stampFileDrag(e.dataTransfer, joinPath(repoRoot, change.path), {
          download: true,
          terminal: true,
        });
        e.dataTransfer.effectAllowed = 'copy';
        liftGhost(e, e.currentTarget);
      }}
    >
      {!solo && <TreeChevronSpacer />}
      <FileTypeIcon name={file} pack={settings.iconPack} className="change__icon" />
      <span className={`change__path${named ? ' change__path--named' : ''}`}>
        {dir && <span className="change__dir">{dir}/</span>}
        <span className="change__file">{file}</span>
      </span>
      {/* Modified and added are told by the figures; the letter stays for a screen reader. */}
      <span
        className={
          change.kind === 'M' || change.kind === 'A'
            ? 'sr-only'
            : `change__kind change__kind--${change.kind}`
        }
      >
        {change.kind}
      </span>
      <span className="change__stat">
        {!lines && <LinesPending />}
        {lines && change.added > 0 && <span className="diffstat--add">+{change.added}</span>}
        {lines && change.removed > 0 && <span className="diffstat--del"> -{change.removed}</span>}
      </span>
      <span className="change__row-actions">
        {actions.map((a) => (
          <button
            key={a.op}
            type="button"
            className={`change__action ${a.danger ? 'change__action--danger' : ''}`}
            title={a.title}
            onClick={(e) => {
              e.stopPropagation();
              onRepoContext(repoRoot);
              void onAction({ op: a.op, path: change.path, repoRoot });
            }}
          >
            {a.label}
          </button>
        ))}
      </span>
    </div>
  );
}

function HeaderSummary({ model }: { model: ChangesViewProps['model'] }) {
  // A failed read says so in the list; the head claims nothing beside it.
  if (model.kind === 'ready' && model.count === 0 && model.heads.some((h) => h.error))
    return <span className="changes__header-summary" />;
  if (model.kind !== 'ready' || (model.loading && model.count === 0))
    return (
      <span className="changes__header-summary" title={STR.loading}>
        <IconWorking size={12} />
        <span className="changes__header-count">{STR.loading}</span>
      </span>
    );
  // The list below says why there is nothing to count.
  if (model.count === 0) return <span className="changes__header-summary" />;
  const repoPart =
    model.view === 'all' && model.repos.length >= 2 ? ` · ${STR.repos(model.repos.length)}` : '';
  const changes = STR.changes(model.count);
  const count = `${changes}${repoPart}`;
  const stat = headerStat(model.linesPending, model.added, model.removed);
  const statText = headerStatText(stat);
  return (
    <span className="changes__header-summary" title={statText ? `${count} ${statText}` : count}>
      <span className="changes__header-count">
        {changes}
        {repoPart && <span className="changes__header-repos">{repoPart}</span>}
      </span>
      <HeaderDiffstat stat={stat} />
    </span>
  );
}

export function ChangesView({
  model,
  collapsedRepos,
  activeTarget,
  reviewTitle,
  onReview,
  onRefresh,
  onRetryRepo,
  onSetView,
  onOpenDiff,
  onAction,
  onChangeContextMenu,
  onRepoHeadContextMenu,
  onRepoContext,
  onPickActiveRepo,
  renderChip,
  bareRepo = false,
}: ChangesViewProps) {
  const baseId = useId();
  const [bulkMenu, setBulkMenu] = useState<MenuState | null>(null);
  const [, setCollapseTick] = useState(0);
  const kebabRef = useRef<HTMLButtonElement | null>(null);
  const wasOpenRef = useRef(false);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  // Where focus goes once a view change has rendered: the control that caused it may have
  // unmounted with the old view (spec §10 "Focus after view changes").
  const focusAfterViewRef = useRef<'kebab' | 'first-chevron' | null>(null);
  const view = model.kind === 'ready' ? model.view : undefined;
  // A nested or attached repo's head is what says which folder this is.
  const solo =
    bareRepo && model.kind === 'ready' && model.repos.length === 1 && model.repos[0].tag === 'home';
  // Without its head a repo has nothing to open it again.
  const isRepoCollapsed = (head: RepoHeadModel) =>
    !solo &&
    model.kind === 'ready' &&
    model.view === 'all' &&
    collapsedRepos.has(folderKey(head.repo.root));
  const hl = highlightedChange(
    model.kind === 'ready' ? model.heads.filter((h) => !isRepoCollapsed(h)) : [],
    activeTarget,
  );
  const hlId = highlightId(hl);
  const awaited =
    model.kind === 'ready'
      ? model.heads.filter((h) => h.changes === undefined && !h.error && !isRepoCollapsed(h))
      : [];
  const arrival = useArrivingRows(awaited.map((h) => h.repo.root));
  const water = (waits: boolean) => <LevelWater share={waits ? 'rising' : undefined} />;
  useLayoutEffect(() => {
    const target = focusAfterViewRef.current;
    if (!target || view === undefined) return;
    focusAfterViewRef.current = null;
    if (target === 'kebab') kebabRef.current?.focus();
    else bodyRef.current?.querySelector<HTMLElement>('.repo-head__chev')?.focus();
  }, [view]);

  // Keyed on identity, not the row: a git refresh re-renders the same highlight and must not
  // pull the list back to it (changes-active-highlight spec §2 "Scroll-into-view").
  useLayoutEffect(() => {
    if (hlId === null) return;
    bodyRef.current
      ?.querySelector<HTMLElement>('.change[aria-current="true"]')
      ?.scrollIntoView({ block: 'nearest' });
  }, [hlId]);

  useSlidingFill(bodyRef, '.change--active');
  useUnfolding(bodyRef, [...collapsedRepos].join('\n'), REPOS);

  if (model.kind === 'no-repos') return <EmptyState title={STR.noRepos} />;

  if (model.kind === 'detecting')
    return (
      <div className="changes__header">
        <HeaderSummary model={model} />
      </div>
    );

  const setView = (next: ChangesViewMode, focus: 'kebab' | 'first-chevron') => {
    if (next === model.view) return;
    focusAfterViewRef.current = focus;
    onSetView(next);
  };

  const bulkScope = (): BulkScope =>
    model.view === 'all'
      ? {
          kind: 'all',
          stage: model.heads
            .filter((h) => h.unstaged.length > 0)
            .map((h) => ({ root: h.repo.root })),
          unstage: model.heads
            .filter((h) => h.staged.length > 0)
            .map((h) => ({ root: h.repo.root })),
        }
      : { kind: 'repo', repoRoot: model.activeRoot };

  const hasReviewButton = model.kind === 'ready' && model.count > 0;
  const openBulkMenu = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (menuToggleIntent(wasOpenRef.current) === 'close') {
      setBulkMenu(null);
      return;
    }
    const placement = triggerMenu(e.currentTarget.getBoundingClientRect());
    const close = () => setBulkMenu(null);
    const radio = (label: string, value: ChangesViewMode): MenuItem => ({
      label,
      radio: true,
      checked: model.view === value,
      onClick: () => setView(value, 'kebab'),
    });
    const staged = model.heads.flatMap((h) => h.staged);
    const unstaged = model.heads.flatMap((h) => h.unstaged);
    const [first, ...rest] = buildBulkMenuItems(
      staged,
      unstaged,
      (intent) => void onAction(intent),
      close,
      bulkScope(),
    );
    const items: MenuItem[] = [
      // Review also shows commits and comparisons, so it stays in reach without changes.
      ...(hasReviewButton ? [] : [{ label: STR.reviewName, onClick: onReview }]),
      radio(STR.viewAll, 'all'),
      radio(STR.viewActive, 'active'),
      ...(first ? [{ ...first, separatorBefore: true }] : []),
      ...rest,
    ];
    setBulkMenu({ ...placement, items });
  };

  const toggle = (root: string) => {
    const k = folderKey(root);
    if (collapsedRepos.has(k)) collapsedRepos.delete(k);
    else collapsedRepos.add(k);
    setCollapseTick((t) => t + 1);
  };

  const pickerRows = model.repos.map((r) => {
    const sub = repoSub(r);
    return {
      root: r.root,
      name: repoLabel(r, model.repos),
      tag: r.tag,
      ...(sub ? { sub } : {}),
      checked: model.pinned && folderKey(r.root) === folderKey(model.activeRoot),
    };
  });

  const rowsOf = (head: RepoHeadModel): React.ReactNode[] => {
    const root = head.repo.root;
    const notices = [
      ...(head.error
        ? [
            <div key="error" className="repo-head__error" role="alert">
              <span>{gitErrorText(head.error)}</span>
              <button type="button" className="btn btn--sm" onClick={() => onRetryRepo(root)}>
                {STR.retry}
              </button>
            </div>,
          ]
        : []),
      // A parked-dirty snapshot must not read as current (spec §3).
      ...(head.stale && head.refreshedAt
        ? [
            <div key="stale" className="repo-head__stale">
              {staleRowText(head.refreshedAt, Date.now())}
            </div>,
          ]
        : []),
    ];
    if (head.changes === undefined) return notices;
    if (head.changes.length === 0)
      // A failed read knows nothing about the tree.
      return model.allClean || head.error
        ? notices
        : [
            ...notices,
            <div key="clean" className="repo-head__empty">
              {STR.noChanges}
            </div>,
          ];
    const names = [...head.staged, ...head.unstaged].map((c) => c.path.split('/').pop());
    let place = 0;
    const next = () => arrival(root, place++);
    const section = (key: string, name: string) => {
      const arrives = next();
      return (
        <div key={key} className={`changes__section ${arrives.className}`} style={arrives.style}>
          <span>{name}</span>
        </div>
      );
    };
    const row = (c: ChangeDTO, side: 's' | 'u') => (
      <ChangeRow
        arrives={next()}
        key={`${side}:${c.path}`}
        change={c}
        repoRoot={root}
        lines={head.lines}
        solo={solo}
        named={
          names.indexOf(c.path.split('/').pop()) === names.lastIndexOf(c.path.split('/').pop())
        }
        active={
          hl !== null &&
          hl.root === root &&
          hl.side === (side === 's' ? 'staged' : 'unstaged') &&
          hl.path === c.path
        }
        onOpenDiff={onOpenDiff}
        onAction={onAction}
        onChangeContextMenu={onChangeContextMenu}
        onRepoContext={onRepoContext}
      />
    );
    return [
      ...notices,
      ...(head.staged.length > 0
        ? [section('staged', STR.staged), ...head.staged.map((c) => row(c, 's'))]
        : []),
      ...(head.unstaged.length > 0
        ? [
            // With nothing staged, every change is one list and needs no name.
            ...(head.staged.length > 0 ? [section('unstaged', STR.unstaged)] : []),
            ...head.unstaged.map((c) => row(c, 'u')),
          ]
        : []),
    ];
  };

  const soleRoot = solo ? model.heads[0]?.repo.root : undefined;
  return (
    <>
      <div
        className="changes__header"
        onContextMenu={
          soleRoot === undefined
            ? undefined
            : (e) => {
                e.preventDefault();
                onRepoHeadContextMenu(e, soleRoot);
              }
        }
        onKeyDown={
          soleRoot === undefined
            ? undefined
            : (e) => {
                if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return;
                e.preventDefault();
                onRepoHeadContextMenu(e, soleRoot);
              }
        }
      >
        {solo && water(awaited.length > 0)}
        <HeaderSummary model={model} />
        {hasReviewButton && (
          <button
            type="button"
            className="btn btn--primary btn--sm btn--pill changes__review"
            title={reviewTitle}
            aria-label={STR.reviewName}
            onClick={onReview}
          >
            {STR.review}
          </button>
        )}
        <div className="changes__tools">
          <button
            type="button"
            className="iconbtn iconbtn--sm changes__refresh"
            title={STR.refresh}
            aria-label={STR.refresh}
            onClick={onRefresh}
          >
            <IconRefresh size={14} />
          </button>
          <button
            ref={kebabRef}
            type="button"
            className="iconbtn iconbtn--sm changes__kebab"
            title={STR.actions}
            aria-label={STR.actions}
            aria-haspopup="menu"
            aria-expanded={bulkMenu !== null}
            onMouseDown={() => {
              wasOpenRef.current = bulkMenu !== null;
            }}
            onClick={openBulkMenu}
          >
            <IconMore size={15} />
          </button>
        </div>
      </div>
      <div ref={bodyRef} className="rightpane__scroll">
        {model.heads.flatMap((head, i) => {
          const root = head.repo.root;
          const listId = `${baseId}-repo-${i}`;
          const isCollapsed = isRepoCollapsed(head);
          const rows = rowsOf(head);
          const loading = head.changes === undefined && !head.error;
          const listShown = !isCollapsed && (rows.length > 0 || loading);
          return [
            solo ? null : (
              <RepoHead
                key={`head:${root}`}
                water={water(loading && !isCollapsed)}
                head={head}
                view={model.view}
                tag={head.repo.tag}
                collapsed={isCollapsed}
                listId={listShown ? listId : undefined}
                onToggle={() => toggle(root)}
                picker={
                  model.view === 'active' && model.repos.length >= 2
                    ? {
                        rows: pickerRows,
                        pinned: model.pinned,
                        onPick: onPickActiveRepo,
                        onShowAll: () => setView('all', 'first-chevron'),
                      }
                    : undefined
                }
                chip={renderChip(head.repo, head.label)}
                onActivate={() => onRepoContext(root)}
                onContextMenu={(e) => onRepoHeadContextMenu(e, root)}
              />
            ),
            ...(!listShown
              ? []
              : [
                  <div key={`list:${root}`} id={listId} className="repo-head__list">
                    <Awaited ready={!loading} label={STR.loading}>
                      {rows}
                    </Awaited>
                  </div>,
                ]),
          ];
        })}
        {model.allClean && <EmptyState title={STR.noChanges} />}
      </div>
      {bulkMenu && (
        <ContextMenu menu={bulkMenu} onClose={() => setBulkMenu(null)} triggerRef={kebabRef} />
      )}
    </>
  );
}
