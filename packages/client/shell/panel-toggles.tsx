import type { McpUiState } from '@conduit/workspace/conduit-mcp/ui-types';
import type { RightPaneTab } from '@conduit/workspace/settings';
import { MessageSquare } from 'lucide-react';
import { type ReactNode, useId, useRef, useSyncExternalStore } from 'react';
import { IconBranch, IconDoc, IconWarning } from '../icons';
import { tabBadge } from '../messages/conduit-mcp-view-model';
import { useSlidingFill } from '../motion/sliding-fill';
import { getReviewNav, type ReviewNavModel, subscribeReviewNav } from '../review/review-nav-store';
import type { ChangesModel } from '../source-control/changes-view-model';
import { CHROME_STR } from './chrome-strings';
import { useWorkbenchChromeState } from './workbench-chrome-state';

/** The Changes toggle's count: review mode counts its navigator's files, otherwise the model's. */
export function changesBadgeCount(
  reviewMode: boolean,
  navModel: ReviewNavModel | null,
  changesModel: ChangesModel | undefined,
): number {
  if (reviewMode && navModel) return navModel.files.length;
  return changesModel?.kind === 'ready' ? changesModel.count : 0;
}

const VIEWS: readonly { id: RightPaneTab; icon: ReactNode }[] = [
  { id: 'files', icon: <IconDoc size={16} /> },
  { id: 'changes', icon: <IconBranch size={16} /> },
  { id: 'messages', icon: <MessageSquare size={16} aria-hidden /> },
];

interface Badge {
  count: number;
  urgent: boolean;
  text: string;
}

function ViewToggle({
  id,
  icon,
  badge,
}: {
  id: RightPaneTab;
  icon: ReactNode;
  badge: Badge | null;
}) {
  const chrome = useWorkbenchChromeState();
  const descId = useId();
  const pressed = chrome.rightOpen && chrome.rightTab === id;
  const label = CHROME_STR.view[id];
  return (
    <button
      type="button"
      className="topbar__toggle"
      data-right-view={id}
      aria-label={label}
      aria-pressed={pressed}
      aria-controls="right-pane"
      aria-describedby={badge ? descId : undefined}
      title={badge ? `${label} — ${badge.text}` : label}
      onClick={(event) => chrome.togglePanel(id, event.currentTarget)}
    >
      {icon}
      {badge && (
        <>
          <span
            className={`topbar__badge${badge.urgent ? ' topbar__badge--urgent' : ''}`}
            aria-hidden
          >
            {badge.urgent && <IconWarning size={10} />}
            {badge.count.toLocaleString()}
          </span>
          <span id={descId} className="sr-only">
            {badge.text}
          </span>
        </>
      )}
    </button>
  );
}

/** The right panel's views, on the panel's own rail (network plan S2.3). */
export function PanelToggles({
  changesModel,
  reviewMode = false,
  mcpState = null,
  unreadOutsideScope,
}: {
  changesModel?: ChangesModel;
  reviewMode?: boolean;
  mcpState?: McpUiState | null;
  unreadOutsideScope?: { count: number; urgent: number } | undefined;
}) {
  const navModel = useSyncExternalStore(subscribeReviewNav, getReviewNav, getReviewNav);
  const changesCount = changesBadgeCount(reviewMode, navModel, changesModel);
  const mcpBadge = mcpState ? tabBadge(mcpState, unreadOutsideScope) : null;
  const badges: Record<RightPaneTab, Badge | null> = {
    files: null,
    changes:
      changesCount > 0
        ? { count: changesCount, urgent: false, text: CHROME_STR.changesBadge(changesCount) }
        : null,
    messages: mcpBadge
      ? {
          count: mcpBadge.count,
          urgent: mcpBadge.urgent > 0,
          text: CHROME_STR.messagesBadge(mcpBadge.count, mcpBadge.urgent),
        }
      : null,
  };

  // Read here too, so the fill is looked for again when the open view changes.
  useWorkbenchChromeState();
  const group = useRef<HTMLDivElement>(null);
  useSlidingFill(group, '[aria-pressed="true"]');

  return (
    <div ref={group} className="topbar__toggles" role="group" aria-label={CHROME_STR.panelGroup}>
      {VIEWS.map((v) => (
        <ViewToggle key={v.id} id={v.id} icon={v.icon} badge={badges[v.id]} />
      ))}
    </div>
  );
}
