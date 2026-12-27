import { plural } from '@conduit/ui/count';
import { folderKey } from '@conduit/workspace/folder-key';
import type { ChangeDTO, RepoChanges } from '@conduit/workspace/protocol';
import { useRef, useState } from 'react';
import { ContextMenu, type MenuState } from '../components/context-menu';
import { EmptyState } from '../components/empty-state';
import { IconMore, IconRefresh } from '../icons';
import { Waiting } from '../loading/loading';
import {
  type BulkScope,
  buildBulkMenuItems,
  rowActionsFor,
} from '../source-control/changes-actions';
import { gitErrorText } from '../source-control/git-error-text';
import type { GitActionIntent } from '../source-control/git-intent';
import { HeaderDiffstat, headerStat, headerStatText } from '../source-control/lines-pending';
import { triggerMenu } from '../workbench/menu-position';
import { menuToggleIntent } from '../workbench/menu-toggle';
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
  refresh: 'Refresh changes',
  gitActions: 'Git actions',
  noMatch: 'No files match',
  emptyTitle: 'No changes',
  loading: 'Loading…',
  retry: 'Retry',
  staged: 'Staged',
  changes: 'Changes',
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
}: {
  model: ReviewNavModel | null;
  repoChanges: readonly RepoChanges[] | undefined;
  onAction: (intent: GitActionIntent) => Promise<void>;
  onRefresh?: () => void;
  /** Keeps the review's repo (spec 2026-09-23-mf-review §2.1 S2). */
  onReviewScope: (scope: ReviewScope, repoRoot?: string) => void;
}) {
  const [bulkMenu, setBulkMenu] = useState<MenuState | null>(null);
  const kebabRef = useRef<HTMLButtonElement | null>(null);
  const wasOpenRef = useRef(false);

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

  const openBulkMenu = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (menuToggleIntent(wasOpenRef.current) === 'close') {
      setBulkMenu(null);
      return;
    }
    if (model === null) return;
    const placement = triggerMenu(e.currentTarget.getBoundingClientRect());
    const { scope, staged, unstaged } = bulkScope(model, repoChanges ?? []);
    const items = buildBulkMenuItems(staged, unstaged, onAction, () => setBulkMenu(null), scope);
    setBulkMenu({ ...placement, items });
  };

  const count =
    model === null
      ? '…'
      : model.groups
        ? `${plural(files.length, 'change')} · ${plural(model.groups.length, 'repo')}`
        : working
          ? plural(files.length, 'change')
          : plural(files.length, 'file');
  const stat = headerStat(linesPending, totalAdd, totalDel);
  const statText = headerStatText(stat);

  const header = (
    <div className="changes__header">
      <span
        className="changes__header-summary"
        title={
          model !== null && files.length === 0
            ? undefined
            : statText
              ? `${count} ${statText}`
              : count
        }
      >
        {/* With no files the list below says so. */}
        {(model === null || files.length > 0) && (
          <>
            <span className="changes__header-count">{count}</span>
            {model !== null && <HeaderDiffstat stat={stat} />}
          </>
        )}
      </span>
      {model !== null && working && onRefresh && (
        <button
          type="button"
          className="iconbtn iconbtn--sm changes__refresh"
          title={STR.refresh}
          aria-label={STR.refresh}
          onClick={onRefresh}
        >
          <IconRefresh size={14} />
        </button>
      )}
      {model !== null && working && (
        <button
          ref={kebabRef}
          type="button"
          className="iconbtn iconbtn--sm changes__kebab"
          title={STR.gitActions}
          aria-label={STR.gitActions}
          aria-haspopup="menu"
          aria-expanded={bulkMenu !== null}
          onMouseDown={() => {
            wasOpenRef.current = bulkMenu !== null;
          }}
          onClick={openBulkMenu}
        >
          <IconMore size={15} />
        </button>
      )}
    </div>
  );

  if (model === null) return <div className="rnav">{header}</div>;

  const blocks: NavBlock[] = model.groups
    ? model.groups.map(groupBlock)
    : [{ sections: working ? stagedSections(files) : [{ id: 'unstaged', label: '', files }] }];

  const filtering = model.filter.trim() !== '';

  return (
    <div className="rnav">
      {header}
      {!working && <div className="rnav__caption">{reviewSourceLabel(source)}</div>}
      <div className="review__filter">
        <input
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
      {bulkMenu && (
        <ContextMenu menu={bulkMenu} onClose={() => setBulkMenu(null)} triggerRef={kebabRef} />
      )}
    </div>
  );
}
