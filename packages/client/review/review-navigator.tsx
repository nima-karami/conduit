import { plural } from '@conduit/ui/count';
import { folderKey } from '@conduit/workspace/folder-key';
import type { ChangeDTO, RepoChanges } from '@conduit/workspace/protocol';
import { Funnel } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { EmptyState } from '../components/empty-state';
import { useMenuButton } from '../components/menu-button';
import { IconMore, IconReview } from '../icons';
import { Waiting } from '../loading/loading';
import { inHead } from '../shell/in-head';
import {
  type BulkScope,
  buildBulkMenuItems,
  rowActionsFor,
} from '../source-control/changes-actions';
import { gitErrorText } from '../source-control/git-error-text';
import type { GitActionIntent } from '../source-control/git-intent';
import { HeaderTotals, headerStat } from '../source-control/lines-pending';
import { rowActionIcon } from '../source-control/row-action-icons';
import { reviewSourceLabel } from './review-commit';
import { type NavBlock, type NavSection, ReviewFileNav } from './review-file-nav';
import type { ReviewNavGroup, ReviewNavModel } from './review-nav-store';
import {
  emptyTreeRead,
  findRepo,
  type ReviewFile,
  repoDisplayPath,
  reviewBulkChanges,
  reviewBulkTargets,
} from './review-repos';
import type { ReviewScope } from './review-scope';

const STR = {
  filter: 'Filter files',
  review: 'Review changes',
  refresh: 'Refresh changes',
  gitActions: 'Git actions',
  noMatch: 'No files match',
  emptyTitle: 'No changes',
  loading: 'Loading…',
  retry: 'Retry',
  staged: 'Staged',
  changes: 'Not staged',
  perRepoFirst: 'Pick one repo first',
};

function stagedSections(files: readonly ReviewFile[]): NavSection[] {
  const staged = files.filter((f) => f.staged);
  const unstaged = files.filter((f) => !f.staged);
  const sections: NavSection[] = [];
  if (staged.length > 0) sections.push({ id: 'staged', label: STR.staged, files: staged });
  if (unstaged.length > 0) sections.push({ id: 'unstaged', label: STR.changes, files: unstaged });
  return sections;
}

/** A failed or unfinished read is not a clean tree. */
function EmptyNavigator({
  repoChanges,
  onRetry,
}: {
  repoChanges: readonly RepoChanges[] | undefined;
  onRetry?: () => void;
}) {
  const read = emptyTreeRead(repoChanges);
  if (read.state === 'loading') return <Waiting kind="changes" label={STR.loading} room={160} />;
  if (read.state === 'clean') return <EmptyState title={STR.emptyTitle} />;
  return (
    <EmptyState
      title={gitErrorText(read.failure)}
      role="alert"
      action={
        onRetry && (
          <button type="button" className="btn btn--sm" onClick={onRetry}>
            {STR.retry}
          </button>
        )
      }
    />
  );
}

/** Spec 2026-09-23-mf-review §13 D6: a group's sub-labels only when it has both kinds. */
function groupBlock(g: ReviewNavGroup): NavBlock {
  const sections = stagedSections(g.files);
  return {
    group: {
      root: g.root,
      name: g.name,
      title: repoDisplayPath(g),
      reviewed: g.reviewed,
      total: g.files.length,
    },
    sections:
      sections.length > 1 ? sections : sections.map((section) => ({ ...section, label: '' })),
  };
}

function bulkScope(
  model: ReviewNavModel,
  repoChanges: readonly RepoChanges[],
): { scope: BulkScope; staged: ChangeDTO[]; unstaged: ChangeDTO[] } {
  if (model.repoRoot === null) {
    return {
      scope: {
        kind: 'all',
        stage: reviewBulkTargets(repoChanges, false),
        unstage: reviewBulkTargets(repoChanges, true),
        perRepoTitle: STR.perRepoFirst,
      },
      staged: [],
      unstaged: [],
    };
  }
  const changes = reviewBulkChanges(findRepo(repoChanges, model.repoRoot)?.changes ?? []);
  return {
    scope: { kind: 'repo', repoRoot: model.repoRoot, exact: true },
    staged: changes.filter((c) => c.staged),
    unstaged: changes.filter((c) => !c.staged),
  };
}

/**
 * The Changes tab's body while review mode is on: the same file list the Review view drives,
 * with the status list's header, kebab and row actions. Fed entirely by the review-nav store,
 * so the pane never reaches into the Review view (plan Architecture, seam 1).
 */
export function ReviewNavigator({
  model,
  repoChanges,
  onAction,
  onRefresh,
  onReviewScope,
  headSlot,
  reviewTitle = STR.review,
  onCloseReview,
}: {
  model: ReviewNavModel | null;
  repoChanges: readonly RepoChanges[] | undefined;
  onAction: (intent: GitActionIntent) => Promise<void>;
  onRefresh?: () => void;
  /** Keeps the review's repo (spec 2026-09-23-mf-review §2.1 S2). */
  onReviewScope: (scope: ReviewScope, repoRoot?: string) => void;
  /** The panel's title row, which holds the summary and the controls (`inHead`). */
  headSlot?: HTMLElement | null;
  reviewTitle?: string;
  onCloseReview?: () => void;
}) {
  const [filterOpen, setFilterOpen] = useState(false);
  const filterRef = useRef<HTMLInputElement>(null);
  // A filter that is already narrowing the list is never out of sight.
  const filterShown = model !== null && (filterOpen || model.filter !== '');
  useLayoutEffect(() => {
    if (filterOpen) filterRef.current?.focus();
  }, [filterOpen]);

  const source = model?.source;
  const working = source === undefined || source.kind === 'working';
  const files = model?.files ?? [];
  const totalAdd = files.reduce((a, c) => a + c.added, 0);
  const totalDel = files.reduce((a, c) => a + c.removed, 0);
  // A commit source's counts come with its diff; only the working tree's arrive lines:false first.
  const linesPendingRoots = new Set(
    working ? (repoChanges ?? []).filter((r) => !r.lines).map((r) => folderKey(r.root)) : [],
  );
  const linesPending = files.some((f) => linesPendingRoots.has(folderKey(f.repoRoot)));

  const gitMenu = useMenuButton(() => {
    if (model === null) return [];
    const { scope, staged, unstaged } = bulkScope(model, repoChanges ?? []);
    const bulk = buildBulkMenuItems(staged, unstaged, onAction, () => {}, scope);
    return onRefresh
      ? [...bulk, { label: STR.refresh, separatorBefore: true, onClick: onRefresh }]
      : bulk;
  });

  const count = model?.groups
    ? `${plural(files.length, 'change')} · ${plural(model.groups.length, 'repo')}`
    : plural(files.length, working ? 'change' : 'file');
  const stat = headerStat(linesPending, totalAdd, totalDel);

  const header = inHead(
    headSlot,
    <div className="changes__header">
      {/* With no files the list below says so. */}
      {files.length > 0 ? (
        <HeaderTotals words={count} stat={stat} />
      ) : (
        <span className="changes__header-summary" />
      )}
      <span className="changes__tools">
        <button
          type="button"
          className="iconbtn iconbtn--sm changes__filter"
          title={STR.filter}
          aria-label={STR.filter}
          aria-pressed={filterShown}
          disabled={model === null}
          onClick={() => {
            if (filterShown) model?.onFilter('');
            setFilterOpen(!filterShown);
          }}
        >
          <Funnel size={14} aria-hidden />
        </button>
        <button
          type="button"
          className="iconbtn iconbtn--sm changes__review"
          title={reviewTitle}
          aria-label={STR.review}
          aria-pressed
          onClick={onCloseReview}
        >
          <IconReview size={15} />
        </button>
        {model !== null && working && (
          <button
            {...gitMenu.pressed}
            type="button"
            className="iconbtn iconbtn--sm changes__kebab"
            title={STR.gitActions}
            aria-label={STR.gitActions}
          >
            <IconMore size={15} />
          </button>
        )}
      </span>
      {gitMenu.menu}
    </div>,
  );

  if (model === null)
    return (
      <div className="rnav">
        {header}
        <Waiting kind="changes" label={STR.loading} room={160} />
      </div>
    );

  const blocks: NavBlock[] = model.groups
    ? model.groups.map(groupBlock)
    : [{ sections: working ? stagedSections(files) : [{ id: 'unstaged', label: '', files }] }];

  const filtering = model.filter.trim() !== '';

  return (
    <div className="rnav">
      {header}
      {!working && <div className="rnav__caption">{reviewSourceLabel(source)}</div>}
      {filterShown && (
        <div className="review__filter">
          <input
            ref={filterRef}
            className="review__filterinput"
            type="text"
            placeholder={STR.filter}
            aria-label={STR.filter}
            value={model.filter}
            onChange={(e) => model.onFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Escape' || model.filter === '') return;
              // Clearing the field IS this Esc; stop it before Review's chain reads it as
              // "close search / close Review".
              e.preventDefault();
              e.stopPropagation();
              model.onFilter('');
            }}
          />
          {filtering && (
            <span className="review__filtercount" aria-live="polite">
              {files.length} of {model.totalCount}
            </span>
          )}
        </div>
      )}
      {files.length === 0 ? (
        !filtering ? (
          // A commit or comparison says why it lists nothing in Review itself.
          working && <EmptyNavigator repoChanges={repoChanges} onRetry={onRefresh} />
        ) : (
          <div className="rnav__nomatch">{STR.noMatch}</div>
        )
      ) : (
        <ReviewFileNav
          blocks={blocks}
          activeKey={model.activeKey}
          reviewed={model.reviewed}
          canMark={model.canMark}
          onPick={model.onPick}
          onToggleReviewed={model.onToggleReviewed}
          rowActions={working ? rowActionsFor : undefined}
          onAction={working ? onAction : undefined}
          onSectionReview={
            working
              ? (scope) =>
                  onReviewScope(scope, source?.kind === 'working' ? source.repoRoot : undefined)
              : undefined
          }
          linesPendingRoots={linesPendingRoots}
          showReviewed={source?.kind !== 'patch'}
        />
      )}
    </div>
  );
}
