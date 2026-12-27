import { adapterFor } from '@conduit/workspace/conduit-mcp/adapters';
import type { AgentCli } from '@conduit/workspace/conduit-mcp/install-types';
import type { McpNotConnected } from '@conduit/workspace/conduit-mcp/ui-types';
import { inputBoxPrompt } from '@conduit/workspace/input-box-rows';
import { rootsSigOf } from '@conduit/workspace/path-link-roots';
import type {
  FileContentDTO,
  FileDiffDTO,
  RepoChanges,
  RepoDTO,
  ServerUiState,
} from '@conduit/workspace/protocol';
import type { RepoInfo } from '@conduit/workspace/repo-scan';
import { effectiveDef } from '@conduit/workspace/session-command';
import { resolveSessionIcon } from '@conduit/workspace/session-icon';
import type { RightPaneTab } from '@conduit/workspace/settings';
import type { AgentDefinition, GitInfo, Session } from '@conduit/workspace/types';
import type { ReactNode } from 'react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useMarkStateOf } from '../agent-marks/use-mark-state';
import { AgentScopeBanner } from '../agent-setup/agent-scope-banner';
import { McpSetupBanner } from '../agent-setup/mcp-setup-banner';
import { CenterEmptyState, EmptyState } from '../components/empty-state';
import { MissingHomeState, StartRefusedState } from '../components/missing-home-state';
import { TrustPrompt } from '../components/trust-prompt';
import type { CenterLayout, GroupIndex, GroupView } from '../editor/doc-groups';
import { DocTabs } from '../editor/doc-tabs';
import { DocView } from '../editor/doc-view';
import { type OpenDoc, type OpenMode, type ReviewSource, requestIdOfPath } from '../editor/docs';
import { tabStateKey } from '../editor/editor-group-context';
import { EditorGroupPane } from '../editor/editor-group-pane';
import { EditorGroups } from '../editor/editor-groups';
import { useFileSaveStatuses } from '../editor/file-saves';
import { terminalTabFocusKey, useTerminalFocusTarget } from '../editor/focus-targets';
import { SPLIT_COPY } from '../editor/split-editor-copy';
import { IconClock, IconClose } from '../icons';
import { getTimerSnapshot, subscribeTimers, waitingCountFor } from '../messages/timer-store';
import { useSurface } from '../motion/surfaces';
import { RefusalChip, type RefusalChipData } from '../requests/refusal-chip';
import { RequestPopup } from '../requests/request-popup';
import { RequestTab } from '../requests/request-tab';
import { reviewRequestRoot } from '../review/review-repos';
import type { ReviewScope } from '../review/review-scope';
import { ReviewView } from '../review/review-view';
import { type RemoteOf, sessionRestrictions, unavailable } from '../sessions/session-access';
import type { SplitBarParts } from '../sessions/session-bar';
import { LiveSessionPill } from '../sessions/session-pill';
import { CommitDiffView } from '../source-control/commit-view';
import { CompareDialog } from '../source-control/compare-dialog';
import { diffTabKey } from '../source-control/diff-tab-scope';
import { GitHistoryView } from '../source-control/git-history-view';
import type { GitActionIntent } from '../source-control/git-intent';
import { historyRepoFor, orderRepos } from '../source-control/repo-display';
import { requestTerminalFocus } from '../terminal/terminal-bus';
import { TerminalPane } from '../terminal/terminal-pane';
import { nextRanPaneKeys, terminalPaneMounts } from '../terminal/terminal-pane-mounts';
import { WebView } from '../web/web-view';
import { showsCenterEmptyState } from './center-empty-state';
import type { DockHandlers } from './panel-frame';

/**
 * "A timed message is waiting" — on the surface the user is already looking at when they hit the
 * problem, with Relaunch right beside it (spec 2026-08-28-timed-messages §2 "Waiting").
 */
function WaitingLine({ sessionId, onOpen }: { sessionId: string; onOpen: () => void }) {
  const snap = useSyncExternalStore(subscribeTimers, getTimerSnapshot, getTimerSnapshot);
  const count = waitingCountFor(snap, sessionId);
  if (count === 0) return null;
  const label = `${count} timed message${count === 1 ? '' : 's'} waiting`;
  return (
    <button
      type="button"
      className="session-stale__waiting"
      aria-label={`${label} — open`}
      onClick={onOpen}
    >
      <IconClock size={12} />
      {`${label} — ${count === 1 ? 'it' : 'they'} will send when this session starts.`}
    </button>
  );
}

function ChooseAgent() {
  const place = useRef<HTMLDivElement>(null);
  useSurface(place, { id: 'choose-agent', layer: 'page', home: 'main', bare: true });
  return (
    <div ref={place} className="centerpane__bare">
      <EmptyState title="Choose an agent" variant="pane" />
    </div>
  );
}

export function CenterPane({
  sessions,
  hasDiscoverableAgents = false,
  refusalsBySession,
  onRefusalClick,
  agents,
  repos,
  activeId,
  layout,
  files,
  diffs,
  onFocusGroup,
  onSplitRight,
  onGroupStripContextMenu,
  editorSplitRatio,
  onSplitRatioCommit,
  onSelectDoc,
  onCloseDoc,
  onRelaunch,
  remoteOf,
  onOpenTimedMessages,
  renderSessionBar,
  phone = false,
  phoneTerminal = false,
  onTabContextMenu,
  onTerminalTabContextMenu,
  onReorderDoc,
  onPinDoc,
  onMoveTab,
  dock,
  splitId,
  onCloseSplit,
  onOpenFile,
  onOpenFileAt,
  onRevealFolder,
  onOpenCommitReview,
  onSearchAllFiles,
  onFindInFiles,
  onOpenAsSessionFromTerminal,
  openAsSessionHintFor,
  reviewRepos,
  reviewRepoChanges,
  reviewRepoGit,
  reviewFallbackRoot,
  home,
  onReviewRequestDiff,
  onJumpToHunk,
  onOpenReviewDiff,
  onReviewGitAction,
  onRetryReviewRepo,
  onCloseReview,
  onSetReviewSource,
  onNewSession,
  onOpenCommitFile,
  onRetargetHistory,
  onReviewCommit,
  onDocTitle,
  onOpenWeb,
  flashTab,
  paneTab,
  explorerCollapsed,
  onTogglePanel,
  onShowChanges,
  onClearSideBySide,
  onRetryDiff,
  onOpenFullDiff,
  mcpNotConnected,
  mcpEnabled,
  onOpenMcpSettings,
  serverState,
  onRetryLaunch,
  onDiscardLaunch,
}: {
  sessions: Session[];
  hasDiscoverableAgents?: boolean;
  refusalsBySession?: Readonly<Record<string, RefusalChipData>>;
  onRefusalClick?: (sessionId: string, latest: RefusalChipData['latest']) => void;
  agents: AgentDefinition[];
  /** Folder history — the empty state's "Reopen last" route reads it (D8). */
  repos: RepoDTO[];
  activeId: string | undefined;
  layout: CenterLayout;
  files: Map<string, FileContentDTO>;
  diffs: Map<string, FileDiffDTO>;
  onFocusGroup: (group: GroupIndex) => void;
  onSplitRight: (target: OpenDoc | undefined) => void;
  onGroupStripContextMenu?: (e: React.MouseEvent, group: GroupIndex) => void;
  editorSplitRatio: number;
  onSplitRatioCommit: (ratio: number) => void;
  onSelectDoc: (id: string | null, group: GroupIndex) => void;
  onCloseDoc: (id: string, group: GroupIndex, byKey?: boolean) => unknown;
  onRelaunch: (id: string) => void;
  remoteOf?: RemoteOf;
  /** Open the timed-message dialog for a session — from the stale card's Waiting line. */
  renderSessionBar: (session: Session, visible: boolean, split?: SplitBarParts) => ReactNode;
  phone?: boolean;
  phoneTerminal?: boolean;
  onOpenTimedMessages?: (sessionId: string) => void;
  onTabContextMenu?: (e: React.MouseEvent, doc: OpenDoc, group: GroupIndex) => void;
  onTerminalTabContextMenu?: (e: React.MouseEvent) => void;
  onReorderDoc?: (dragId: string, targetId: string | null, group: GroupIndex) => void;
  /** Double-click a preview commit-diff tab to pin it. */
  onPinDoc?: (id: string, group: GroupIndex) => void;
  /** A tab dropped on the other group's strip or body, or on the right edge (spec §2.4). */
  onMoveTab: (id: string, toGroup: GroupIndex, beforeId: string | null, duplicate: boolean) => void;
  dock?: DockHandlers;
  splitId?: string | null;
  onCloseSplit?: () => void;
  onOpenFile?: ((path: string, mode?: OpenMode) => void) | undefined;
  /** D11: open a file from a terminal path link, optionally at a line/col. The
   * originating session id routes the doc to the clicked terminal's session. */
  onOpenFileAt?: (
    path: string,
    line?: number,
    col?: number,
    originSessionId?: string,
    mode?: OpenMode,
  ) => void;
  /** D11: reveal a folder from a terminal path link in the OS file manager. */
  onRevealFolder?: (path: string) => void;
  /** terminal-commit-link: open Review scoped to a host-confirmed commit clicked in a terminal.
   * `repoRoot` is the terminal's cwd repo so Review reads the commit from there, not the pinned repo. */
  onOpenCommitReview?: (sha: string, sessionId: string, repoRoot?: string) => void;
  /** A terminal path picker's "Search all files…": quick open prefilled with the token. */
  onSearchAllFiles?: (query: string) => void;
  onFindInFiles?: (seed?: string) => void;
  /** A terminal path link's "Open as new session" (prefill only; focus returns to `returnFocus`). */
  onOpenAsSessionFromTerminal?: (
    home: string,
    originSessionId: string,
    returnFocus: HTMLElement | null,
  ) => void;
  /** "in <project>" for a session's terminal link menu. */
  openAsSessionHintFor?: (sessionId: string) => string | undefined;
  // Review tab (R5.5): the singleton Review-changes doc renders ReviewView in the doc
  // area instead of DocView. See ReviewView's props for these four.
  reviewRepos: readonly RepoInfo[];
  reviewRepoChanges: readonly RepoChanges[] | undefined;
  reviewRepoGit: Readonly<Record<string, GitInfo>> | undefined;
  reviewFallbackRoot: string | undefined;
  home: string | undefined;
  onReviewRequestDiff: (absPath: string, scope: ReviewScope) => void;
  onJumpToHunk: (absPath: string, line: number, mode?: OpenMode) => void;
  /** Review card "Open side-by-side": open this file's Monaco diff starting side-by-side, at
   *  Review's scope. */
  onOpenReviewDiff: (absPath: string, scope: ReviewScope, mode?: OpenMode) => void;
  /** Review action bar: Stage all / Discard all, through the app's existing git-intent handler. */
  onReviewGitAction: (intent: GitActionIntent) => Promise<void>;
  onRetryReviewRepo: (root: string) => void;
  onCloseReview: () => void;
  /** Switch the Review tab's source from its breadcrumb (back to working / to a commit). */
  onSetReviewSource: (next: ReviewSource) => void;
  // Start the new-session flow from the empty-state CTA.
  onNewSession?: () => void;
  /** Open one of a commit's files as a `commit-diff` tab (pin = double-click) — from the
   *  commit detail rendered inline in the history view. */
  onOpenCommitFile?: (sha: string, file: string, mode: OpenMode, repoRoot?: string) => void;
  onRetargetHistory?: (repoRoot: string) => void;
  /** Review a commit's changes in the singleton Review tab — from the commit detail's button or
   * the code-viewer blame lens (which also passes the file's repo root + owning session so the
   * commit is looked up in that repo, not the pinned one). */
  onReviewCommit?: (sha: string, subject: string, repoRoot?: string, sessionId?: string) => void;
  /** A web tab adopted the live page <title>; update its tab label. */
  onDocTitle?: (id: string, title: string) => void;
  /** A middle-click on a link inside a web tab's page (host-routed, spec 2026-09-22 S14). */
  onOpenWeb?: (url: string, targetSessionId: string, mode: OpenMode) => void;
  /** The tab a background open just touched, for its group's tab strip cue. */
  flashTab: { id: string; group: GroupIndex } | null;
  /** Which right-pane tab is shown — forwarded to the Review header's panel toggle. */
  paneTab: RightPaneTab;
  explorerCollapsed: boolean;
  onTogglePanel: () => void;
  onShowChanges: () => void;
  /** diff docs only: consume the one-time `sideBySide` override once the tab's own toggle fires. */
  onClearSideBySide?: (id: string) => void;
  onRetryDiff: (doc: OpenDoc) => void;
  onOpenFullDiff: (doc: OpenDoc) => void;
  /** By sessionId; {} while messaging is off. */
  mcpNotConnected: Readonly<Record<string, McpNotConnected>>;
  mcpEnabled: boolean;
  onOpenMcpSettings: (cli: AgentCli, sessionId: string) => void;
  serverState: ServerUiState;
  onRetryLaunch: (sessionId: string) => void;
  onDiscardLaunch: (sessionId: string) => void;
}) {
  const [compareOpen, setCompareOpen] = useState(false);
  const saveStatuses = useFileSaveStatuses();
  const markStateOf = useMarkStateOf();
  // Locate / Use-as-home fixed the home: focus the block's Relaunch once it renders (spec §9).
  const [focusRelaunchFor, setFocusRelaunchFor] = useState<string | null>(null);
  const active = sessions.find((s) => s.id === activeId);
  // A fresh callback each render, so a flag set after the block mounted still lands.
  const relaunchRef = (el: HTMLButtonElement | null) => {
    if (el && active && focusRelaunchFor === active.id) {
      el.focus();
      setFocusRelaunchFor(null);
    }
  };
  // The pane keys that mounted; an exited one remounts only while shown (terminalPaneMounts).
  const ranPanes = useRef(new Set<string>());
  // Restarting an exited session doesn't bump restartSeq: the server relies on a fresh pane's
  // term:start to spawn it, so each exited → running seen here is a new pane key.
  const runs = useRef(new Map<string, { n: number; exited: boolean }>());
  const runOf = (s: Session) => {
    const r = runs.current.get(s.id);
    return (r?.n ?? 0) + (r?.exited && s.status === 'running' ? 1 : 0);
  };
  const paneKeyOf = (s: Session) => `${s.id}:${s.restartSeq ?? 0}:${runOf(s)}`;
  const paneMounts = terminalPaneMounts(sessions, {
    shown: new Set([activeId, splitId].filter((id): id is string => !!id)),
    ran: ranPanes.current,
    keyOf: paneKeyOf,
  });
  const mountedPanes = paneMounts.map((m) => m.session);
  // After commit, so only a pane that really mounted is kept, and renders stay pure.
  useLayoutEffect(() => {
    ranPanes.current = nextRanPaneKeys(
      ranPanes.current,
      mountedPanes.map(paneKeyOf),
      sessions.map(paneKeyOf),
    );
    runs.current = new Map(
      sessions.map((s) => [s.id, { n: runOf(s), exited: s.status === 'exited' }]),
    );
  });
  const ended = (id: string) => (remoteOf?.(id) ? 'This session ended' : 'Process exited');
  const restart = (id: string) => (remoteOf?.(id) ? 'Start again' : '↻ Restart');
  const relaunchGate = (id: string) => unavailable(sessionRestrictions(remoteOf?.(id)).start);
  const exitedCard = (s: Session) => s.status === 'exited' && !s.homeMissing && !s.startRefusal;
  const phoneDrafts = useRef(new Map<string, string>());
  const groupOne = layout.groups[0];
  const phoneGroup = phone ? (phoneTerminal ? 1 : layout.activeGroup) : undefined;
  const terminalVisible = phoneTerminal || groupOne.activeDocId === null;

  const focusTerminal = useCallback(() => {
    if (activeId) requestTerminalFocus(activeId);
  }, [activeId]);
  useTerminalFocusTarget(activeId && terminalVisible ? activeId : undefined, focusTerminal);
  const shownDocs = phoneTerminal
    ? []
    : layout.groups.flatMap((v) =>
        v.docs.filter((d) => d.id === v.activeDocId && (!phoneGroup || phoneGroup === v.group)),
      );
  // A diff tab keeps showing what it last rendered while its key is re-read or evicted, so a
  // refresh never flashes "Loading diff…" (spec 2026-09-22-scoped-diff-tabs §2 "Refreshing").
  const heldDiffsRef = useRef(new Map<string, FileDiffDTO>());
  useEffect(() => {
    const held = heldDiffsRef.current;
    for (const v of layout.groups) {
      const d = v.docs.find((x) => x.id === v.activeDocId);
      const live = d?.kind === 'diff' ? diffs.get(diffTabKey(d)) : undefined;
      if (d && live) held.set(d.id, live);
    }
    for (const id of held.keys()) {
      if (!layout.groups.some((v) => v.docs.some((d) => d.id === id))) held.delete(id);
    }
  }, [layout, diffs]);
  // Prefill the Compare dialog from the singleton Review doc's source so re-opening tweaks the
  // live comparison rather than starting blank (spec 2026-06-30 §2).
  const reviewSourcePrefill = layout.groups
    .flatMap((v) => v.docs)
    .find((d) => d.kind === 'review')?.reviewSource;
  // Web tabs stay mounted across tab switches so a page never reloads when you switch away and
  // back; only each group's active one is visible.
  const webPlacement = (id: string) => {
    const v = layout.groups.find((g) => g.docs.some((d) => d.id === id));
    return v
      ? {
          group: v.group,
          visible:
            !phoneTerminal && (!phoneGroup || v.group === phoneGroup) && v.activeDocId === id,
        }
      : null;
  };

  const renderDocBody = (doc: OpenDoc, group: GroupIndex) =>
    doc.kind === 'review' ? (
      <ReviewView
        reviewRepos={reviewRepos}
        repoChanges={reviewRepoChanges}
        repoGit={reviewRepoGit}
        fallbackRoot={reviewFallbackRoot}
        home={home}
        diffs={diffs}
        onRequestDiff={onReviewRequestDiff}
        onJumpToHunk={onJumpToHunk}
        onOpenDiff={onOpenReviewDiff}
        onGitAction={onReviewGitAction}
        onRetryRepo={onRetryReviewRepo}
        onClose={onCloseReview}
        source={doc.reviewSource}
        sessionId={doc.sessionId}
        sessionLabel={active?.name}
        viewStateId={tabStateKey(doc.id, group)}
        onSetSource={onSetReviewSource}
        onOpenCompare={() => setCompareOpen(true)}
        paneTab={paneTab}
        explorerCollapsed={explorerCollapsed}
        onTogglePanel={onTogglePanel}
        onShowChanges={onShowChanges}
      />
    ) : doc.kind === 'git-history' ? (
      <GitHistoryView
        sessionId={doc.sessionId}
        repoRoot={historyRepoFor(doc.repoRoot, active)}
        repos={orderRepos(active?.repos ?? [], active?.roots ?? [])}
        onRetarget={(root) => onRetargetHistory?.(root)}
        viewStateId={tabStateKey(doc.id, group)}
        onOpenCommitFile={onOpenCommitFile}
        onReviewCommit={onReviewCommit}
      />
    ) : doc.kind === 'connection' ? null : doc.kind === 'request' ? (
      <RequestTab
        requestId={requestIdOfPath(doc.path) ?? ''}
        sessionName={sessions.find((s) => s.id === doc.sessionId)?.name ?? ''}
        onTitle={(title) => onDocTitle?.(doc.id, title)}
      />
    ) : doc.kind === 'commit-diff' ? (
      <CommitDiffView
        sessionId={doc.sessionId}
        path={doc.path}
        root={doc.repoRoot}
        viewStateId={tabStateKey(doc.id, group)}
      />
    ) : (
      // Diff/file viewer state (Monaco model, side-by-side toggle) is per tab; without this key
      // React reuses one instance across docs and the first diff ever opened leaks its
      // side-by-side state into every later one.
      <DocView
        key={tabStateKey(doc.id, group)}
        doc={doc}
        file={files.get(doc.path)}
        diff={
          (doc.kind === 'diff' ? diffs.get(diffTabKey(doc)) : undefined) ??
          heldDiffsRef.current.get(doc.id)
        }
        activeSession={active}
        onOpenFile={onOpenFile}
        onReviewCommit={onReviewCommit}
        onClearSideBySide={onClearSideBySide}
        onCloseDoc={(id) => onCloseDoc(id, group)}
        onRetryDiff={onRetryDiff}
        onOpenFullDiff={onOpenFullDiff}
      />
    );

  const renderShownDoc = (view: GroupView) => {
    const doc = shownDocs.find((d) => d.id === view.activeDocId);
    return doc && doc.kind !== 'web' ? renderDocBody(doc, view.group) : null;
  };

  const splitShown = paneMounts.some(
    ({ session }) => session.id === splitId && splitId !== activeId,
  );
  // The host drawn first of those shown.
  const leadId = paneMounts.find(({ session }) => session.id === activeId || session.id === splitId)
    ?.session.id;

  const terminalStack = (
    // Terminals stay mounted (hidden while a doc tab is active) so the PTY survives. Split mode
    // shows the active + split sessions side by side.
    <div
      className="termstack"
      data-split={(terminalVisible && splitShown) || undefined}
      style={{ display: terminalVisible ? 'flex' : 'none' }}
    >
      {paneMounts.map(({ session: s, mode }) => {
        const isSplit = s.id === splitId && s.id !== activeId;
        const visible = terminalVisible && (s.id === activeId || isSplit);
        return (
          <div
            key={s.id}
            className="termhost"
            data-sessionid={s.id}
            data-lead={(visible && s.id === leadId) || undefined}
            style={{ display: visible ? 'flex' : 'none', flex: visible ? 1 : undefined }}
          >
            {renderSessionBar(
              s,
              visible,
              isSplit
                ? {
                    name: (
                      <>
                        <span className="termhost__name">{s.name}</span>
                        <RefusalChip
                          data={refusalsBySession?.[s.id]}
                          sessionName={s.name}
                          onClick={
                            onRefusalClick ? (latest) => onRefusalClick(s.id, latest) : undefined
                          }
                        />
                      </>
                    ),
                    close: (
                      <button
                        type="button"
                        className="termhost__close"
                        title="Close split"
                        aria-label="Close split"
                        onClick={onCloseSplit}
                      >
                        <IconClose size={12} />
                      </button>
                    ),
                  }
                : undefined,
            )}
            <div className="termhost__body">
              {s.startedNewConversation && (
                <div className="exit-banner" role="status">
                  Started a new conversation
                </div>
              )}
              {s.runtime?.spawn === 'unconfirmed' && (
                <div className="launch-banner">
                  <div className="launch-banner__msg" role="status" aria-live="polite">
                    Conduit couldn't confirm this agent started. It may still come up on its own.
                  </div>
                  <div className="launch-banner__actions">
                    <button
                      type="button"
                      className="btn btn--primary"
                      disabled={serverState.state !== 'connected'}
                      onClick={() => onRetryLaunch(s.id)}
                    >
                      Retry launch
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={serverState.state !== 'connected'}
                      onClick={() => onDiscardLaunch(s.id)}
                    >
                      Discard
                    </button>
                  </div>
                </div>
              )}
              {exitedCard(s) && (
                <div className="exit-banner">
                  <div className="exit-banner__msg" role="status" aria-live="polite">
                    {ended(s.id)}
                  </div>
                  <div className="exit-banner__actions">
                    {onOpenTimedMessages && (
                      <WaitingLine sessionId={s.id} onOpen={() => onOpenTimedMessages(s.id)} />
                    )}
                    <button
                      type="button"
                      ref={s.id === activeId ? relaunchRef : undefined}
                      className="btn btn--primary"
                      {...relaunchGate(s.id)}
                      onClick={() => onRelaunch(s.id)}
                    >
                      {restart(s.id)}
                    </button>
                  </div>
                </div>
              )}
              <AgentScopeBanner session={s} />
              <McpSetupBanner
                session={s}
                nc={mcpNotConnected[s.id]}
                messagingOn={mcpEnabled}
                onOpenMcpSettings={onOpenMcpSettings}
              />
              <TerminalPane
                remote={remoteOf?.(s.id)}
                key={paneKeyOf(s)}
                startMode={mode}
                exited={s.status === 'exited'}
                sessionId={s.id}
                agentId={s.agentId}
                cwd={s.cwd ?? s.home}
                rootsSig={rootsSigOf(s)}
                visible={visible}
                phone={phoneTerminal && s.id === activeId}
                phoneDrafts={phoneDrafts.current}
                serverState={serverState}
                onOpenFile={onOpenFileAt}
                onRevealFolder={onRevealFolder}
                onOpenCommitReview={onOpenCommitReview}
                onSearchAllFiles={onSearchAllFiles}
                onFindInFiles={onFindInFiles}
                onOpenAsSession={onOpenAsSessionFromTerminal}
                openAsSessionHint={openAsSessionHintFor?.(s.id)}
                inputBox={inputBoxFor(s, agents)}
              />
            </div>
          </div>
        );
      })}
      {active && active.status !== 'running' && active.homeMissing && (
        <div className="session-stale">
          <MissingHomeState session={active} onFixed={() => setFocusRelaunchFor(active.id)} />
          {onOpenTimedMessages && (
            <WaitingLine sessionId={active.id} onOpen={() => onOpenTimedMessages(active.id)} />
          )}
        </div>
      )}
      {active && active.status !== 'running' && !active.homeMissing && active.startRefusal && (
        <div className="session-stale">
          <StartRefusedState session={active} onRelaunch={onRelaunch} relaunchRef={relaunchRef} />
          {onOpenTimedMessages && (
            <WaitingLine sessionId={active.id} onOpen={() => onOpenTimedMessages(active.id)} />
          )}
        </div>
      )}
      {active && active.status === 'stale' && !active.homeMissing && !active.startRefusal && (
        <div className="session-stale">
          <p className="session-stale__title">Session not running</p>
          <button
            ref={relaunchRef}
            className="btn btn--primary"
            {...relaunchGate(active.id)}
            onClick={() => onRelaunch(active.id)}
          >
            ↻ Relaunch
          </button>
          {onOpenTimedMessages && (
            <WaitingLine sessionId={active.id} onOpen={() => onOpenTimedMessages(active.id)} />
          )}
        </div>
      )}
    </div>
  );

  const renderGroup = (view: GroupView) => {
    const g = view.group;
    return (
      <EditorGroupPane
        key={g}
        group={g}
        active={layout.activeGroup === g}
        hidden={phoneGroup !== undefined && g !== phoneGroup}
        onFocusGroup={onFocusGroup}
        top={g === 1 ? <TrustPrompt /> : undefined}
        tabs={
          !phone && (
            <DocTabs
              group={g}
              groupActive={layout.activeGroup === g}
              showTerminal={g === 1}
              terminalFocusKey={g === 1 && activeId ? terminalTabFocusKey(activeId) : undefined}
              trailing={
                g === 1 && activeId ? (
                  <>
                    <LiveSessionPill sessionId={activeId} />
                    {view.activeDocId === null && (
                      <RefusalChip
                        data={refusalsBySession?.[activeId]}
                        sessionName={active?.name ?? activeId}
                        onClick={
                          onRefusalClick ? (latest) => onRefusalClick(activeId, latest) : undefined
                        }
                      />
                    )}
                  </>
                ) : undefined
              }
              split={{
                // Group 1's button splits group 1's shown doc even while group 2 is active (spec §2.4
                // flow 2), with or without a pointer-down focusing group 1 first.
                disabledReason:
                  g === 2
                    ? SPLIT_COPY.capReached
                    : view.activeDocId === null
                      ? SPLIT_COPY.terminalCantSplit
                      : null,
                onSplit: () => onSplitRight(view.docs.find((d) => d.id === view.activeDocId)),
              }}
              onStripContextMenu={
                onGroupStripContextMenu ? (e) => onGroupStripContextMenu(e, g) : undefined
              }
              docs={view.docs}
              activeId={view.activeDocId}
              previewIds={view.previewIds}
              terminalLabel={active?.name ?? 'Terminal'}
              terminalIcon={
                active ? resolveSessionIcon(active, agents) : { type: 'kind', kind: 'terminal' }
              }
              terminalState={active && markStateOf(active)}
              terminalAgent={active?.id}
              onSelect={(id) => onSelectDoc(id, g)}
              onClose={(id, byKey) => onCloseDoc(id, g, byKey)}
              onTabContextMenu={
                onTabContextMenu ? (e, doc) => onTabContextMenu(e, doc, g) : undefined
              }
              onTerminalTabContextMenu={g === 1 ? onTerminalTabContextMenu : undefined}
              onReorder={
                onReorderDoc ? (dragId, targetId) => onReorderDoc(dragId, targetId, g) : undefined
              }
              onPinDoc={onPinDoc ? (id) => onPinDoc(id, g) : undefined}
              onMoveTab={onMoveTab}
              flashTabId={flashTab?.group === g ? flashTab.id : null}
              saveStatuses={saveStatuses}
              moveGrip={
                dock ? { onDragStart: dock.onDragStart, onDragEnd: dock.onDragEnd } : undefined
              }
            />
          )
        }
      >
        <div className="termwrap">
          {g === 1 && terminalStack}
          {renderShownDoc(view)}
        </div>
      </EditorGroupPane>
    );
  };

  return (
    <main className={`centerpane ${dock?.isOver ? 'centerpane--droptarget' : ''}`}>
      <RequestPopup sessions={sessions} />
      {showsCenterEmptyState(sessions.length, groupOne.activeDocId) ? (
        hasDiscoverableAgents ? (
          <ChooseAgent />
        ) : (
          <CenterEmptyState repos={repos} agents={agents} onNewSession={onNewSession} />
        )
      ) : (
        <EditorGroups
          layout={layout}
          singleGroup={phoneGroup}
          ratio={editorSplitRatio}
          onRatioCommit={onSplitRatioCommit}
          renderGroup={renderGroup}
          webDocs={layout.webDocs}
          webPlacement={webPlacement}
          renderWeb={(d, onGuestFocus) => (
            <WebView
              url={d.path}
              sessionId={d.sessionId}
              focusKey={tabStateKey(d.id, webPlacement(d.id)?.group ?? 1)}
              onTitle={(title) => onDocTitle?.(d.id, title)}
              onGuestFocus={onGuestFocus}
              onOpenLink={(url, background) =>
                onOpenWeb?.(url, d.sessionId, background ? 'background' : 'permanent')
              }
            />
          )}
          onFocusGroup={onFocusGroup}
          onMoveTab={onMoveTab}
          terminalGroup={terminalVisible ? 1 : null}
        />
      )}

      {compareOpen && active && (
        <CompareDialog
          sessionId={active.id}
          repoRoot={reviewRequestRoot(reviewSourcePrefill, reviewRepos, reviewFallbackRoot)}
          source={reviewSourcePrefill}
          onCompare={(next) => {
            setCompareOpen(false);
            onSetReviewSource(next);
            requestAnimationFrame(() =>
              document.querySelector<HTMLButtonElement>('.review .review__source')?.focus(),
            );
          }}
          onCancel={() => {
            setCompareOpen(false);
            requestAnimationFrame(() =>
              document.querySelector<HTMLButtonElement>('.review .review__source')?.focus(),
            );
          }}
        />
      )}
    </main>
  );
}

function inputBoxFor(s: Session, agents: readonly AgentDefinition[]) {
  const def = effectiveDef(s, { get: (id) => agents.find((a) => a.id === id) });
  // The e2e-only fake adapter is a host test seam, not a CLI anyone types into.
  return inputBoxPrompt(def && adapterFor(def, { e2e: false })?.screen);
}
