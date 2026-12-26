// Bounded stack of recently-closed doc tabs, powering "reopen closed tab" (Mod+Shift+T).

import type { DiffTabScope } from '@conduit/workspace/protocol';
import {
  type GroupIndex,
  layoutOf,
  openTargetGroup,
  splitBehavior,
  tabGroupsOf,
} from './doc-groups';
import { type DocKind, type DocsState, idOf, type OpenDoc } from './docs';
import type { TabViewSnapshot } from './tab-view-state';

export const CLOSED_TAB_LIMIT = 10;

// review/git-history are singletons with their own entry points, and commit-diff needs a
// sha+file+pin the descriptor doesn't carry. file/diff/web reopen straight from their path.
export type ReopenableKind = Extract<DocKind, 'file' | 'diff' | 'web'>;

export interface ClosedTab {
  kind: ReopenableKind;
  path: string;
  sessionId: string;
  diffScope?: DiffTabScope;
  group?: GroupIndex;
  index?: number;
  preview?: boolean;
  sideBySide?: boolean;
  view?: TabViewSnapshot;
}

export function isReopenable(doc: Pick<OpenDoc, 'kind'>): doc is { kind: ReopenableKind } {
  return doc.kind === 'file' || doc.kind === 'diff' || doc.kind === 'web';
}

export function toClosedTab(
  doc: Pick<OpenDoc, 'kind' | 'path' | 'sessionId' | 'diffScope' | 'sideBySide'>,
  group?: GroupIndex,
  placement?: Pick<ClosedTab, 'index' | 'preview' | 'view'>,
): ClosedTab | null {
  if (!isReopenable(doc)) return null;
  return {
    kind: doc.kind,
    path: doc.path,
    sessionId: doc.sessionId,
    ...(doc.diffScope ? { diffScope: doc.diffScope } : {}),
    ...(group ? { group } : {}),
    ...(doc.sideBySide !== undefined ? { sideBySide: doc.sideBySide } : {}),
    ...placement,
  };
}

/** Push a closed tab, evicting the oldest once the cap is exceeded. */
export function pushClosedTab(stack: ClosedTab[], tab: ClosedTab): ClosedTab[] {
  const next = [...stack, tab];
  return next.length > CLOSED_TAB_LIMIT ? next.slice(next.length - CLOSED_TAB_LIMIT) : next;
}

export function nextReopenTarget(
  stack: ClosedTab[],
  state: DocsState,
  liveSessions: ReadonlySet<string>,
  fileExists: (path: string) => boolean,
) {
  for (let index = stack.length - 1; index >= 0; index--) {
    const tab = stack[index];
    if (!liveSessions.has(tab.sessionId)) continue;
    const group = tab.group ?? openTargetGroup(state, tab.sessionId);
    const id = idOf(tab, tab.path, tab.sessionId);
    const existing = state.docs.find((doc) => doc.id === id);
    if (
      existing &&
      (existing.sessionId !== tab.sessionId ||
        tabGroupsOf(state, id).includes(group) ||
        splitBehavior(tab.kind) === 'move')
    )
      continue;
    if (tab.kind === 'file' && !fileExists(tab.path)) continue;

    const tabIndex =
      tab.index ?? layoutOf(state, tab.sessionId).groups[group - 1]?.tabs.length ?? 0;
    return { target: { tab, id, group, tabIndex }, rest: stack.slice(0, index) };
  }
  return { target: null, rest: [] };
}
