import { canonicalPath } from '@conduit/workspace/canonical-path';
import {
  type CloseFilesOutcome,
  MAX_CLOSE_RESULTS,
  MAX_UI_FAILURE_CHARS,
  MAX_UNSAVED_PATHS,
  type McpReviewSource,
  type McpUiAction,
  type McpUiResult,
} from '@conduit/workspace/conduit-mcp/ui-types';
import type { CommitNode } from '@conduit/workspace/protocol';
import { useEffect, useRef } from 'react';
import { post, subscribe } from '../bridge';
import type { CloseStep } from '../editor/auto-save-policy';
import type { OpenDoc } from '../editor/docs';
import { log } from '../log';

// The renderer half of mcp:ui (spec 2026-10-30-conduit-mcp-app-control §2.3). The host has
// already applied policy, reach and routing; this only does what the matching UI action does,
// for the session it was told, and reports what happened.

export interface McpUiHandlers {
  hasSession(sessionId: string): boolean;
  dirtyPathsOf(sessionId: string): string[];
  kill(sessionId: string): void;
  closeFiles(sessionId: string, target: readonly string[] | 'all'): Promise<CloseFilesOutcome>;
  openReview(sessionId: string, source: McpReviewSource, focus?: boolean): void;
  openGitHistory(
    sessionId: string,
    repoRoot: string,
    commit: CommitNode | null,
    focus?: boolean,
  ): void;
  openUrl(sessionId: string, url: string, focus: boolean): void;
}

/** Every request is answered exactly once, a throw included: unanswered, the host can only
 *  report ui_timeout with the outcome unknown. */
async function handle(
  h: McpUiHandlers,
  requestId: string,
  sessionId: string,
  action: McpUiAction,
): Promise<void> {
  let answered = false;
  const answer = (result: McpUiResult) => {
    answered = true;
    post({ type: 'mcp:uiResult', requestId, result });
  };
  try {
    await perform(h, sessionId, action, answer);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (answered) {
      log.error('mcp-ui', `${action.kind} failed after answering`, { error: message });
      return;
    }
    answer({
      kind: 'failed',
      message: `${action.kind} failed: ${message}`.slice(0, MAX_UI_FAILURE_CHARS),
    });
  }
}

async function perform(
  h: McpUiHandlers,
  sessionId: string,
  action: McpUiAction,
  answer: (result: McpUiResult) => void,
): Promise<void> {
  if (!h.hasSession(action.kind === 'closeSession' ? action.target : sessionId)) {
    answer({ kind: 'unknownSession' });
    return;
  }
  switch (action.kind) {
    case 'closeSession': {
      const dirty = h.dirtyPathsOf(action.target);
      if (dirty.length > 0) {
        answer({
          kind: 'closeSession',
          ok: false,
          unsaved: dirty.slice(0, MAX_UNSAVED_PATHS),
        });
        return;
      }
      // The answer goes first: a session closing itself loses its MCP connection with the kill,
      // and the host only writes a reply it already holds (plan "SELF CLOSE").
      answer({ kind: 'closeSession', ok: true });
      h.kill(action.target);
      return;
    }
    case 'closeFiles':
      answer({ kind: 'closeFiles', ...(await h.closeFiles(sessionId, action.paths)) });
      return;
    case 'openReview':
      h.openReview(sessionId, action.source, action.focus !== false);
      break;
    case 'openGitHistory':
      h.openGitHistory(sessionId, action.repoRoot, action.commit, action.focus !== false);
      break;
    case 'openUrl':
      h.openUrl(sessionId, action.url, action.focus);
      break;
  }
  answer({ kind: 'opened' });
}

export function useMcpUi(h: McpUiHandlers): void {
  const ref = useRef(h);
  ref.current = h;
  useEffect(
    () =>
      subscribe((m) => {
        if (m.type === 'mcp:ui') void handle(ref.current, m.requestId, m.sessionId, m.action);
      }),
    [],
  );
}

export interface CloseFilesPlan {
  groups: { path: string; ids: string[] }[];
  notOpen: string[];
}

/** By requested path: the session's file and diff tabs of it. 'all': every tab of the session,
 *  grouped by its doc path (review, history and web tabs included). */
export function planCloseFiles(
  docs: readonly Pick<OpenDoc, 'id' | 'kind' | 'path' | 'sessionId'>[],
  sessionId: string,
  target: readonly string[] | 'all',
): CloseFilesPlan {
  const own = docs.filter((d) => d.sessionId === sessionId);
  if (target === 'all') {
    const byPath = new Map<string, string[]>();
    for (const d of own) byPath.set(d.path, [...(byPath.get(d.path) ?? []), d.id]);
    return { groups: [...byPath].map(([path, ids]) => ({ path, ids })), notOpen: [] };
  }
  const plan: CloseFilesPlan = { groups: [], notOpen: [] };
  const seen = new Set<string>();
  for (const path of target) {
    const key = canonicalPath(path);
    if (seen.has(key)) continue;
    seen.add(key);
    const ids = own
      .filter((d) => (d.kind === 'file' || d.kind === 'diff') && canonicalPath(d.path) === key)
      .map((d) => d.id);
    if (ids.length === 0) plan.notOpen.push(path);
    else plan.groups.push({ path, ids });
  }
  return plan;
}

export interface CloseFilesOps {
  kindOf(id: string): OpenDoc['kind'] | undefined;
  pathOf(id: string): string | undefined;
  isDirty(path: string): boolean;
  /** forceCloseDoc: closes everywhere, pushes the reopen stack. */
  forceClose(id: string): void;
  /** closeDoc's auto-save path without its confirm: where it ended, closed or wanting a prompt. */
  closeDirtyUnprompted(id: string): Promise<Exclude<CloseStep, { type: 'save' }>>;
}

/** Never prompts: a dirty file the auto-save policy won't save stays open and is reported. */
export async function runCloseFiles(
  plan: CloseFilesPlan,
  ops: CloseFilesOps,
): Promise<CloseFilesOutcome> {
  const closed: string[] = [];
  const skipped: CloseFilesOutcome['skipped'] = [];
  let truncated = false;
  const record = (into: () => void) => {
    if (closed.length + skipped.length < MAX_CLOSE_RESULTS) into();
    else truncated = true;
  };
  /** Paths reported closed, uncapped by MAX_CLOSE_RESULTS: a mid-run throw reports the real
   *  count, plus the path whose tab threw after its other tabs closed. A skipped path never
   *  counts, though its diff tabs closed. */
  let closedCount = 0;
  for (const group of plan.groups) {
    let kept = false;
    let closedAny = false;
    try {
      for (const id of group.ids) {
        // Read live per id: an awaited auto-save yields, and the user may close a planned tab
        // meanwhile; it is gone already, so closing it again would push a second reopen entry.
        const kind = ops.kindOf(id);
        if (kind === undefined) continue;
        const path = kind === 'file' ? ops.pathOf(id) : undefined;
        if (path !== undefined && ops.isDirty(path)) {
          if ((await ops.closeDirtyUnprompted(id)).type === 'prompt') kept = true;
          else closedAny = true;
        } else {
          ops.forceClose(id);
          closedAny = true;
        }
      }
    } catch (e) {
      // The paths already closed stay closed; the failure answer is the only place they surface.
      const message = e instanceof Error ? e.message : String(e);
      const count = closedCount + (closedAny && !kept ? 1 : 0);
      throw new Error(`stopped after closing ${count} of ${plan.groups.length} paths: ${message}`, {
        cause: e,
      });
    }
    if (kept) record(() => skipped.push({ path: group.path, reason: 'unsaved' }));
    else {
      closedCount++;
      record(() => closed.push(group.path));
    }
  }
  for (const path of plan.notOpen) record(() => skipped.push({ path, reason: 'not_open' }));
  return truncated ? { closed, skipped, truncated: true } : { closed, skipped };
}
