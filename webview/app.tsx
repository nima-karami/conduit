import * as monaco from 'monaco-editor';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { flushSync } from 'react-dom';
import { activeCwd, gitRootForSession } from '../src/active-cwd';
import { repoForPath } from '../src/active-repo';
import type { AttentionEntry } from '../src/attention';
import { needYouEntries, presentationSessions, visibleSessionIds } from '../src/attention';
import {
  activateSessionTerminal,
  routeAttention,
  type TerminalActivation,
} from '../src/attention-route';
import type { BoardCard } from '../src/board';
import { cardSessionPrefill } from '../src/board-linkage';
import { canonicalPath, pathBelow, renamedPath } from '../src/canonical-path';
import {
  applyRepoDelta,
  changesModel,
  repoChangesOf,
  type SessionSnapshots,
} from '../src/changes-view-model';
import { sessionExitAction, shouldConfirmClose } from '../src/close-decision';
import type { AgentCli } from '../src/conduit-mcp/install-types';
import { pointKey } from '../src/conduit-mcp/policy-profiles';
import type { Handle } from '../src/conduit-mcp/types';
import type { McpNotConnected, McpSessionBadge } from '../src/conduit-mcp/ui-types';
import { AGENT_START_MS, type AgentOp } from '../src/contracts/link-protocol';
import {
  type DeleteOutcome,
  permanentConfirmMessage,
  trashConfirmMessage,
} from '../src/delete-confirm';
import { folderKey } from '../src/folder-key';
import { langFromPath } from '../src/lang';
import { centerFacingEdge, parseLayout, type Region, serializeLayout } from '../src/layout';
import type { LspNotSyncedCause } from '../src/lsp-protocol';
import { isHtmlDocPath } from '../src/media-kind';
import { type Rect, triggerMenu } from '../src/menu-position';
import { unreadMessagesOutsideScope } from '../src/messages-scope';
import type { ApplyResult } from '../src/nav-history';
import { formatAddress } from '../src/network/addresses';
import { type NewSessionPrefill, projectForNewSession } from '../src/new-session-seed';
import type { OsOpenPicker } from '../src/os-open';
import { resolveOwningSession } from '../src/owning-session';
import { sessionPaletteFields } from '../src/palette-state';
import { PLANS_DIR } from '../src/plan-path';
import { platformWords, rendererPlatform } from '../src/platform-words';
import type {
  ChangeDTO,
  CommitNode,
  DiffTabScope,
  FileContentDTO,
  FileDiffDTO,
  HostToWebview,
  PersistedDoc,
  ServerUiState,
} from '../src/protocol';
import {
  acceptSearchResults,
  CorpusRequests,
  type FolderCorpus,
  pruneCorpus,
  quickOpenFileRows,
} from '../src/quick-open-folders';
import { quitConfirmState } from '../src/quit-guard';
import { insertionEdge, isUnchangedInsertion, moveBefore } from '../src/reorder';
import {
  historyRepoFor,
  orderRepos,
  repoBaseName,
  repoLabel,
  repoSetKey,
} from '../src/repo-display';
import { gitOf } from '../src/repo-git';
import { isUnderRoot } from '../src/repo-rel';
import { normalizeRoot } from '../src/review-marks';
import { type RightPanelEvent, rightPanelTransition } from '../src/right-panel-toggle';
import { retainSessionScopes, type SearchScope, scopeChipFolders } from '../src/search-scope';
import { coupledAdapterId } from '../src/session-agent-identity';
import { resolveSessionIcon } from '../src/session-icon';
import { sessionNameFromPath } from '../src/session-name';
import {
  folderForPath,
  foldersLeft,
  presentFolders,
  sessionSections,
} from '../src/session-sections';
import type { ChangesViewMode, RightPaneTab } from '../src/settings';
import { defaultNewAgentProject, parseSidebarUi, type SidebarUiState } from '../src/sidebar-state';
import {
  autoRelaunchTargets,
  canRelaunch,
  relaunchableSessionIds,
  staleSessionIds,
} from '../src/stale-sessions';
import { lastSessionTarget, plainShellTarget } from '../src/start-routes';
import { buildStatusBarModel } from '../src/status-bar-model';
import { formatDuration } from '../src/timed-messages';
import type { AgentDefinition, Session } from '../src/types';
import { DRAG_STAY_INSET_PX, pointWellInside } from '../src/window-registry';
import { activeTarget } from './active-target';
import { allSaves } from './all-saves';
import { AUTO_SAVE_COPY } from './auto-save-copy';
import { afterCloseSave, type CloseStep, dirtyCloseStep } from './auto-save-policy';
import { pickAutoSwitch } from './auto-switch';
import {
  fsDndCopy,
  fsDndMove,
  fsMutate,
  gitAction,
  isHosted,
  logToHost,
  lspInvoke,
  post,
  subscribe,
  trayHintFromHost,
  win,
} from './bridge';
import { closeAllIds, closeOthersIds } from './bulk-close';
import { type CenterView, centerViewForAction, nextCenterView } from './center-view';
import { goToChangeInActiveDoc } from './change-nav-registry';
import { buildBulkMenuItems, discardAllPlan, runDiscardAll } from './changes-actions';
import { type ClosedTab, nextReopenTarget, pushClosedTab, toClosedTab } from './closed-tabs';
import { AnimatedBg } from './components/animated-bg';
import { ApprovalCard } from './components/approval-card';
import { ArchitectureView } from './components/architecture-view';
import { BoardView } from './components/board-view';
import { BranchChip } from './components/branch-chip';
import { CenterPane } from './components/center-pane';
import { CommandPalette, type PaletteEntry } from './components/command-palette';
import { ConfirmDialog, type ConfirmState } from './components/confirm-dialog';
import {
  ContextMenu,
  type MenuEntry,
  type MenuItem,
  type MenuState,
} from './components/context-menu';
import { DirtyCloseDialog } from './components/dirty-close-dialog';
import { ErrorBoundary } from './components/error-boundary';
import { IconPickerModal } from './components/icon-picker-modal';
import { LinkPage } from './components/link-page';
import { LinksPanel } from './components/links-panel';
import { NativeImpactNotice } from './components/native-impact-notice';
import { NewSessionModal } from './components/new-session-modal';
import { type DockHandlers, PanelFrame } from './components/panel-frame';
import { PermissionStoreNotice } from './components/permission-store-notice';
import type { ActivityScope } from './components/permissions-activity';
import type { AgentStage, AssignmentExceptionSeed } from './components/permissions-assignments';
import { PermissionsUpgradeDialog } from './components/permissions-upgrade-dialog';
import { ProjectPicker } from './components/project-picker';
import { QuitScrim } from './components/quit-scrim';
import { remoteSessionIcon } from './components/remote-session-row';
import { RightPane, type RightPaneHandle } from './components/right-pane';
import type { SearchScopeModel } from './components/search-pane';
import { ServerBanner } from './components/server-banner';
import { SessionBar } from './components/session-bar';
import { SettingsPage, type SettingsTab } from './components/settings-page';
import { Sidebar } from './components/sidebar';
import { StatusBar } from './components/status-bar';
import { TimedMessageDialog } from './components/timed-message-dialog';
import { Toasts } from './components/toasts';
import { TopBar } from './components/top-bar';
import type { UpdateStatus } from './components/update-card';
import { WebPromptModal } from './components/web-prompt-modal';
import { type ReleaseNotesView, WhatsNewDialog } from './components/whats-new-dialog';
import { WorkspacePermissions } from './components/workspace-permissions';
import { MCP_STR, type McpTabId } from './conduit-mcp-strings';
import {
  getPinnedDiffs,
  pruneDiffs,
  pruneFiles,
  rereadsOnFocus,
  setNewest,
  subscribePinnedDiffs,
} from './content-cache';
import { consumesRepeat, decideShortcut, type ShortcutContext } from './decide-shortcut';
import { createDiffReadQueue, type DiffReadQueue, diffReadTargets } from './diff-read-queue';
import { diffTabKey } from './diff-tab-scope';
import { clearDirty, getDirtySnapshot, subscribeDirty } from './dirty-store';
import {
  activeGroupOf,
  centerLayout,
  dirtyPreviewTabs,
  type GroupIndex,
  groupActive,
  groupDocs,
  layoutOf,
  openTargetGroup,
  resolveActivateGroup,
  showsDoc,
  splitBehavior,
  tabGroupsOf,
  tabPreview,
} from './doc-groups';
import { reorderDock } from './dock-reorder';
import type { DocsState, LocalDocKind, OpenDoc, OpenMode } from './docs';
import {
  backgroundOpenOutcome,
  commitDiffPath,
  docsReducer,
  filePathsClosedWithSession,
  GIT_HISTORY_DOC_PATH,
  initialDocs,
  isDocDirty,
  localPathOf,
  REVIEW_DOC_ID,
  REVIEW_DOC_PATH,
  type ReviewSource,
  requestDocPath,
  saveKeyOf,
  shownKeepsDoc,
  toPersistedDocs,
} from './docs';
import { tabStateKey } from './editor-group-context';
import {
  type CursorPos,
  coalescesEntries,
  findOpenDoc,
  type NavEntry,
  navAnnouncement,
  navEntryFor,
} from './editor-nav';
import { shouldReplaceContent } from './file-freshness';
import { type FileOpenRequest, planFileOpen } from './file-open-request';
import { fileSaves, moveFileBuffer, setDocCloser } from './file-saves';
import { buildRowChangeMap } from './file-tree';
import {
  asKeyboardLanding,
  dropDocFocusUnless,
  requestDocFocus,
  shownFocusKeys,
  terminalFocusKey,
  terminalTabFocusKey,
} from './focus-targets';
import {
  affectedDirs,
  applyRedo,
  applyUndo,
  type FsOp,
  type FsUndoState,
  type InverseAction,
  invert,
  pushOp,
  redoActions,
} from './fs-undo';
import type { BulkTarget, GitActionIntent } from './git-intent';
import { requestHistoryReveal } from './history-reveal';
import { requestHost } from './host-request';
import { bumpHtmlReload, getHtmlView, toggleHtmlView } from './html-view-store';
import { type HunkActionHost, setHunkActionHost } from './hunk-actions';
import {
  IconBoard,
  IconBranch,
  IconCheck,
  IconClock,
  IconClose,
  IconCommand,
  IconCompare,
  IconCopy,
  IconDoc,
  IconDuplicate,
  IconExternal,
  IconFolder,
  IconGraph,
  IconMail,
  IconPause,
  IconPencil,
  IconPin,
  IconPlus,
  IconRefresh,
  IconReview,
  IconSearch,
  IconSettings,
  IconSidebar,
  IconSparkle,
  IconSplit,
  IconTerminal,
  IconTrash,
  IconWarning,
  SessionGlyph,
} from './icons';
import { syncOpenFileTabs } from './idle-models';
import { createLiveAnnouncer } from './live-region';
import { log } from './log';
import { registerLspHoverProvider } from './lsp-nav';
import {
  restartableLanguages,
  servedLanguageIds,
  trustLanguageFor,
  useLspLanguages,
  useLspStatuses,
  useLspTrust,
} from './lsp-status';
import {
  initLspClient,
  type LspDocInput,
  reconcileLspDocs,
  requestTrust,
  setLspVisible,
  syncLanguageFor,
  syncSkipCause,
} from './lsp-sync';
import { connectMachine } from './machines-store';
import { MACHINES_STR } from './machines-strings';
import { requestAskFocus, useAsks } from './mcp-ask-store';
import { planCloseFiles, runCloseFiles, useMcpUi } from './mcp-ui';
import { formatMention } from './mention';
import { setMentionSink } from './mention-bus';
import {
  closeTabOrWindow,
  createMenuReporter,
  menuStateOf,
  runHistoryCommand,
  runMenuCommand,
} from './menu-bridge';
import { useMonacoNavKeybindings } from './monaco-nav-keybindings';
import { registerConduitEditorOpener } from './monaco-opener';
import { lastCursor, liveCursor, revealInNavEditor, setCursorJumpSink } from './nav-editors';
import { dismissTopOverlay } from './overlay-store';
import { createPaneQueue } from './pane-queue';
import { buildPanelToggleItems, type HideablePanel, paletteCommandTitle } from './panel-visibility';
import { probePathExists } from './path-probe';
import { planExternalChanges } from './plan-store';
import { clearReveal, fileUri, peekReveal, setDefinitionOpener, setReveal } from './project-index';
import { createQuitResponder } from './quit-responder';
import { quitStopFailureDialog } from './quit-stop-dialog';
import { pushRecentDoc, type RecentDoc, recentPaletteId, recentSubtitle } from './recent-docs';
import { closeRemoteBuffer } from './remote-file-saves';
import { remoteRepoPath } from './remote-git-store';
import { createRemoteManage } from './remote-manage';
import {
  localCommandSession,
  missingRemoteState,
  type RemoteKey,
  type RemoteSessionRow,
  remoteCloseConfirmation,
  remoteKeyId,
  remoteMachineChoices,
  remoteNode,
  remoteSessionRows,
} from './remote-sessions';
import { leftDropTarget, pointerInsertionIndex } from './reorder-drop';
import { openRequest, setRequestOpeners } from './request-open';
import { sortRequests } from './request-view-model';
import { resolveModuleOnDemand } from './resolve-module';
import { subscribeNoteTarget } from './review-note-target';
import { loadNotesFor } from './review-notes-store';
import { reviewRepoChangesFor } from './review-repos';
import {
  diffKey,
  REVIEW_SCOPES,
  type ReviewScope,
  scopeDiffArgs,
  scopeFromDiffArgs,
  workingSource,
} from './review-scope';
import {
  activeDocPath as activeSaveKey,
  getSaveEntry,
  onFileSaved,
  revertDocByPath,
  saveActiveDoc,
  saveAllDirtyDocs,
} from './save-registry';
import { selectionInActiveDoc } from './selection-registry';
import { selectionSourceFor } from './selection-source';
import {
  buildPermissionsSubmenu,
  buildSelectionMenu,
  buildSessionMenu,
  canOpenSessionPermissions,
  type SessionMenuAction,
  sessionPermissionSummary,
} from './session-menu';
import { sessionMcpLink, sessionSnoozeInput } from './session-menu-input';
import { useSettings } from './settings';
import {
  comboHint,
  comboLabel,
  effectiveCombo,
  isMac,
  isWindows,
  matchCombo,
  SHORTCUT_ACTIONS,
  WORKSPACE_NAVIGATION_ACTIONS,
} from './shortcuts';
import { NO_SCOPE, type RowMenuScope } from './sidebar-selection';
import { SIDEBAR_STR } from './sidebar-strings';
import {
  INITIAL_SIDEBAR_UI_SYNC,
  pruneSidebarUi,
  type SidebarTreeContextValue,
  SidebarTreeProvider,
  stepSidebarUi,
} from './sidebar-tree-state';
import { SPLIT_COPY } from './split-editor-copy';
import { closeTabSelection } from './tab-close-selection';
import { endTabDrag } from './tab-drag';
import { TERMINAL_TABID } from './tab-overflow';
import {
  captureTabState,
  carryTabState,
  dropTabState,
  pinTabStateForMove,
  restoreTabState,
} from './tab-view-state';
import {
  hasRegisteredTerminal,
  openDetectedLinkIn,
  requestTerminalFocus,
  selectionInTerminal,
  shouldFocusActiveTerminal,
  subscribeTerminalBus,
} from './terminal-bus';
import { applyTerminalFontChange } from './terminal-fonts';
import { gridViewOf } from './terminal-grid';
import { THEMES } from './themes';
import {
  cancelTimedMessage,
  getTimerSnapshot,
  renewTimedMessage,
  subscribeTimerEvents,
  waitingCountFor,
} from './timer-store';
import { pushToast } from './toast-store';
import { runToolOpen, useDrainAfterCommit } from './tool-open-focus';
import { registerTsNavigationProviders, setUnresolvedResolver } from './ts-nav';
import {
  applyProjectFiles,
  expectIndexRoot,
  forgetIndexedPath,
  moveIndexedPath,
  onIndexRootEvicted,
  retainIndexRoots,
  setActiveIndexRoots,
  setCompilerOptionsRoot,
} from './ts-project';
import { isDialogEntry, isEditorEntry, isTerminalEntry, isTypingEntry } from './typing-guard';
import { sessionDirtyPaths } from './unsaved-files';
import { useAgentRuntime } from './use-agent-runtime';
import { useBackgroundOpenFeedback } from './use-background-open-feedback';
import { useConduitMcp } from './use-conduit-mcp';
import { useDirtyClose } from './use-dirty-close';
import { useLinks } from './use-links';
import { focusOpenModal, nextModalKey, useModalSlot } from './use-modal-slot';
import { canNavigate, type NavHistoryDeps, useNavHistory } from './use-nav-history';
import { usePermissionRefusals } from './use-permission-refusals';
import { useReviewModeLayout } from './use-review-mode-layout';
import { useSnooze } from './use-snooze';
import { fileViewStateIds, renameViewState } from './view-state-store';
import { shownFilePaths } from './watched-files';
import {
  type WorkbenchChromeContextValue,
  WorkbenchChromeProvider,
} from './workbench-chrome-state';

type StateMsg = Extract<HostToWebview, { type: 'state' }>;
const quickOpenAction = SHORTCUT_ACTIONS.find(({ id }) => id === 'openSearch');
const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() || p;

/** `record: false` for an open that is not a navigation (a Back reopen, a rename). */
interface FileOpenNav {
  reveal?: CursorPos;
  record?: boolean;
  group?: GroupIndex;
  tabIndex?: number;
  /** Open in targetSessionId without switching the shown session (MCP). */
  keepActive?: true;
}

const joinPath = (base: string, rel: string) =>
  `${base.replace(/[\\/]+$/, '')}/${rel}`.replace(/\\/g, '/');

/** Quiet period after a watched root reports a change before the index tops itself up. Short
 *  enough that a file an agent just wrote is navigable by the time the user looks for it,
 *  long enough that a multi-file write lands as one top-up. */
const INCREMENTAL_INDEX_DEBOUNCE_MS = 500;
// OS wording (trash, file manager) for this host; see src/platform-words.ts.
const OS_WORDS = platformWords(rendererPlatform);

/** Stable empty badges, so the rail doesn't re-render on every state before messaging loads. */
const NO_MCP_BADGES: Readonly<Record<string, McpSessionBadge>> = {};
const NO_NOT_CONNECTED: Readonly<Record<string, McpNotConnected>> = {};
const isCodeFile = (p: string) => /\.(ts|tsx|js|jsx|mts|cts|mjs|cjs)$/i.test(p);

/**
 * The text to seed global search with, or undefined to keep the previous query (VS Code's
 * behaviour when there is no selection). Read synchronously at the keypress — opening the
 * pane moves focus and collapses the selection.
 */
function searchSeedFromSelection(
  docs: readonly OpenDoc[],
  activeId: string | null,
  sessionId: string,
  group: GroupIndex,
): string | undefined {
  const sel = window.getSelection();
  const anchor = sel?.anchorNode ?? null;
  const activeEl = document.activeElement;
  const explorerEl = document.querySelector('.panel--explorer');
  // The anchor counts, not just focus: a drag-select over a `.filerow` can leave focus on
  // <body>, and that selection must not reach the search box (see selection-source.ts).
  const explorerHasFocus =
    !!explorerEl &&
    ((!!activeEl && explorerEl.contains(activeEl)) || (!!anchor && explorerEl.contains(anchor)));
  const source = selectionSourceFor({ activeEl, domAnchor: anchor, explorerHasFocus });
  const text =
    source === 'terminal'
      ? selectionInTerminal(sessionId)
      : source === 'editor'
        ? selectionInActiveDoc(docs, activeId, group)
        : source === 'dom'
          ? (sel?.toString() ?? '')
          : '';
  const trimmed = text.trim();
  return trimmed === '' ? undefined : trimmed;
}

/**
 * The session whose project IS `root` — the owner of everything under its `.conduit/`.
 * Matched on `normalizeRoot`, the folded form the host broadcasts plan roots in and
 * `webview/plan-store.ts` keys on. Several sessions can share one project; the active one
 * wins so the plan opens where the user already is. Null when no open session owns it,
 * which the caller must NOT paper over with the active session: a plan tab's `sessionId` is
 * the terminal Send pastes into, so a wrong one hands the human's edits to another agent.
 */
function sessionOwningRoot(
  sessions: readonly Session[],
  root: string,
  activeId: string | null,
): string | null {
  const want = normalizeRoot(root);
  const owners = sessions.filter((s) => normalizeRoot(s.home) === want).map((s) => s.id);
  if (owners.length === 0) return null;
  if (activeId !== null && owners.includes(activeId)) return activeId;
  return owners[0] ?? null;
}

function goToChangeInActiveGroup(
  state: DocsState,
  sessionId: string,
  direction: 'next' | 'prev',
): void {
  goToChangeInActiveDoc(state.docs, state.activeId, direction, activeGroupOf(state, sessionId));
}

/** A file tab's per-path state goes with its tab, however the tab closes: one lifecycle (see
 *  docs/plans/2026-09-28-auto-save.plan.md P4). */
function releaseFileTab(path: string): void {
  clearDirty(path);
  fileSaves.dispose(path);
  clearReveal(path);
}

/** Spec §10: a user activation lands keyboard focus in the view of tab `id` (null: the Terminal). */
function focusView(sessionId: string, group: GroupIndex, id: string | null): void {
  requestDocFocus(id === null ? terminalFocusKey(sessionId) : tabStateKey(id, group));
}

/** A file tab's per-path state follows its file to a new path, without a React render between.
 *  View state is keyed per group (split-editor plan P5), so both groups' keys move. */
function moveFileTab(from: string, to: string): boolean {
  if (!moveFileBuffer(from, to)) return false;
  const toIds = fileViewStateIds(to);
  fileViewStateIds(from).forEach((id, i) => {
    for (const g of [1, 2] as const) renameViewState(tabStateKey(id, g), tabStateKey(toIds[i], g));
  });
  clearReveal(from);
  return true;
}

// Icons for the pure session menu builder (webview/session-menu.ts); onSessionContextMenu binds
// every action to its session.
const SESSION_MENU_ICONS: Record<SessionMenuAction | 'mcpTools', React.ReactNode> = {
  select: <IconTerminal size={14} />,
  split: <IconSidebar size={14} />,
  relaunch: <IconSparkle size={14} />,
  snooze: <IconClock size={14} />,
  approval: <IconWarning size={14} />,
  timed: <IconClock size={14} />,
  messages: <IconMail size={14} />,
  pauseMcp: <IconPause size={14} />,
  mcpTools: <IconSettings size={14} />,
  setupMcp: <IconSettings size={14} />,
  pin: <IconPin size={14} />,
  rename: <IconPencil size={14} />,
  setIcon: <IconSparkle size={14} />,
  duplicate: <IconDuplicate size={14} />,
  moveSpace: <IconFolder size={14} />,
  copyHome: <IconCopy size={14} />,
  copyName: <IconCopy size={14} />,
  reveal: <IconExternal size={14} />,
  close: <IconTrash size={14} />,
  closeSubAgents: <IconTrash size={14} />,
  closeOthers: <IconTrash size={14} />,
  closeAll: <IconTrash size={14} />,
};

export function App() {
  const [state, setState] = useState<StateMsg | null>(null);
  const [serverState, setServerState] = useState<ServerUiState>({ state: 'connecting' });
  const [activeId, setActiveId] = useState<string | undefined>();
  // A remote session is never a local Session id: it is shown through its own state, so no local
  // file or git code ever sees it (plan CON-41 decision 7).
  const [activeRemote, setActiveRemote] = useState<RemoteKey | null>(null);
  const docOwnerId = activeRemote ? remoteKeyId(activeRemote) : (activeId ?? '');
  const [messagesFilterHandle, setMessagesFilterHandle] = useState<Handle | null>(null);
  const [snapshots, setSnapshots] = useState<SessionSnapshots>({});
  // Read by the once-registered subscribe below; assigned where `visible` is posted.
  const visibleIdsRef = useRef<string[]>([]);
  // The new-session flow. `null` = closed; the prefill shape is the public contract other
  // callers pass (mf-new-session spec §3.1).
  const [newSession, setNewSession] = useState<NewSessionPrefill | null>(null);
  const [osOpenPicker, setOsOpenPicker] = useState<OsOpenPicker | null>(null);
  const shownOsOpen = newSession ? undefined : (osOpenPicker ?? undefined);
  const sessionPrefill = newSession ?? shownOsOpen?.prefill;
  const openNewSession = useCallback((home?: string) => setNewSession(home ? { home } : {}), []);
  // The implicit New agent (sidebar, Mod+N, palette) defaults to the selected Space; explicit
  // contexts (board card, MCP caller, folder menu) keep their own (sidebar-agent-tree spec §3).
  // Assigned once the sidebar state exists, below.
  const newAgentRef = useRef<() => void>(() => openNewSession());

  const [settingsMachineId, setSettingsMachineId] = useState<string | undefined>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [activityExceptionSeed, setActivityExceptionSeed] =
    useState<AssignmentExceptionSeed | null>(null);
  const [migrationDismissed, setMigrationDismissed] = useState(false);
  const [webPromptOpen, setWebPromptOpen] = useState(false);
  const [docState, dispatchDocs] = useReducer(docsReducer, initialDocs);
  // Latest docs for effects that must read them without re-firing on every docs change (the
  // closeSession view-state eviction sweep is keyed on the session set, not on docs).
  const docsRef = useRef(docState.docs);
  docsRef.current = docState.docs;
  const [files, setFiles] = useState<Map<string, FileContentDTO>>(new Map());
  const [diffs, setDiffs] = useState<Map<string, FileDiffDTO>>(new Map());
  // Every re-read of an open diff tab goes through here (spec 2026-09-22-scoped-diff-tabs §3).
  const diffReadQueueRef = useRef<DiffReadQueue>(
    createDiffReadQueue((t) =>
      post({ type: 'readDiff', path: t.path, ...scopeDiffArgs(t.diffScope ?? 'all') }),
    ),
  );
  const rereadOpenDiffs = useCallback((match: (doc: OpenDoc) => boolean) => {
    for (const t of diffReadTargets(docsRef.current, match)) diffReadQueueRef.current.request(t);
  }, []);
  useEffect(() => {
    for (const t of diffReadTargets(docState.docs, (d) => !diffs.has(diffTabKey(d))))
      diffReadQueueRef.current.ensure(t);
  }, [docState.docs, diffs]);
  // Content outlives its tab only as a bounded cache; see content-cache.ts for what stays.
  const reviewDiffPins = useSyncExternalStore(subscribePinnedDiffs, getPinnedDiffs, getPinnedDiffs);
  // biome-ignore lint/correctness/useExhaustiveDependencies: files/diffs re-trigger it so a reply for a closed tab is pruned on arrival
  useEffect(() => {
    setFiles((m) => pruneFiles(m, docState.docs));
    setDiffs((m) => pruneDiffs(m, docState.docs, reviewDiffPins));
  }, [docState.docs, files, diffs, reviewDiffPins]);
  // After the close dispatch, so releaseFileTab has already dropped the path's dirty/save state.
  useEffect(() => syncOpenFileTabs(docState.docs), [docState.docs]);
  const filesRef = useRef(files);
  filesRef.current = files;
  const [palette, setPalette] = useState<{ initialQuery: string } | null>(null);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('general');
  const [settingsAboutReleaseNotes, setSettingsAboutReleaseNotes] = useState(false);
  const [settingsFocusCli, setSettingsFocusCli] = useState<AgentCli | undefined>(undefined);
  const [settingsMcpTab, setSettingsMcpTab] = useState<McpTabId>('settings');
  const [settingsAgentKey, setSettingsAgentKey] = useState<string | undefined>(undefined);
  const [settingsSeq, setSettingsSeq] = useState(0);
  const [recentsBySession, setRecentsBySession] = useState<Record<string, RecentDoc[]>>({});
  const pushRecentRef = useRef<
    (kind: 'file' | 'diff', path: string, sessionId: string, diffScope?: DiffTabScope) => void
  >(() => {});
  const [corpus, setCorpus] = useState<FolderCorpus>({});
  const [menu, setMenu] = useState<MenuState | null>(null);
  // The row menu's Permissions submenu (canvas E1). Its own state: the row menu closes after the
  // activating item's handler runs, which would otherwise close the submenu it just opened.
  useEffect(() => {
    const open = menu;
    return () => open?.onClosed?.();
  }, [menu]);
  // Multi-window Slice B: the other open windows for the "Move to window…" picker. Updated
  // from the host's `win:list` broadcast; this window's own id comes from `state.windowId`.
  const [winList, setWinList] = useState<{ id: number; title: string; sessionCount: number }[]>([]);
  const [renamingId, setRenamingId] = useState<string | undefined>(undefined);
  const slot = useModalSlot();
  const showConfirm = useCallback(
    (state: ConfirmState) => slot.open({ kind: 'confirm', key: nextModalKey(), state }),
    [slot],
  );
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null);
  const [updateDismissed, setUpdateDismissed] = useState(false);
  const dismissUpdate = useCallback(() => setUpdateDismissed(true), []);
  const revealUpdate = useCallback(() => setUpdateDismissed(false), []);
  const [installedNotes, setInstalledNotes] = useState<Extract<
    HostToWebview,
    { type: 'releaseNotes' }
  > | null>(null);
  const [installedToastDismissed, setInstalledToastDismissed] = useState(false);
  const [releaseNotesView, setReleaseNotesView] = useState<
    (ReleaseNotesView & { incoming: boolean }) | null
  >(null);
  const releaseNotesOpen =
    releaseNotesView !== null && (!releaseNotesView.incoming || installedNotes !== null);
  const openIncomingNotes = useCallback(() => {
    if (updateStatus?.version && updateStatus.releaseNotes?.trim()) {
      setReleaseNotesView({
        version: updateStatus.version,
        notes: updateStatus.releaseNotes,
        incoming: true,
      });
    }
  }, [updateStatus]);
  // This window's sidebar UI: hydrated once from the host, edits persisted back
  // (sidebar-tree-state.tsx). The ref is the authority so a step never reads a stale render.
  const [sidebarSync, setSidebarSync] = useState(INITIAL_SIDEBAR_UI_SYNC);
  const sidebarSyncRef = useRef(sidebarSync);
  const applySidebarUi = useCallback((event: { kind: 'init' | 'edit'; ui: SidebarUiState }) => {
    const step = stepSidebarUi(sidebarSyncRef.current, event);
    sidebarSyncRef.current = step.sync;
    setSidebarSync(step.sync);
    if (step.persist) post({ type: 'window:sidebar', sidebarUi: step.persist });
  }, []);
  const updateSidebarUi = useCallback(
    (next: SidebarUiState | ((current: SidebarUiState) => SidebarUiState)) => {
      const current = sidebarSyncRef.current.ui;
      const ui = typeof next === 'function' ? next(current) : next;
      if (ui !== current) applySidebarUi({ kind: 'edit', ui });
    },
    [applySidebarUi],
  );
  const expandTreeParent = useCallback(
    (id: string) => {
      updateSidebarUi((current) =>
        current.foldedSessions.includes(id)
          ? { ...current, foldedSessions: current.foldedSessions.filter((folded) => folded !== id) }
          : current,
      );
    },
    [updateSidebarUi],
  );
  // D3: session icon-picker modal state. `null` = closed; non-null = picker open for session.id.
  const [iconPickerSessionId, setIconPickerSessionId] = useState<string | null>(null);
  const [movePicker, setMovePicker] = useState<{
    sessionId: string;
    at: { x: number; y: number };
  } | null>(null);
  const closeMovePicker = useCallback(() => setMovePicker(null), []);
  const [timedMessageFor, setTimedMessageFor] = useState<string | null>(null);
  const [workspacePermissions, setWorkspacePermissions] = useState<{
    sessionId: string;
    stage?: AgentStage;
    opener?: HTMLElement;
    revision: number;
  } | null>(null);
  const closeWorkspacePermissions = useCallback(() => setWorkspacePermissions(null), []);
  const openWorkspacePermissions = (
    sessionId: string,
    stage?: AgentStage,
    trigger?: HTMLElement,
  ) => {
    const opener =
      trigger ??
      document.querySelector<HTMLElement>(`.session[data-sessionid="${CSS.escape(sessionId)}"]`) ??
      (document.activeElement instanceof HTMLElement ? document.activeElement : undefined);
    setWorkspacePermissions((previous) => ({
      sessionId,
      stage,
      opener,
      revision: (previous?.revision ?? 0) + 1,
    }));
  };

  /** The palette acts on the ACTIVE session; the session bar, the card menu and the stale card name one. */
  const openTimedMessages = useCallback(
    (sessionId?: string) => {
      const target = sessionId ?? activeId;
      if (!target) {
        pushToast({ message: 'Open a session first.', variant: 'error' });
        return;
      }
      setTimedMessageFor(target);
    },
    [activeId],
  );

  const [centerView, setCenterView] = useState<CenterView>('editor');
  const centerViewRef = useRef(centerView);
  centerViewRef.current = centerView;
  // see split-editor spec §4: a switch mid-drag abandons it (its source tab may never see dragend).
  // biome-ignore lint/correctness/useExhaustiveDependencies: the deps are the triggers, not inputs.
  useEffect(() => endTabDrag(), [activeId, centerView]);
  const [splitId, setSplitId] = useState<string | null>(null);
  const dragRegionRef = useRef<Region | null>(null);
  const [dockInsertion, setDockInsertion] = useState<number | null>(null);
  const {
    hydrate,
    settings,
    update,
    flushPending: flushSettings,
    settleServerPatch,
  } = useSettings();
  useMonacoNavKeybindings(settings.shortcuts);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  // A path's rows in the unsaved-files dialog show their folder relative to the owning session's
  // deepest root.
  const rootOf = useCallback((path: string) => {
    const owner = docsRef.current.find((d) => d.kind === 'file' && d.path === path)?.sessionId;
    const session = sessionsRef.current.find((x) => x.id === owner);
    let best: string | undefined;
    for (const root of session ? [session.home, ...session.roots] : []) {
      if (pathBelow(path, root) === null) continue;
      if (best === undefined || canonicalPath(root).length > canonicalPath(best).length)
        best = root;
    }
    return best;
  }, []);
  // Read through a ref: the rows are computed further down, and the dialog asks at close time.
  const remoteRowsRef = useRef<readonly RemoteSessionRow[]>([]);
  const labelOf = useCallback((key: string) => {
    const d = docsRef.current.find((x) => x.kind === 'remote-file' && x.id === key);
    if (!d?.machine) return undefined;
    const { machineId, sessionId } = d.machine;
    const machine =
      remoteRowsRef.current.find(
        (r) => r.key.machineId === machineId && r.key.sessionId === sessionId,
      )?.machineName ?? MACHINES_STR.anotherMachine;
    const sep = Math.max(d.path.lastIndexOf('/'), d.path.lastIndexOf('\\'));
    return {
      name: d.path.slice(sep + 1),
      dir: MACHINES_STR.remoteFileWhere(d.path.slice(0, Math.max(sep, 0)), machine),
    };
  }, []);
  const dirtyClose = useDirtyClose({ saves: allSaves, rootOf, labelOf, slot });
  const dirtyCloseRef = useRef(dirtyClose);
  dirtyCloseRef.current = dirtyClose;
  const sessionDirty = useCallback(
    (ids: readonly string[]) => sessionDirtyPaths(docsRef.current, ids, getDirtySnapshot()),
    [],
  );
  // Closing or moving sessions that own unsaved files asks first (dirty-quit-guard spec §2.2); a
  // proceed after Save All or Don't Save means the buffers may be dropped.
  const guardSessionRemoval = useCallback(
    (
      ids: string[],
      reason: 'sessionClose' | 'sessionMove',
      proceed: () => void,
      opts?: { exitedSession?: string },
    ) => {
      const paths = sessionDirty(ids);
      if (paths.length === 0) {
        proceed();
        return;
      }
      const targets = sessionsRef.current.filter((x) => ids.includes(x.id));
      const live = reason === 'sessionMove' ? [] : targets.filter((x) => x.status === 'running');
      const titleOf = new Map(targets.map((x) => [x.id, x.name]));
      const sessionOf = (path: string) => {
        const owner = ids.find((id) =>
          docsRef.current.some((d) => d.kind === 'file' && d.path === path && d.sessionId === id),
        );
        return owner === undefined ? undefined : titleOf.get(owner);
      };
      void dirtyCloseRef.current
        .ask({
          reason,
          paths,
          running: live.length,
          busy: live.filter((x) => x.busy).length,
          exitedSession: opts?.exitedSession,
          grouped: ids.length > 1,
          sessionOf,
        })
        .then((answer) => {
          if (answer !== 'cancel') proceed();
        });
    },
    [sessionDirty],
  );
  const selectAgent = useCallback((sessionId: string) => {
    setActiveRemote(null);
    setActiveId(sessionId);
    setCenterView('editor');
  }, []);
  // A remote session's unsaved file tabs ask before it closes, as a local session's files do.
  const confirmRemoteClose = useCallback(
    async (key: RemoteKey): Promise<boolean> => {
      const owner = remoteKeyId(key);
      const paths = sessionDirty([owner]);
      if (paths.length === 0) {
        const row = remoteRowsRef.current.find(({ id }) => id === owner);
        const message =
          row &&
          remoteCloseConfirmation(
            row,
            settings.confirmCloseRunning,
            docsRef.current.some((doc) => doc.sessionId === owner),
          );
        if (!message) return true;
        return new Promise<boolean>((resolve) =>
          showConfirm({
            title: 'Close session?',
            message,
            confirmLabel: 'Close session',
            danger: true,
            onConfirm: () => resolve(true),
            onCancel: () => resolve(false),
          }),
        );
      }
      const answer = await dirtyCloseRef.current.ask({
        reason: 'sessionClose',
        paths,
        running: 1,
        busy: 0,
      });
      return answer !== 'cancel';
    },
    [sessionDirty, settings.confirmCloseRunning, showConfirm],
  );
  const [quitLocked, setQuitLocked] = useState(false);
  const responder = useMemo(
    () =>
      createQuitResponder({
        post,
        autoSaveMode: () => settingsRef.current.autoSave,
        flushSettings,
        saves: fileSaves,
        dirtyPaths: () => [...getDirtySnapshot()],
        askDirty: (req) => dirtyCloseRef.current.ask(req),
        askSessions: ({ reason, running, busy, onShown, signal }) =>
          new Promise<boolean | { proceed: boolean; stopAgents?: boolean }>((resolve) => {
            const key = nextModalKey();
            signal.addEventListener(
              'abort',
              () => {
                slot.close(key);
                resolve(false);
              },
              { once: true },
            );
            slot.open({
              kind: 'confirm',
              key,
              state: quitConfirmState({
                running,
                busy,
                reason,
                onShown,
                resolve,
                trayHint: trayHintFromHost(window.agentDeck),
              }),
            });
          }),
        focusDialog: focusOpenModal,
        setLocked: setQuitLocked,
        wait: (ms) => new Promise((r) => setTimeout(r, ms)),
        log: (message) => logToHost(message, { level: 'warn', scope: 'quit' }),
      }),
    [slot, flushSettings],
  );

  // ---- App-level undo/redo for file-explorer operations ----
  const [fsUndoState, setFsUndoState] = useState<FsUndoState>({ undo: [], redo: [] });
  // Keep undo state in a ref so the async executor can always read the latest value.
  const fsUndoRef = useRef(fsUndoState);
  fsUndoRef.current = fsUndoState;

  // Subscribe to the shared dirty set so we can check dirty state on tab close.
  const dirtySet = useSyncExternalStore(subscribeDirty, getDirtySnapshot, getDirtySnapshot);

  // Panel visibility is persisted LAYOUT state (mirrors panel order/widths), so a
  // hidden panel stays hidden across reloads. The center column is flex, so
  // filtering a hidden region out of `visibleOrder` reflows the center wider.
  const sidebarCollapsed = settings.sidebarCollapsed;
  const explorerCollapsed = settings.explorerCollapsed;
  const toggleSidebar = useCallback(
    () => update({ sidebarCollapsed: !settings.sidebarCollapsed }),
    [settings.sidebarCollapsed, update],
  );
  // Set once useReviewModeLayout runs, far below (needs rightPaneRef/reviewMode); reached via a
  // ref so this declaration doesn't have to move past everything that already closes over it.
  const userToggledExplorerRef = useRef<() => void>(() => {});
  const toggleExplorer = useCallback(() => {
    userToggledExplorerRef.current();
    update({ explorerCollapsed: !settings.explorerCollapsed });
  }, [settings.explorerCollapsed, update]);
  const togglePanel = useCallback(
    (panel: HideablePanel) => (panel === 'sessions' ? toggleSidebar() : toggleExplorer()),
    [toggleSidebar, toggleExplorer],
  );

  useEffect(() => {
    return subscribe((msg) => {
      if (msg.type === 'state') {
        setState(msg);
        hydrate(msg.settings);
      } else if (msg.type === 'win:list') setWinList(msg.windows);
      else if (msg.type === 'window:sidebarInit')
        applySidebarUi({ kind: 'init', ui: parseSidebarUi(msg.sidebarUi) });
      else if (msg.type === 'repoDelta') {
        setSnapshots((prev) => applyRepoDelta(prev, msg, visibleIdsRef.current));
      } else if (msg.type === 'fileContent') {
        // K3 dirty-buffer protection: a fresh disk read must NOT replace the map entry
        // for a path whose Monaco buffer is dirty — CodeViewer's seed effect is keyed on
        // `doc.content`, so re-seeding would destroy the user's unsaved edits. A clean
        // path picks up the fresh content. See file-freshness.ts.
        const path = msg.doc.path;
        if (shouldReplaceContent(path, getDirtySnapshot().has(path))) {
          setFiles((m) => new Map(m).set(path, msg.doc));
        }
      } else if (msg.type === 'fileDiff') {
        const key = diffKey(msg.doc.path, scopeFromDiffArgs(msg));
        setDiffs((m) => setNewest(m, key, msg.doc));
        diffReadQueueRef.current.settle(key);
      } else if (msg.type === 'searchResults') {
        setCorpus((c) => acceptSearchResults(c, msg, presentFolders(activeRef.current)));
      } else if (msg.type === 'projectFiles') {
        // Content to the language worker as extraLibs — NOT a Monaco model per project file
        // (that loop was what made opening a file janky). See webview/ts-project.ts.
        for (const path of msg.removed ?? [])
          forgetIndexedPath(path, (p) =>
            docStateRef.current.docs.some((d) => d.kind === 'file' && pathBelow(d.path, p) === ''),
          );
        applyProjectFiles(msg);
      } else if (msg.type === 'error') {
        // A host-side failure (e.g. a failed `.conduit/` save) must be VISIBLE, not
        // silently dropped (ADR §5), so the user never "thinks it saved and didn't."
        logToHost(`host error: ${msg.message}`);
        showConfirm({
          title: 'Something went wrong',
          message: msg.message,
          confirmLabel: 'Dismiss',
          onConfirm: () => {},
        });
      } else if (msg.type === 'activateSession') {
        // Host requests the renderer to bring a session into focus — e.g. after the
        // user clicks an OS notification for a backgrounded session (T1A).
        selectAgent(msg.sessionId);
      } else if (msg.type === 'suppressAutoSwitch') {
        // Sent before the state post that introduces the session, so the autoSwitch effect sees
        // the id when that session first appears (control-tools spec §3.1, focus).
        suppressedAutoSwitchRef.current.add(msg.sessionId);
      } else if (msg.type === 'restoreDocs') {
        // editor-tabs-persist: buffer the persisted tabs and apply once this window's sessions
        // are known (see applyRestore). One-shot — a re-sent `restoreDocs` (e.g. a second
        // `ready`) is ignored so it can't wipe tabs the user has since opened.
        if (!restoredOnceRef.current) {
          pendingRestoreDocsRef.current = msg.docs;
          applyRestoreRef.current();
        }
      } else if (msg.type === 'osOpen:picker') {
        setOsOpenPicker(msg.picker);
      } else if (msg.type === 'openFileInEditor') {
        // OS "Open with Conduit" or an MCP open_file: enqueue the open; the flush effect opens it
        // once the target session is present in state (it may have just been created host-side).
        pendingOsOpensRef.current.push(msg);
        flushOsOpensRef.current();
      } else if (msg.type === 'fileChanged') {
        // A file open in a tab changed on disk. Re-read it; the fileContent handler's
        // dirty-buffer protection still withholds clobbering an unsaved buffer.
        post({ type: 'readFile', path: msg.path });
        // The guest re-fetches from disk, so the nonce — not doc.content — is the signal:
        // readFile truncates at MAX_BYTES (src/file-service.ts:17), so two versions of a
        // large file sharing their first 2 MB, or a byte-identical rewrite, would produce
        // no change to compare.
        const changed = docStateRef.current.docs.find(
          (d) => d.kind === 'file' && d.path === msg.path && isHtmlDocPath(d.path),
        );
        if (changed) {
          for (const g of tabGroupsOf(docStateRef.current, changed.id)) {
            bumpHtmlReload(tabStateKey(changed.id, g));
          }
        }
      } else if (msg.type === 'releaseNotes') {
        setInstalledNotes(msg);
      } else if (msg.type === 'updateStatus') {
        setUpdateStatus(msg);
        // These need the user even if they dismissed the card during the download. The
        // Settings → About row reflects the rest of the lifecycle inline, so no card is needed.
        if (
          msg.status === 'ready' ||
          msg.status === 'refused' ||
          (msg.status === 'error' && msg.installing)
        )
          setUpdateDismissed(false);
        // An install that failed after "Restart to update" leaves the app running with no visible
        // change, so the one failure with a fix the user can run gets a toast that stays (CON-48).
        if (msg.status === 'error' && msg.command !== undefined && msg.message !== undefined)
          pushToast({ message: msg.message, code: msg.command, variant: 'error', durationMs: 0 });
      } else if (msg.type === 'confirmQuit') {
        void responder.onConfirmQuit(msg);
      } else if (msg.type === 'confirmStopAgentsFailed') {
        setQuitLocked(false);
        showConfirm(
          quitStopFailureDialog(msg.reason, (choice) => {
            if (choice !== 'cancel') setQuitLocked(true);
            post({ type: 'stopAgentsFailureDecision', requestId: msg.requestId, choice });
          }),
        );
      } else if (msg.type === 'server:state') {
        setServerState(msg.state);
      } else if (msg.type === 'serverSettings:result') {
        settleServerPatch(msg.requestId, msg.ok, msg.settings);
      } else if (msg.type === 'quitAborted') {
        responder.onQuitAborted(msg.requestId);
      }
    });
  }, [hydrate, showConfirm, responder, settleServerPatch, applySidebarUi, selectAgent]);

  // `ready` is the handshake the host answers with the whole startup burst (state, win:list,
  // restoreDocs, review:marks), so it must not be posted before this subscription exists. It used
  // to fire at module scope in index.tsx, covered only by message-bus.ts's buffer — which holds
  // messages while NOBODY is subscribed, and `review-marks-store.ts` subscribes at import time.
  // The burst was then delivered to that store alone and the initial `state` was lost.
  // Mount-only deps: a re-post makes the host re-send its one-shot restoreDocs.
  useEffect(() => {
    post({ type: 'ready' });
    post({ type: 'getReleaseNotes' });
  }, []);

  // K3: subscribe to successful saves so the files map is updated immediately
  // (without a host round-trip). This ensures the markdown rendered view shows
  // fresh content after an in-editor save, regardless of which path triggered it.
  useEffect(() => {
    return onFileSaved((path, content) => {
      setFiles((m) => {
        const existing = m.get(path);
        if (!existing) return m;
        return new Map(m).set(path, { ...existing, content });
      });
    });
  }, []);

  useEffect(
    () => fileSaves.configure({ mode: settings.autoSave, delayMs: settings.autoSaveDelay }),
    [settings.autoSave, settings.autoSaveDelay],
  );

  useEffect(() => {
    const onBlur = () => {
      void fileSaves.flushAll('windowBlur');
    };
    window.addEventListener('blur', onBlur);
    return () => window.removeEventListener('blur', onBlur);
  }, []);

  // Best-effort save-all on unload: the browser preview's only guard, and under Electron the
  // backstop for every path where the close guard gives up. Only a Don't Save answer skips it
  // (dirty-quit-guard spec D2, B3).
  useEffect(() => {
    const onUnload = () => {
      if (isHosted && responder.discarded()) return;
      const dirty = getDirtySnapshot();
      if (dirty.size > 0) void saveAllDirtyDocs(dirty);
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [responder]);

  const hostSessions: Session[] = useMemo(() => state?.sessions ?? [], [state]);
  // Snooze is applied here, above everything that reads a session's attention state, so the
  // rail and the topbar's aggregate chip can never disagree about who is waiting (D16).
  const { sessions, snooze, snoozed } = useSnooze(hostSessions);
  const mcp = useConduitMcp();
  const settingsOpenerRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const el = settingsOpenerRef.current;
    if (settingsOpen || !el) return;
    settingsOpenerRef.current = null;
    const sessionId = activeIdRef.current;
    if (el.isConnected) el.focus();
    else if (sessionId) requestDocFocus(terminalFocusKey(sessionId));
  }, [settingsOpen]);

  const openSettingsAt = useCallback(
    (
      tab: SettingsTab,
      cli?: AgentCli,
      opts?: {
        releaseNotes?: boolean;
        mcpTab?: McpTabId;
        agentKey?: string;
        machineId?: string;
      },
    ) => {
      setSettingsTab(tab);
      setSettingsFocusCli(cli);
      setSettingsAboutReleaseNotes(!!opts?.releaseNotes);
      setSettingsMcpTab(opts?.mcpTab ?? 'settings');
      setSettingsAgentKey(opts?.agentKey);
      setSettingsMachineId(opts?.machineId);
      setSettingsSeq((n) => n + 1);
      if (
        settingsOpenerRef.current === null &&
        document.activeElement instanceof HTMLElement &&
        document.activeElement !== document.body
      ) {
        settingsOpenerRef.current = document.activeElement;
      }
      setSettingsOpen(true);
    },
    [],
  );

  const [activityScope, setActivityScope] = useState<ActivityScope>({});
  const closeSettings = useCallback(() => {
    setSettingsAboutReleaseNotes(false);
    setActivityExceptionSeed(null);
    setActivityScope({});
    setSettingsOpen(false);
  }, []);
  const openActivity = useCallback(
    (scope: ActivityScope = {}) => {
      setActivityScope(scope);
      openSettingsAt('mcp', undefined, { mcpTab: 'activity' });
    },
    [openSettingsAt],
  );
  const { refusalsBySession, openRefusal } = usePermissionRefusals(hostSessions, openActivity);
  const permissionCoverageRef = useRef({
    sessions: hostSessions,
    policy: mcp.state?.policy.sessions,
  });
  permissionCoverageRef.current = { sessions: hostSessions, policy: mcp.state?.policy.sessions };
  // The row menu can outlive a policy change; its Permissions submenu reads the live one.
  const mcpPolicyRef = useRef(mcp.state?.policy);
  mcpPolicyRef.current = mcp.state?.policy;
  const serverStateRef = useRef(serverState.state);
  serverStateRef.current = serverState.state;
  const asks = useAsks();
  const agents: AgentDefinition[] = state?.agents ?? [];

  useEffect(() => {
    if (
      workspacePermissions &&
      (settingsOpen ||
        !canOpenSessionPermissions(
          workspacePermissions.sessionId,
          hostSessions,
          mcp.state?.policy.sessions,
        ))
    )
      closeWorkspacePermissions();
  }, [
    hostSessions,
    mcp.state?.policy.sessions,
    workspacePermissions,
    settingsOpen,
    closeWorkspacePermissions,
  ]);

  const relaunchPermissionSession = async (
    sessionId: string,
    expectedGeneration: number | null,
  ) => {
    const result = await requestHost(
      (requestId) => ({ type: 'session:restart', sessionId, requestId, expectedGeneration }),
      ['agentScope:result'],
      10_000,
    );
    if (!result?.ok)
      throw new Error(
        result?.reason === 'conversationResume'
          ? 'Conduit could not verify that this conversation can resume. The current agent is still running.'
          : (result?.reason ?? 'Restart timed out'),
      );
    requestAnimationFrame(() => requestTerminalFocus(sessionId));
  };
  const openSessionActivity = (sessionId: string, item?: ActivityScope['item']) => {
    if (workspacePermissions?.opener?.isConnected)
      settingsOpenerRef.current = workspacePermissions.opener;
    closeWorkspacePermissions();
    openActivity({ sessionId, item });
  };

  // Auto-switch to a newly created (running) session (when enabled).
  const knownIds = useRef<Set<string>>(new Set());
  // Ids an MCP open with focus:false introduced; each is consumed by the first state that adds it.
  const suppressedAutoSwitchRef = useRef(new Set<string>());
  useEffect(() => {
    const added = sessions.filter((s) => !knownIds.current.has(s.id));
    knownIds.current = new Set(sessions.map((s) => s.id));
    const suppressed = suppressedAutoSwitchRef.current;
    const pick = settings.autoSwitchSession ? pickAutoSwitch(added, suppressed) : undefined;
    for (const s of added) suppressed.delete(s.id);
    if (pick) setActiveId(pick);
  }, [sessions, settings.autoSwitchSession]);

  // Auto-relaunch stale sessions on the first state that carries the server's sessions (T1B).
  // A ref guards against re-firing on every subsequent state broadcast. Only fires
  // when the setting is ON; default is OFF so no behavior change for existing users.
  const autoRelaunchDoneRef = useRef(false);
  useEffect(() => {
    if (autoRelaunchDoneRef.current) return;
    if (!state) return;
    const targets = autoRelaunchTargets(
      { sessionsLoaded: state.sessionsLoaded, sessions },
      settings.autoRelaunchStale,
    );
    if (!targets) return;
    autoRelaunchDoneRef.current = true;
    for (const id of targets) {
      post({ type: 'relaunch', id });
    }
  }, [state, sessions, settings.autoRelaunchStale]);

  // When a session's PTY exits on its own (e.g. the user typed `exit`), close plain
  // shells automatically — warning first if the session owns open editor tabs. Agent
  // sessions keep their "Process exited / Restart" card. Each window only sees the
  // sessions it owns (host postState), so the owner reacts once; no double-handling.
  const prevStatusRef = useRef<Map<string, string>>(new Map());
  useEffect(() => {
    const prev = prevStatusRef.current;
    for (const s of sessions) {
      if (prev.get(s.id) === 'running' && s.status === 'exited') {
        const hasOpenEditors = docState.docs.some((d) => d.sessionId === s.id);
        const action = sessionExitAction({ agentId: s.agentId, hasOpenEditors });
        if (action === 'close') {
          post({ type: 'kill', id: s.id });
        } else if (action === 'warn' && sessionDirty([s.id]).length > 0) {
          guardSessionRemoval([s.id], 'sessionClose', () => post({ type: 'kill', id: s.id }), {
            exitedSession: s.name,
          });
        } else if (action === 'warn') {
          showConfirm({
            title: 'Terminal exited',
            message: `"${s.name}" exited and has open editor tabs. Close the session and its tabs?`,
            confirmLabel: 'Close session',
            danger: true,
            onConfirm: () => post({ type: 'kill', id: s.id }),
          });
        }
      }
    }
    prevStatusRef.current = new Map(sessions.map((s) => [s.id, s.status]));
  }, [sessions, docState.docs, showConfirm, sessionDirty, guardSessionRemoval]);

  // Relaunch all sessions that are currently stale (manual trigger — also used by
  // the "Relaunch all stale" command palette entry).
  const relaunchAllStale = useCallback(() => {
    const targets = relaunchableSessionIds(sessions);
    for (const id of targets) {
      post({ type: 'relaunch', id });
    }
  }, [sessions]);

  // Imperative bridge to the Explorer's RightPane so Mod+Shift+F can switch it to the
  // Search tab and focus the query input (L5).
  const rightPaneRef = useRef<RightPaneHandle | null>(null);
  // The one effective right-panel view (sidebar-agent-tree plan T1.3): header, panel and the
  // Changes subscription all read it. A transient imperative view sets it without touching the
  // remembered rightPaneTab; a changed preference (hydration, explicit pick) is adopted.
  const [rightTab, setRightTab] = useState<RightPaneTab>(settings.rightPaneTab);
  useEffect(() => setRightTab(settings.rightPaneTab), [settings.rightPaneTab]);
  const rightTabRef = useRef(rightTab);
  rightTabRef.current = rightTab;
  const [paneQueue] = useState(() => createPaneQueue<RightPaneHandle>());
  const [paneQueueSeq, setPaneQueueSeq] = useState(0);
  const runInPane = useCallback(
    (tab: RightPaneTab, action: (pane: RightPaneHandle) => void, open: boolean) => {
      const cur = settingsRef.current;
      const next = rightPanelTransition(
        { open: !cur.explorerCollapsed, view: tab, remembered: cur.rightPaneTab },
        { kind: 'imperative', view: tab, open },
      );
      setRightTab(next.view);
      if (next.open === cur.explorerCollapsed) update({ explorerCollapsed: !next.open });
      paneQueue.push(action);
      setPaneQueueSeq((n) => n + 1);
    },
    [update, paneQueue],
  );
  // Passive, not layout: child passive effects run first, so a pane mounting in this commit has
  // already adopted its remembered tab and the queued action's switch lands after it, not under it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the deps are the drain triggers.
  useEffect(() => {
    paneQueue.drain(rightPaneRef.current, !settings.explorerCollapsed);
  }, [paneQueueSeq, settings.explorerCollapsed]);
  // Open global search: ensure the Explorer panel is visible, then focus the Search tab.
  const openGlobalSearch = useCallback(
    (seed?: string) => runInPane('files', (pane) => pane.openSearch(seed), true),
    [runInPane],
  );
  // The Messages tab lives in the Explorer panel: it opens first, as openGlobalSearch does.
  const openMessages = useCallback(
    (filterHandle: Handle | null, threadId?: string, to?: Handle) =>
      runInPane('messages', (pane) => pane.showMessages(filterHandle, threadId, to), true),
    [runInPane],
  );

  // Declared ahead of every producer so each can record; the deps are assigned once `applyNav`
  // exists (the closeDocRef precedent).
  const navDepsRef = useRef<NavHistoryDeps>({
    currentEntry: () => null,
    isLive: () => false,
    isOnScreen: () => false,
    apply: async () => 'dead',
  });
  const { state: navState, recordNav, recordJump, goBack, goForward } = useNavHistory(navDepsRef);

  // Switch the center pane from an action id, via the single tested mapping.
  const openView = useCallback((actionId: string) => {
    const view = centerViewForAction(actionId);
    if (view) setCenterView(view);
  }, []);

  // R5.5: open the Review-changes view as a singleton editor tab (not a center-view
  // overlay). Ensure the center is on the editor so the tab area is visible, then
  // open/activate the review doc. Opening it again just re-activates the one tab.
  // `openReviewTab` stays argument-less: it is wired straight to onClick in several places,
  // where an extra parameter would be handed a MouseEvent.
  // Session-explicit: an MCP open names its caller, which may not be the shown session; only an
  // open into the shown session navigates or changes the center view.
  // A Review already on screen doesn't remount when reopened, so it only takes focus when newly
  // shown — what its own mount focus once did.
  const reviewShownIn = useCallback(
    (sessionId: string, g: GroupIndex) =>
      showsDoc(
        docStateRef.current,
        centerViewRef.current === 'editor' ? (activeIdRef.current ?? null) : null,
        sessionId,
        g,
        REVIEW_DOC_ID,
      ),
    [],
  );
  // `byUser`: a user's open lands keyboard focus in Review, as its mount did; a tool-driven one
  // lands it only through landToolOpen (spec 2026-10-30-conduit-mcp-app-control §2.1 "Focus").
  const openReviewIn = useCallback(
    (
      sessionId: string,
      source: ReviewSource,
      group?: GroupIndex,
      byUser = false,
      mode?: OpenMode,
    ) => {
      const shown = activeIdRef.current ?? '';
      const g = group ?? openTargetGroup(docStateRef.current, sessionId);
      const wasShown = reviewShownIn(sessionId, g);
      const background = mode === 'background';
      if (!background && sessionId === shown) {
        recordNav({ sessionId, doc: { kind: 'review', path: REVIEW_DOC_PATH } });
        setCenterView('editor');
      }
      dispatchDocs({
        type: 'openReview',
        sessionId,
        source,
        group: g,
        ...(background ? { mode: 'background' as const } : { shown }),
      });
      // After recordNav, which cancels any focus request still waiting to mount.
      if (byUser && !wasShown) focusView(sessionId, g, REVIEW_DOC_ID);
    },
    [recordNav, reviewShownIn],
  );
  const openReviewScoped = useCallback(
    (scope: ReviewScope, repoRoot?: string, group?: GroupIndex) =>
      openReviewIn(activeIdRef.current ?? '', workingSource(scope, repoRoot), group, true),
    [openReviewIn],
  );
  const openReviewTab = useCallback(() => openReviewScoped('all'), [openReviewScoped]);

  // Open/activate the singleton Review tab scoped to a COMMIT (source = that commit). Switches
  // the active session first when a target is given (like openFile), so a later terminal
  // commit-link can route to the clicked terminal's session. See
  // docs/specs/archive/2026-06-29-review-commit-source.md §3.1.
  // `repoRoot` scopes the review to a SPECIFIC repo — passed for a terminal commit click so the
  // review reads the commit from that terminal's cwd repo, not the pinned active repo (feat-link-cwd).
  const openReviewForCommit = useCallback(
    (
      sha: string,
      targetSessionId?: string,
      subject?: string,
      repoRoot?: string,
      group?: GroupIndex,
      byUser = false,
    ) => {
      const sessionId = targetSessionId ?? activeIdRef.current ?? '';
      const g = group ?? openTargetGroup(docStateRef.current, sessionId);
      // Every commit source names its repo (docs/specs/archive/2026-09-23-mf-review.md §2.1 S1) — but only
      // a detected one: with none, the unstamped source already reads the session's git root.
      const owner = sessionsRef.current.find((s) => s.id === sessionId);
      const root = repoRoot ?? (owner?.repos?.length ? gitRootForSession(owner) : undefined);
      const wasShown = reviewShownIn(sessionId, g);
      recordNav({ sessionId, doc: { kind: 'review', path: REVIEW_DOC_PATH } });
      setCenterView('editor');
      if (targetSessionId && targetSessionId !== activeIdRef.current) {
        setActiveId(targetSessionId);
        dispatchDocs({ type: 'switchSession', sessionId: targetSessionId });
      }
      dispatchDocs({
        type: 'openReview',
        sessionId,
        source: {
          kind: 'commit',
          sha,
          ...(subject ? { subject } : {}),
          ...(root ? { repoRoot: root } : {}),
        },
        group: g,
      });
      // As openReviewIn: only a user's open lands keyboard focus in Review.
      if (byUser && !wasShown) focusView(sessionId, g, REVIEW_DOC_ID);
    },
    [recordNav, reviewShownIn],
  );

  // Retarget the open Review tab from its breadcrumb selector (working ⇄ a commit ⇄ a compare).
  const setReviewSource = useCallback(
    (s: ReviewSource) => {
      if (s.kind === 'working') return openReviewScoped(s.scope ?? 'all', s.repoRoot);
      if (s.kind === 'commit')
        return openReviewForCommit(s.sha, undefined, s.subject, s.repoRoot, undefined, true);
      // range: a two-ref comparison rides the singleton review doc like any other source.
      openReviewIn(activeIdRef.current ?? '', s, undefined, true);
    },
    [openReviewScoped, openReviewForCommit, openReviewIn],
  );

  // git-history Slice A: open the commit-graph as a singleton center-pane doc for the
  // active session, mirroring openReviewTab. Re-opening just re-activates the one tab (and
  // transfers ownership to the now-active session). Without `repoRoot` it shows the active repo
  // (docs/specs/archive/2026-09-23-mf-changes.md §2.5).
  const openGitHistoryIn = useCallback(
    (sessionId: string, repoRoot?: string, reveal?: CommitNode, group?: GroupIndex) => {
      const shown = activeIdRef.current ?? '';
      if (sessionId === shown) {
        recordNav({ sessionId, doc: { kind: 'git-history', path: GIT_HISTORY_DOC_PATH } });
        setCenterView('editor');
      }
      const session = sessionsRef.current.find((s) => s.id === sessionId);
      const root = repoRoot ?? historyRepoFor(undefined, session);
      // Before the dispatch: a view that mounts on this open takes the reveal at mount.
      if (reveal && root !== undefined) requestHistoryReveal(sessionId, root, reveal);
      dispatchDocs({
        type: 'open',
        kind: 'git-history',
        path: GIT_HISTORY_DOC_PATH,
        sessionId,
        repoRoot: root,
        shown,
        group,
      });
    },
    [recordNav],
  );
  const openGitHistoryTab = useCallback(
    (repoRoot?: string) => openGitHistoryIn(activeIdRef.current ?? '', repoRoot),
    [openGitHistoryIn],
  );
  const retargetGitHistory = useCallback((repoRoot: string) => {
    dispatchDocs({
      type: 'open',
      kind: 'git-history',
      path: GIT_HISTORY_DOC_PATH,
      sessionId: activeIdRef.current ?? '',
      repoRoot,
    });
  }, []);

  // Latest docs snapshot in a ref so the global Mod+S handler (bound once) can route to
  // the ACTIVE doc's registered save without re-binding the listener on every doc change.
  const docStateRef = useRef(docState);
  docStateRef.current = docState;
  // Latest active session id in a ref so doc-open callbacks can stamp the owning
  // session without re-binding on every active-session change (see closeSession).
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  // Latest session list in a ref for the same reason: the plan toast is subscribed once for the
  // window's life and has to resolve a plan's owning session at CLICK time, not at subscribe time.
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;

  const backgroundFeedback = useBackgroundOpenFeedback();
  const reportBackground = backgroundFeedback.report;
  // Read BEFORE the dispatch: the outcome is what the open is about to do (spec
  // 2026-09-22-middle-click-new-tab §3). The session is named only when it isn't the active one.
  const reportBackgroundOpen = useCallback(
    (
      kind: LocalDocKind,
      path: string,
      targetSessionId: string,
      group: GroupIndex,
      diffScope?: DiffTabScope,
    ) => {
      const r = backgroundOpenOutcome(
        docStateRef.current,
        { kind, diffScope },
        path,
        targetSessionId,
      );
      const sessionName =
        r.ownerSessionId === activeIdRef.current
          ? null
          : (sessionsRef.current.find((s) => s.id === r.ownerSessionId)?.name ?? null);
      reportBackground({ id: r.id, title: r.title, outcome: r.outcome, sessionName, group });
    },
    [reportBackground],
  );

  // Open one of a commit's files as a `commit-diff` tab — from the commit detail rendered
  // inline in the history view (single-click = preview, double-click = pin, middle = background).
  const openCommitFile = useCallback(
    (sha: string, file: string, mode: OpenMode, repoRoot?: string, group?: GroupIndex) => {
      const sessionId = activeIdRef.current ?? '';
      const g = group ?? openTargetGroup(docStateRef.current, sessionId);
      if (mode === 'background') {
        reportBackgroundOpen('commit-diff', commitDiffPath(sha, file), sessionId, g);
      } else {
        recordNav({ sessionId, doc: { kind: 'commit-diff', path: commitDiffPath(sha, file) } });
        setCenterView('editor');
      }
      dispatchDocs({ type: 'openCommitFile', sha, file, sessionId, mode, repoRoot, group: g });
    },
    [recordNav, reportBackgroundOpen],
  );

  // A tab click / Ctrl+Tab / Mod+digit is an R1 producer; the Terminal stop never records
  // (docs/specs/archive/2026-09-22-editor-nav-history.md §2.2).
  const activateDocByUser = useCallback(
    (id: string | null, sessionId: string, group?: GroupIndex, focus = true) => {
      const doc = id === null ? undefined : docStateRef.current.docs.find((d) => d.id === id);
      const owner = doc?.sessionId ?? sessionId;
      const g = group ?? resolveActivateGroup(docStateRef.current, owner, id);
      if (doc) {
        const pos = doc.kind === 'file' ? liveCursor(doc.path, g) : undefined;
        recordNav(navEntryFor(doc, pos, g));
        if (doc.kind === 'file' || doc.kind === 'diff') {
          pushRecentRef.current(doc.kind, doc.path, owner, doc.diffScope);
        }
      }
      dispatchDocs({ type: 'activate', id, sessionId, group });
      // After recordNav, which cancels any focus request still waiting to mount.
      if (focus) focusView(owner, g, id);
    },
    [recordNav],
  );

  const focusGroup = useCallback((group: GroupIndex) => {
    const sessionId = activeIdRef.current;
    if (sessionId) dispatchDocs({ type: 'focusGroup', sessionId, group });
  }, []);

  /** Split Right on group 1's active tab, or on `target` (from group 1's strip or a tab menu),
   *  activating group 1 first. */
  const splitRight = useCallback((target?: OpenDoc) => {
    const sessionId = activeIdRef.current;
    if (!sessionId) return;
    const layout = layoutOf(docStateRef.current, sessionId);
    const announce = (text: string) => {
      if (navLiveRef.current) navLiveRef.current.textContent = text;
    };
    if (layout.activeGroup === 2 && !target) {
      announce(SPLIT_COPY.capReached);
      return;
    }
    const id = target?.id ?? layout.groups[0].active;
    const doc = docStateRef.current.docs.find((d) => d.id === id);
    if (!doc) return;
    if (layout.activeGroup === 2) dispatchDocs({ type: 'focusGroup', sessionId, group: 1 });
    if (doc.id !== layout.groups[0].active) {
      dispatchDocs({ type: 'activate', id: doc.id, sessionId, group: 1 });
    }
    const landed = pinTabStateForMove(doc);
    if (!layout.groups[1]?.tabs.some((t) => t.id === landed.id)) {
      carryTabState(landed, 1, 2, splitBehavior(doc.kind) === 'duplicate' ? 'copy' : 'move');
    }
    dispatchDocs({ type: 'splitRight', sessionId });
    announce(SPLIT_COPY.splitOpened(doc.title));
    focusView(sessionId, 2, landed.id);
  }, []);

  const moveTabToGroup = useCallback(
    (id: string, toGroup: GroupIndex, beforeId: string | null, duplicate: boolean) => {
      const sessionId = activeIdRef.current;
      if (!sessionId) return;
      const layout = layoutOf(docStateRef.current, sessionId);
      const from: GroupIndex = toGroup === 1 ? 2 : 1;
      const src = layout.groups[from - 1];
      const dst = layout.groups[toGroup - 1];
      const doc = docStateRef.current.docs.find((d) => d.id === id);
      if (!doc || !src?.tabs.some((t) => t.id === id)) return;
      const copy = duplicate && splitBehavior(doc.kind) === 'duplicate';
      const landed = pinTabStateForMove(doc);
      if (!dst?.tabs.some((t) => t.id === landed.id)) {
        carryTabState(landed, from, toGroup, copy ? 'copy' : 'move');
      } else if (!copy) {
        dropTabState(landed, from);
      }
      dispatchDocs({ type: 'moveTab', sessionId, id, toGroup, beforeId, duplicate: copy });
      const said = !copy
        ? SPLIT_COPY.moved(doc.title, toGroup)
        : toGroup === 2
          ? SPLIT_COPY.splitOpened(doc.title)
          : null;
      if (said !== null && navLiveRef.current) navLiveRef.current.textContent = said;
      focusView(sessionId, toGroup, landed.id);
    },
    [],
  );

  const focusGroupByCommand = useCallback((group: GroupIndex) => {
    const sessionId = activeIdRef.current;
    if (!sessionId) return;
    const target = layoutOf(docStateRef.current, sessionId).groups[group - 1];
    if (!target) return;
    dispatchDocs({ type: 'focusGroup', sessionId, group });
    focusView(sessionId, group, target.active);
  }, []);

  const openGlobalSearchSeeded = useCallback(() => {
    const sessionId = activeIdRef.current ?? '';
    openGlobalSearch(
      searchSeedFromSelection(
        docStateRef.current.docs,
        docStateRef.current.activeId,
        sessionId,
        activeGroupOf(docStateRef.current, sessionId),
      ),
    );
  }, [openGlobalSearch]);

  // OS and MCP file-open requests (openFileInEditor) that arrived before their target session
  // landed in `state`. The host may create a session and immediately send the open; the
  // session id only becomes addressable once its `state` broadcast arrives. We enqueue
  // every request and drain it from the sessions-flush effect once the session exists, so
  // a just-created-session open is never dropped (open-after-ready). See electron/main.ts.
  const pendingOsOpensRef = useRef<FileOpenRequest[]>([]);

  // editor-tabs-persist: the one-shot `restoreDocs` payload, buffered until this window's
  // sessions land (so owner sessionIds resolve), then applied exactly once. `applyRestoreRef`
  // lets the message handler trigger the apply without depending on the (sessions-keyed) callback.
  const pendingRestoreDocsRef = useRef<PersistedDoc[] | null>(null);
  const restoredOnceRef = useRef(false);
  const applyRestoreRef = useRef<() => void>(() => {});

  // Stable refs for the fs-undo handlers — populated after their useCallback
  // declarations below. Using refs keeps actionMap free of those deps (which
  // would otherwise create a circular ordering problem: actionMap is declared
  // before `active` is derived, but doUndo/doRedo depend on active-derived hooks).
  const doUndoRef = useRef<() => void>(() => {});
  // Declared after the fs-undo handlers that call it.
  const retargetDocsRef = useRef<(from: string, to: string) => void>(() => {});
  const doRedoRef = useRef<() => void>(() => {});
  // closeTab is declared later (it depends on hooks below); the shortcut handler reaches
  // it through this ref to avoid the same ordering problem as undo/redo.
  const closeTabRef = useRef<(id: string, group: GroupIndex) => Promise<boolean>>(() =>
    Promise.resolve(false),
  );
  /** Ctrl+W, a tab's own close and the tab menu's closes: focus lands on what the group shows next
   *  (spec §10). A close from the strip or the menu that lands on the Terminal focuses its button
   *  rather than xterm, as a click on that button does. */
  const closeTabsByUser = useCallback(
    async (
      ids: readonly string[],
      group: GroupIndex,
      terminalLanding: 'xterm' | 'button' = 'xterm',
    ) => {
      const sessionId = docStateRef.current.docs.find((d) => d.id === ids[0])?.sessionId;
      if (sessionId === undefined) return;
      const gone: string[] = [];
      for (const id of [...ids].reverse()) {
        if (!(await closeTabRef.current(id, group))) continue;
        gone.push(id);
      }
      if (gone.length === 0) return;
      // Whether or not the closes have rendered yet, this is the state after them: the reducer
      // ignores a close whose tab is already gone.
      const after = layoutOf(
        gone.reduce((s, id) => docsReducer(s, { type: 'close', id, group }), docStateRef.current),
        sessionId,
      );
      const g = after.groups[group - 1] ? group : 1;
      const next = after.groups[g - 1]?.active ?? null;
      if (next === null && terminalLanding === 'button') {
        requestDocFocus(terminalTabFocusKey(sessionId));
      } else {
        focusView(sessionId, g, next);
      }
    },
    [],
  );
  // Nav back/forward (modal-guarded) are declared after useNavHistory below; actionMap
  // reaches them through refs to avoid the same ordering problem as undo/redo.
  const navBackRef = useRef<() => void>(() => {});
  // The shortcut table is built above the request state it reads, so it calls through a ref.
  const openSoonestRequestRef = useRef<() => void>(() => {});
  const navForwardRef = useRef<() => void>(() => {});
  const openShellRef = useRef<() => void>(() => {});
  const reopenLastRef = useRef<() => void>(() => {});
  openShellRef.current = () => {
    const target = plainShellTarget(state?.repos ?? [], agents, settings.defaultAgentId);
    if (target) post({ type: 'openRepo', path: target.path, agentId: target.agentId });
  };
  reopenLastRef.current = () => {
    const target = lastSessionTarget(state?.repos ?? [], agents, Date.now());
    if (target) post({ type: 'openRepo', path: target.path, agentId: target.agentId });
  };
  // Reopen-closed-tab (Mod+Shift+T): a bounded LIFO of recently-closed reopenable docs and
  // the reopen action. Both are refs so closeTab/actionMap don't re-bind on every close;
  // reopenClosedTab depends on openFile/openDiff/openWeb declared further below.
  const closedTabsRef = useRef<ClosedTab[]>([]);
  const reopenClosedTabRef = useRef<() => void>(() => {});
  const reopenQueue = useRef(Promise.resolve());
  // Polite live region announcing the landed location after a Back/Forward traversal — a
  // same-type editor→editor jump isn't conveyed by focus alone (spec §10).
  const navLiveRef = useRef<HTMLDivElement>(null);

  // A tool's open that hid the element holding the keyboard lands it in the opened view, and says
  // who opened what (spec 2026-10-30-conduit-mcp-app-control §2.1 "Focus").
  const mcpSessionsRef = useRef(mcp.state?.sessions);
  mcpSessionsRef.current = mcp.state?.sessions;
  const announceReopen = useMemo(() => createLiveAnnouncer(() => navLiveRef.current), []);
  const announceToolOpen = useMemo(() => createLiveAnnouncer(() => navLiveRef.current), []);
  const landToolOpen = useCallback(
    (
      sessionId: string,
      what: Parameters<typeof MCP_STR.opened>[1],
      opened: (d: OpenDoc) => boolean,
      open: (group: GroupIndex) => void,
    ) => {
      // Board and Canvas cover the center pane; an open that brings the editor back hides them.
      const panes =
        sessionId === activeIdRef.current
          ? Array.from(document.querySelectorAll('.centerpane, .board, .arch'))
          : [];
      const landed = runToolOpen(() => docStateRef.current, sessionId, panes, opened, open);
      if (landed === null) return;
      focusView(sessionId, landed.group, landed.id);
      const handle =
        mcpSessionsRef.current?.[sessionId]?.handle ??
        sessionsRef.current.find((s) => s.id === sessionId)?.name;
      announceToolOpen(MCP_STR.opened(handle, what));
    },
    [announceToolOpen],
  );

  // §10: arm, auto-arm, cancel, fire, miss and waiting are announced ONCE each; the countdown
  // never is — a per-second live region would be a screen-reader firehose.
  useEffect(() => {
    const announce = (text: string) => {
      if (navLiveRef.current) navLiveRef.current.textContent = text;
    };
    const nameOf = (id: string) => sessions.find((s) => s.id === id)?.name ?? 'the session';
    const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

    return subscribeTimerEvents((e) => {
      if (e.kind === 'error') {
        pushToast({ message: e.message, variant: 'error' });
        return;
      }
      if (e.kind === 'armed') {
        announce(
          `Timed message armed — ${e.schedule.message}, ${formatDuration(e.schedule.nextAt - Date.now())} from now`,
        );
        return;
      }
      if (e.kind === 'autoArmed') {
        const when = timeFmt.format(new Date(e.schedule.nextAt));
        pushToast({
          message: `Armed: ${e.schedule.message} at ${when}`,
          variant: 'info',
          action: { label: 'Undo', run: () => cancelTimedMessage(e.schedule.id) },
        });
        // The one thing here that happens without the user asking, so it says it was automatic
        // and that Undo exists (§10).
        announce(`Automatically armed — ${e.schedule.message} at ${when}. Undo available.`);
        return;
      }
      if (e.kind === 'cancelled') {
        announce(`Timed message cancelled — ${e.schedule.message}`);
        return;
      }
      if (e.kind === 'waiting') {
        announce(`Timed message waiting — ${nameOf(e.schedule.sessionId)} isn't running`);
        return;
      }
      // A fire. `e.schedule` is the PRE-fire record (the host broadcasts timer:fired before
      // timer:state), so its nextAt is the time this was scheduled for.
      const name = nameOf(e.fire.sessionId);
      const text = e.schedule?.message ?? 'the message';
      const lateBy = e.schedule ? formatDuration(e.fire.at - e.schedule.nextAt) : '';
      if (e.fire.reason === 'expired') {
        pushToast({
          message: `Timed message missed — "${text}" was due too long ago to send`,
          variant: 'error',
          action: { label: 'Renew', run: () => renewTimedMessage(e.fire.id) },
        });
        announce('Timed message missed');
        return;
      }
      if (!e.fire.delivered) {
        pushToast({
          message: `Couldn't send "${text}" to ${name} — the session ended mid-send`,
          variant: 'error',
        });
        announce(`Timed message not sent to ${name}`);
        return;
      }
      const suffix = e.fire.late ? ` — ${lateBy} late (waited for the session)` : '';
      pushToast({ message: `Sent "${text}" to ${name}${suffix}`, variant: 'info' });
      announce(`Sent ${text} to ${name}${e.fire.late ? `, ${lateBy} late` : ''}`);
    });
  }, [sessions]);

  const focusEditor = useCallback((): boolean => {
    const sessionId = activeIdRef.current;
    if (!sessionId) return false;
    const state = docStateRef.current;
    let group = activeGroupOf(state, sessionId);
    let id = groupActive(state, sessionId, group) ?? groupDocs(state, sessionId, group).at(-1)?.id;
    if (!id && group === 1) {
      group = 2;
      id = groupActive(state, sessionId, group) ?? undefined;
    }
    if (!id) return false;
    setActiveRemote(null);
    setCenterView('editor');
    if (id === state.activeId) focusView(sessionId, group, id);
    else activateDocByUser(id, sessionId, group);
    return true;
  }, [activateDocByUser]);

  const sessionNavigation = useRef<(direction: 'next' | 'previous' | 'last') => void>(() => {});
  const focusSessionsRef = useRef<() => void>(() => {});

  // Global shortcuts — data-driven from the (rebindable, persisted) bindings.
  const actionMap = useMemo<Record<string, () => void>>(() => {
    const currentSessionId = () => activeIdRef.current ?? '';
    const currentGroup = () => activeGroupOf(docStateRef.current, currentSessionId());
    const activate = (id: string | null) => activateDocByUser(id, currentSessionId());
    // Tab cycle stops, in the active group: group 1's Terminal (null) first, then each open doc;
    // +1 next, -1 prev.
    const cycleTab = (dir: number) => {
      const g = currentGroup();
      const stops: (string | null)[] = [
        ...(g === 1 ? [null] : []),
        ...groupDocs(docStateRef.current, currentSessionId(), g).map((d) => d.id),
      ];
      const cur = stops.indexOf(docStateRef.current.activeId);
      activate(stops[(cur + dir + stops.length) % stops.length]);
    };
    // Off macOS the dispatcher reaches these only outside a field, an editor and a terminal.
    const runHistory = (command: 'undo' | 'redo', explorer: () => void) =>
      isMac
        ? runHistoryCommand(command, {
            focused: document.activeElement,
            editors: monaco.editor.getEditors(),
            explorer,
          })
        : explorer();
    return {
      openSearch: () => setPalette({ initialQuery: '' }),
      openCommands: () => setPalette({ initialQuery: '>' }),
      // Alt+Left/Right parity for the mouse thumb buttons; guarded against modal surfaces
      // inside navBack/navForward (the keydown form-field guard alone misses non-input modals).
      navBack: () => navBackRef.current(),
      navForward: () => navForwardRef.current(),
      // View-switch actions route through centerViewForAction so the action→view
      // mapping has a single, unit-tested source of truth (no inline drift).
      openBoard: () => openView('openBoard'),
      openArchitecture: () => openView('openArchitecture'),
      openSoonestRequest: () => openSoonestRequestRef.current(),
      openReview: openReviewTab,
      openGitHistory: () => openGitHistoryTab(),
      openEditor: () => openView('openEditor'),
      openGlobalSearch: openGlobalSearchSeeded,
      toggleSidebar,
      toggleExplorer,
      newSession: () => newAgentRef.current(),
      // The empty state's other two routes, reachable from anywhere. Refs keep actionMap
      // off the state broadcast (same reason as doUndoRef); both no-op when the route has
      // no honest target, which is also when the empty state hides the row.
      openShell: () => openShellRef.current(),
      reopenLastSession: () => reopenLastRef.current(),
      // Multi-window Slice A: open a new empty window (host owns the window registry).
      newWindow: () => post({ type: 'win:new' }),
      openSettings: () => openSettingsAt('general'),
      // Global save (K2): route Mod+S — pressed ANYWHERE, including the terminal or
      // sidebar — to the active doc's registered save. Self-guarded (no active doc /
      // clean / in-flight → no-op), so it never fights Monaco's own focused binding.
      save: () => saveActiveDoc(docStateRef.current.docs, docStateRef.current.activeId),
      // Editor-scoped keys, but bound here too: Monaco marks the keys it binds
      // defaultPrevented, so this fires only for a combo monaco cannot express — which is
      // what keeps a rebind to such a combo from silently doing nothing.
      nextChange: () =>
        goToChangeInActiveGroup(docStateRef.current, activeIdRef.current ?? '', 'next'),
      prevChange: () =>
        goToChangeInActiveGroup(docStateRef.current, activeIdRef.current ?? '', 'prev'),
      toggleHtmlView: () => {
        const d = docStateRef.current.docs.find((x) => x.id === docStateRef.current.activeId);
        if (d?.kind === 'file' && isHtmlDocPath(d.path))
          toggleHtmlView(tabStateKey(d.id, currentGroup()), settings.htmlDefaultView);
      },
      // File-explorer undo/redo. When Monaco is focused it consumes Ctrl+Z/Ctrl+Shift+Z
      // first (marking the event defaultPrevented), so decideShortcut skips these — they
      // fire here only elsewhere (explorer, terminal). Invoked via stable refs to avoid
      // ordering issues (doUndo/doRedo are declared after this useMemo).
      undo: () => runHistory('undo', () => doUndoRef.current()),
      redo: () => runHistory('redo', () => doRedoRef.current()),
      closeTab: () =>
        closeTabOrWindow({
          activeId: docStateRef.current.activeId,
          mac: isMac,
          dismissOverlay: dismissTopOverlay,
          dialogOpen: isMac && isDialogEntry(document.activeElement),
          covered: centerViewRef.current !== 'editor',
          uncover: () => setCenterView('editor'),
          closeTab: (id) => void closeTabsByUser([id], currentGroup()),
          closeWindow: () => win?.close(),
        }),
      // Reopen the most recently closed tab (VS Code Mod+Shift+T). Invoked via a stable ref
      // for the same ordering reason as undo/redo (openFile/openDiff are declared later).
      reopenClosedTab: () => reopenClosedTabRef.current(),
      splitEditorRight: () => splitRight(),
      moveTabNextGroup: () => {
        const id = docStateRef.current.activeId;
        if (id && currentGroup() === 1) moveTabToGroup(id, 2, null, false);
      },
      moveTabPrevGroup: () => {
        const id = docStateRef.current.activeId;
        if (id && currentGroup() === 2) moveTabToGroup(id, 1, null, false);
      },
      focusLeftGroup: () => focusGroupByCommand(1),
      focusRightGroup: () => focusGroupByCommand(2),
      nextSession: () => sessionNavigation.current('next'),
      previousSession: () => sessionNavigation.current('previous'),
      lastSession: () => sessionNavigation.current('last'),
      focusSessions: () => focusSessionsRef.current(),
      focusEditor,
      // Cmd+Tab and Cmd+` are reserved by macOS, so tab cycling uses literal Ctrl.
      navNextTab: () => cycleTab(1),
      navPrevTab: () => cycleTab(-1),
      navPrevTabPage: () => cycleTab(-1),
      navNextTabPage: () => cycleTab(1),
      // A keyboard exit needs a visible place to continue from (shortcut precedence spec §2).
      navFocusTerminal: () => {
        const active = document.activeElement;
        if (!(active instanceof HTMLElement) || !isTerminalEntry(active)) {
          setCenterView('editor');
          activateDocByUser(null, docOwnerId);
          return;
        }
        const editors = active
          ?.closest('.centercol')
          ?.querySelectorAll<HTMLElement>(
            '.monaco-editor .native-edit-context, .monaco-editor textarea',
          );
        const editor = editors && [...editors].find((el) => el.getClientRects().length > 0);
        editor?.focus({ focusVisible: true });
        if (document.activeElement === active) {
          active
            ?.closest('.editor-group')
            ?.querySelector<HTMLElement>(`button[data-tabid="${TERMINAL_TABID}"]`)
            ?.focus({ focusVisible: true });
        }
        if (document.activeElement === active) active.blur();
      },
    };
  }, [
    openView,
    toggleSidebar,
    toggleExplorer,
    openGlobalSearchSeeded,
    openReviewTab,
    openGitHistoryTab,
    openSettingsAt,
    settings.htmlDefaultView,
    docOwnerId,
    activateDocByUser,
    splitRight,
    moveTabToGroup,
    focusGroupByCommand,
    closeTabsByUser,
    focusEditor,
  ]);
  const bindingsRef = useRef(settings.shortcuts);
  bindingsRef.current = settings.shortcuts;
  // Capture gives the terminal focus toggle priority before xterm consumes it. Outside
  // the terminal, bubble lets Monaco handle its own bindings before Conduit tries theirs.
  useEffect(() => {
    // navGoToTab is one action but needs the pressed digit; read it at dispatch.
    const runnerFor = (id: string, e: KeyboardEvent): (() => void) | undefined => {
      if (id !== 'navGoToTab') return actionMap[id];
      const sessionId = activeIdRef.current ?? '';
      const doc = groupDocs(
        docStateRef.current,
        sessionId,
        activeGroupOf(docStateRef.current, sessionId),
      )[Number(e.key) - 1];
      return doc ? () => activateDocByUser(doc.id, sessionId) : undefined;
    };
    const dispatch = (
      e: KeyboardEvent,
      where: Pick<ShortcutContext, 'inTerminal' | 'inEditor' | 'inFormField'>,
    ) => {
      for (const action of SHORTCUT_ACTIONS) {
        const combo = effectiveCombo(action, bindingsRef.current);
        if (!matchCombo(e, combo)) continue;
        const ctx = {
          ...where,
          mac: isMac,
          inDialog: isMac && isDialogEntry(e.target as Element | null),
          macCommand: isMac && e.metaKey && !e.ctrlKey,
          defaultPrevented: e.defaultPrevented,
          combo,
        };
        if (!decideShortcut(ctx, action.id)) continue;
        const run = runnerFor(action.id, e);
        if (!run) continue;
        e.preventDefault();
        e.stopPropagation();
        if (consumesRepeat(action.id, { mac: isMac, repeat: e.repeat })) return;
        asKeyboardLanding(run);
        return;
      }
    };
    const onKeyCapture = (e: KeyboardEvent) => {
      if (!isTerminalEntry(e.target as Element | null)) return;
      dispatch(e, { inTerminal: true, inEditor: false, inFormField: false });
    };
    const onKeyBubble = (e: KeyboardEvent) => {
      const target = e.target as Element | null;
      if (isTerminalEntry(target)) return;
      if (e.defaultPrevented) return;
      const inEditor = isEditorEntry(target);
      dispatch(e, { inTerminal: false, inEditor, inFormField: !inEditor && isTypingEntry(target) });
    };
    window.addEventListener('keydown', onKeyCapture, true);
    window.addEventListener('keydown', onKeyBubble, false);
    return () => {
      window.removeEventListener('keydown', onKeyCapture, true);
      window.removeEventListener('keydown', onKeyBubble, false);
    };
  }, [actionMap, activateDocByUser]);

  // Keep a valid active session selected, and keep the center view coherent with
  // the session count. Closing the last session must land on the same initial
  // start state as a fresh launch (empty editor) — so when the count hits zero we
  // both clear the active id and fall the center view back to 'editor', otherwise
  // a Board/Canvas overlay would keep floating over an empty workbench.
  useEffect(() => {
    if (sessions.length === 0) {
      setActiveId(undefined);
    } else if (!activeId || !sessions.some((s) => s.id === activeId)) {
      // Functional: a removal and an add can land in one state, and the auto-switch to the added
      // session may already have set the id in this render; only replace an id that's gone.
      setActiveId((cur) => (cur && sessions.some((s) => s.id === cur) ? cur : sessions[0]?.id));
    }
    setCenterView((v) => nextCenterView(v, sessions.length));
  }, [sessions, activeId]);

  // When a session is removed, close the editors/docs it owned so they don't
  // orphan onto another session (close session B → B's tabs go, A's untouched).
  const prevSessionIdsRef = useRef<string[]>([]);
  useEffect(() => {
    const current = new Set(sessions.map((s) => s.id));
    for (const id of prevSessionIdsRef.current) {
      if (!current.has(id)) {
        for (const d of docsRef.current) {
          if (d.sessionId !== id) continue;
          dropTabState(d, 1);
          dropTabState(d, 2);
        }
        for (const path of filePathsClosedWithSession(docsRef.current, id)) releaseFileTab(path);
        dispatchDocs({ type: 'closeSession', sessionId: id });
      }
    }
    prevSessionIdsRef.current = sessions.map((s) => s.id);
  }, [sessions]);

  // Tell the host which sessions this window has on screen: it exempts them from
  // "needs you" and treats seeing one as acknowledgment. Sent even when empty, so a
  // closed/killed session stops being reported as visible. No-op in the browser
  // preview (the mock ignores it).
  useEffect(() => {
    const ids = visibleSessionIds(activeId, splitId);
    visibleIdsRef.current = ids;
    post({ type: 'visible', ids });
  }, [activeId, splitId]);

  const active = sessions.find((s) => s.id === activeId);
  const repoChanges = useMemo(
    () => repoChangesOf(active?.repos, activeId ? snapshots[activeId] : undefined),
    [active?.repos, activeId, snapshots],
  );
  // Review's repo set — the repo chip's choices, in display order (spec 2026-09-23-mf-review §2.1).
  const reviewRepos = useMemo(
    () => orderRepos(active?.repos ?? [], active?.roots ?? []),
    [active?.repos, active?.roots],
  );
  const reviewFallbackRoot = active ? gitRootForSession(active) : undefined;
  // Keep the notes store loaded for every repo even when Review was never opened, so the
  // editor's note glyphs work on their own in any of them — they read the same store.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the repo-set key is the identity of reviewRepos.
  useEffect(() => {
    for (const r of reviewRepos) loadNotesFor(r.root);
    if (reviewFallbackRoot) loadNotesFor(reviewFallbackRoot);
  }, [repoSetKey(reviewRepos), reviewFallbackRoot]);

  // A glyph click in the editor opens Review; ReviewView itself lands on the note.
  useEffect(() => subscribeNoteTarget(openReviewTab), [openReviewTab]);
  const activeProject = active ? active.home.split(/[\\/]/).filter(Boolean).pop() : undefined;

  // Editor tabs are scoped to their session: only the active session's docs are shown,
  // so you never see another session's editors. Switching sessions restores that
  // session's remembered view (its last active doc, or the Terminal).
  // A remote session owns its own tabs (remote-file docs carry its row id), so while one is shown
  // the centre shows its docs, never the local session's behind it (plan CON-43 decision 10).
  const visibleDocs = useMemo(
    () => docState.docs.filter((d) => d.sessionId === docOwnerId),
    [docState.docs, docOwnerId],
  );
  const layout = useMemo(() => centerLayout(docState, docOwnerId), [docState, docOwnerId]);
  // Spec §10: a collapse that stranded focus in the closed group hands it to group 1; focus the
  // user put anywhere else stays. Keyed by session, so switching to a session with one group is
  // not a collapse. A layout effect for the same reason as the one below: flushed late, it would
  // read a chord's not-yet-mounted landing as stranded focus and overwrite its request.
  const groupCountRef = useRef({ sessionId: activeId, count: layout.groups.length });
  useLayoutEffect(() => {
    const prev = groupCountRef.current;
    groupCountRef.current = { sessionId: activeId, count: layout.groups.length };
    if (prev.sessionId !== activeId || prev.count !== 2 || layout.groups.length !== 1) return;
    const at = document.activeElement;
    const stranded = at === null || at === document.body || !at.isConnected;
    if (!activeId || !stranded) return;
    focusView(activeId, 1, layout.groups[0].activeDocId);
  }, [activeId, layout]);
  // A layout effect: a passive one can be flushed at the start of the NEXT event's render, and
  // would then judge the focus request that event just made against this older render.
  useLayoutEffect(() => {
    const shown = shownFocusKeys(
      docState,
      sessions.map((s) => s.id),
      docOwnerId,
    );
    dropDocFocusUnless((key) => shown.has(key));
  }, [docState, sessions, docOwnerId]);
  const activeDoc = visibleDocs.find((d) => d.id === docState.activeId) ?? null;
  const activeDocKind = activeDoc?.kind;
  const activeDocPath = activeDoc?.path;
  const activeDocScope = activeDoc?.diffScope;
  // Keyed on primitives: the doc object is replaced on every dirty/title change.
  const activeTargetValue = useMemo(
    () =>
      activeTarget(
        activeDocKind !== undefined && activeDocPath !== undefined
          ? { kind: activeDocKind, path: activeDocPath, diffScope: activeDocScope }
          : null,
        centerView,
      ),
    [activeDocKind, activeDocPath, activeDocScope, centerView],
  );
  // see split-editor spec D6
  const reviewMode =
    centerView === 'editor' &&
    (groupActive(docState, activeId ?? '', 1) === REVIEW_DOC_ID ||
      groupActive(docState, activeId ?? '', 2) === REVIEW_DOC_ID);
  const reviewDocOpen = docState.docs.some((d) => d.kind === 'review');
  const wantsLines = reviewDocOpen || (rightTab === 'changes' && !settings.explorerCollapsed);
  useEffect(() => {
    post({ type: 'changes:subscribe', sessionIds: activeId && wantsLines ? [activeId] : [] });
  }, [activeId, wantsLines]);
  // Review mode opens the panel itself (useReviewModeLayout), so this only switches the view,
  // without persisting it.
  const showChangesInPane = useCallback(() => setRightTab('changes'), []);
  const setExplorerCollapsedSetting = useCallback(
    (v: boolean) => update({ explorerCollapsed: v }),
    [update],
  );
  const { userToggledExplorer } = useReviewModeLayout({
    reviewMode,
    reviewDocOpen,
    explorerCollapsed: settings.explorerCollapsed,
    setExplorerCollapsed: setExplorerCollapsedSetting,
    showChanges: showChangesInPane,
  });
  userToggledExplorerRef.current = userToggledExplorer;

  // Header toggles (sidebar-agent-tree spec §7): an explicit pick is remembered, the active
  // view closes the panel. Review mode tracks either as a user toggle.
  const applyPanelEvent = useCallback(
    (ev: RightPanelEvent) => {
      const cur = settingsRef.current;
      const next = rightPanelTransition(
        { open: !cur.explorerCollapsed, view: rightTabRef.current, remembered: cur.rightPaneTab },
        ev,
      );
      setRightTab(next.view);
      if (next.userToggled) userToggledExplorerRef.current();
      if (next.open === cur.explorerCollapsed) update({ explorerCollapsed: !next.open });
      if (next.persist) update({ rightPaneTab: next.persist });
    },
    [update],
  );
  const openPanel = useCallback(
    (tab: RightPaneTab, remember: boolean) =>
      applyPanelEvent({ kind: 'open', view: tab, remember }),
    [applyPanelEvent],
  );
  const toggleRightView = useCallback(
    (tab: RightPaneTab) => applyPanelEvent({ kind: 'toggle', view: tab }),
    [applyPanelEvent],
  );

  // The agent tree's inputs (sidebar-agent-tree plan T1.2). Snooze hides a session's reason on
  // these presentation clones only; raw facts, counters and asks are untouched.
  const treeSessions = useMemo(
    () => presentationSessions(hostSessions, snoozed, Date.now()),
    [hostSessions, snoozed],
  );
  useEffect(() => {
    void applyTerminalFontChange(settings.fontMono, settings.terminalFontSize);
  }, [settings.fontMono, settings.terminalFontSize]);
  const askSessionIds = useMemo(() => new Set(asks.map((a) => a.callerSessionId)), [asks]);
  // The strict viewed rule (spec §4): only the focused, visible terminal in a focused window
  // clears Done; loose active+split presence still drives the server's Needs-you arming.
  const [windowLooking, setWindowLooking] = useState(
    () => document.hasFocus() && document.visibilityState === 'visible',
  );
  const lookingOverride = useRef<boolean | null>(null);
  useEffect(() => {
    const sync = () =>
      setWindowLooking(
        lookingOverride.current ?? (document.hasFocus() && document.visibilityState === 'visible'),
      );
    const seamWindow = window as Window & {
      __conduitWindowLooking?: (looking: boolean | null) => void;
    };
    if (state?.about?.e2e === true) {
      seamWindow.__conduitWindowLooking = (looking) => {
        lookingOverride.current = looking;
        sync();
      };
    }
    window.addEventListener('focus', sync);
    window.addEventListener('blur', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      delete seamWindow.__conduitWindowLooking;
      lookingOverride.current = null;
      window.removeEventListener('focus', sync);
      window.removeEventListener('blur', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [state?.about?.e2e]);
  // Which terminal holds keyboard focus: a background split does not count as viewed.
  const [focusedHostId, setFocusedHostId] = useState<string | null>(null);
  useEffect(() => {
    const read = () => {
      const host = document.activeElement?.closest<HTMLElement>(
        '.termhost[data-sessionid], .remote-pane-body[data-sessionid]',
      );
      setFocusedHostId(host?.dataset.sessionid ?? null);
    };
    document.addEventListener('focusin', read);
    document.addEventListener('focusout', read);
    return () => {
      document.removeEventListener('focusin', read);
      document.removeEventListener('focusout', read);
    };
  }, []);
  // Only a shown host counts; focus can outlive a switch that hid it until the next focus event.
  const activeRemoteId = activeRemote ? remoteKeyId(activeRemote) : null;
  const focusedTerminalId =
    focusedHostId !== null &&
    (activeRemoteId
      ? focusedHostId === activeRemoteId
      : focusedHostId === activeId || focusedHostId === splitId)
      ? focusedHostId
      : null;
  const viewedTerminalId =
    windowLooking && centerView === 'editor' && layout.groups[0]?.activeDocId === null
      ? (focusedTerminalId ?? undefined)
      : undefined;
  const viewedTerminalIds = useMemo(
    () => new Set(viewedTerminalId === undefined ? [] : [viewedTerminalId]),
    [viewedTerminalId],
  );
  const sessionsLoaded = state?.sessionsLoaded === true;
  const [lastFocusedId, setLastFocusedId] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (activeId === undefined) return;
    setLastFocusedId(activeId);
  }, [activeId]);
  const sidebarUi = sidebarSync.ui;
  const selectedProjectId =
    sidebarUi.selection.kind === 'space' ? sidebarUi.selection.projectId : null;
  const sidebarSpaceName =
    state?.projects.find((project) => project.id === selectedProjectId)?.name ?? null;
  newAgentRef.current = () =>
    setNewSession({
      projectId: defaultNewAgentProject(sidebarUi.selection, sessions, lastFocusedId),
    });
  const bindings = useMemo(() => {
    const out: Record<string, { cli?: string; handle?: string }> = {};
    for (const [id, badge] of Object.entries(mcp.state?.sessions ?? {}))
      out[id] = { handle: badge.handle };
    for (const [id, nc] of Object.entries(mcp.state?.notConnected ?? {}))
      out[id] = { ...out[id], cli: nc.cli };
    return out;
  }, [mcp.state]);
  const [filterRequest, setFilterRequest] = useState(0);
  const requestFilter = useCallback(() => setFilterRequest((n) => n + 1), []);
  // Next/previous agent read this; a ref, so a report never re-renders the App.
  const visibleAgentIdsRef = useRef<readonly string[]>([]);
  const reportVisibleIds = useCallback((ids: readonly string[]) => {
    const cur = visibleAgentIdsRef.current;
    if (cur.length === ids.length && cur.every((id, i) => id === ids[i])) return;
    visibleAgentIdsRef.current = [...ids];
  }, []);
  // The footer reads only the reason projection (spec §4), never the legacy aggregator.
  const requestSessions = useMemo(
    () =>
      new Map(
        sessions.map((s) => [
          s.id,
          { name: s.name, handle: mcp.state?.sessions[s.id]?.handle ?? null },
        ]),
      ),
    [sessions, mcp.state],
  );
  const openRequests = useMemo(
    () => sortRequests(mcp.state?.requests?.open ?? [], 'soonest', requestSessions),
    [mcp.state, requestSessions],
  );
  const spaceNames = useMemo(
    () => new Map((state?.projects ?? []).map((p) => [p.id, p.name])),
    [state?.projects],
  );
  const needYou = useMemo(
    () =>
      needYouEntries(
        hostSessions,
        mcp.state?.attention ?? [],
        snoozed,
        Date.now(),
        asks,
        openRequests.map((r) => ({
          id: r.id,
          session: r.session,
          observedAttend: r.kind === 'attend' && r.source === 'observed',
        })),
      ),
    [hostSessions, mcp.state, snoozed, asks, openRequests],
  );
  const statusModel = useMemo(
    () =>
      buildStatusBarModel({
        sessions,
        activeId,
        entries: needYou,
        waitingUntil: openRequests.find((r) => r.waitingUntil !== null)?.waitingUntil ?? null,
      }),
    [sessions, activeId, needYou, openRequests],
  );

  const focusSessionsOnReveal = useRef(false);
  focusSessionsRef.current = () => {
    if (sidebarCollapsed) {
      focusSessionsOnReveal.current = true;
      update({ sidebarCollapsed: false });
    } else requestFilter();
  };
  useEffect(() => {
    if (!sidebarCollapsed && focusSessionsOnReveal.current) {
      focusSessionsOnReveal.current = false;
      requestFilter();
    }
  }, [requestFilter, sidebarCollapsed]);

  const terminalActivation = useMemo<Omit<TerminalActivation, 'select' | 'focus'>>(
    () => ({
      showWorkspace: () => setCenterView('editor'),
      activateTerminal: (id) =>
        dispatchDocs({ type: 'activate', id: null, sessionId: id, group: 1 }),
      afterVisible: (focus) => {
        requestAnimationFrame(focus);
      },
    }),
    [],
  );
  const goToTerminal = useCallback(
    (sessionId: string) => {
      activateSessionTerminal(sessionId, {
        select: selectAgent,
        ...terminalActivation,
        focus: requestTerminalFocus,
      });
    },
    [selectAgent, terminalActivation],
  );
  // Any route to a local session (palette, notifications, goToTerminal) leaves the remote pane.
  // biome-ignore lint/correctness/useExhaustiveDependencies: activeId is only the trigger
  useEffect(() => setActiveRemote(null), [activeId]);
  const shownLinkSession = useCallback(() => activeIdRef.current ?? '', []);
  const showLinkTab = useCallback((keepSelection: boolean) => {
    if (!keepSelection) setActiveRemote(null);
    setCenterView('editor');
  }, []);
  const messageLink = useCallback(
    (handle: string) => openMessages(null, undefined, handle),
    [openMessages],
  );
  const {
    network,
    connections,
    openConnection,
    linkDialogs,
    openNewLink,
    resumeInvite,
    renameConnectionId,
    connectionError,
    onMachineAction,
    linkCommands,
    moveSessionToSpace,
    removeConnection,
    renameConnection,
    connectionMenu,
    sessionAccessMenu,
    changeGuestAccess,
    accessPending,
  } = useLinks({
    appVersion: state?.about?.version,
    docs: docState.docs,
    dispatchDocs,
    shownSession: shownLinkSession,
    showTab: showLinkTab,
    showConfirm,
    selectAgent,
    onMessage: messageLink,
  });
  const rawRemoteRows = useMemo(
    () => (network ? remoteSessionRows(network, sessions) : []),
    [network, sessions],
  );
  const remoteFacts = useRef({ rows: rawRemoteRows, projects: state?.projects });
  remoteFacts.current = { rows: rawRemoteRows, projects: state?.projects };
  const requestAgent = useCallback(async (machineId: string, attempt: string, op: AgentOp) => {
    const reply = await requestHost(
      (requestId) => ({ type: 'remote:manage', machineId, attempt, op, requestId }),
      ['remote:managed'],
      AGENT_START_MS + 5000,
    );
    return (
      reply?.reply ?? {
        ok: false as const,
        error: 'no_answer' as const,
        message: 'The machine has not answered yet.',
      }
    );
  }, []);
  const remoteCloseGuard = useRef(confirmRemoteClose);
  remoteCloseGuard.current = confirmRemoteClose;
  const remoteRemoved = useRef<(key: RemoteKey) => void>(() => {});
  const [remoteManage] = useState(() =>
    createRemoteManage({
      request: requestAgent,
      beforeRemove: (key) => remoteCloseGuard.current(key),
      onRemoved: (key) => remoteRemoved.current(key),
      confirm: showConfirm,
      toast: pushToast,
      describe: (key, op) => ({
        agent:
          remoteFacts.current.rows.find((row) => row.id === remoteKeyId(key))?.session.label ??
          'Agent',
        space:
          op.op === 'move' && op.space
            ? (remoteFacts.current.projects?.find((project) =>
                project.sharedIds?.includes(op.space ?? ''),
              )?.name ?? 'Space')
            : SIDEBAR_STR.noSpace,
      }),
    }),
  );
  const remoteEditVersion = useSyncExternalStore(remoteManage.subscribe, remoteManage.snapshot);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the revision invalidates the overlays.
  const remoteRows = useMemo(
    () => rawRemoteRows.map(remoteManage.overlay),
    [rawRemoteRows, remoteManage, remoteEditVersion],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: a snapshot can precede its RPC reply.
  useEffect(
    () => remoteManage.reconcile(rawRemoteRows),
    [rawRemoteRows, remoteManage, remoteEditVersion],
  );
  const remoteMachines = useMemo(() => remoteMachineChoices(network), [network]);
  const listRemoteFolders = useCallback(
    async (machineId: string, path: string | null) => {
      const reply = await requestAgent(machineId, crypto.randomUUID(), { op: 'folders', path });
      return reply.ok && reply.result.op === 'folders' ? reply.result : null;
    },
    [requestAgent],
  );
  remoteRowsRef.current = remoteRows;
  const activityMachines = useMemo(
    () =>
      remoteRows
        .map((r) => ({ id: r.key.machineId, name: r.machineName }))
        .filter((m, i, all) => all.findIndex((x) => x.id === m.id) === i),
    [remoteRows],
  );
  const activeRemoteRow = activeRemote
    ? remoteRows.find((row) => row.id === remoteKeyId(activeRemote))
    : undefined;
  const lastActiveRemoteRow = useRef<RemoteSessionRow | null>(null);
  useLayoutEffect(() => {
    if (!activeRemote || activeRemoteRow) lastActiveRemoteRow.current = activeRemoteRow ?? null;
  }, [activeRemote, activeRemoteRow]);
  const activeRemoteGone =
    activeRemote &&
    !activeRemoteRow &&
    lastActiveRemoteRow.current?.id === remoteKeyId(activeRemote)
      ? lastActiveRemoteRow.current
      : null;
  const activeRemoteState =
    activeRemote && (!activeRemoteRow || serverState.state !== 'connected')
      ? missingRemoteState(activeRemote, network, serverState.state === 'connected')
      : undefined;
  const reconnectMachine = useCallback(
    (machineId: string) => {
      const machine = network?.machines.find((entry) => entry.machine_id === machineId);
      if (machine) void connectMachine(machine.machine);
    },
    [network],
  );
  const selectRemote = useCallback((key: RemoteKey) => {
    setActiveRemote(key);
    setCenterView('editor');
  }, []);
  const goToRemoteTerminal = useCallback(
    (key: RemoteKey) => {
      activateSessionTerminal(remoteKeyId(key), {
        select: () => setActiveRemote(key),
        ...terminalActivation,
        focus: (id) => requestDocFocus(terminalFocusKey(id)),
      });
    },
    [terminalActivation],
  );
  useEffect(
    () =>
      subscribe((msg) => {
        if (msg.type !== 'activateRemote') return;
        const match = remoteRowsRef.current.find(
          ({ key }) => key.machineId === msg.machineId && key.sessionId === msg.sessionId,
        );
        if (match) {
          goToRemoteTerminal(match.key);
        } else {
          const machine = connections.find(
            ({ id, kind }) => kind === 'machine' && id === msg.machineId,
          );
          if (machine) openConnection(machine, docOwnerId);
        }
      }),
    [connections, docOwnerId, goToRemoteTerminal, openConnection],
  );
  const projectsList = state?.projects;
  const sidebarAgents = useMemo(
    () => [...treeSessions, ...remoteRows.map((row) => remoteNode(row, projectsList ?? []))],
    [treeSessions, remoteRows, projectsList],
  );
  const nextAgentRuntime = useAgentRuntime({
    sessionsLoaded,
    sessions: sidebarAgents,
    askSessionIds,
    viewedTerminalIds,
  });
  const snapshotsReady =
    network !== null &&
    network.machines.every((machine) =>
      network.links.some((link) => link.machineId === machine.machine_id && link.snapshot !== null),
    );
  useEffect(() => {
    if (!sessionsLoaded || !sidebarSync.hydrated) return;
    const ui = sidebarSyncRef.current.ui;
    const knownIds = new Set([...hostSessions, ...remoteRows].map((s) => s.id));
    // A linked machine has no rows before its first snapshot.
    if (!snapshotsReady)
      for (const id of ui.foldedSessions) if (id.startsWith('remote:')) knownIds.add(id);
    const next = pruneSidebarUi(ui, knownIds, new Set((projectsList ?? []).map((p) => p.id)));
    if (next !== ui) updateSidebarUi(next);
  }, [
    sessionsLoaded,
    sidebarSync,
    hostSessions,
    remoteRows,
    snapshotsReady,
    projectsList,
    updateSidebarUi,
  ]);

  const sidebarTree = useMemo<SidebarTreeContextValue>(
    () => ({
      ui: sidebarUi,
      hydrated: sidebarSync.hydrated,
      runtime: nextAgentRuntime,
      askSessionIds,
      bindings,
      filterRequest,
      requestFilter,
      updateUi: updateSidebarUi,
      agentsView: settings.sidebarAgentsView,
      spacesView: settings.sidebarSpacesView,
      setAgentsView: (next) => update({ sidebarAgentsView: next }),
      setSpacesView: (next) => update({ sidebarSpacesView: next }),
      reportVisibleIds,
    }),
    [
      sidebarUi,
      sidebarSync.hydrated,
      nextAgentRuntime,
      askSessionIds,
      bindings,
      filterRequest,
      requestFilter,
      updateSidebarUi,
      settings.sidebarAgentsView,
      settings.sidebarSpacesView,
      update,
      reportVisibleIds,
    ],
  );

  const sessionHistory = useRef<string[]>([]);
  const activeTreeId = activeRemoteId ?? activeId;
  useLayoutEffect(() => {
    const live = new Set([...sessions, ...remoteRows].map(({ id }) => id));
    const history = sessionHistory.current.filter((id) => live.has(id) && id !== activeTreeId);
    if (activeTreeId && live.has(activeTreeId)) history.unshift(activeTreeId);
    sessionHistory.current = history;
  }, [activeTreeId, sessions, remoteRows]);
  sessionNavigation.current = (direction) => {
    const remotes = remoteRowsRef.current;
    const live = [...sessionsRef.current, ...remotes].map(({ id }) => id);
    const current = activeTreeId;
    const visible = visibleAgentIdsRef.current.filter((id) => live.includes(id));
    const order = current && visible.includes(current) && visible.length > 1 ? visible : live;
    const at = current ? order.indexOf(current) : -1;
    const target =
      direction === 'last'
        ? sessionHistory.current.find((id) => id !== current && live.includes(id))
        : at === -1
          ? direction === 'next'
            ? order[0]
            : order.at(-1)
          : order[(at + (direction === 'next' ? 1 : -1) + order.length) % order.length];
    if (!target || target === current) return;
    const remote = remotes.find(({ id }) => id === target);
    if (remote) {
      selectRemote(remote.key);
      requestAnimationFrame(() => requestTerminalFocus(target));
      return;
    }
    selectAgent(target);
    const state = docStateRef.current;
    const group = activeGroupOf(state, target);
    focusView(target, group, groupActive(state, target, group));
  };
  // The request pop-up and tab reach the doc state and the terminal only through these openers.
  useEffect(() => {
    setRequestOpeners({
      openTab: (r) => {
        const shown = activeIdRef.current ?? '';
        const sessionId = r.session ?? shown;
        if (sessionId !== shown && sessionId !== '') setActiveId(sessionId);
        setCenterView('editor');
        const path = requestDocPath(r.id);
        if (sessionId !== '') recordNav({ sessionId, doc: { kind: 'request', path } });
        dispatchDocs({ type: 'open', kind: 'request', path, sessionId, shown: sessionId || shown });
      },
      openTerminal: goToTerminal,
      openRemote: (machineId, sessionId) => {
        const row = remoteRowsRef.current.find(
          ({ key }) => key.machineId === machineId && key.sessionId === sessionId,
        );
        if (!row) return false;
        selectRemote(row.key);
        requestAnimationFrame(() => requestTerminalFocus(row.id));
        return true;
      },
      closeTab: (requestId) =>
        dispatchDocs({ type: 'close', id: `request:${requestDocPath(requestId)}` }),
    });
    return () => setRequestOpeners(null);
  }, [goToTerminal, recordNav, selectRemote]);
  const focusAttention = useCallback(
    (entry: AttentionEntry) =>
      routeAttention(entry, {
        focusAsk: requestAskFocus,
        openThread: (threadId) => openMessages(null, threadId),
        focusSession: goToTerminal,
        openRequest: (requestId) => {
          openRequest(requestId);
        },
      }),
    [openMessages, goToTerminal],
  );
  // REQ-D13 (Mod+Shift+Y): the soonest waiting request, else the Needs you panel.
  const openSoonestRequest = useCallback(() => {
    const waiting = openRequests.find((r) => r.waiting);
    if (waiting) openRequest(waiting.id);
    else openPanel('needs', true);
  }, [openRequests, openPanel]);
  useEffect(() => {
    openSoonestRequestRef.current = openSoonestRequest;
  }, [openSoonestRequest]);
  const chrome = useMemo<WorkbenchChromeContextValue>(
    () => ({
      rightOpen: !settings.explorerCollapsed,
      rightTab,
      togglePanel: toggleRightView,
      openPanel,
      status: statusModel,
      presence: mcp.state?.requests?.presence ?? null,
      setAway: mcp.setAway,
      commandHint: comboLabel('openCommands', settings.shortcuts) ?? '',
      focusAttention,
      update: {
        status: updateStatus,
        dismissed: updateDismissed,
        dismiss: dismissUpdate,
        reveal: revealUpdate,
        openNotes: openIncomingNotes,
        notesOpen: releaseNotesOpen,
        installedToast:
          installedNotes?.showToast && installedNotes.notes && !installedToastDismissed
            ? {
                version: installedNotes.version,
                open: () =>
                  setReleaseNotesView({
                    version: installedNotes.version,
                    notes: installedNotes.notes ?? '',
                    incoming: false,
                  }),
                dismiss: () => setInstalledToastDismissed(true),
              }
            : undefined,
      },
    }),
    [
      mcp.state?.requests?.presence,
      mcp.setAway,
      settings.explorerCollapsed,
      settings.shortcuts,
      rightTab,
      toggleRightView,
      openPanel,
      statusModel,
      focusAttention,
      updateStatus,
      updateDismissed,
      dismissUpdate,
      revealUpdate,
      openIncomingNotes,
      releaseNotesOpen,
      installedNotes,
      installedToastDismissed,
    ],
  );
  const reportMenu = useMemo(
    () => createMenuReporter((menu) => post({ type: 'menu:state', state: menu })),
    [],
  );
  const reportMenuRef = useRef<() => void>(() => {});
  reportMenuRef.current = () => {
    const hasOther = (ids: readonly string[]) => ids.some((id) => id !== activeTreeId);
    const live = [...sessions, ...remoteRows].map(({ id }) => id);
    const noSession = activeId === undefined;
    const { docs, activeId: docId } = docStateRef.current;
    reportMenu(
      menuStateOf({
        shortcuts: settings.shortcuts,
        focused: document.activeElement,
        explorer: { undo: fsUndoState.undo.length > 0, redo: fsUndoState.redo.length > 0 },
        unavailable: {
          openShell: !plainShellTarget(state?.repos ?? [], agents, settings.defaultAgentId),
          reopenClosedTab: closedTabsRef.current.length === 0,
          save: activeSaveKey(docs, docId) === null,
          openGlobalSearch: noSession,
          openBoard: noSession,
          openArchitecture: noSession,
          openGitHistory: noSession,
          openReview: noSession,
          navFocusTerminal: docOwnerId === '',
          nextSession: !hasOther(live),
          previousSession: !hasOther(live),
          lastSession: !hasOther(sessionHistory.current.filter((id) => live.includes(id))),
        },
      }),
    );
  };
  // Every render: the closed-tab stack and session history are refs, and the reporter drops repeats.
  useEffect(() => {
    if (isMac) reportMenuRef.current();
  });
  useEffect(() => {
    if (!isMac) return;
    const onFocusIn = () => reportMenuRef.current();
    const onFocusOut = (e: FocusEvent) => {
      if (!e.relatedTarget) reportMenuRef.current();
    };
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    return () => {
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
    };
  }, []);
  useEffect(
    () =>
      subscribe((msg) => {
        if (msg.type !== 'menu:command') return;
        runMenuCommand(msg, {
          shortcuts: bindingsRef.current,
          focused: document.activeElement,
          run: (command) => {
            if (command === 'openAbout') openSettingsAt('about');
            else if (command === 'openReleaseNotes')
              openSettingsAt('about', undefined, { releaseNotes: true });
            else if (msg.byKey) asKeyboardLanding(actionMap[command]);
            else actionMap[command]();
          },
        });
      }),
    [actionMap, openSettingsAt],
  );
  // A layout effect, so no commit the user (or the Back button) can observe has the new session's
  // tabs from `centerLayout` beside the old session's cached `activeId` (split-editor plan
  // "Architecture": activeId is a cache).
  useLayoutEffect(() => {
    dispatchDocs({ type: 'switchSession', sessionId: activeId ?? '' });
  }, [activeId]);
  // Switching sessions must land keyboard focus in the newly-active session's terminal so the
  // user can type immediately: the terminals stay mounted (only CSS `display` flips), so
  // TerminalPane's one-time init focus never re-fires. Route through the focus bus (the pane owns
  // its xterm) after a frame — mirrors the Ctrl+` path — so the pane is display:flex and the
  // switchSession dispatch above has resolved this session's view before we read/focus it.
  useEffect(() => {
    if (!activeId) return;
    const raf = requestAnimationFrame(() => {
      if (shouldFocusActiveTerminal(docStateRef.current.activeId, document.activeElement)) {
        requestTerminalFocus(activeId);
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [activeId]);

  // Tell the host which files are open in the shown sessions' editor/markdown tabs so it
  // watches them on disk and pings us (fileChanged) when one changes externally. Sorted + joined
  // into a stable key so an unrelated docs change (reorder/active) doesn't re-send the set.
  const openFilePathsKey = useMemo(
    () => shownFilePaths(docState.docs, visibleSessionIds(activeId, splitId)).join('\n'),
    [docState.docs, activeId, splitId],
  );
  useEffect(() => {
    post({ type: 'watchFiles', paths: openFilePathsKey ? openFilePathsKey.split('\n') : [] });
  }, [openFilePathsKey]);

  // Language-server doc sync is keyed on the open TABS, not on mounted editors — only the active
  // tab has a CodeViewer (plan 2026-09-22-language-server-go "Sync is keyed on the tab list").
  const lspLanguages = useLspLanguages();
  const lspStatuses = useLspStatuses();
  const lspTrust = useLspTrust();
  useEffect(() => initLspClient(), []);
  useEffect(() => {
    const hover = registerLspHoverProvider([...servedLanguageIds(lspLanguages)]);
    return () => hover.dispose();
  }, [lspLanguages]);
  useEffect(() => {
    const served = servedLanguageIds(lspLanguages);
    const inputs: LspDocInput[] = [];
    const unsynced = new Map<string, LspNotSyncedCause>();
    const seen = new Set<string>();
    for (const d of docState.docs) {
      if (d.kind !== 'file' || seen.has(d.path)) continue;
      seen.add(d.path);
      const dto = files.get(d.path);
      const languageId = syncLanguageFor(d.path, dto?.language ?? langFromPath(d.path), served);
      if (languageId === null) continue;
      const cause = dto ? syncSkipCause(dto) : null;
      if (cause) {
        unsynced.set(d.path, cause);
        continue;
      }
      const model = monaco.editor.getModel(fileUri(d.path));
      const text =
        model && dirtySet.has(d.path) ? model.getValue() : (dto?.content ?? model?.getValue());
      if (text !== undefined) inputs.push({ path: d.path, languageId, text });
    }
    reconcileLspDocs(inputs, unsynced);
  }, [docState.docs, files, lspLanguages, dirtySet]);

  // The path of the active editor/markdown tab (undefined when the active doc is the
  // Terminal, a diff, or the review view).
  const activeFilePath = useMemo(() => {
    const d = docState.docs.find((x) => x.id === docState.activeId);
    return d?.kind === 'file' ? d.path : undefined;
  }, [docState.docs, docState.activeId]);
  const activeFileLanguage = activeFilePath
    ? (files.get(activeFilePath)?.language ?? langFromPath(activeFilePath))
    : null;
  // The file each editor group shows. Drives the on-focus re-read below.
  const visibleFilePaths = useMemo(() => {
    const paths = new Set<string>();
    for (const g of [1, 2] as const) {
      const id = groupActive(docState, activeId ?? '', g);
      const d = id === null ? undefined : docState.docs.find((x) => x.id === id);
      if (d?.kind === 'file') paths.add(d.path);
    }
    return [...paths];
  }, [docState, activeId]);
  // When a tab becomes visible in either group, re-read it so we show the latest on-disk content
  // (an agent or external editor may have changed it while another tab was shown). The
  // fileContent handler's dirty-buffer protection still withholds clobbering an unsaved buffer.
  const visibleFilePathsRef = useRef<readonly string[]>([]);
  useEffect(() => {
    for (const path of visibleFilePaths) {
      if (!visibleFilePathsRef.current.includes(path) && rereadsOnFocus(filesRef.current.get(path)))
        post({ type: 'readFile', path });
    }
    visibleFilePathsRef.current = visibleFilePaths;
  }, [visibleFilePaths]);
  // Not gated on document.visibilityState: the host learns minimize itself (plan
  // 2026-10-08-language-coverage, Spec staleness).
  useEffect(() => setLspVisible(visibleFilePaths), [visibleFilePaths]);

  // Tell the host the active cwd moved (it arms the watch and rescans repos).
  // activeCwd(active) prefers the live cd-tracked dir (cwd) over home.
  // Depend on home + cwd (not the whole session object) so a rename or
  // icon change does NOT retrigger a potentially-expensive project reload.
  // biome-ignore lint/correctness/useExhaustiveDependencies: intentional fine-grained dep
  useEffect(() => {
    if (active)
      post({
        type: 'requestProject',
        auto: true,
        path: activeCwd(active),
        sessionId: active.id,
      });
  }, [
    active?.id,
    active?.home,
    active?.cwd,
    active?.activeRepoRoot,
    repoSetKey(active?.repos ?? []),
    active?.repos === undefined,
  ]);

  // Multi-repo auto-follow: when the focused editor doc changes, tell the host so the active repo
  // follows the file you're reading (host maps it to the containing sub-repo; ignored while pinned).
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on focus change (activeId) only
  useEffect(() => {
    const d = docState.docs.find((x) => x.id === docState.activeId);
    if (d?.kind === 'file' && d.path)
      post({ type: 'repo:context', sessionId: d.sessionId, path: d.path });
  }, [docState.activeId]);

  // Re-read the file tree (R5.3); change lists are pushed by the host as `repoDelta`.
  // biome-ignore lint/correctness/useExhaustiveDependencies: intentional fine-grained dep (cwd + home only)
  const refreshChanges = useCallback(
    (auto = false) => {
      if (active)
        post({
          type: 'requestProject',
          auto: auto === true,
          path: activeCwd(active),
          sessionId: active.id,
        });
    },
    [
      active?.id,
      active?.home,
      active?.cwd,
      active?.activeRepoRoot,
      repoSetKey(active?.repos ?? []),
      active?.repos === undefined,
    ],
  );

  // The explicit Refresh/Retry re-read git now; the rest of the time the host pushes changes.
  const retryRepo = useCallback(
    (root: string) => {
      if (activeId) post({ type: 'repo:refresh', sessionId: activeId, root });
    },
    [activeId],
  );
  const refreshRepos = useCallback(() => {
    for (const r of active?.repos ?? []) retryRepo(r.root);
    refreshChanges();
  }, [active?.repos, retryRepo, refreshChanges]);

  // ---- FS undo/redo: record, execute, and refresh ----

  /** Record a successful fs op into the undo stack (called by FilesView on success). */
  const recordFsOp = useCallback((op: FsOp) => {
    setFsUndoState((s) => pushOp(s, op));
  }, []);

  /**
   * Execute a list of InverseActions sequentially via the bridge.
   * Returns true if all succeeded, false on the first failure (which is toasted).
   */
  const execActions = useCallback(async (actions: InverseAction[]): Promise<boolean> => {
    for (const action of actions) {
      let ok = false;
      let errorMsg = '';
      if (action.call === 'mutate') {
        const res = await fsMutate(action.req);
        ok = res.ok;
        if (!res.ok) errorMsg = res.error;
        else if (action.req.op === 'rename')
          retargetDocsRef.current(action.req.from, action.req.to);
      } else if (action.call === 'move') {
        const res = await fsDndMove(action.from, action.to);
        ok = res.ok;
        if (!res.ok) errorMsg = res.error;
        else retargetDocsRef.current(action.from, res.path);
      } else {
        // action.call === 'copy'
        const res = await fsDndCopy(action.from, action.to);
        ok = res.ok;
        if (!res.ok) errorMsg = res.error;
      }
      if (!ok) {
        pushToast({ message: errorMsg, variant: 'error' });
        return false;
      }
    }
    return true;
  }, []);

  // `activeRef` avoids re-binding refreshAfterFsOp on every session change.
  const activeRef = useRef(active);
  activeRef.current = active;

  const refreshAfterFsOp = useCallback((op: FsOp) => {
    const dirs = affectedDirs(op);
    for (const dir of dirs) {
      post({ type: 'readDir', path: dir });
    }
    const cur = activeRef.current;
    if (cur)
      post({
        type: 'requestProject',
        path: activeCwd(cur),
        sessionId: cur.id,
      });
  }, []);

  const doUndo = useCallback(async () => {
    const { state: next, op } = applyUndo(fsUndoRef.current);
    if (!op) {
      pushToast({ message: 'Nothing to undo.', variant: 'info' });
      return;
    }
    const ok = await execActions(invert(op));
    if (ok) {
      setFsUndoState(next);
      refreshAfterFsOp(op);
    }
    // On failure: execActions already toasted; discard the entry so we don't retry.
    else {
      setFsUndoState(next);
    }
  }, [execActions, refreshAfterFsOp]);

  const doRedo = useCallback(async () => {
    const { state: next, op } = applyRedo(fsUndoRef.current);
    if (!op) {
      pushToast({ message: 'Nothing to redo.', variant: 'info' });
      return;
    }
    const ok = await execActions(redoActions(op));
    if (ok) {
      setFsUndoState(next);
      refreshAfterFsOp(op);
    } else {
      setFsUndoState(next);
    }
  }, [execActions, refreshAfterFsOp]);

  // Wire the stable refs so actionMap's undo/redo delegates hit the latest handlers.
  doUndoRef.current = () => void doUndo();
  doRedoRef.current = () => void doRedo();

  // Auto-refresh the change list when the window regains focus or becomes visible again
  // (R5.3). While the app is in the background an edit, an agent, or a terminal command
  // may have changed the working tree; on returning we re-read it so the Changes tab
  // reflects reality without a manual poke — mirrors the Files tree's focus refresh (J5).
  // biome-ignore lint/correctness/useExhaustiveDependencies: intentional fine-grained dep (cwd + home gate, not full active obj)
  useEffect(() => {
    if (!active) return;
    // On regaining focus, also re-read every visible file tab so it reflects any on-disk
    // change made while the app was backgrounded (dirty-buffer protection still applies).
    const rereadVisibleFiles = () => {
      for (const path of visibleFilePathsRef.current) {
        if (rereadsOnFocus(filesRef.current.get(path))) post({ type: 'readFile', path });
      }
    };
    const onFocus = () => {
      if (document.visibilityState !== 'hidden') {
        refreshChanges(true);
        rereadVisibleFiles();
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        refreshChanges(true);
        rereadVisibleFiles();
      }
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [active?.home, active?.cwd, refreshChanges]);

  // Live working-tree monitoring: the host watches the active project and pushes `fsChanged`
  // (debounced, noise-filtered) when anything changes on disk. Re-read the change list right
  // away so the Changes tab + git decorations stay current WITHOUT needing a window refocus.
  // (Open editor tabs are reconciled separately via `fileChanged`; the file tree re-reads
  // itself on `fsChanged` in FilesView.)
  useEffect(() => {
    return subscribe((msg) => {
      if (msg.type !== 'fsChanged') return;
      refreshChanges(true);
      rereadOpenDiffs((d) => msg.folders.some((f) => isUnderRoot(f, d.path)));
    });
  }, [refreshChanges, rereadOpenDiffs]);
  // A commit moves HEAD without touching a watched working-tree file, so no `fsChanged` comes;
  // the pushed change list is the signal that open diffs may be stale.
  useEffect(() => {
    return subscribe((msg) => {
      if (msg.type !== 'repoDelta' || msg.full) return;
      const roots = Object.keys(msg.repos);
      rereadOpenDiffs((d) => roots.some((root) => isUnderRoot(root, d.path)));
    });
  }, [rereadOpenDiffs]);
  // fsChanged only covers the active project, so a session's diff tabs catch up when it
  // becomes active.
  useEffect(() => {
    if (activeId) rereadOpenDiffs((d) => d.sessionId === activeId);
  }, [activeId, rereadOpenDiffs]);

  // Quick open covers every present folder (spec §2.10): on palette open, ask for each folder
  // not cached yet, once per palette session; a folder that leaves the session is dropped.
  const presentKeys = presentFolders(active).map(folderKey).join('\n');
  // A cached list goes stale on the host's fileIndexChanged: it is asked for again (past the
  // host's short-lived cache) at once while the palette is open, else on its next open.
  const corpusRequests = useRef(new CorpusRequests());
  const corpusRef = useRef(corpus);
  corpusRef.current = corpus;
  const [corpusEpoch, setCorpusEpoch] = useState(0);
  useEffect(
    () =>
      subscribe((msg) => {
        if (msg.type === 'searchResults') corpusRequests.current.settle(msg.root);
        if (msg.type !== 'fileIndexChanged') return;
        corpusRequests.current.invalidate(Object.keys(corpusRef.current));
        setCorpusEpoch((n) => n + 1);
      }),
    [],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: active is read via presentKeys, as everywhere else in this file; corpusEpoch is the trigger
  useEffect(() => {
    if (!palette || !active) {
      corpusRequests.current.close();
      return;
    }
    for (const { root, fresh } of corpusRequests.current.next(presentFolders(active), corpus)) {
      post({
        type: 'searchFiles',
        sessionId: active.id,
        root,
        query: '',
        ...(fresh ? { fresh: true as const } : {}),
      });
    }
  }, [palette, presentKeys, corpus, corpusEpoch, active?.id]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: active is read via presentKeys, as everywhere else in this file
  useEffect(() => {
    setCorpus((c) => pruneCorpus(c, presentFolders(active)));
  }, [presentKeys]);

  // Clear a split that became invalid (equals active, or its session stopped).
  useEffect(() => {
    if (
      splitId &&
      (splitId === activeId || !sessions.some((s) => s.id === splitId && s.status === 'running'))
    ) {
      setSplitId(null);
    }
  }, [splitId, activeId, sessions]);

  const reviewRepoChanges = useMemo(
    () => reviewRepoChangesFor(active?.repos, repoChanges),
    [active?.repos, repoChanges],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: active is read via its fine-grained fields, as everywhere else in this file
  const sections = useMemo(
    () => sessionSections(active),
    [active?.home, active?.roots, active?.missingRoots, active?.homeMissing],
  );
  // In memory per session: it resets to All repos on restart (plan, Decisions Needed).
  const [searchScopeBySession, setSearchScopeBySession] = useState<Record<string, SearchScope>>({});
  const sessionIdsKey = sessions.map((s) => s.id).join('\n');
  // biome-ignore lint/correctness/useExhaustiveDependencies: sessionIdsKey is the trigger
  useEffect(() => {
    setSearchScopeBySession((prev) =>
      retainSessionScopes(prev, new Set(sessions.map((s) => s.id))),
    );
  }, [sessionIdsKey]);
  const onSearchScope = useCallback(
    (scope: SearchScope) => {
      if (activeId) setSearchScopeBySession((prev) => ({ ...prev, [activeId]: scope }));
    },
    [activeId],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: active is read via its fine-grained fields, as everywhere else in this file
  const searchScope = useMemo<SearchScopeModel | undefined>(() => {
    if (!active) return undefined;
    const repos = active.repos ?? [];
    const activeKey = active.activeRepoRoot ? folderKey(active.activeRepoRoot) : undefined;
    const activeRepo = repos.find((r) => folderKey(r.root) === activeKey);
    return {
      scope: searchScopeBySession[active.id] ?? 'tracked',
      onScope: onSearchScope,
      chipFolders: scopeChipFolders(active),
      activeRepo: activeRepo && { root: activeRepo.root, label: repoLabel(activeRepo, repos) },
    };
  }, [
    active?.id,
    active?.home,
    active?.roots,
    active?.repos,
    active?.missingRoots,
    active?.homeMissing,
    active?.activeRepoRoot,
    searchScopeBySession,
    onSearchScope,
  ]);
  const hintProjectId = projectForNewSession(active, state?.projects ?? []);
  const newSessionReturnFocus = useRef<HTMLElement | null>(null);
  const startSessionForCard = useCallback(
    (card: BoardCard, returnFocus: HTMLElement | null) => {
      const p = cardSessionPrefill(card, {
        sessions,
        active,
        projects: state?.projects ?? [],
      });
      if (!p) return;
      newSessionReturnFocus.current = returnFocus;
      setNewSession(p);
    },
    [sessions, active, state?.projects],
  );
  const hintProjectName = state?.projects.find((p) => p.id === hintProjectId)?.name;
  const openAsSessionHint = hintProjectName !== undefined ? `in ${hintProjectName}` : undefined;
  // A terminal path link's "Open as new session": prefilled into the clicked session's project,
  // never launched; Escape returns focus to that terminal (spec 2026-10-16-terminal-path-links
  // §3.4).
  const openAsSessionFromTerminal = useCallback(
    (home: string, originSessionId: string, returnFocus: HTMLElement | null) => {
      newSessionReturnFocus.current = returnFocus;
      setNewSession({
        home,
        projectId: sessions.find((s) => s.id === originSessionId)?.projectId ?? null,
      });
    },
    [sessions],
  );
  const openAsSessionHintFor = useCallback(
    (sessionId: string) => {
      const projectId = sessions.find((s) => s.id === sessionId)?.projectId;
      const name = state?.projects.find((p) => p.id === projectId)?.name;
      return name !== undefined ? `in ${name}` : undefined;
    },
    [sessions, state?.projects],
  );
  const rowChanges = useMemo(() => buildRowChangeMap({ repoChanges }), [repoChanges]);

  // Hunk-level stage/unstage/discard reach app-level capabilities through a module store rather
  // than props — the editor's change peek is four prop hops away, and the ops must be awaited.
  // See webview/hunk-actions.ts and spec 2026-08-27-review-supercharge §2 Lane E.
  // biome-ignore lint/correctness/useExhaustiveDependencies: active is read via its fine-grained fields, as everywhere else in this file
  useEffect(() => {
    const fallbackRoot = active ? gitRootForSession(active) : '';
    const perRepo = repoChanges ?? [];
    const absKeys = (keep: (c: ChangeDTO) => boolean) =>
      new Set(
        perRepo.flatMap((r) =>
          r.changes.filter(keep).map((c) => folderKey(joinPath(r.root, c.path))),
        ),
      );
    const host: HunkActionHost = {
      rootFor: (abs) => repoForPath(active?.repos ?? [], abs) ?? fallbackRoot,
      stagedPaths: absKeys((c) => c.staged),
      conflictedPaths: absKeys((c) => c.conflicted === true),
      confirmDiscard: (state) =>
        new Promise<boolean>((resolve) => {
          showConfirm({
            ...state,
            onCancel: () => resolve(false),
            onConfirm: () => resolve(true),
          });
        }),
      refreshChanges,
      invalidateDiff: (absPath) => {
        setDiffs((m) => {
          // Lane D keys the cache per scope, so an op has to drop every scope's view of the
          // file — the card that refetches may be showing any one of them.
          const keys = REVIEW_SCOPES.map((s) => diffKey(absPath, s)).filter((k) => m.has(k));
          if (keys.length === 0) return m;
          const next = new Map(m);
          for (const k of keys) next.delete(k);
          return next;
        });
        const target = canonicalPath(absPath);
        rereadOpenDiffs((d) => d.path === target);
      },
    };
    return setHunkActionHost(host);
  }, [
    active?.home,
    active?.cwd,
    active?.activeRepoRoot,
    active?.repos,
    repoChanges,
    refreshChanges,
    rereadOpenDiffs,
  ]);

  const pushRecent = useCallback(
    (kind: 'file' | 'diff', path: string, sessionId: string, diffScope?: DiffTabScope) =>
      setRecentsBySession((prev) => ({
        ...prev,
        [sessionId]: pushRecentDoc(prev[sessionId] ?? [], {
          kind,
          path,
          ...(diffScope ? { diffScope } : {}),
        }),
      })),
    [],
  );

  pushRecentRef.current = pushRecent;

  const trackClosedTab = useCallback((doc: OpenDoc, group: GroupIndex, state: DocsState) => {
    const tabs = layoutOf(state, doc.sessionId).groups[group - 1]?.tabs ?? [];
    const index = tabs.findIndex(({ id }) => id === doc.id);
    if (index === -1) return;
    const closed = toClosedTab(doc, group, { index, preview: tabs[index].preview });
    if (!closed) return;
    closed.view = captureTabState(doc, group);
    closedTabsRef.current = pushClosedTab(closedTabsRef.current, closed);
  }, []);

  // Immediately close a doc — every tab of it — with no dirty check. Also drops any dirty- and
  // view-state entry. Reads the live docs: it also runs after an awaited save, by which time the
  // user may have closed the doc (a render-time snapshot would push it on the reopen stack twice).
  const forceCloseDoc = useCallback(
    (id: string) => {
      const live = docStateRef.current;
      const doc = live.docs.find((d) => d.id === id);
      if (doc) {
        // A diff tab shares its path with the file tab; only the file owns the dirty flag.
        if (doc.kind === 'file') releaseFileTab(doc.path);
        // A remote file's buffer, save entry and dirty flag live in the remote store until here.
        if (doc.kind === 'remote-file') closeRemoteBuffer(doc.id);
        for (const group of tabGroupsOf(live, id)) trackClosedTab(doc, group, live);
        dropTabState(doc, 1);
        dropTabState(doc, 2);
      }
      dispatchDocs({ type: 'close', id });
    },
    [trackClosedTab],
  );

  // Close a doc tab. If the doc has unsaved changes, show a 3-way Save/Discard/Cancel
  // dialog. Save path invokes the registered save; tab closes only on success.
  // Discard path clears dirty state and closes immediately. Cancel is a no-op.
  // D2's no-prompt half of a dirty close: with auto save on it saves first, then closes; it ends
  // on 'prompt' (with closeDoc's reason) wherever closeDoc would ask. MCP close_files stops there.
  const closeDirtyUnprompted = useCallback(
    (id: string): Promise<Exclude<CloseStep, { type: 'save' }>> => {
      const doc = docState.docs.find((d) => d.id === id);
      if (!doc) return Promise.resolve({ type: 'close' });
      // A remote file saves by hand only, so a dirty one always asks; it never reads the local
      // file's save or dirty state.
      if (doc.kind === 'remote-file') {
        if (!getDirtySnapshot().has(doc.id)) {
          forceCloseDoc(id);
          return Promise.resolve({ type: 'close' });
        }
        return Promise.resolve({ type: 'prompt', reason: null });
      }
      const path = localPathOf(doc);
      if (path === null) {
        forceCloseDoc(id);
        return Promise.resolve({ type: 'close' });
      }
      const entry = getSaveEntry(path);
      return new Promise((resolve) => {
        const run = (step: CloseStep) => {
          if (step.type === 'close') {
            forceCloseDoc(id);
            resolve(step);
          } else if (step.type === 'prompt') resolve(step);
          else {
            void entry
              ?.save({ kind: 'auto' })
              .then((ok) =>
                run(afterCloseSave(ok, getDirtySnapshot().has(path), fileSaves.getStatus(path))),
              );
          }
        };
        run(dirtyCloseStep(settings.autoSave, fileSaves.getStatus(path), entry !== undefined));
      });
    },
    [docState.docs, forceCloseDoc, settings.autoSave],
  );

  const closeDoc = useCallback(
    (id: string): Promise<boolean> => {
      const doc = docState.docs.find((d) => d.id === id);
      if (!doc) return Promise.resolve(true);
      const path = saveKeyOf(doc);
      if (path === null || !dirtySet.has(path)) {
        forceCloseDoc(id);
        return Promise.resolve(true);
      }
      return new Promise<boolean>((resolve) => {
        const close = () => {
          forceCloseDoc(id);
          resolve(true);
        };
        const fileName = baseName(doc.path);
        const prompt = (reason: string | null) => {
          const message = `"${fileName}" has unsaved changes. Save before closing, or discard them?`;
          showConfirm({
            title: `Unsaved changes in ${fileName}`,
            message:
              reason === null ? message : `${AUTO_SAVE_COPY.closeFallback(reason)} ${message}`,
            confirmLabel: 'Save',
            secondaryLabel: 'Discard',
            onCancel: () => resolve(false),
            onSecondary: close,
            onConfirm: () => {
              const entry = getSaveEntry(path);
              if (!entry) {
                // No registry entry (shouldn't happen for a dirty doc, but be safe).
                close();
                return;
              }
              void entry.save().then((ok) => {
                // On failure: the save store already surfaced it — do not close.
                if (ok) close();
                else resolve(false);
              });
            },
          });
        };
        // D2: with auto save on, a dirty close saves first (with the on-disk precondition).
        void closeDirtyUnprompted(id).then((step) => {
          if (step.type === 'close') resolve(true);
          else prompt(step.reason);
        });
      });
    },
    [docState.docs, dirtySet, forceCloseDoc, closeDirtyUnprompted, showConfirm],
  );

  // One tab of a doc still shown in the other group closes alone: no prompt, and the buffer, its
  // save entry and dirty state stay with the surviving tab (split-editor spec §2.5).
  const closeTab = useCallback(
    (id: string, group: GroupIndex): Promise<boolean> => {
      const live = docStateRef.current;
      if (tabGroupsOf(live, id).length < 2) return closeDoc(id);
      const doc = live.docs.find((d) => d.id === id);
      if (doc) {
        trackClosedTab(doc, group, live);
        dropTabState(doc, group);
      }
      dispatchDocs({ type: 'close', id, group });
      return Promise.resolve(true);
    },
    [closeDoc, trackClosedTab],
  );
  closeTabRef.current = closeTab;

  // see split-editor plan P3: a loop over group 2's tabs, and the first Cancel stops it.
  const closeEditorGroup = useCallback(async () => {
    const sessionId = activeIdRef.current;
    const group = sessionId ? layoutOf(docStateRef.current, sessionId).groups[1] : undefined;
    if (!group) return;
    for (const { id } of [...group.tabs].reverse()) {
      if (!(await closeTabRef.current(id, 2))) return;
    }
    if (navLiveRef.current) navLiveRef.current.textContent = SPLIT_COPY.groupClosed;
  }, []);

  const joinEditorGroups = useCallback(() => {
    const sessionId = activeIdRef.current;
    if (!sessionId) return;
    const layout = layoutOf(docStateRef.current, sessionId);
    const [g1, g2] = layout.groups;
    if (!g2) return;
    const shown = layout.activeGroup === 2 ? g2.active : g1.active;
    for (const { id } of g2.tabs) {
      const doc = docStateRef.current.docs.find((d) => d.id === id);
      if (!doc) continue;
      if (g1.tabs.some((t) => t.id === id)) {
        dropTabState(doc, 2);
      } else {
        carryTabState(doc, 2, 1, 'move');
      }
    }
    dispatchDocs({ type: 'joinGroups', sessionId });
    if (navLiveRef.current) navLiveRef.current.textContent = SPLIT_COPY.groupClosed;
    focusView(sessionId, 1, shown);
  }, []);

  useEffect(() => {
    setDocCloser((p) => {
      const d = docStateRef.current.docs.find((x) => x.kind === 'file' && x.path === p);
      if (d) forceCloseDoc(d.id);
    });
    return () => setDocCloser(null);
  }, [forceCloseDoc]);

  const indexedRoots = useRef<Set<string>>(new Set());
  /** Index a project's sources once per window. Fires when a session becomes active rather
   *  than on the first code-file open, so the language worker is already loaded by the time
   *  the user asks it anything — waiting for the first F12 to start indexing is what made
   *  that first F12 feel broken. `seeds` orders the reply so their imports stream first; there
   *  are none on the session-open path (nothing is on screen yet), only when a file is opened
   *  in a root that hasn't been indexed. */
  const indexProjectOnce = useCallback((root: string, seeds: string[] = []) => {
    const key = folderKey(root);
    if (indexedRoots.current.has(key)) return;
    indexedRoots.current.add(key);
    expectIndexRoot(root);
    post({ type: 'indexProject', root, seeds });
  }, []);
  // The index may drop a root (budget, or no session presents it); asking again must re-index it.
  useEffect(() => onIndexRootEvicted((key) => indexedRoots.current.delete(key)), []);
  // Null until the host state arrives, so a cold start never reads as "every session closed".
  const windowRootKeys = useMemo(
    () =>
      state
        ? [...new Set(hostSessions.flatMap((s) => presentFolders(s)).map(folderKey))]
            .sort()
            .join('\n')
        : null,
    [state, hostSessions],
  );
  // A root no session in this window presents (closed, folder removed, moved away) leaves the
  // TS index — otherwise every root ever activated stays in the language workers for good.
  useEffect(() => {
    if (windowRootKeys !== null) retainIndexRoots(windowRootKeys ? windowRootKeys.split('\n') : []);
  }, [windowRootKeys]);
  // Every present folder, home first (spec §2.11): an added or located folder is new here and
  // gets indexed through the same effect.
  const lastPresent = useRef<{ id: string | undefined; folders: string[] }>({
    id: undefined,
    folders: [],
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: active is read via presentKeys, as everywhere else in this file
  useEffect(() => {
    const folders = presentFolders(active);
    const now = { id: active?.id, folders };
    // A folder that left while unwatched may have changed; re-adding it (Undo) must re-index it.
    for (const k of foldersLeft(lastPresent.current, now)) indexedRoots.current.delete(k);
    lastPresent.current = now;
    setActiveIndexRoots(folders);
    if (folders.length === 0) return;
    // Deliberately behind the session's own startup (PTY spawn, git interrogation, first
    // paint): indexing reads every source file in the project, and racing it against those
    // makes opening a session feel slower to buy latency nobody is waiting on yet.
    const t = setTimeout(() => {
      for (const f of folders) indexProjectOnce(f);
    }, 1500);
    return () => clearTimeout(t);
  }, [presentKeys, indexProjectOnce]);
  useEffect(() => setCompilerOptionsRoot(active?.home), [active?.home]);
  // A file created after the index ran was unreachable forever — `indexedRoots` is a once-guard
  // and nothing invalidated it (spec contract 5, row 35). The watcher reports only FOLDERS, so
  // the host does the diffing: it knows which paths it already streamed. Debounced on top of the
  // watcher's own 300 ms so a `git checkout` or an agent's edit burst costs one top-up, not one
  // per file.
  useEffect(() => {
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    const stop = subscribe((msg) => {
      if (msg.type !== 'fsChanged') return;
      for (const root of msg.folders) {
        const key = folderKey(root);
        if (!indexedRoots.current.has(key)) continue;
        clearTimeout(timers.get(key));
        timers.set(
          key,
          setTimeout(() => {
            timers.delete(key);
            post({ type: 'indexProject', root, incremental: true });
          }, INCREMENTAL_INDEX_DEBOUNCE_MS),
        );
      }
    });
    return () => {
      stop();
      for (const t of timers.values()) clearTimeout(t);
    };
  }, []);
  const openFile = useCallback(
    (rawPath: string, targetSessionId?: string, mode: OpenMode = 'preview', nav?: FileOpenNav) => {
      // Every route into a file tab funnels through here — tree click, terminal link, quick
      // open, go to definition — and `docs.ts` keys tabs by the path STRING, so they all have
      // to spell it the same way (spec 2026-08-21 contract 4).
      const path = canonicalPath(rawPath);
      const background = mode === 'background';
      // If a target session is provided and differs from the active one, switch first.
      const effectiveSessionId = targetSessionId ?? activeIdRef.current ?? '';
      const g = nav?.group ?? openTargetGroup(docStateRef.current, effectiveSessionId);
      const shown = activeIdRef.current ?? '';
      const intoShown = effectiveSessionId === shown;
      // Record BEFORE staging the reveal: setReveal moves a mounted editor's cursor
      // synchronously, which would corrupt the "from" side (nav-history plan, Settled decisions).
      // A background open is not a navigation, nor is one into a session nobody is looking at.
      if (!background && nav?.record !== false && (intoShown || !nav?.keepActive)) {
        recordNav({
          sessionId: effectiveSessionId,
          doc: { kind: 'file', path },
          group: g,
          ...(nav?.reveal ? { pos: nav.reveal } : {}),
        });
      }
      // Only the active doc is mounted, and a mounted viewer jumps on setReveal, so a background
      // open leaves the active doc's position alone (spec 2026-09-22-middle-click-new-tab §3); nor
      // does an MCP open whose tab stays with the shown session move the human's cursor.
      if (
        nav?.reveal &&
        !(
          background && `file:${path}` === groupActive(docStateRef.current, effectiveSessionId, g)
        ) &&
        !(
          nav.keepActive &&
          shownKeepsDoc(docStateRef.current, { kind: 'file' }, path, effectiveSessionId, shown)
        )
      ) {
        setReveal(path, nav.reveal, g);
      }
      if (background) {
        reportBackgroundOpen('file', path, effectiveSessionId, g);
      } else if (!nav?.keepActive && targetSessionId && targetSessionId !== activeIdRef.current) {
        setActiveId(targetSessionId);
        dispatchDocs({ type: 'switchSession', sessionId: targetSessionId });
      }
      // K3: always request a fresh read — the file may have changed on disk since the
      // last read (agent/external editor). A cached copy stays shown until the host
      // replies (no flicker). If the buffer is dirty the read still keeps the map fresh
      // for the markdown view, but CodeViewer won't re-seed Monaco (keyed on path).
      post({ type: 'readFile', path });
      dispatchDocs({
        type: 'open',
        kind: 'file',
        path,
        sessionId: effectiveSessionId,
        mode,
        group: g,
        tabIndex: nav?.tabIndex,
        ...(nav?.keepActive ? { shown } : {}),
      });
      pushRecent('file', path, effectiveSessionId);
      // Surface the file in the explorer wherever it was opened from (tree click, search,
      // palette, go-to-definition, terminal link): switch to the Files tab and reveal it.
      // A follow, not an explicit reveal: it never opens a panel the user closed.
      if (!background && (intoShown || !nav?.keepActive) && !settingsRef.current.explorerCollapsed)
        runInPane('files', (pane) => pane.revealInTree(path), false);
      // Usually already running (indexing starts when a session becomes active). This covers
      // the case where a file is opened in a project that hasn't been indexed yet, and seeds
      // the priority wave with the file the user is actually looking at.
      const effectiveSession = sessions.find((s) => s.id === effectiveSessionId) ?? active;
      if (effectiveSession?.home) {
        const owner =
          folderForPath(presentFolders(effectiveSession), path) ?? effectiveSession.home;
        indexProjectOnce(owner, isCodeFile(path) ? [path] : []);
      }
    },
    [active, sessions, pushRecent, indexProjectOnce, recordNav, reportBackgroundOpen, runInPane],
  );
  const openDiff = useCallback(
    (
      rawPath: string,
      targetSessionId?: string,
      opts?: {
        sideBySide?: boolean;
        diffScope?: DiffTabScope;
        mode?: OpenMode;
        group?: GroupIndex;
        tabIndex?: number;
      },
    ) => {
      // Review writes the same scoped cache key, so the path has to be spelled the same.
      const path = canonicalPath(rawPath);
      const diffScope = opts?.diffScope;
      const background = opts?.mode === 'background';
      const effectiveSessionId = targetSessionId ?? activeIdRef.current ?? '';
      const g = opts?.group ?? openTargetGroup(docStateRef.current, effectiveSessionId);
      if (background) {
        reportBackgroundOpen('diff', path, effectiveSessionId, g, diffScope);
      } else {
        recordNav({
          sessionId: effectiveSessionId,
          doc: { kind: 'diff', path, ...(diffScope ? { diffScope } : {}) },
          group: g,
        });
      }
      if (!background && targetSessionId && targetSessionId !== activeIdRef.current) {
        setActiveId(targetSessionId);
        dispatchDocs({ type: 'switchSession', sessionId: targetSessionId });
      }
      diffReadQueueRef.current.request({ path, diffScope });
      dispatchDocs({
        type: 'open',
        kind: 'diff',
        path,
        sessionId: effectiveSessionId,
        sideBySide: opts?.sideBySide,
        diffScope,
        mode: background || opts?.tabIndex !== undefined ? opts?.mode : undefined,
        group: g,
        tabIndex: opts?.tabIndex,
      });
      pushRecent('diff', path, effectiveSessionId, diffScope);
    },
    [pushRecent, recordNav, reportBackgroundOpen],
  );
  const onOpenReviewDiff = useCallback(
    (path: string, scope: ReviewScope, mode?: OpenMode) =>
      openDiff(path, undefined, {
        sideBySide: true,
        diffScope: scope === 'all' ? undefined : scope,
        mode,
      }),
    [openDiff],
  );
  // Open an http(s) URL as a web tab owned by the active session — or, for a guest's middle-click,
  // by the session owning that web tab. No host read — the <webview> guest fetches the page
  // itself (path = URL); ownership mirrors files.
  const openWeb = useCallback(
    (
      url: string,
      targetSessionId?: string,
      mode?: OpenMode,
      group?: GroupIndex,
      tabIndex?: number,
    ) => {
      const sessionId = targetSessionId ?? activeIdRef.current ?? '';
      const g = group ?? openTargetGroup(docStateRef.current, sessionId);
      const shown = activeIdRef.current ?? '';
      if (mode === 'background') {
        reportBackgroundOpen('web', url, sessionId, g);
        dispatchDocs({ type: 'open', kind: 'web', path: url, sessionId, mode, group: g, shown });
        return;
      }
      // An open into a session nobody is looking at is not a navigation (as openReviewIn).
      if (sessionId === shown || tabIndex !== undefined) {
        recordNav({ sessionId, doc: { kind: 'web', path: url }, group: g });
      }
      dispatchDocs({
        type: 'open',
        kind: 'web',
        path: url,
        sessionId,
        group: g,
        tabIndex,
        shown: tabIndex === undefined ? shown : sessionId,
      });
    },
    [recordNav, reportBackgroundOpen],
  );

  const reopenClosedTab = useCallback(() => {
    reopenQueue.current = reopenQueue.current
      .then(async () => {
        const liveSessions = () => new Set(sessionsRef.current.map(({ id }) => id));
        const select = (tabs: ClosedTab[], fileExists = true) =>
          nextReopenTarget(tabs, docStateRef.current, liveSessions(), () => fileExists);
        while (closedTabsRef.current.length > 0) {
          const { target, rest } = select(closedTabsRef.current);
          closedTabsRef.current = rest;
          if (!target) break;

          const { tab } = target;
          const current =
            tab.kind === 'file' ? select([tab], await probePathExists(tab.path)).target : target;
          if (!current) continue;

          const { group, tabIndex, id } = current;
          const { sessionId } = tab;
          const mode = tab.preview ? 'preview' : 'permanent';
          // Some viewers read scroll in a mount layout effect, so stage it before the commit
          // and roll it back if the reducer did not activate this tab.
          const rollback = tab.view && restoreTabState(tab.view, group);
          let landed = false;
          try {
            flushSync(() => {
              setCenterView('editor');
              setActiveRemote(null);
              if (tab.kind === 'file') {
                openFile(tab.path, sessionId, mode, { group, tabIndex });
              } else if (tab.kind === 'diff') {
                openDiff(tab.path, sessionId, {
                  diffScope: tab.diffScope,
                  sideBySide: tab.sideBySide,
                  mode,
                  group,
                  tabIndex,
                });
              } else {
                setActiveId(sessionId);
                openWeb(tab.path, sessionId, mode, group, tabIndex);
              }
            });
            landed =
              activeIdRef.current === sessionId &&
              groupActive(docStateRef.current, sessionId, group) === id;
          } finally {
            if (!landed) rollback?.();
          }
          if (!landed) continue;
          focusView(sessionId, group, id);
          announceReopen(`Reopened ${baseName(tab.path)}`);
          return;
        }
        announceReopen('No closed tab to reopen');
      })
      .catch((error: unknown) => {
        log.error('nav', 'reopen closed tab failed', { error: String(error) });
        announceReopen('Could not reopen the closed tab');
      })
      // A stack drained without opening anything doesn't render, so the menu wouldn't hear of it.
      .then(() => {
        if (isMac) reportMenuRef.current();
      });
  }, [announceReopen, openFile, openDiff, openWeb]);
  reopenClosedTabRef.current = reopenClosedTab;

  // Open a content-search hit at its line/column (L5). openFile stages the reveal, which
  // CodeViewer consumes on mount via takeReveal() (the same seam cross-file go-to-definition
  // uses). Switch the center pane to the editor so a freshly-opened doc isn't hidden behind a
  // Board/Canvas.
  const openMatch = useCallback(
    (abs: string, line: number, column: number, mode: OpenMode = 'preview') => {
      if (mode !== 'background') setCenterView('editor');
      openFile(abs, undefined, mode, { reveal: { line, column } });
    },
    [openFile],
  );

  // R3 Review: open a changed file in the editor revealed at a hunk's WORK line, through the
  // same reveal seam as search-jump / go-to-definition.
  const jumpToHunk = useCallback(
    (abs: string, line: number, mode: OpenMode = 'preview') => {
      if (mode !== 'background') setCenterView('editor');
      openFile(abs, undefined, mode, { reveal: { line, column: 1 } });
    },
    [openFile],
  );

  // Stable so ReviewView's fetch effect runs once, not on every diff arrival: an inline
  // arrow here changes identity each app render → re-requests every diff → O(N^2) reads.
  const requestReviewDiff = useCallback(
    // Through the queue too: replies carry no request id, so a read the queue didn't post would
    // settle one it did.
    (abs: string, scope: ReviewScope) =>
      diffReadQueueRef.current.request(
        scope === 'all' ? { path: abs } : { path: abs, diffScope: scope },
      ),
    [],
  );

  // D11: open a terminal path link at an optional position. Resolves the owning session
  // so the file opens in the session that owns the path, then stages a reveal if a line
  // (and optionally col) was given. Switches the center pane to the editor.
  const openTerminalFileLink = useCallback(
    (
      path: string,
      line?: number,
      col?: number,
      originSessionId?: string,
      mode: OpenMode = 'preview',
    ) => {
      const owningId = resolveOwningSession({
        path,
        sessions,
        openDocs: docState.docs,
        activeId: activeId ?? null,
        originSessionId,
      });
      if (mode !== 'background') setCenterView('editor');
      openFile(
        path,
        owningId ?? undefined,
        mode,
        line === undefined ? undefined : { reveal: { line, column: col ?? 1 } },
      );
    },
    [sessions, docState.docs, activeId, openFile],
  );

  // Close the singleton Review-changes tab (R5.5) — used by ReviewView's own
  // close button + Esc. Defined here because it needs forceCloseDoc (declared above).
  const closeReviewTab = useCallback(() => forceCloseDoc(REVIEW_DOC_ID), [forceCloseDoc]);

  // Cross-file go-to-definition: CodeViewer resolves the target (worker) and calls
  // this to open it as a doc tab (the reveal position is set alongside).
  const openFileRef = useRef(openFile);
  openFileRef.current = openFile;

  // An agent's write to a plan in ANY open project, including one this window never opened —
  // the toast is its only cue (plan-store `fireExternal`). `durationMs: 0` because it is an
  // invitation, not a status line; the ref keeps the subscription to one for the window's life.
  useEffect(
    () =>
      planExternalChanges().subscribe((root, slug) => {
        pushToast({
          message: `Agent updated plan ${slug}`,
          variant: 'info',
          durationMs: 0,
          action: {
            label: 'Open',
            run: () => {
              // The plan's OWN project, never the active one. A plan tab's sessionId is the
              // terminal Send pastes into (spec §2 "Session binding"), so binding it to
              // whatever was on screen sends the human's edits to an unrelated agent.
              const owner = sessionOwningRoot(
                sessionsRef.current,
                root,
                activeIdRef.current ?? null,
              );
              if (owner === null) {
                pushToast({
                  message: `No open session owns ${root}, so ${slug} has no agent to send to. Open that project first.`,
                  variant: 'error',
                });
                return;
              }
              openFileRef.current(`${root}/${PLANS_DIR}/${slug}.md`, owner, 'permanent');
            },
          },
        });
      }),
    [],
  );

  useEffect(() => {
    setDefinitionOpener((abs, pos, group) => {
      if (group !== undefined) {
        dispatchDocs({ type: 'focusGroup', sessionId: activeIdRef.current ?? '', group });
      }
      openFileRef.current(abs, undefined, 'preview', { reveal: pos, group });
    });
    // A CodeViewer outside a doc tab has no history identity, so its jumps are not entries.
    setCursorJumpSink((path, from, to) => {
      const key = canonicalPath(path);
      const doc = docStateRef.current.docs.find((d) => d.kind === 'file' && d.path === key);
      if (doc) {
        const group = activeGroupOf(docStateRef.current, doc.sessionId);
        recordJump(navEntryFor(doc, from, group), navEntryFor(doc, to, group));
      }
    });
    // `activeIdRef`, not `activeId`: adding the id to the dependency array would re-run this
    // effect on every session switch, re-registering the Monaco-GLOBAL opener and providers.
    setUnresolvedResolver((fromFile, specifier) =>
      resolveModuleOnDemand(activeIdRef.current ?? null, fromFile, specifier),
    );
    // Monaco-global, not per editor: the opener is what makes every built-in navigation
    // command able to leave the current file, and the providers add the two commands
    // monaco's TS mode never registered.
    const disposables = [registerConduitEditorOpener(), ...registerTsNavigationProviders()];
    return () => {
      setUnresolvedResolver(null);
      setCursorJumpSink(null);
      for (const d of disposables) d.dispose();
    };
  }, [recordJump]);

  // Edit-promotes (spec §3.1, data-safety invariant): when a previewed file's buffer
  // goes dirty, promote it to permanent so a later single-click can't silently replace
  // unsaved work via the reused preview slot.
  useEffect(
    () =>
      subscribeDirty(() => {
        for (const { id, group } of dirtyPreviewTabs(docStateRef.current, getDirtySnapshot())) {
          dispatchDocs({ type: 'pinDoc', id, group });
        }
      }),
    [],
  );

  // Drain queued file-open requests whose target session now exists in state; planFileOpen
  // decides center view and tab mode per source; no open activates a session. Requests for not-yet-present
  // sessions stay queued and are retried when `sessions` next changes (a just-created
  // session's state arrives).
  const flushOsOpens = useCallback(() => {
    if (pendingOsOpensRef.current.length === 0) return;
    const known = new Set(sessions.map((s) => s.id));
    const remaining: FileOpenRequest[] = [];
    for (const req of pendingOsOpensRef.current) {
      if (known.has(req.sessionId)) {
        const p = planFileOpen(req);
        if (req.source === 'mcp') {
          const path = canonicalPath(req.path);
          landToolOpen(
            req.sessionId,
            'file',
            (d) => d.kind === 'file' && canonicalPath(d.path) === path,
            (group) => {
              if (p.showEditor && req.sessionId === activeIdRef.current) setCenterView('editor');
              openFile(req.path, req.sessionId, p.mode, {
                ...(p.reveal ? { reveal: p.reveal } : {}),
                keepActive: true,
                group,
              });
            },
          );
        } else {
          if (p.showEditor) setCenterView('editor');
          openFile(req.path, req.sessionId, p.mode, p.reveal ? { reveal: p.reveal } : undefined);
        }
      } else {
        remaining.push(req);
      }
    }
    pendingOsOpensRef.current = remaining;
  }, [sessions, openFile, landToolOpen]);
  const flushOsOpensRef = useRef(flushOsOpens);
  flushOsOpensRef.current = flushOsOpens;
  useDrainAfterCommit(flushOsOpens);

  // MCP app-control's renderer step (spec 2026-10-30-conduit-mcp-app-control §2.3): every open
  // names the caller's session and never calls setActiveId; it moves DOM focus only to replace a
  // focused element it hid (§2.1 "Focus").
  useMcpUi({
    hasSession: (id) => sessionsRef.current.some((s) => s.id === id),
    dirtyPathsOf: (id) => sessionDirty([id]),
    kill: (id) => post({ type: 'kill', id }),
    closeFiles: (id, target) =>
      runCloseFiles(planCloseFiles(docStateRef.current.docs, id, target), {
        kindOf: (d) => docStateRef.current.docs.find((x) => x.id === d)?.kind,
        pathOf: (d) => {
          const doc = docStateRef.current.docs.find((x) => x.id === d);
          return doc ? (localPathOf(doc) ?? undefined) : undefined;
        },
        isDirty: (p) => getDirtySnapshot().has(p),
        forceClose: forceCloseDoc,
        closeDirtyUnprompted,
      }),
    openReview: (id, source, focus = true) => {
      landToolOpen(
        id,
        'Review',
        (d) => d.kind === 'review',
        (group) => {
          openReviewIn(id, source, group, false, focus ? undefined : 'background');
        },
      );
    },
    openGitHistory: (id, root, commit) =>
      landToolOpen(
        id,
        'History',
        (d) => d.kind === 'git-history',
        (group) => openGitHistoryIn(id, root, commit ?? undefined, group),
      ),
    openUrl: (id, url, foreground) =>
      landToolOpen(
        id,
        'web page',
        (d) => d.kind === 'web' && d.path === url,
        (group) => {
          // As open_file: a focused open into the shown session brings the editor forward.
          if (foreground && id === activeIdRef.current) setCenterView('editor');
          openWeb(url, id, foreground ? undefined : 'background', group);
        },
      ),
  });

  // editor-tabs-persist: apply the buffered `restoreDocs` once this window's sessions are known,
  // so each persisted doc attaches to its (restored, stale) session and orphans are dropped.
  // Runs from the message handler and again whenever `sessions` changes (the first `state` after
  // restore), mirroring flushOsOpens. switchSession then reveals the active session's tab.
  const applyRestore = useCallback(() => {
    if (restoredOnceRef.current) return;
    const pending = pendingRestoreDocsRef.current;
    if (!pending || sessions.length === 0) return;
    restoredOnceRef.current = true;
    pendingRestoreDocsRef.current = null;
    dispatchDocs({ type: 'restore', docs: pending, knownSessionIds: sessions.map((s) => s.id) });
    dispatchDocs({ type: 'switchSession', sessionId: activeIdRef.current ?? sessions[0].id });
  }, [sessions]);
  applyRestoreRef.current = applyRestore;
  useEffect(() => {
    applyRestore();
  }, [applyRestore]);

  // editor-tabs-persist: send the persisted slice of docState to the host, debounced so a burst
  // of tab changes coalesces into one write. The host stores it for the before-quit sync flush
  // and atomic-writes docs.json. The fire-time guard skips while a buffered restore is still
  // pending (sessions not yet landed) so an empty docState can't clobber docs.json before restore
  // seeds it; once restore applies (or there was none), the resulting docState change re-arms this.
  const persistedDocs = useMemo(() => toPersistedDocs(docState), [docState]);
  useEffect(() => {
    const t = setTimeout(() => {
      if (pendingRestoreDocsRef.current !== null) return;
      post({ type: 'persistDocs', docs: persistedDocs });
    }, 400);
    return () => clearTimeout(t);
  }, [persistedDocs]);

  const copyToClipboard = useCallback((text: string) => {
    void navigator.clipboard?.writeText(text);
  }, []);

  // Close a session — confirm only when there's something to lose (a running agent or
  // open editor tabs); a plain idle shell closes silently. See shouldConfirmClose.
  const requestKill = useCallback(
    (id: string) => {
      // Unsaved files ask regardless of confirmCloseRunning (dirty-quit-guard spec A9).
      if (sessionDirty([id]).length > 0) {
        guardSessionRemoval([id], 'sessionClose', () => post({ type: 'kill', id }));
        return;
      }
      const s = sessions.find((x) => x.id === id);
      const hasOpenEditors = docState.docs.some((d) => d.sessionId === id);
      if (
        s &&
        shouldConfirmClose({
          status: s.status,
          agentId: s.agentId,
          hasOpenEditors,
          confirmEnabled: settings.confirmCloseRunning,
        })
      ) {
        showConfirm({
          title: 'Close session?',
          message: hasOpenEditors
            ? `"${s.name}" has open editor tabs. Closing it will terminate the session and close its tabs.`
            : `"${s.name}" is running. Closing it will terminate its terminal.`,
          confirmLabel: 'Close session',
          danger: true,
          onConfirm: () => post({ type: 'kill', id }),
        });
      } else {
        post({ type: 'kill', id });
      }
    },
    [
      sessions,
      docState.docs,
      settings.confirmCloseRunning,
      showConfirm,
      sessionDirty,
      guardSessionRemoval,
    ],
  );

  // Close a set of sessions via the single-close path (`kill` per id) so each pty is
  // torn down properly. Confirm once (not per-session) if the setting is on and any
  // target is running, mirroring single-close's `confirmCloseRunning` gate.
  const closeSessions = useCallback(
    (ids: string[], confirmTitle: string, confirmMessage: string) => {
      if (ids.length === 0) return;
      const killAll = () => {
        for (const id of ids) post({ type: 'kill', id });
      };
      if (sessionDirty(ids).length > 0) {
        guardSessionRemoval(ids, 'sessionClose', killAll);
        return;
      }
      const anyRunning = ids.some((id) => sessions.find((x) => x.id === id)?.status === 'running');
      if (anyRunning && settings.confirmCloseRunning) {
        showConfirm({
          title: confirmTitle,
          message: confirmMessage,
          confirmLabel: confirmTitle,
          danger: true,
          onConfirm: killAll,
        });
      } else {
        killAll();
      }
    },
    [sessions, settings.confirmCloseRunning, showConfirm, sessionDirty, guardSessionRemoval],
  );

  // Close every stale session (dead restored records) in one action. Reuses the shared
  // close path so persistence updates; stale sessions are never running, so closeSessions
  // never prompts. No-op when nothing is stale.
  const closeAllStale = useCallback(() => {
    closeSessions(
      staleSessionIds(sessions),
      'Close all stale sessions',
      'Close all stale sessions?',
    );
  }, [sessions, closeSessions]);

  // Multi-window Slice B: "Move to new window" + one "Move to {title}" entry per OTHER open
  // window (this window's own id comes from state.windowId). The move never restarts the PTY —
  // the host reassigns ownership and the target re-mounts the same sessionId.
  const moveMenuItems = (sessionId: string): MenuItem[] => {
    const ownId = state?.windowId;
    const others = winList.filter((w) => w.id !== ownId);
    return [
      {
        label: 'Move to new window',
        icon: <IconPlus size={14} />,
        onClick: () =>
          guardSessionRemoval([sessionId], 'sessionMove', () =>
            post({ type: 'session:move', sessionId, target: { kind: 'new' } }),
          ),
      },
      ...others.map((w) => ({
        label: `Move to ${w.title}`,
        icon: <IconExternal size={14} />,
        onClick: () =>
          guardSessionRemoval([sessionId], 'sessionMove', () =>
            post({ type: 'session:move', sessionId, target: { kind: 'window', windowId: w.id } }),
          ),
      })),
    ];
  };

  // Running names among `ids`: a confirm lists exactly the sessions whose terminals it ends.
  const runningNamesOf = (ids: readonly string[]) =>
    sessions
      .filter((x) => ids.includes(x.id) && x.status === 'running')
      .map((x) => x.name)
      .join(', ');

  // A right-click opens at the pointer; Shift+F10 on a row anchors to it with keyboard highlight.
  // `scope` is the row's multi-selection and sub-agents (CON-167); a multi-selection gets its own menu.
  const openSessionMenu = (
    s: Session,
    at: { x: number; y: number } | { anchor: Rect; keyboard: boolean },
    scope: RowMenuScope = NO_SCOPE,
  ) => {
    const point = 'anchor' in at ? { x: at.anchor.left, y: at.anchor.bottom } : at;
    const showMenu = (items: MenuEntry[]) =>
      setMenu(
        'anchor' in at
          ? { ...triggerMenu(at.anchor), keyboard: at.keyboard, items }
          : { ...at, items },
      );
    const move = scope.move;
    const moveUnder: MenuEntry | undefined = move
      ? {
          label: SIDEBAR_STR.menu.moveUnder,
          icon: <IconSidebar size={14} />,
          submenu: () => [
            { label: SIDEBAR_STR.menu.topLevel, onClick: () => move.run(null) },
            ...move.targets.map((target) => ({
              key: target.id,
              label: target.name,
              onClick: () => move.run(target.id),
            })),
          ],
        }
      : undefined;
    if (scope.selectedIds.length >= 2) {
      const ids = [...scope.selectedIds];
      const eligible = sessions.filter((row) => ids.includes(row.id) && canRelaunch(row));
      async function relaunchSelected() {
        const offeredIds = new Set(eligible.map((row) => row.id));
        const targets = sessionsRef.current.filter(
          (row) =>
            ids.includes(row.id) &&
            (canRelaunch(row) || (offeredIds.has(row.id) && row.status === 'running')),
        );
        if (targets.length === 0) return;
        const reply = await requestHost(
          (requestId) => ({
            type: 'session:relaunchBatch',
            requestId,
            sessionIds: targets.map((row) => row.id),
          }),
          ['session:relaunchBatchResult'],
          30_000,
        );
        if (!reply) {
          pushToast({
            message: 'Could not confirm the selected sessions relaunched.',
            variant: 'error',
          });
        } else if (reply.relaunched.length < targets.length) {
          pushToast({
            message: `Relaunched ${reply.relaunched.length} of ${targets.length} sessions.`,
            variant: 'error',
          });
        }
      }
      showMenu([
        ...(moveUnder ? [moveUnder] : []),
        ...buildSelectionMenu({
          count: ids.length,
          relaunch: {
            count: eligible.length,
            icon: SESSION_MENU_ICONS.relaunch,
            run: () => void relaunchSelected(),
          },
          icon: <IconTrash size={14} />,
          onClose: () =>
            closeSessions(
              ids,
              `Close ${ids.length} sessions`,
              `Running terminals will be terminated: ${runningNamesOf(ids)}.`,
            ),
        }),
      ]);
      return;
    }
    const others = closeOthersIds(
      sessions.map((x) => x.id),
      s.id,
    );
    const all = closeAllIds(sessions.map((x) => x.id));
    const badge = mcp.state?.sessions[s.id];
    const notConnected = mcp.state?.notConnected[s.id];
    const pinned = sidebarUi.pinnedIds.includes(s.id);
    const items = buildSessionMenu({
      platform: rendererPlatform,
      name: s.name,
      maySplit: s.status === 'running' && s.id !== activeId,
      canRelaunch: canRelaunch(s),
      pinned,
      hasApproval: askSessionIds.has(s.id),
      ...sessionSnoozeInput(
        hostSessions.find((x) => x.id === s.id) ?? s,
        askSessionIds.has(s.id),
        snoozed,
        Date.now(),
      ),
      waitingTimers: waitingCountFor(getTimerSnapshot(), s.id),
      // Messaging (spec §9 card menu): only a session with a handle can be messaged or paused.
      hasMcp: badge !== undefined,
      mcpHandle: badge?.handle ?? null,
      mcpPaused: badge?.paused === true,
      // Offered before any launch: a switchable session may not have a handle yet (spec §4).
      permissionsSubmenu: canOpenSessionPermissions(s.id, hostSessions, mcp.state?.policy.sessions)
        ? () => {
            const coverage = permissionCoverageRef.current;
            const policy = mcpPolicyRef.current;
            const summary = sessionPermissionSummary(policy, s.id);
            if (
              !policy ||
              !summary ||
              !canOpenSessionPermissions(s.id, coverage.sessions, coverage.policy)
            )
              return [];
            const toDrawer = (stage?: AgentStage) => openWorkspacePermissions(s.id, stage);
            return buildPermissionsSubmenu({
              name: s.name,
              roles: policy.profiles,
              summary,
              readOnly: policy.readOnly || serverStateRef.current !== 'connected',
              onPick: (profileId) =>
                toDrawer(profileId === summary.profileId ? undefined : { kind: 'role', profileId }),
              onReset: () => toDrawer({ kind: 'reset' }),
              onCustomize: () => toDrawer(),
            });
          }
        : undefined,
      mcpPermissions: sessionPermissionSummary(mcp.state?.policy, s.id),
      // The banner's actions, reachable by keyboard while focus sits in xterm (spec 2026-10-27-conduit-mcp-install §2.5).
      mcpSetupNeeded: notConnected !== undefined,
      mcpLink: sessionMcpLink(badge, notConnected, mcp.state?.enabled ?? false),
      otherCount: others.length,
      allCount: all.length,
      subAgentCount: scope.subAgentIds.length,
      moveUnder,
      windowMoves: moveMenuItems(s.id),
      icons: SESSION_MENU_ICONS,
      actions: {
        select: () => goToTerminal(s.id),
        split: () => setSplitId(s.id),
        relaunch: () => post({ type: 'relaunch' as const, id: s.id }),
        snooze: () => snooze(s.id),
        approval: () => requestAskFocus(),
        timed: () => openTimedMessages(s.id),
        messages: () => openMessages(badge?.handle ?? null),
        pauseMcp: () => mcp.pause(s.id, badge?.paused !== true),
        setupMcp: () => openSettingsAt('mcp', notConnected?.cli),
        // From the live value: the menu may outlive a sidebar edit made while it was open.
        pin: () => {
          const ui = sidebarSyncRef.current.ui;
          updateSidebarUi({
            ...ui,
            pinnedIds: ui.pinnedIds.includes(s.id)
              ? ui.pinnedIds.filter((id) => id !== s.id)
              : [...ui.pinnedIds, s.id],
          });
        },
        rename: () => {
          setActiveId(s.id);
          setRenamingId(s.id);
        },
        setIcon: () => setIconPickerSessionId(s.id),
        duplicate: () => post({ type: 'duplicate', id: s.id }),
        // Beside the row it was picked from (12e); a bare call has only the right-click point.
        moveSpace: (a) =>
          setMovePicker({
            sessionId: s.id,
            at: a ? { x: a.rect.right, y: a.rect.top } : point,
          }),
        copyHome: () => copyToClipboard(s.home),
        copyName: () => copyToClipboard(s.name),
        reveal: () => post({ type: 'revealInExplorer', path: s.home }),
        close: () => requestKill(s.id),
        closeSubAgents: () => {
          const ids = [...scope.subAgentIds];
          closeSessions(
            ids,
            'Close sub-agents',
            `Running terminals will be terminated: ${runningNamesOf(ids)}.`,
          );
        },
        closeOthers: () =>
          closeSessions(
            others,
            'Close other sessions',
            `Close ${others.length} other session${others.length === 1 ? '' : 's'}? Running terminals will be terminated.`,
          ),
        closeAll: () =>
          closeSessions(
            all,
            'Close all sessions',
            `Close all ${all.length} session${all.length === 1 ? '' : 's'}? Running terminals will be terminated.`,
          ),
      },
    });
    showMenu([...sessionAccessMenu(s), ...items]);
  };
  const onSessionContextMenu = (e: React.MouseEvent, s: Session, scope: RowMenuScope) => {
    e.preventDefault();
    openSessionMenu(s, { x: e.clientX, y: e.clientY }, scope);
  };

  const onGroupStripContextMenu = (e: React.MouseEvent, group: GroupIndex) => {
    if (group !== 2) return;
    e.preventDefault();
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          label: SPLIT_COPY.closeGroup,
          icon: <IconClose size={14} />,
          onClick: () => void closeEditorGroup(),
        },
        {
          label: SPLIT_COPY.joinGroups,
          icon: <IconSplit size={14} />,
          onClick: joinEditorGroups,
        },
      ],
    });
  };

  const reopenMenuItem = (): MenuItem => ({
    label: 'Reopen closed tab',
    icon: <IconRefresh size={14} />,
    disabled: closedTabsRef.current.length === 0,
    hint: comboLabel('reopenClosedTab', settings.shortcuts),
    onClick: reopenClosedTab,
  });

  const onTabContextMenu = (e: React.MouseEvent, doc: OpenDoc, group: GroupIndex) => {
    e.preventDefault();
    // By tab ref within the right-clicked tab's group (split-editor plan S6).
    const groupIds = groupDocs(docState, doc.sessionId, group).map((d) => d.id);
    const toRight = closeTabSelection(groupIds, doc.id, 'right');
    const toLeft = closeTabSelection(groupIds, doc.id, 'left');
    const others = closeTabSelection(groupIds, doc.id, 'others');
    const all = closeTabSelection(groupIds, doc.id, 'all');
    const closeAll = (ids: readonly string[]) => void closeTabsByUser(ids, group, 'button');
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        // Keyboard-reachable pin pathway (a11y) — the only non-pointer way to promote a
        // preview, since double-click and drag are pointer-only (spec §10).
        ...(tabPreview(docState, doc.sessionId, group, doc.id)
          ? [
              {
                label: 'Keep Open',
                onClick: () => dispatchDocs({ type: 'pinDoc', id: doc.id, group }),
              },
            ]
          : []),
        {
          label: 'Close',
          icon: <IconClose size={14} />,
          onClick: () => closeAll([doc.id]),
        },
        {
          label: 'Close others',
          onClick: () => closeAll(others),
          disabled: others.length === 0,
        },
        {
          label: 'Close to the right',
          onClick: () => closeAll(toRight),
          disabled: toRight.length === 0,
        },
        {
          label: 'Close to the left',
          onClick: () => closeAll(toLeft),
          disabled: toLeft.length === 0,
        },
        {
          label: 'Close all',
          onClick: () => closeAll(all),
          disabled: all.length === 0,
        },
        reopenMenuItem(),
        {
          label: 'Copy path',
          icon: <IconCopy size={14} />,
          separatorBefore: true,
          onClick: () => copyToClipboard(doc.path),
        },
        {
          label: 'Copy name',
          icon: <IconCopy size={14} />,
          onClick: () => copyToClipboard(baseName(doc.path)),
        },
        {
          label: OS_WORDS.reveal,
          icon: <IconExternal size={14} />,
          onClick: () => post({ type: 'revealInExplorer', path: doc.path }),
        },
        ...(doc.kind === 'file' && isHtmlDocPath(doc.path)
          ? [
              {
                label:
                  getHtmlView(tabStateKey(doc.id, group), settings.htmlDefaultView) === 'preview'
                    ? 'View source'
                    : 'View rendered',
                icon: <IconDoc size={14} />,
                onClick: () => toggleHtmlView(tabStateKey(doc.id, group), settings.htmlDefaultView),
              },
              {
                label: 'Open externally',
                icon: <IconExternal size={14} />,
                onClick: () => post({ type: 'openExternalPath', path: doc.path }),
              },
            ]
          : []),
        {
          label: SPLIT_COPY.splitRight,
          icon: <IconSplit size={14} />,
          separatorBefore: true,
          disabled: group === 2,
          title: group === 2 ? SPLIT_COPY.capReached : undefined,
          onClick: () => splitRight(doc),
        },
        {
          label: SPLIT_COPY.moveToOther,
          onClick: () => moveTabToGroup(doc.id, group === 1 ? 2 : 1, null, false),
        },
      ],
    });
  };

  // Right-click the terminal/session tab → a menu for the ACTIVE session (the tab the
  // terminal tab represents): duplicate / reveal its folder / close its editor tabs /
  // close the session. Mirrors the session-card and editor-tab menus.
  const onTerminalTabContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    if (!active) return;
    const s = active;
    // Only the tabs of the strip the Terminal tab sits in: this session's group 1.
    const docIds = groupDocs(docState, s.id, 1).map((d) => d.id);
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          label: 'Rename',
          icon: <IconPencil size={14} />,
          onClick: () => setRenamingId(s.id),
        },
        {
          label: 'Set icon…',
          icon: <IconSparkle size={14} />,
          onClick: () => setIconPickerSessionId(s.id),
        },
        {
          label: 'Timed message…',
          icon: <IconClock size={14} />,
          onClick: () => openTimedMessages(s.id),
        },
        {
          label: 'Duplicate session',
          icon: <IconDuplicate size={14} />,
          onClick: () => post({ type: 'duplicate', id: s.id }),
        },
        ...moveMenuItems(s.id),
        {
          label: OS_WORDS.reveal,
          icon: <IconExternal size={14} />,
          separatorBefore: true,
          onClick: () => post({ type: 'revealInExplorer', path: s.home }),
        },
        {
          label: SPLIT_COPY.splitRight,
          icon: <IconSplit size={14} />,
          separatorBefore: true,
          disabled: true,
          title: SPLIT_COPY.terminalCantSplit,
          onClick: () => {},
        },
        {
          label: SPLIT_COPY.moveToOther,
          disabled: true,
          onClick: () => {},
        },
        {
          label: 'Close editor tabs',
          icon: <IconClose size={14} />,
          separatorBefore: true,
          disabled: docIds.length === 0,
          onClick: () => void closeTabsByUser(docIds, 1, 'button'),
        },
        reopenMenuItem(),
        {
          label: 'Close session',
          icon: <IconTrash size={14} />,
          danger: true,
          onClick: () => requestKill(s.id),
        },
      ],
    });
  };

  // Deliver an editor "Mention in terminal" to the active session: format an
  // @path#Lx-Ly reference (relative to the session's project root) and type it into
  // the terminal, then switch the center to the terminal view so the user sees it land.
  // Re-installed whenever the active session changes so the sink targets the right pty.
  useEffect(() => {
    setMentionSink((req) => {
      if (!active) {
        pushToast({ message: 'Open a session to mention a selection.', variant: 'error' });
        return;
      }
      const ref = formatMention(active.home, req.path, req.startLine, req.endLine);
      dispatchDocs({ type: 'activate', id: null, sessionId: active.id }); // show the terminal
      post({ type: 'term:input', sessionId: active.id, data: `${ref} ` });
    });
    return () => setMentionSink(null);
  }, [active]);

  // `path` (a file or a folder) was deleted by the user. A clean tab at or under it closes without
  // a prompt — they just chose to delete it. A tab with unsaved edits stays open on its buffer,
  // paused as "deleted on disk" until the user picks Overwrite or Close (VS Code parity); nothing
  // recreates it behind their back. Diff tabs of it close. The TS project drops the path either way.
  const closeDocsForDeleted = useCallback(
    (path: string) => {
      const dirty = getDirtySnapshot();
      const kept = new Set<string>();
      for (const d of docStateRef.current.docs) {
        // A remote doc's path is another machine's: deleting a local folder never closes it.
        if (localPathOf(d) === null) continue;
        if (pathBelow(d.path, path) === null) continue;
        if (d.kind === 'file' && dirty.has(d.path)) {
          fileSaves.markConflict(d.path, 'deleted');
          kept.add(d.path);
        } else forceCloseDoc(d.id);
      }
      forgetIndexedPath(path, (p) => kept.has(p));
    },
    [forceCloseDoc],
  );

  // Move files/folders to the recycle bin (L2). One confirm up front; the loop is sequential and
  // never aborts on a failure, and whatever couldn't be trashed is offered ONE permanent-delete
  // confirm afterwards. See the selection-aware-context-menus spec §4.3 (and §3.2: a delete
  // records no undo entry — the Recycle Bin is the recovery path).
  const onDeleteFiles = useCallback(
    (
      nodes: { path: string; kind: 'dir' | 'file' }[],
      afterDeleted: (outcome: DeleteOutcome) => void,
    ) => {
      if (nodes.length === 0) return;
      const runPass = async (op: 'remove' | 'removePermanent', batch: typeof nodes) => {
        const deleted: string[] = [];
        const failed: { path: string; error: string }[] = [];
        for (const node of batch) {
          const res = await fsMutate({ op, path: node.path });
          if (res.ok) {
            closeDocsForDeleted(node.path);
            deleted.push(node.path);
          } else {
            failed.push({ path: node.path, error: res.error });
          }
        }
        afterDeleted({ deleted, failed: failed.map((f) => f.path) });
        return failed;
      };
      const permanently = (stuck: typeof nodes) => {
        showConfirm({
          title: 'Delete permanently',
          message: permanentConfirmMessage(
            stuck.map((n) => n.path),
            rendererPlatform,
          ),
          confirmLabel: 'Delete permanently',
          danger: true,
          focusCancel: stuck.length > 1,
          onConfirm: () => {
            void runPass('removePermanent', stuck).then((failed) => {
              for (const f of failed) pushToast({ message: f.error, variant: 'error' });
            });
          },
        });
      };
      showConfirm({
        title: OS_WORDS.moveToTrash,
        message: trashConfirmMessage(
          nodes.map((n) => n.path),
          rendererPlatform,
        ),
        confirmLabel: OS_WORDS.moveToTrash,
        danger: true,
        focusCancel: nodes.length > 1,
        onConfirm: () => {
          void runPass('remove', nodes).then((failed) => {
            if (failed.length > 0) {
              permanently(nodes.filter((n) => failed.some((f) => f.path === n.path)));
            }
          });
        },
      });
    },
    [closeDocsForDeleted, showConfirm],
  );

  // A file or folder was renamed or moved on disk: every file tab at or under it follows it in
  // place — buffer, dirty state, view state and save entry (VS Code parity) — and the TS project
  // drops the old path. A diff tab of the old path describes a file that is no longer there, so it
  // closes, and so does a tab already open on the new path (a move that replaced that file). Not
  // a navigation (spec A6: renames aren't tracked), so nothing is recorded.
  const onFileRenamed = useCallback(
    (fromPath: string, toPath: string) => {
      const docs = docStateRef.current.docs;
      const dirty = getDirtySnapshot();
      const moves: { from: string; to: string }[] = [];
      // A tab that cannot follow its file: the old path is gone, so it closes — or, with unsaved
      // edits, stays paused as deleted on disk, exactly as a delete leaves it.
      const leftBehind = (d: OpenDoc) => {
        if (dirty.has(d.path)) fileSaves.markConflict(d.path, 'deleted');
        else forceCloseDoc(d.id);
      };
      for (const d of docs) {
        const to = renamedPath(d.path, fromPath, toPath);
        if (to === null || to === d.path) continue;
        if (d.kind !== 'file') {
          forceCloseDoc(d.id);
          continue;
        }
        const replaced = docs.find((x) => x.id === `file:${to}`);
        if (replaced && dirty.has(replaced.path)) {
          // The move replaced the file under unsaved edits: they stay, paused as changed on disk.
          fileSaves.markConflict(replaced.path, 'changed');
          leftBehind(d);
          continue;
        }
        if (replaced) forceCloseDoc(replaced.id);
        if (moveFileTab(d.path, to)) moves.push({ from: d.path, to });
        else leftBehind(d);
      }
      const movedFrom = new Set(moves.map((m) => m.from));
      const openFiles = new Set(docs.filter((d) => d.kind === 'file').map((d) => d.path));
      moveIndexedPath(fromPath, toPath, (p) => openFiles.has(p) && !movedFrom.has(p));
      if (moves.length === 0) return;
      dispatchDocs({ type: 'moveFiles', moves });
      setFiles((prev) => {
        const next = new Map(prev);
        for (const m of moves) {
          const doc = next.get(m.from);
          next.delete(m.from);
          if (doc) {
            // A rename to a name the path doesn't place keeps what the content said (a shebang).
            const byPath = langFromPath(m.to);
            next.set(m.to, {
              ...doc,
              path: m.to,
              language: byPath === 'plaintext' ? doc.language : byPath,
            });
          }
        }
        return next;
      });
      for (const m of moves) post({ type: 'readFile', path: m.to });
    },
    [forceCloseDoc],
  );
  retargetDocsRef.current = onFileRenamed;

  // The row / repo-head menus reuse the kebab's bulk items; the icons are this menu's own.
  const withBulkIcons = (items: MenuItem[]): MenuItem[] =>
    items.map((it) => ({
      ...it,
      icon: it.danger ? <IconTrash size={14} /> : <IconBranch size={14} />,
    }));

  // No repoRoot = the active repo's list.
  const changesOfRepo = useCallback(
    (repoRoot: string | undefined): ChangeDTO[] => {
      const root = repoRoot ?? active?.activeRepoRoot;
      if (root === undefined) return [];
      return repoChanges?.find((r) => folderKey(r.root) === folderKey(root))?.changes ?? [];
    },
    [active?.activeRepoRoot, repoChanges],
  );

  const repoBulkItems = (repoRoot: string): MenuItem[] => {
    const changes = changesOfRepo(repoRoot);
    return withBulkIcons(
      buildBulkMenuItems(
        changes.filter((c) => c.staged),
        changes.filter((c) => !c.staged),
        (intent) => void onGitAction(intent),
        () => {},
        { kind: 'repo', repoRoot },
      ),
    );
  };

  const pathMenuItems = (abs: string): MenuItem[] => [
    {
      label: 'Copy path',
      icon: <IconCopy size={14} />,
      separatorBefore: true,
      onClick: () => copyToClipboard(abs),
    },
    {
      label: OS_WORDS.reveal,
      icon: <IconExternal size={14} />,
      onClick: () => post({ type: 'revealInExplorer', path: abs }),
    },
  ];

  const onChangeContextMenu = (e: React.MouseEvent, rel: string, repoRoot: string) => {
    e.preventDefault();
    if (!active) return;
    const abs = joinPath(repoRoot, rel);
    const [firstBulk, ...restBulk] = repoBulkItems(repoRoot);
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { label: 'Open diff', icon: <IconBranch size={14} />, onClick: () => openDiff(abs) },
        { label: 'Open file', icon: <IconDoc size={14} />, onClick: () => openFile(abs) },
        ...pathMenuItems(abs),
        ...(firstBulk ? [{ ...firstBulk, separatorBefore: true }] : []),
        ...restBulk,
      ],
    });
  };

  const onRepoHeadContextMenu = (e: React.MouseEvent | React.KeyboardEvent, repoRoot: string) => {
    e.preventDefault();
    if (!active) return;
    const keyboard = !('clientX' in e);
    const at = keyboard
      ? (e.currentTarget as Element).getBoundingClientRect()
      : { left: e.clientX, bottom: e.clientY };
    setMenu({
      x: at.left,
      y: at.bottom,
      keyboard,
      items: [...repoBulkItems(repoRoot), ...pathMenuItems(repoRoot)],
    });
  };

  // Run a git action (stage/unstage/discard/stash) in one repo — `repoRoot`, else the active
  // one — then re-fetch the change list so the UI reflects the new state. Failures toast.
  // biome-ignore lint/correctness/useExhaustiveDependencies: active read via its fine-grained fields
  const runGit = useCallback(
    async (op: GitActionIntent['op'], path?: string, repoRoot?: string, paths?: string[]) => {
      if (!active) return;
      const root = repoRoot ?? gitRootForSession(active);
      // 'discardAll' is a renderer-only intent; map it to a real bulk discard below.
      const hostOp = op as Exclude<GitActionIntent['op'], 'discardAll'>;
      const res = await gitAction({ root, op: hostOp, path, ...(paths ? { paths } : {}) });
      if (!res.ok) pushToast({ message: `Git: ${res.error}`, variant: 'error' });
      // Always refresh — even on failure the on-disk state may have partially changed.
      refreshChanges();
      rereadOpenDiffs((d) => isUnderRoot(root, d.path));
    },
    [active?.home, active?.cwd, active?.activeRepoRoot, refreshChanges, rereadOpenDiffs],
  );

  // One repo after another so a failure names its repo and the rest still run; one refresh.
  const runGitFanOut = useCallback(
    async (op: 'stageAll' | 'unstageAll', targets: BulkTarget[]) => {
      for (const { root, paths } of targets) {
        const res = await gitAction({ root, op, ...(paths ? { paths } : {}) });
        if (!res.ok)
          pushToast({ message: `Git (${repoBaseName(root)}): ${res.error}`, variant: 'error' });
        rereadOpenDiffs((d) => isUnderRoot(root, d.path));
      }
      refreshChanges();
    },
    [refreshChanges, rereadOpenDiffs],
  );

  // Discard every change (or only `paths`). Refresh once, even after a stop part-way.
  // biome-ignore lint/correctness/useExhaustiveDependencies: active read via its fine-grained fields
  const discardAll = useCallback(
    async (repoRoot?: string, paths?: string[]) => {
      if (!active) return;
      const root = repoRoot ?? gitRootForSession(active);
      const plan = discardAllPlan(changesOfRepo(repoRoot), paths);
      const res = await runDiscardAll(plan, (step) => gitAction({ root, ...step }));
      if (!res.ok)
        pushToast({ message: `Discard all stopped. Git: ${res.error}`, variant: 'error' });
      refreshChanges();
      rereadOpenDiffs((d) => isUnderRoot(root, d.path));
    },
    [
      active?.home,
      active?.cwd,
      active?.activeRepoRoot,
      changesOfRepo,
      refreshChanges,
      rereadOpenDiffs,
    ],
  );

  // Entry point from the Changes tab. Destructive ops get a 2-way confirm first;
  // everything else runs immediately.
  const onGitAction = useCallback(
    async (intent: GitActionIntent): Promise<void> => {
      const { op, path, repoRoot, paths, targets } = intent;
      if (targets && (op === 'stageAll' || op === 'unstageAll')) return runGitFanOut(op, targets);
      if (op === 'discardUntracked' && path) {
        showConfirm({
          title: 'Delete untracked file',
          message: `Delete untracked file ${baseName(path)}? This cannot be undone.`,
          confirmLabel: 'Delete',
          danger: true,
          onConfirm: () => void runGit('discardUntracked', path, repoRoot),
        });
        return;
      }
      if (op === 'discardTracked' && path) {
        showConfirm({
          title: 'Discard changes',
          message: `Discard changes to ${baseName(path)}? This cannot be undone.`,
          confirmLabel: 'Discard',
          danger: true,
          onConfirm: () => void runGit('discardTracked', path, repoRoot),
        });
        return;
      }
      if (op === 'discardAll') {
        const n = discardAllPlan(changesOfRepo(repoRoot), paths).count;
        const repos = active?.repos ?? [];
        const repo =
          repoRoot === undefined
            ? undefined
            : repos.find((r) => folderKey(r.root) === folderKey(repoRoot));
        const where = repo && repos.length >= 2 ? ` in ${repoLabel(repo, repos)}` : '';
        showConfirm({
          title: 'Discard all changes',
          message: `Discard all ${n} change${n === 1 ? '' : 's'}${where}? Untracked files are deleted too. This cannot be undone.`,
          confirmLabel: 'Discard all',
          danger: true,
          onConfirm: () => void discardAll(repoRoot, paths),
        });
        return;
      }
      return runGit(op, path, repoRoot, paths);
    },
    [runGit, runGitFanOut, discardAll, changesOfRepo, active?.repos, showConfirm],
  );

  const changesViewModel = useMemo(
    () => changesModel({ session: active, repoChanges, view: settings.changesView }),
    [active, repoChanges, settings.changesView],
  );
  const reviewCombo = comboLabel('openReview', settings.shortcuts);
  const reviewTitle = reviewCombo ? `Review changes (${reviewCombo})` : 'Review changes';

  // biome-ignore lint/correctness/useExhaustiveDependencies: active read via its fine-grained fields
  const onRepoContext = useCallback(
    (root: string) => {
      if (active) post({ type: 'repo:context', sessionId: active.id, path: root });
    },
    [active?.id],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: active read via its fine-grained fields
  const onPickActiveRepo = useCallback(
    (root: string | null) => {
      if (!active) return;
      post(
        root === null
          ? { type: 'repo:unpin', sessionId: active.id }
          : { type: 'repo:pin', sessionId: active.id, repoRoot: root },
      );
    },
    [active?.id],
  );
  // The All view has no pin control, so a pin left behind would silently freeze the active
  // repo (spec §13 D15).
  const onSetChangesView = useCallback(
    (view: ChangesViewMode) => {
      update({ changesView: view });
      if (view === 'all' && active?.repoPinned) post({ type: 'repo:unpin', sessionId: active.id });
    },
    [update, active?.id, active?.repoPinned],
  );

  // Right-click anywhere on a side panel (bar or body background) or the top bar
  // opens a menu to show/hide each side panel; a check marks each visible panel.
  // Bound at the panel root so the whole panel surface is a target, but item
  // menus win: file/change/session/tab handlers call preventDefault and set their
  // own menu, so by the time the event bubbles here `defaultPrevented` is set and
  // this no-ops — no hijack of the existing item menus.
  const panelMenuItems = (region?: Region): MenuItem[] => {
    const dockOrder = parseLayout(settings.layout);
    return [
      ...buildPanelToggleItems({ sidebarCollapsed, explorerCollapsed }).map((spec) => ({
        label: spec.label,
        icon: spec.visible ? <IconCheck size={14} /> : undefined,
        onClick: () => togglePanel(spec.panel),
      })),
      ...(region === 'explorer'
        ? dockOrder
            .filter((r) => r !== region)
            .map((target) => ({
              label: `Move side panel ${dockOrder.indexOf(region) < dockOrder.indexOf(target) ? 'after' : 'before'} ${target === 'center' ? 'workspace' : 'agents'}`,
              onClick: () =>
                update({
                  layout: serializeLayout(reorderDock(dockOrder, region, target)),
                }),
            }))
        : []),
    ];
  };
  const onPanelTogglesMenu = (e: React.MouseEvent, region?: Region) => {
    if (e.defaultPrevented) return;
    e.preventDefault();
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: panelMenuItems(region),
    });
  };

  // Navigation history (docs/specs/archive/2026-09-22-editor-nav-history.md §2.3–§2.4). Reads refs, not
  // state: an apply awaits the existence probe, and whatever it reads after that must be current.
  const currentNavEntry = useCallback((): NavEntry | null => {
    const state = docStateRef.current;
    const docId = state.activeId;
    const doc = docId === null ? undefined : state.docs.find((d) => d.id === docId);
    if (!doc) return null;
    const g = activeGroupOf(state, doc.sessionId);
    if (doc.kind !== 'file') return navEntryFor(doc, undefined, g);
    // While a landing's tab is still mounting there is no live editor. Its cursor is then the staged
    // reveal it will consume, else the position its view state restores; an unknown cursor would
    // coalesce with (and so hide) every stop in the file — a burst of Backs skipped them.
    return navEntryFor(
      doc,
      liveCursor(doc.path, g) ?? peekReveal(doc.path, g) ?? lastCursor(doc.path),
      g,
    );
  }, []);

  const isNavLive = useCallback(
    (e: NavEntry): boolean =>
      findOpenDoc(docStateRef.current.docs, e.doc) !== undefined ||
      (e.doc.kind === 'file' && sessionsRef.current.some((s) => s.id === e.sessionId)),
    [],
  );

  // A Terminal tab or the Board/Canvas shows no entry, so Back from there lands on the current one.
  const isNavOnScreen = useCallback(
    (e: NavEntry): boolean => {
      if (centerViewRef.current !== 'editor') return false;
      const live = currentNavEntry();
      if (!live) return false;
      const state = docStateRef.current;
      const doc = findOpenDoc(state.docs, e.doc);
      const group =
        doc &&
        e.sessionId === doc.sessionId &&
        e.group !== undefined &&
        tabGroupsOf(state, doc.id).includes(e.group)
          ? e.group
          : undefined;
      return coalescesEntries(live, { ...e, group });
    },
    [currentNavEntry],
  );

  // `applyNav` keeps its name for the docs.test.ts activate-before-switchSession comment; the
  // activate dispatch and setActiveId stay in the same tick for the same reason.
  const applyNav = useCallback(async (e: NavEntry): Promise<ApplyResult> => {
    const announce = (title: string, pos = e.pos) => {
      if (navLiveRef.current) navLiveRef.current.textContent = navAnnouncement(title, pos);
    };
    const state = docStateRef.current;
    const doc = findOpenDoc(state.docs, e.doc);
    if (doc) {
      const g =
        e.sessionId === doc.sessionId &&
        e.group !== undefined &&
        tabGroupsOf(state, doc.id).includes(e.group)
          ? e.group
          : resolveActivateGroup(state, doc.sessionId, doc.id);
      const wasActive =
        doc.id === groupActive(state, doc.sessionId, g) && doc.sessionId === activeIdRef.current;
      dispatchDocs({ type: 'activate', id: doc.id, sessionId: doc.sessionId, group: g });
      if (doc.sessionId !== activeIdRef.current) setActiveId(doc.sessionId);
      setCenterView('editor');
      // An active doc whose editor is still mounting (the previous landing of a burst) has nothing
      // to reveal into yet, so it takes the staged path too; that replaces the earlier landing's
      // pending reveal instead of letting the mount consume the stale one.
      if (doc.kind === 'file') {
        if (e.pos && !(wasActive && revealInNavEditor(doc.path, e.pos, g))) {
          setReveal(doc.path, e.pos, g);
        }
        focusView(doc.sessionId, g, doc.id);
      } else {
        // Back/Forward is the user's navigation: it lands keyboard focus in the view, which Review
        // no longer takes for itself on mount (spec 2026-10-30-conduit-mcp-app-control A4).
        focusView(doc.sessionId, g, doc.id);
      }
      // An entry left without a record (a session switch) has no pos; its view state restores the
      // cursor it was left at, which is what the editor will show.
      announce(doc.title, e.pos ?? (doc.kind === 'file' ? lastCursor(doc.path) : undefined));
      return 'applied';
    }
    if (e.doc.kind !== 'file') return 'dead';
    if (!(await probePathExists(e.doc.path))) return 'dead';
    if (!sessionsRef.current.some((s) => s.id === e.sessionId)) return 'dead';
    setCenterView('editor');
    const g = openTargetGroup(docStateRef.current, e.sessionId);
    openFileRef.current(e.doc.path, e.sessionId, 'preview', { reveal: e.pos, record: false });
    focusView(e.sessionId, g, `file:${canonicalPath(e.doc.path)}`);
    announce(baseName(e.doc.path));
    return 'applied';
  }, []);
  navDepsRef.current = {
    currentEntry: currentNavEntry,
    isLive: isNavLive,
    isOnScreen: isNavOnScreen,
    apply: applyNav,
  };

  // A non-input modal/overlay (confirm, menu, palette, settings, new-session, web-prompt,
  // icon-picker) must swallow the nav inputs — the keydown form-field guard only catches
  // focused inputs, not these (spec §4, AC10).
  const isAnyModalOpen =
    !!palette ||
    settingsOpen ||
    !!menu ||
    !!workspacePermissions ||
    slot.current !== null ||
    !!sessionPrefill ||
    webPromptOpen ||
    iconPickerSessionId !== null ||
    movePicker !== null;
  const navBack = useCallback(() => {
    if (!isAnyModalOpen) goBack();
  }, [isAnyModalOpen, goBack]);
  const navForward = useCallback(() => {
    if (!isAnyModalOpen) goForward();
  }, [isAnyModalOpen, goForward]);
  useEffect(() => {
    navBackRef.current = navBack;
    navForwardRef.current = navForward;
  }, [navBack, navForward]);

  // Mouse thumb buttons X1/X2 → Back/Forward. A window-level CAPTURE listener mirrors the
  // keydown handler so xterm/Monaco stopPropagation can't blackhole it; mousedown is
  // preventDefault'd to suppress Chromium's own (no-op here) history nav. On Windows the
  // DOM thumb-button path is gated off — the host app-command is the authoritative source
  // there, so one physical press navigates exactly once (spec §3.3).
  useEffect(() => {
    if (isWindows) return;
    const guestFocused = () => document.activeElement?.tagName.toLowerCase() === 'webview';
    const isThumb = (b: number) => b === 3 || b === 4;
    const onDown = (e: MouseEvent) => {
      if (isThumb(e.button)) e.preventDefault();
    };
    const onAux = (e: MouseEvent) => {
      if (!isThumb(e.button)) return;
      e.preventDefault();
      if (guestFocused()) return;
      if (e.button === 3) navBack();
      else navForward();
    };
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('auxclick', onAux, true);
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('auxclick', onAux, true);
    };
  }, [navBack, navForward]);

  // Windows thumb-button fallback: the host forwards the per-window app-command as an
  // `appCommand` message (the authoritative source on Windows; see the DOM gate above).
  useEffect(() => {
    return subscribe((msg) => {
      if (msg.type !== 'appCommand') return;
      if (msg.command === 'back') navBack();
      else navForward();
    });
  }, [navBack, navForward]);

  const onRemoteClosed = useCallback(
    (key: RemoteKey) => {
      const owner = remoteKeyId(key);
      setActiveRemote((cur) => (cur && remoteKeyId(cur) === owner ? null : cur));
      for (const doc of docsRef.current) if (doc.sessionId === owner) forceCloseDoc(doc.id);
    },
    [forceCloseDoc],
  );

  remoteRemoved.current = onRemoteClosed;
  const closeRemoteFromSidebar = useCallback(
    async (key: RemoteKey) => {
      if (!(await confirmRemoteClose(key))) return;
      const reply = await requestHost(
        (requestId) => ({ type: 'remote:close', requestId, ...key }),
        ['remote:closed'],
        15_000,
      );
      if (!reply || reply.error) {
        pushToast({ message: MACHINES_STR.paneError(reply?.error ?? 'timeout'), variant: 'error' });
        return;
      }
      onRemoteClosed(key);
    },
    [confirmRemoteClose, onRemoteClosed],
  );

  // Omni-search set (R4.13): sessions (by title) + agents (by name) + files (by path).
  // Routing: a session activates it; an agent opens the new-session flow preselected;
  // a file opens it. Group order (Sessions, Agents, Files) mirrors the pure ranker in
  // src/omni-search.ts (pinned by unit tests). This bar is name/title matching only —
  // file *content* search stays in L5's Search panel (see src/omni-search.ts header).
  const searchItems: PaletteEntry[] = useMemo(() => {
    const sessionEntries: PaletteEntry[] = sessions.map((s) => ({
      id: `session:${s.id}`,
      title: s.name,
      subtitle: baseName(s.home),
      group: 'Sessions',
      icon: <SessionGlyph icon={resolveSessionIcon(s, agents)} size={14} />,
      ...sessionPaletteFields(s, activeId),
      run: () => selectAgent(s.id),
    }));
    sessionEntries.push(
      ...remoteRows.map(
        (row): PaletteEntry => ({
          id: `session:${row.id}`,
          title: row.session.label,
          subtitle: row.machineName,
          keywords: [row.machineName],
          group: 'Sessions',
          icon: <SessionGlyph icon={remoteSessionIcon(row.session)} size={14} />,
          current: row.id === activeRemoteId,
          run: () => selectRemote(row.key),
        }),
      ),
    );
    const agentEntries: PaletteEntry[] = agents.map((a) => ({
      id: `agent:${a.id}`,
      title: a.label,
      subtitle: 'Start a session',
      group: 'Agents',
      icon: <IconSparkle size={14} />,
      run: () => setNewSession({ agentId: a.id }),
    }));
    const owningFor = (abs: string) =>
      resolveOwningSession({
        path: abs,
        sessions,
        openDocs: docState.docs,
        activeId: activeId ?? null,
      }) ?? undefined;
    const fileEntries: PaletteEntry[] = quickOpenFileRows(corpus, sections).map(({ hit, tag }) => ({
      id: `file:${hit.abs}`,
      title: hit.rel,
      titleIsPath: true,
      group: 'Files',
      icon: <IconDoc size={14} />,
      ...(tag ? { badge: tag.label, badgeTone: tag.tone, badgeTitle: tag.title } : {}),
      run: () => openFile(hit.abs, owningFor(hit.abs)),
      runBackground: () => openFile(hit.abs, owningFor(hit.abs), 'background'),
    }));
    return [...sessionEntries, ...agentEntries, ...fileEntries];
  }, [
    sessions,
    agents,
    activeId,
    activeRemoteId,
    remoteRows,
    corpus,
    sections,
    openFile,
    docState.docs,
    selectAgent,
    selectRemote,
  ]);

  // Recently opened documents for the active session (shown when the query is empty).
  const recentItems: PaletteEntry[] = useMemo(() => {
    const activeRecents = (activeId ? recentsBySession[activeId] : undefined) ?? [];
    return activeRecents.map((r) => ({
      id: recentPaletteId(r),
      title: baseName(r.path),
      subtitle: recentSubtitle(r),
      group: 'Recent',
      icon: <IconDoc size={14} />,
      run: () =>
        r.kind === 'file'
          ? openFile(r.path)
          : openDiff(r.path, undefined, { diffScope: r.diffScope }),
      runBackground: () =>
        r.kind === 'file'
          ? openFile(r.path, undefined, 'background')
          : openDiff(r.path, undefined, { diffScope: r.diffScope, mode: 'background' }),
    }));
  }, [recentsBySession, activeId, openDiff, openFile]);

  // Command set (accessed via the `>` prefix).
  // A terminal registers on mount, outside React state: the registry is read through the bus.
  const activeHasTerminal = useSyncExternalStore(subscribeTerminalBus, () =>
    activeId ? hasRegisteredTerminal(activeId) : false,
  );
  const activeGridKey = activeRemote ? remoteKeyId(activeRemote) : activeId;
  const activeGrid = activeGridKey ? gridViewOf(activeGridKey) : undefined;
  const canClaimGrid = activeGrid !== undefined && activeGrid.owner.owner !== 'you';
  const commandItems: PaletteEntry[] = useMemo(() => {
    // Show each command's bound key combo for discoverability, resolved through the same
    // (rebindable) registry the global handler uses. Absent for commands with no binding.
    const comboFor = (actionId: string): string | undefined =>
      comboLabel(actionId, settings.shortcuts);
    const cmds: PaletteEntry[] = [
      {
        id: 'cmd:new',
        title: 'New session',
        keywords: ['create', 'start', 'launch'],
        group: 'Commands',
        icon: <IconPlus size={14} />,
        combo: comboFor('newSession'),
        run: () => newAgentRef.current(),
      },
      ...linkCommands,
      ...WORKSPACE_NAVIGATION_ACTIONS.map(({ id, description }) => ({
        id: `cmd:${id}`,
        title: description,
        group: 'Commands',
        icon: <IconCommand size={14} />,
        combo: comboFor(id),
        run: actionMap[id],
      })),
      {
        id: 'cmd:navFocusTerminal',
        title: 'Toggle terminal focus',
        group: 'Commands',
        icon: <IconCommand size={14} />,
        combo: comboFor('navFocusTerminal'),
        run: actionMap.navFocusTerminal,
      },
      {
        id: 'cmd:newWindow',
        title: 'New window',
        keywords: ['spawn'],
        group: 'Commands',
        icon: <IconPlus size={14} />,
        combo: comboFor('newWindow'),
        run: () => post({ type: 'win:new' }),
      },
      {
        id: 'cmd:editor',
        title: 'Open editor',
        keywords: ['code editor'],
        group: 'Commands',
        icon: <IconDoc size={14} />,
        run: () => openView('openEditor'),
      },
      {
        id: 'cmd:web',
        title: 'Open web page…',
        keywords: ['browser', 'url', 'website'],
        group: 'Commands',
        icon: <IconExternal size={14} />,
        run: () => setWebPromptOpen(true),
      },
      {
        id: 'cmd:board',
        title: 'Open feature board',
        keywords: ['kanban', 'tasks', 'backlog'],
        group: 'Commands',
        icon: <IconBoard size={14} />,
        combo: comboFor('openBoard'),
        run: () => openView('openBoard'),
      },
      {
        id: 'cmd:arch',
        title: 'Open architecture canvas',
        keywords: ['diagram', 'components'],
        group: 'Commands',
        icon: <IconGraph size={14} />,
        combo: comboFor('openArchitecture'),
        run: () => openView('openArchitecture'),
      },
      {
        id: 'cmd:review',
        title: 'Review all changes',
        keywords: ['diff', 'changes', 'pull request', 'pr'],
        group: 'Commands',
        icon: <IconReview size={14} />,
        combo: comboFor('openReview'),
        run: openReviewTab,
      },
      {
        id: 'cmd:activity',
        title: 'Open Permissions Activity',
        keywords: ['permissions', 'audit', 'history'],
        group: 'Commands',
        icon: <IconClock size={14} />,
        run: () => openActivity(),
      },
      {
        id: 'cmd:gitHistory',
        title: 'View commit history',
        keywords: ['log', 'commits', 'git log'],
        group: 'Commands',
        icon: <IconBranch size={14} />,
        combo: comboFor('openGitHistory'),
        run: () => openGitHistoryTab(),
      },
      {
        id: 'cmd:timedMessage',
        title: 'Send timed message…',
        keywords: [
          'interval',
          'schedule',
          'scheduled',
          'timer',
          'delay',
          'repeat',
          'reminder',
          'remind',
          'continue',
          'usage limit',
          'auto-resume',
          'auto resume',
        ],
        group: 'Commands',
        icon: <IconClock size={14} />,
        // No default key: SHORTCUT_ACTIONS requires a defaultCombo, so a binding-less command is
        // palette-only — and this is a considered action, not a hot path (§5).
        run: () => openTimedMessages(),
      },
      {
        id: 'cmd:restartService',
        title: "Restart Conduit's background service",
        keywords: ['server', 'reconnect', 'retry'],
        group: 'Commands',
        icon: <IconCommand size={14} />,
        run: () => post({ type: 'server:restartService' }),
      },
      {
        id: 'cmd:quitAndStopAgents',
        title: 'Quit and stop all agents',
        keywords: ['exit', 'close', 'kill', 'server'],
        group: 'Commands',
        icon: <IconCommand size={14} />,
        run: () => post({ type: 'app:quitAndStopAgents' }),
      },
      {
        id: 'cmd:findInFiles',
        title: 'Find in files',
        keywords: ['search', 'grep'],
        group: 'Commands',
        icon: <IconSearch size={14} />,
        combo: comboFor('openGlobalSearch'),
        run: openGlobalSearchSeeded,
      },
      {
        id: 'cmd:toggleSidebar',
        title: paletteCommandTitle('sessions', !sidebarCollapsed),
        keywords: ['rail', 'sessions panel'],
        group: 'Commands',
        icon: <IconSidebar size={14} />,
        combo: comboFor('toggleSidebar'),
        run: toggleSidebar,
      },
      {
        id: 'cmd:toggleExplorer',
        title: paletteCommandTitle('explorer', !explorerCollapsed),
        keywords: ['file tree', 'files panel'],
        group: 'Commands',
        icon: <IconDoc size={14} />,
        combo: comboFor('toggleExplorer'),
        run: toggleExplorer,
      },
      {
        id: 'cmd:reopenClosedTab',
        title: 'Reopen closed tab',
        keywords: ['undo close', 'restore tab'],
        group: 'Commands',
        icon: <IconCommand size={14} />,
        combo: comboFor('reopenClosedTab'),
        run: reopenClosedTab,
      },
      {
        id: 'cmd:back',
        title: 'Go back',
        keywords: ['navigate back', 'history back'],
        group: 'Commands',
        icon: <IconCommand size={14} />,
        combo: comboFor('navBack'),
        run: goBack,
      },
      {
        id: 'cmd:forward',
        title: 'Go forward',
        keywords: ['navigate forward', 'history forward'],
        group: 'Commands',
        icon: <IconCommand size={14} />,
        combo: comboFor('navForward'),
        run: goForward,
      },
      {
        id: 'cmd:reduceMotion',
        title: settings.reduceMotion ? 'Reduce motion: off' : 'Reduce motion: on',
        keywords: ['animation', 'accessibility'],
        group: 'Commands',
        icon: <IconSparkle size={14} />,
        run: () => update({ reduceMotion: !settings.reduceMotion }),
      },
      {
        id: 'cmd:cycleTheme',
        title: 'Cycle theme',
        keywords: ['appearance', 'dark mode', 'light mode', 'color scheme'],
        group: 'Commands',
        icon: <IconSettings size={14} />,
        run: () => {
          const i = THEMES.findIndex((t) => t.id === settings.theme);
          update({ theme: THEMES[(i + 1) % THEMES.length].id });
        },
      },
    ];
    if (activeGridKey && canClaimGrid) {
      cmds.push({
        id: 'cmd:terminal-use-this-size',
        title: 'Use this size for the terminal',
        keywords: ['claim', 'terminal', 'resize'],
        group: 'Commands',
        icon: <IconCommand size={14} />,
        run: () => {
          gridViewOf(activeGridKey)?.claim();
          requestDocFocus(terminalFocusKey(activeGridKey));
        },
      });
    }
    const localActive = localCommandSession(active, activeRemote);
    if (localActive) {
      cmds.push(
        {
          id: 'cmd:reveal',
          title: OS_WORDS.revealProject,
          keywords: ['finder', 'file manager', 'show in folder'],
          group: 'Commands',
          icon: <IconExternal size={14} />,
          run: () => post({ type: 'revealInExplorer', path: localActive.home }),
        },
        {
          id: 'cmd:close',
          title: 'Close active session',
          keywords: ['kill session', 'end session'],
          group: 'Commands',
          icon: <IconTrash size={14} />,
          run: () => requestKill(localActive.id),
        },
        {
          id: 'cmd:moveSessionNewWindow',
          title: 'Move session to new window',
          keywords: ['detach', 'pop out'],
          group: 'Commands',
          icon: <IconExternal size={14} />,
          run: () =>
            guardSessionRemoval([localActive.id], 'sessionMove', () =>
              post({ type: 'session:move', sessionId: localActive.id, target: { kind: 'new' } }),
            ),
        },
      );
      if (activeHasTerminal) {
        cmds.push({
          id: 'cmd:terminal-open-link',
          title: 'Terminal: Open Detected Link…',
          keywords: ['path', 'file link', 'keyboard'],
          group: 'Commands',
          icon: <IconDoc size={14} />,
          run: () => {
            openDetectedLinkIn(localActive.id);
          },
        });
      }
      if (canRelaunch(localActive))
        cmds.push({
          id: 'cmd:relaunch',
          title: 'Relaunch active session',
          keywords: ['restart', 'reload session'],
          group: 'Commands',
          icon: <IconSparkle size={14} />,
          run: () => post({ type: 'relaunch', id: localActive.id }),
        });
    }
    const activeDoc = docState.docs.find((d) => d.id === docState.activeId);
    if (activeDoc) {
      if (activeDoc.kind === 'file' && isHtmlDocPath(activeDoc.path)) {
        const htmlKey = tabStateKey(activeDoc.id, activeGroupOf(docState, activeDoc.sessionId));
        cmds.push(
          {
            id: 'cmd:toggleHtmlView',
            title: 'Toggle rendered view',
            keywords: ['html', 'preview', 'source', 'render'],
            group: 'Commands',
            icon: <IconDoc size={14} />,
            combo: comboFor('toggleHtmlView'),
            run: () => toggleHtmlView(htmlKey, settings.htmlDefaultView),
          },
          {
            id: 'cmd:reloadHtmlPreview',
            title: 'Reload preview',
            keywords: ['html', 'refresh', 'reload'],
            group: 'Commands',
            icon: <IconRefresh size={14} />,
            run: () => bumpHtmlReload(htmlKey),
          },
          {
            id: 'cmd:openInBrowser',
            // `shell.openPath` hands the file to the OS default app for .html, which is often
            // an editor — "in browser" was a promise this cannot keep.
            title: 'Open externally',
            keywords: ['browser', 'preview', 'default app'],
            group: 'Commands',
            icon: <IconExternal size={14} />,
            run: () => post({ type: 'openExternalPath', path: activeDoc.path }),
          },
        );
      }
      cmds.push(
        {
          id: 'cmd:revealFile',
          title: OS_WORDS.revealActiveFile,
          keywords: ['show file'],
          group: 'Commands',
          icon: <IconExternal size={14} />,
          run: () => post({ type: 'revealInExplorer', path: activeDoc.path }),
        },
        {
          id: 'cmd:copyFile',
          title: 'Copy active file path',
          keywords: ['copy path'],
          group: 'Commands',
          icon: <IconCopy size={14} />,
          run: () => copyToClipboard(activeDoc.path),
        },
        {
          id: 'cmd:closeOthers',
          title: 'Close other tabs',
          keywords: ['close others'],
          group: 'Commands',
          icon: <IconClose size={14} />,
          run: () => {
            const g = activeGroupOf(docState, activeDoc.sessionId);
            const ids = groupDocs(docState, activeDoc.sessionId, g).map((d) => d.id);
            void closeTabsByUser(closeTabSelection(ids, activeDoc.id, 'others'), g);
          },
        },
      );
      if (activeDoc.kind === 'file') {
        // Unconditional: whether the file HAS changes is known only to the editor's marker
        // hook, which lands after this list is memoised — gating on it here made the rows
        // disappear. The registry is resolved at run() time, and an unchanged file gets the
        // editor's own "No changes" announcement.
        cmds.push(
          {
            id: 'cmd:nextChange',
            title: 'Go to next change',
            keywords: ['next diff'],
            group: 'Commands',
            icon: <IconCompare size={14} />,
            combo: comboFor('nextChange'),
            run: () =>
              goToChangeInActiveGroup(docStateRef.current, activeIdRef.current ?? '', 'next'),
          },
          {
            id: 'cmd:prevChange',
            title: 'Go to previous change',
            keywords: ['previous diff'],
            group: 'Commands',
            icon: <IconCompare size={14} />,
            combo: comboFor('prevChange'),
            run: () =>
              goToChangeInActiveGroup(docStateRef.current, activeIdRef.current ?? '', 'prev'),
          },
        );
      }
      if (isDocDirty(activeDoc, dirtySet)) {
        cmds.push({
          id: 'cmd:revertFile',
          title: 'Revert File',
          keywords: ['discard changes', 'undo file'],
          group: 'Commands',
          icon: <IconDoc size={14} />,
          run: () => {
            const key = saveKeyOf(activeDoc);
            if (key !== null) revertDocByPath(key);
          },
        });
      }
    }
    if (relaunchableSessionIds(sessions).length > 0) {
      cmds.push({
        id: 'cmd:relaunchAllStale',
        title: 'Relaunch all stale sessions',
        keywords: ['restart all', 'reconnect'],
        group: 'Commands',
        icon: <IconSparkle size={14} />,
        run: relaunchAllStale,
      });
    }
    if (staleSessionIds(sessions).length > 0) {
      cmds.push({
        id: 'cmd:closeAllStale',
        title: 'Close all stale sessions',
        keywords: ['clear stale'],
        group: 'Commands',
        icon: <IconTrash size={14} />,
        run: closeAllStale,
      });
    }
    cmds.push({
      id: 'cmd:saveAll',
      title: 'Save All',
      keywords: ['save everything'],
      group: 'Commands',
      icon: <IconDoc size={14} />,
      run: () => {
        void saveAllDirtyDocs(getDirtySnapshot()).then((failed) => {
          if (failed.length > 0) {
            const names = failed.map(baseName).join(', ');
            pushToast({
              message: `Could not save ${failed.length} file${failed.length === 1 ? '' : 's'}: ${names}`,
              variant: 'error',
            });
          }
        });
      },
    });
    // The recovery the crash message names (spec 2026-09-22-language-server-go §2.2).
    for (const l of restartableLanguages(lspStatuses, lspLanguages)) {
      cmds.push({
        id: `cmd:restartLsp:${l.languageId}`,
        title: `Restart ${l.displayName} language server`,
        keywords: [l.binary, l.languageId, 'lsp', 'language server'],
        group: 'Commands',
        icon: <IconRefresh size={14} />,
        run: () => void lspInvoke({ type: 'lsp:restart', languageId: l.languageId }),
      });
    }
    // Workspace Trust (docs/specs/archive/2026-09-23-workspace-trust.md). "Trust" only asks the host to
    // raise its prompt — the host picks the folder and owns the decision.
    const trustLanguage = trustLanguageFor(activeFileLanguage, lspLanguages);
    const trustTarget = activeFilePath ?? active?.home;
    if (trustLanguage && trustTarget) {
      cmds.push({
        id: 'cmd:trustCurrentFolder',
        title: 'Workspace Trust: Trust Current Folder',
        keywords: ['restricted mode', 'trust', 'language server'],
        group: 'Commands',
        run: () => requestTrust(trustTarget, trustLanguage.languageId),
      });
    }
    cmds.push({
      id: 'cmd:manageTrust',
      title: 'Manage Workspace Trust',
      keywords: ['restricted mode', 'trusted folders'],
      group: 'Commands',
      // After the palette closes on this run, reopen it narrowed to the trusted folders.
      run: () => setTimeout(() => setPalette({ initialQuery: '>Workspace Trust: Remove' }), 0),
    });
    for (const folder of lspTrust.trusted) {
      cmds.push({
        id: `cmd:untrust:${folder}`,
        title: `Workspace Trust: Remove ${folder}`,
        keywords: ['untrust', 'revoke', 'restricted mode'],
        group: 'Commands',
        run: () => void lspInvoke({ type: 'lsp:trustRevoke', path: folder }),
      });
    }
    const settingsCmds: PaletteEntry[] = [
      {
        id: 'set:general',
        title: 'Open Settings: General',
        keywords: ['preferences', 'options'],
        group: 'Settings',
        icon: <IconSettings size={14} />,
        combo: comboFor('openSettings'),
        run: () => openSettingsAt('general'),
      },
      {
        id: 'set:appearance',
        title: 'Open Settings: Appearance',
        keywords: ['theme', 'colors'],
        group: 'Settings',
        icon: <IconSettings size={14} />,
        run: () => openSettingsAt('appearance'),
      },
      {
        id: 'set:shortcuts',
        title: 'Open Settings: Shortcuts',
        keywords: ['keybindings', 'hotkeys'],
        group: 'Settings',
        icon: <IconSettings size={14} />,
        run: () => openSettingsAt('shortcuts'),
      },
      {
        id: 'set:skills',
        title: 'Install Conduit skills…',
        keywords: ['claude skills', 'plugins'],
        group: 'Settings',
        icon: <IconSettings size={14} />,
        run: () => openSettingsAt('skills'),
      },
      {
        id: 'set:mcp',
        title: MCP_STR.install.setupCommand,
        keywords: ['mcp', 'claude', 'codex', 'opencode', 'cursor'],
        group: 'Settings',
        icon: <IconSettings size={14} />,
        run: () => openSettingsAt('mcp'),
      },
    ];
    const themeCmds: PaletteEntry[] = THEMES.map((t) => ({
      id: `theme:${t.id}`,
      title: `Theme: ${t.label}`,
      group: 'Appearance',
      icon: <IconSettings size={14} />,
      run: () => update({ theme: t.id }),
    }));
    const sessionSwitch: PaletteEntry[] = sessions.map((s) => ({
      id: `goto:${s.id}`,
      title: `Switch to: ${s.name}`,
      group: 'Sessions',
      icon: <SessionGlyph icon={resolveSessionIcon(s, agents)} size={14} />,
      ...sessionPaletteFields(s, activeId),
      run: () => selectAgent(s.id),
    }));
    const splitCmds: PaletteEntry[] = sessions
      .filter((s) => s.status === 'running' && s.id !== activeId)
      .map((s) => ({
        id: `split:${s.id}`,
        title: `Split with: ${s.name}`,
        group: 'Sessions',
        icon: <IconSidebar size={14} />,
        run: () => setSplitId(s.id),
      }));
    if (splitId)
      splitCmds.push({
        id: 'split:close',
        title: 'Close split pane',
        group: 'Sessions',
        icon: <IconClose size={14} />,
        run: () => setSplitId(null),
      });
    const groupCmds: PaletteEntry[] = [];
    if (docState.activeId !== null) {
      groupCmds.push({
        id: 'cmd:splitEditorRight',
        title: SPLIT_COPY.splitEditorRight,
        keywords: ['split right', 'editor group', 'side by side'],
        group: 'Commands',
        icon: <IconSplit size={14} />,
        combo: comboFor('splitEditorRight'),
        run: () => splitRight(),
      });
      const from = layout.activeGroup;
      const id = docState.activeId;
      groupCmds.push({
        id: 'cmd:moveTabToOtherGroup',
        title: SPLIT_COPY.moveToOther,
        keywords: ['move editor', 'editor group'],
        group: 'Commands',
        icon: <IconSplit size={14} />,
        combo: comboFor(from === 1 ? 'moveTabNextGroup' : 'moveTabPrevGroup'),
        run: () => moveTabToGroup(id, from === 1 ? 2 : 1, null, false),
      });
    }
    if (layout.groups.length === 2) {
      groupCmds.push(
        {
          id: 'cmd:closeEditorGroup',
          title: SPLIT_COPY.closeGroup,
          keywords: ['editor group', 'close group'],
          group: 'Commands',
          icon: <IconClose size={14} />,
          run: () => void closeEditorGroup(),
        },
        {
          id: 'cmd:joinEditorGroups',
          title: SPLIT_COPY.joinGroups,
          keywords: ['editor group', 'merge groups'],
          group: 'Commands',
          icon: <IconSplit size={14} />,
          run: joinEditorGroups,
        },
        {
          id: 'cmd:focusLeftGroup',
          title: SPLIT_COPY.focusLeft,
          keywords: ['editor group'],
          group: 'Commands',
          icon: <IconCommand size={14} />,
          combo: comboFor('focusLeftGroup'),
          run: () => focusGroupByCommand(1),
        },
        {
          id: 'cmd:focusRightGroup',
          title: SPLIT_COPY.focusRight,
          keywords: ['editor group'],
          group: 'Commands',
          icon: <IconCommand size={14} />,
          combo: comboFor('focusRightGroup'),
          run: () => focusGroupByCommand(2),
        },
      );
    }
    return [...cmds, ...groupCmds, ...settingsCmds, ...themeCmds, ...sessionSwitch, ...splitCmds];
  }, [
    actionMap,
    linkCommands,
    openActivity,
    layout,
    splitRight,
    moveTabToGroup,
    closeEditorGroup,
    joinEditorGroups,
    focusGroupByCommand,
    active,
    activeRemote,
    selectAgent,
    activeHasTerminal,
    activeGridKey,
    canClaimGrid,
    sessions,
    agents,
    settings,
    docState,
    goBack,
    goForward,
    activeId,
    splitId,
    update,
    requestKill,
    openSettingsAt,
    copyToClipboard,
    openView,
    openReviewTab,
    openGitHistoryTab,
    openGlobalSearchSeeded,
    sidebarCollapsed,
    explorerCollapsed,
    toggleSidebar,
    toggleExplorer,
    closeTabsByUser,
    reopenClosedTab,
    dirtySet,
    relaunchAllStale,
    closeAllStale,
    openTimedMessages,
    lspStatuses,
    lspLanguages,
    lspTrust,
    activeFilePath,
    activeFileLanguage,
    guardSessionRemoval,
  ]);

  // ---- Dockable layout: render the three regions in the persisted order ----
  const order = parseLayout(settings.layout);
  const visibleOrder = order.filter(
    (r) => !(r === 'sessions' && sidebarCollapsed) && !(r === 'explorer' && explorerCollapsed),
  );
  const resetDock = () => {
    dragRegionRef.current = null;
    setDockInsertion(null);
  };
  const dockHandlers = (region: Region, isOver: boolean): DockHandlers => ({
    isOver,
    onDragStart: () => {
      dragRegionRef.current = region;
    },
    onDragEnd: resetDock,
  });
  const dockInsertionAt = (e: React.DragEvent) =>
    pointerInsertionIndex(e, ':scope > [data-dock-region]');
  const onDockDragOver = (e: React.DragEvent) => {
    const source = dragRegionRef.current;
    if (!source) return;
    e.preventDefault();
    e.stopPropagation();
    const index = dockInsertionAt(e);
    setDockInsertion(isUnchangedInsertion(visibleOrder.indexOf(source), index) ? null : index);
  };
  const onDockDrop = (e: React.DragEvent) => {
    const source = dragRegionRef.current;
    if (!source) return;
    e.preventDefault();
    e.stopPropagation();
    const index = dockInsertionAt(e);
    if (!isUnchangedInsertion(visibleOrder.indexOf(source), index)) {
      const lastVisible = visibleOrder[visibleOrder.length - 1];
      const before = visibleOrder[index] ?? order[order.indexOf(lastVisible) + 1] ?? null;
      update({ layout: serializeLayout(moveBefore(order, source, before)) });
    }
    resetDock();
  };
  const commitWidth = (region: Region, w: number) =>
    update(region === 'sessions' ? { leftWidth: w } : { rightWidth: w });

  const renderRegion = (region: Region) => {
    const reorderEdge = insertionEdge(
      dockInsertion,
      visibleOrder.indexOf(region),
      visibleOrder.length,
    );
    if (region === 'center') {
      return (
        // The footer sits outside the boundary, so a center-pane crash keeps the window's
        // status (sidebar-agent-tree spec §7: the status bar belongs to the center column).
        <div
          key="center"
          className="centercol"
          data-dock-region="center"
          data-reorder-edge={reorderEdge}
        >
          {/* Guard the center pane: a render/teardown throw here (e.g. the xterm
            WebGL addon failing to dispose when a running session is closed) would
            otherwise blank the whole React root to black. The boundary catches it
            and falls back to the editor start state instead of a void. */}
          <ErrorBoundary onReset={() => setCenterView('editor')}>
            <CenterPane
              refusalsBySession={refusalsBySession}
              onRefusalClick={openRefusal}
              serverState={serverState}
              onRetryLaunch={(sessionId) => post({ type: 'session:retryLaunch', sessionId })}
              onDiscardLaunch={(sessionId) => post({ type: 'session:discardLaunch', sessionId })}
              mcpNotConnected={mcp.state?.notConnected ?? NO_NOT_CONNECTED}
              mcpEnabled={mcp.state?.enabled ?? false}
              onOpenMcpSettings={(cli) => openSettingsAt('mcp', cli)}
              sessions={sessions}
              agents={agents}
              repos={state?.repos ?? []}
              activeId={activeId}
              activeRemote={activeRemote}
              remoteRows={remoteRows}
              activeRemoteGone={activeRemoteGone}
              activeRemoteState={activeRemoteState}
              onReconnectMachine={reconnectMachine}
              onRemoteClosed={onRemoteClosed}
              confirmRemoteClose={confirmRemoteClose}
              layout={layout}
              files={files}
              diffs={diffs}
              onFocusGroup={focusGroup}
              onSplitRight={splitRight}
              editorSplitRatio={settings.editorSplitRatio}
              onSplitRatioCommit={(editorSplitRatio) => update({ editorSplitRatio })}
              // A pointer click on the Terminal button leaves focus on the button (main's behaviour,
              // pinned by editor-nav-history-lifecycle); a keyboard landing on it focuses xterm.
              onSelectDoc={(id, group) => activateDocByUser(id, docOwnerId, group, id !== null)}
              onCloseDoc={(id, group) => void closeTabsByUser([id], group, 'button')}
              onRelaunch={(id) => post({ type: 'relaunch', id })}
              onOpenTimedMessages={openTimedMessages}
              renderSessionBar={(session, visible) => {
                const handle = mcp.state?.sessions[session.id]?.handle ?? session.mcpHandle;
                const isAgent = !!session.agentId && !session.agentId.startsWith('shell:');
                const role = isAgent
                  ? sessionPermissionSummary(mcp.state?.policy, session.id)?.roleName
                  : undefined;
                const sync =
                  session.namingState?.naming === 'coupled'
                    ? session.namingState.nativeSync
                    : undefined;
                const namingStatus =
                  session.namingUnavailableReason ??
                  (sync?.status === 'failed'
                    ? sync.reason
                    : sync?.status === 'pending'
                      ? 'Agent name sync pending'
                      : session.namingState?.naming === 'coupled' &&
                          coupledAdapterId(session.agentId) === 'codex'
                        ? 'The session name follows the main Codex thread. Other threads keep their own names.'
                        : undefined);
                return (
                  <SessionBar
                    sessionId={session.id}
                    name={isAgent ? (handle ?? session.name) : session.name}
                    icon={<SessionGlyph icon={resolveSessionIcon(session, agents)} size={14} />}
                    role={role}
                    namingStatus={namingStatus}
                    visible={visible}
                    autoResume={
                      isAgent
                        ? {
                            on: (session.autoResume ?? settings.autoResume) !== 'off',
                            set: (on) =>
                              post({
                                type: 'timer:setSessionAutoResume',
                                sessionId: session.id,
                                mode: on ? 'on' : 'off',
                              }),
                          }
                        : undefined
                    }
                    onSessionMenu={(anchor, keyboard) =>
                      openSessionMenu(session, { anchor, keyboard })
                    }
                    onPermissions={(opener) =>
                      openWorkspacePermissions(session.id, undefined, opener)
                    }
                    onOpen={() => openTimedMessages(session.id)}
                    onScheduleMenu={setMenu}
                  />
                );
              }}
              onTabContextMenu={onTabContextMenu}
              onGroupStripContextMenu={onGroupStripContextMenu}
              onTerminalTabContextMenu={onTerminalTabContextMenu}
              onReorderDoc={(dragId, targetId, group) =>
                dispatchDocs({ type: 'reorder', dragId, targetId, group })
              }
              onPinDoc={(id, group) => dispatchDocs({ type: 'pinDoc', id, group })}
              onMoveTab={moveTabToGroup}
              dock={dockHandlers('center', reorderEdge !== undefined)}
              splitId={splitId}
              onCloseSplit={() => setSplitId(null)}
              onOpenFile={(p, mode) => openFile(p, undefined, mode)}
              onOpenFileAt={openTerminalFileLink}
              onSearchAllFiles={(q) => setPalette({ initialQuery: q })}
              onFindInFiles={openGlobalSearch}
              onOpenAsSessionFromTerminal={openAsSessionFromTerminal}
              openAsSessionHintFor={openAsSessionHintFor}
              onOpenWeb={openWeb}
              flashTab={backgroundFeedback.flashTab}
              onRevealFolder={(path) => post({ type: 'revealInExplorer', path })}
              onOpenCommitReview={(sha, sid, repoRoot) =>
                openReviewForCommit(sha, sid, undefined, repoRoot, undefined, true)
              }
              reviewRepos={reviewRepos}
              reviewRepoChanges={reviewRepoChanges}
              reviewRepoGit={active?.repoGit}
              reviewFallbackRoot={reviewFallbackRoot}
              home={active?.home}
              onReviewRequestDiff={requestReviewDiff}
              onJumpToHunk={jumpToHunk}
              onOpenReviewDiff={onOpenReviewDiff}
              onReviewGitAction={onGitAction}
              onCloseReview={closeReviewTab}
              onSetReviewSource={setReviewSource}
              onNewSession={() => openNewSession()}
              onOpenCommitFile={openCommitFile}
              onRetargetHistory={retargetGitHistory}
              onReviewCommit={(sha, subject, repoRoot, sessionId) =>
                openReviewForCommit(sha, sessionId, subject, repoRoot, undefined, true)
              }
              renderConnection={(doc) => {
                const connection = connections.find((item) => item.id === doc.path);
                if (!connection) return null;
                const ownLink = network?.links.find(
                  (link) => link.trust === 'own' && link.machineId === connection.id,
                );
                return (
                  <LinkPage
                    key={doc.id}
                    connection={connection}
                    appVersion={state?.about?.version}
                    sessions={hostSessions}
                    spaces={state?.projects ?? []}
                    spaceSort={settings.sidebarSpacesView.sort}
                    mcp={mcp.state ?? null}
                    ownLink={ownLink}
                    remoteRows={remoteRows.filter((row) => row.key.machineId === connection.id)}
                    menuItems={connectionMenu(connection, false)}
                    accessPending={accessPending.has(connection.id)}
                    onAccessChange={(request) => changeGuestAccess(connection.id, request)}
                    onConfirm={showConfirm}
                    onMachineAction={(action) => {
                      if (connection.kind === 'machine')
                        onMachineAction(action, connection.machine);
                    }}
                    onOpenRemote={selectRemote}
                    onMessage={(handle) => {
                      if (connection.kind === 'person')
                        openMessages(
                          null,
                          undefined,
                          formatAddress(handle, connection.link.machineId),
                        );
                    }}
                    requestCount={
                      openRequests.filter(
                        (request) => request.origin === connection.id && request.remote,
                      ).length
                    }
                    onRequest={() => {
                      const request = openRequests.find(
                        (item) => item.origin === connection.id && item.remote,
                      );
                      if (request) openRequest(request.id);
                    }}
                    onPermissions={() => {
                      if (connection.kind !== 'machine') return;
                      openSettingsAt('mcp', undefined, {
                        mcpTab: 'agents',
                        ...(connection.linkOnly
                          ? { agentKey: pointKey({ kind: 'peer', machineId: connection.id }) }
                          : { machineId: connection.id }),
                      });
                    }}
                    onRemove={() => removeConnection(connection)}
                    renaming={renameConnectionId === connection.id}
                    onRename={(draft) => void renameConnection(connection, draft)}
                    error={
                      connectionError?.id === connection.id ? connectionError.message : undefined
                    }
                  />
                );
              }}
              onDocTitle={(id, title) => dispatchDocs({ type: 'setTitle', id, title })}
              paneTab={rightTab}
              explorerCollapsed={settings.explorerCollapsed}
              onTogglePanel={toggleExplorer}
              onShowChanges={showChangesInPane}
              onClearSideBySide={(id) => dispatchDocs({ type: 'clearSideBySide', id })}
              onRetryDiff={(doc) =>
                diffReadQueueRef.current.request({ path: doc.path, diffScope: doc.diffScope })
              }
              onOpenFullDiff={(doc) => openDiff(doc.path, doc.sessionId)}
            />
          </ErrorBoundary>
          <StatusBar />
        </div>
      );
    }
    if (region === 'sessions') {
      // One dock object shared by the frame (drop target + resize) and the Sidebar's
      // own header band (the panel-move drag source, via moveGrip). barless: the
      // Sidebar's header IS the bar, so it aligns with the center tab strip.
      const sdock = dockHandlers('sessions', reorderEdge !== undefined);
      return (
        <PanelFrame
          key="sessions"
          region="sessions"
          title="Sessions"
          widthVar="--left-w"
          edge={centerFacingEdge(visibleOrder, 'sessions')}
          onWidthCommit={(w) => commitWidth('sessions', w)}
          dock={sdock}
          reorderEdge={reorderEdge}
          onPanelContextMenu={onPanelTogglesMenu}
          barless
        >
          <Sidebar
            refusalsBySession={refusalsBySession}
            onRefusalClick={openRefusal}
            sessions={treeSessions}
            expandTreeParent={expandTreeParent}
            externalTreeParentIds={state?.externalTreeParentIds}
            machines={network?.machines}
            projects={state?.projects ?? []}
            windowCount={Math.max(1, winList.length)}
            onNewInProject={(projectId) => setNewSession({ projectId })}
            onOpenBoard={(id) => {
              setActiveId(id);
              setCenterView('board');
            }}
            onConfirm={showConfirm}
            agents={agents}
            activeId={activeId}
            moveGrip={{ onDragStart: sdock.onDragStart, onDragEnd: sdock.onDragEnd }}
            onSelect={selectAgent}
            onNew={() => newAgentRef.current()}
            onKill={requestKill}
            onCloseAll={() =>
              closeSessions(
                closeAllIds(sessions.map((x) => x.id)),
                'Close all sessions',
                `Close all ${sessions.length} session${sessions.length === 1 ? '' : 's'}? Running terminals will be terminated.`,
              )
            }
            onCloseAllStale={closeAllStale}
            onRename={(id, name) => post({ type: 'rename', id, name })}
            onRelaunch={(id) => post({ type: 'relaunch', id })}
            onOpenSettings={() => openSettingsAt('general')}
            settingsCombo={comboHint('openSettings', settings.shortcuts)}
            onContextMenu={onSessionContextMenu}
            onRowMenu={openSessionMenu}
            sessionsLoaded={sessionsLoaded}
            mcpBadges={mcp.state?.sessions ?? NO_MCP_BADGES}
            mcpNotConnected={mcp.state?.notConnected ?? NO_NOT_CONNECTED}
            mcpEnabled={mcp.state?.enabled ?? false}
            renamingId={renamingId}
            onSetRenaming={(id) => setRenamingId(id ?? undefined)}
            remoteRows={remoteRows}
            linksPanel={
              <LinksPanel
                connections={connections}
                view={settings.sidebarLinksView}
                onChangeView={(sidebarLinksView) => update({ sidebarLinksView })}
                pending={network?.pendingInvite ?? null}
                onAdd={openNewLink}
                onOpen={openConnection}
                onResume={resumeInvite}
                getMenu={connectionMenu}
              />
            }
            activeRemoteId={activeRemoteId}
            onSelectRemote={selectRemote}
            onCloseRemote={closeRemoteFromSidebar}
            onManageRemote={remoteManage.run}
            onNewRemote={(row) => {
              const projectId = remoteNode(row, state?.projects ?? []).projectId ?? null;
              setNewSession({
                machineId: row.key.machineId,
                projectId,
                agentId: row.session.agent,
                home: row.session.home,
                roots: row.session.roots,
              });
            }}
            onUpdateRemote={(machineId) => {
              const connection = connections.find(
                ({ id, kind }) => id === machineId && kind === 'machine',
              );
              if (!connection) return;
              openConnection(connection);
            }}
            onMoveSession={moveSessionToSpace}
            onSessionDragEnd={(sessionId, screenX, screenY) => {
              const drop = () => post({ type: 'session:dragEnd', sessionId, screenX, screenY });
              const own = {
                x: window.screenX,
                y: window.screenY,
                width: window.outerWidth,
                height: window.outerHeight,
              };
              // A drop well inside this window is a no-op at the host; anything nearer the edge
              // may land in another window, so it is guarded (dirty-quit-guard plan, S1).
              if (pointWellInside(own, { x: screenX, y: screenY }, DRAG_STAY_INSET_PX)) drop();
              else guardSessionRemoval([sessionId], 'sessionMove', drop);
            }}
          />
        </PanelFrame>
      );
    }
    const edock = dockHandlers('explorer', reorderEdge !== undefined);
    return (
      <PanelFrame
        key="explorer"
        region="explorer"
        title="Explorer"
        widthVar="--right-w"
        edge={centerFacingEdge(visibleOrder, 'explorer')}
        onWidthCommit={(w) => commitWidth('explorer', w)}
        dock={edock}
        reorderEdge={reorderEdge}
        onPanelContextMenu={(e) => onPanelTogglesMenu(e, 'explorer')}
        barless
      >
        <RightPane
          remote={
            activeRemote
              ? (remoteRows.find((r) => r.id === remoteKeyId(activeRemote)) ?? null)
              : null
          }
          onOpenRemoteFile={(row, path, mode) =>
            dispatchDocs({
              type: 'open',
              kind: 'remote-file',
              machine: { machineId: row.key.machineId, sessionId: row.key.sessionId },
              path,
              sessionId: row.id,
              mode,
            })
          }
          onOpenRemoteDiff={(row, path, root) =>
            dispatchDocs({
              type: 'open',
              kind: 'remote-diff',
              machine: { machineId: row.key.machineId, sessionId: row.key.sessionId },
              path: remoteRepoPath(root, path),
              repoRoot: root,
              sessionId: row.id,
              mode: 'preview',
            })
          }
          onOpenRemoteHistory={(row, root) =>
            dispatchDocs({
              type: 'open',
              kind: 'remote-history',
              machine: { machineId: row.key.machineId, sessionId: row.key.sessionId },
              path: root,
              sessionId: row.id,
            })
          }
          onMoveMenu={(anchor) =>
            setMenu({
              x: anchor.left,
              y: anchor.bottom,
              anchor,
              keyboard: true,
              items: panelMenuItems('explorer'),
            })
          }
          sessionId={active?.id}
          activeTarget={activeTargetValue}
          sections={sections}
          searchScope={searchScope}
          rowChanges={rowChanges}
          osDropSeam={state?.about?.e2e === true}
          openAsSessionHint={openAsSessionHint}
          reviewRepoChanges={reviewRepoChanges}
          changesModel={changesViewModel}
          reviewTitle={reviewTitle}
          onReview={openReviewTab}
          onRefresh={refreshRepos}
          onRetryRepo={retryRepo}
          onSetView={onSetChangesView}
          onAction={onGitAction}
          onRepoHeadContextMenu={onRepoHeadContextMenu}
          onRepoContext={onRepoContext}
          onPickActiveRepo={onPickActiveRepo}
          renderChip={(repo, headName) =>
            active ? (
              <BranchChip
                sessionId={active.id}
                repo={repo}
                headName={headName}
                git={gitOf(active, repo.root)}
                onViewHistory={openGitHistoryTab}
                onSwitched={refreshChanges}
                onActivate={() => onRepoContext(repo.root)}
              />
            ) : null
          }
          moveGrip={{ onDragStart: edock.onDragStart, onDragEnd: edock.onDragEnd }}
          onOpenFile={(p, mode) => openFile(p, undefined, mode)}
          onOpenMatch={openMatch}
          paneRef={rightPaneRef}
          mcp={mcp}
          sessions={sessions}
          spaceNames={spaceNames}
          sidebarSelection={sidebarUi.selection}
          sidebarSpaceName={sidebarSpaceName}
          selectedAgentHandle={active ? (mcp.state?.sessions[active.id]?.handle ?? null) : null}
          messagesFilterHandle={messagesFilterHandle}
          onMessagesFilterHandleChange={setMessagesFilterHandle}
          onOpenSettings={() => openSettingsAt('mcp')}
          onOpenDiff={(repoRoot, rel, diffScope, mode) =>
            openDiff(joinPath(repoRoot, rel), undefined, { diffScope, mode })
          }
          setMenu={setMenu}
          revealPath={(path) => post({ type: 'revealInExplorer', path })}
          openExternalApp={(path) => post({ type: 'openExternalPath', path })}
          openWithChooser={(path) => post({ type: 'openWith', path })}
          openAsSession={openNewSession}
          copyToClipboard={copyToClipboard}
          onDeleteFiles={onDeleteFiles}
          onFileRenamed={onFileRenamed}
          onChangeContextMenu={onChangeContextMenu}
          onReviewScope={openReviewScoped}
          reviewMode={reviewMode}
          recordFsOp={recordFsOp}
          onContextPath={(p) =>
            active && post({ type: 'repo:context', sessionId: active.id, path: p })
          }
        />
      </PanelFrame>
    );
  };

  const policyForUpgrade =
    !migrationDismissed &&
    !releaseNotesOpen &&
    !settingsOpen &&
    !workspacePermissions &&
    mcp.state?.policy;
  const migration =
    policyForUpgrade && !policyForUpgrade.migration?.acknowledged
      ? policyForUpgrade.migration
      : null;
  const modal = slot.current;
  return (
    <SidebarTreeProvider value={sidebarTree}>
      <WorkbenchChromeProvider value={chrome}>
        {migration && policyForUpgrade && !modal && (
          <PermissionsUpgradeDialog
            migration={migration}
            editToken={policyForUpgrade.editToken}
            acknowledge={mcp.acknowledgeMigration}
            sessions={Object.fromEntries(
              hostSessions.map((session) => [
                session.id,
                {
                  name: session.name,
                  onScreenOnly:
                    policyForUpgrade.assignments.find(
                      ({ point }) => point.kind === 'session' && point.sessionId === session.id,
                    )?.assignment.onScreenOnly === true,
                },
              ]),
            )}
            onReview={() => {
              setMigrationDismissed(true);
              openSettingsAt('mcp', undefined, { mcpTab: 'agents' });
            }}
            onReviewSession={(id) => {
              const coverage = permissionCoverageRef.current;
              if (!canOpenSessionPermissions(id, coverage.sessions, coverage.policy)) return;
              setMigrationDismissed(true);
              openWorkspacePermissions(id);
            }}
            onDone={() => setMigrationDismissed(true)}
          />
        )}

        {releaseNotesOpen && releaseNotesView && (
          <WhatsNewDialog
            release={{
              ...releaseNotesView,
              currentVersion: releaseNotesView.incoming ? installedNotes?.version : undefined,
            }}
            ready={
              updateStatus?.status === 'ready' && updateStatus.version === releaseNotesView.version
            }
            onClose={() => setReleaseNotesView(null)}
            onShowAllNotes={() => {
              setReleaseNotesView(null);
              openSettingsAt('about', undefined, { releaseNotes: true });
            }}
          />
        )}
        <div className="shell" inert={Boolean(migration && policyForUpgrade && !modal)}>
          <AnimatedBg />
          <div ref={navLiveRef} className="sr-only" aria-live="polite" role="status" />
          <div
            ref={backgroundFeedback.statusRef}
            className="sr-only bg-open-status"
            aria-live="polite"
            role="status"
          />
          <TopBar
            isDev={!!state?.about?.isDev}
            onOpenSearch={() => setPalette({ initialQuery: '' })}
            onBack={goBack}
            onForward={goForward}
            canBack={canNavigate(navState, navDepsRef.current, -1)}
            canForward={canNavigate(navState, navDepsRef.current, 1)}
            changesModel={changesViewModel}
            reviewMode={reviewMode}
            mcpState={mcp.state}
            unreadOutsideScope={
              mcp.state
                ? unreadMessagesOutsideScope({
                    unreadByThread: mcp.state.youUnreadByThread,
                    sessions,
                    handlesBySession: Object.fromEntries(
                      Object.entries(mcp.state.sessions).map(([id, badge]) => [id, badge.handle]),
                    ),
                    selection: sidebarUi.selection,
                    filterHandle: messagesFilterHandle,
                  })
                : 0
            }
            onContextMenu={onPanelTogglesMenu}
          />
          <ServerBanner
            state={serverState}
            onRetry={() => post({ type: 'server:retry' })}
            onStopAllAndContinue={() => post({ type: 'server:stopAllAndContinue' })}
            onRestartAgentsToUpdate={() =>
              showConfirm({
                title: 'Restart agents to update the terminal engine?',
                message:
                  'This stops all running agents and restarts the terminal engine. You can relaunch agents afterward.',
                confirmLabel: 'Restart agents',
                danger: true,
                focusCancel: true,
                onConfirm: () => post({ type: 'server:restartAgentsToUpdate' }),
              })
            }
          />
          <PermissionStoreNotice
            saveError={mcp.state?.policy.saveError ?? null}
            backupWarning={mcp.state?.policy.backupWarning ?? null}
            readOnly={mcp.state?.policy.readOnly ?? false}
            onRetry={mcp.retryPolicy}
          />
          {serverState.state === 'connected' && mcp.state?.nativeImpact && (
            <NativeImpactNotice
              key={mcp.state.nativeImpact.id}
              notice={mcp.state.nativeImpact}
              sessions={hostSessions}
              dismiss={mcp.dismissNativeImpact}
              openSettings={() => openSettingsAt('mcp', undefined, { mcpTab: 'agents' })}
            />
          )}
          <div
            className="workbench"
            inert={settingsOpen}
            // Panel drags belong to the layout even over children with their own drop handlers.
            onDragOverCapture={onDockDragOver}
            onDragLeave={(e) => {
              if (dragRegionRef.current && leftDropTarget(e)) setDockInsertion(null);
            }}
            onDropCapture={onDockDrop}
          >
            {visibleOrder.map(renderRegion)}
            {workspacePermissions &&
              !settingsOpen &&
              mcp.state?.policy &&
              canOpenSessionPermissions(
                workspacePermissions.sessionId,
                hostSessions,
                mcp.state.policy.sessions,
              ) && (
                <WorkspacePermissions
                  key={`${workspacePermissions.sessionId}:${workspacePermissions.revision}`}
                  sessions={hostSessions}
                  policy={mcp.state.policy}
                  mcp={mcp}
                  serverConnected={serverState.state === 'connected'}
                  agentKey={pointKey({
                    kind: 'session',
                    sessionId: workspacePermissions.sessionId,
                  })}
                  stage={workspacePermissions.stage}
                  opener={workspacePermissions.opener}
                  onClose={closeWorkspacePermissions}
                  onOpenInSettings={() => {
                    if (workspacePermissions.opener?.isConnected)
                      settingsOpenerRef.current = workspacePermissions.opener;
                    closeWorkspacePermissions();
                    openSettingsAt('mcp', undefined, {
                      mcpTab: 'agents',
                      agentKey: pointKey({
                        kind: 'session',
                        sessionId: workspacePermissions.sessionId,
                      }),
                    });
                  }}
                  onOpenActivity={openSessionActivity}
                  onRelaunch={relaunchPermissionSession}
                />
              )}
          </div>
          {sessionPrefill && (
            <NewSessionModal
              key={shownOsOpen?.id ?? 'new'}
              prefill={sessionPrefill}
              osOpen={shownOsOpen}
              serverConnected={serverState.state === 'connected'}
              remote={{
                machines: remoteMachines,
                list: listRemoteFolders,
                startOn: remoteManage.startOn,
                onStarted: (machineId, sessionId, dropped) => {
                  setNewSession(null);
                  newSessionReturnFocus.current = null;
                  selectRemote({ machineId, sessionId });
                  for (const folder of dropped)
                    pushToast({
                      message: `Skipped ${sessionNameFromPath(folder)}: not a valid folder`,
                      variant: 'error',
                    });
                },
              }}
              ctx={{
                active,
                sessions,
                projects: state?.projects ?? [],
                repos: state?.repos ?? [],
                agents,
                launchers: state?.launchers ?? [],
                defaultAgentId: settings.defaultAgentId,
              }}
              onClose={() => {
                if (shownOsOpen) {
                  setOsOpenPicker(null);
                  post({ type: 'osOpen:dismiss', id: shownOsOpen.id });
                  return;
                }
                setNewSession(null);
                if (newSessionReturnFocus.current?.isConnected)
                  newSessionReturnFocus.current.focus();
                newSessionReturnFocus.current = null;
              }}
              onStarted={(_id, dropped) => {
                newSessionReturnFocus.current = null;
                if (shownOsOpen) {
                  setOsOpenPicker(null);
                  post({ type: 'osOpen:dismiss', id: shownOsOpen.id });
                } else {
                  setNewSession(null);
                }
                for (const d of dropped) {
                  pushToast({
                    message: `Skipped ${sessionNameFromPath(d.path)}: not a valid folder`,
                    variant: 'error',
                  });
                }
              }}
            />
          )}
          {settingsOpen && (
            <SettingsPage
              agents={agents}
              missingServerKeys={state?.missingServerKeys}
              permissionSessions={hostSessions}
              activityExceptionSeed={activityExceptionSeed}
              onActivityExceptionSeedConsumed={() => setActivityExceptionSeed(null)}
              activityScope={activityScope}
              activityMachines={activityMachines}
              onAddActivityException={({ row, tool, scope }) => {
                const id =
                  row.trace?.facts.principal.kind === 'session'
                    ? row.trace.facts.principal.sessionId
                    : null;
                const coverage = permissionCoverageRef.current;
                if (!id || !canOpenSessionPermissions(id, coverage.sessions, coverage.policy))
                  return;
                setActivityExceptionSeed({ sessionId: id, tool, scope });
                openSettingsAt('mcp', undefined, {
                  mcpTab: 'agents',
                  agentKey: pointKey({ kind: 'session', sessionId: id }),
                });
              }}
              onOpenConnection={(id) => {
                const connection = connections.find((item) => item.id === id);
                if (!connection) return;
                closeSettings();
                openConnection(connection);
              }}
              initialTab={settingsTab}
              initialAboutReleaseNotes={settingsAboutReleaseNotes}
              initialCli={settingsFocusCli}
              initialMcpTab={settingsMcpTab}
              initialAgentKey={settingsAgentKey}
              initialMachineId={settingsMachineId}
              onOpenSessionActivity={openSessionActivity}
              onRelaunchPermissionSession={relaunchPermissionSession}
              navSeq={settingsSeq}
              about={state?.about}
              projectPath={active?.home || null}
              onClose={closeSettings}
              onCheckUpdate={() => post({ type: 'updateCheck' })}
              onRelaunch={() => post({ type: 'updateRelaunch' })}
              updateStatus={updateStatus}
              serverConnected={serverState.state === 'connected'}
              onSetChangesView={onSetChangesView}
            />
          )}
          {webPromptOpen && (
            <WebPromptModal onClose={() => setWebPromptOpen(false)} onSubmit={openWeb} />
          )}
          {palette && (
            <CommandPalette
              key={palette.initialQuery}
              items={searchItems}
              commandItems={commandItems}
              recentItems={recentItems}
              quickOpenCombo={
                quickOpenAction && effectiveCombo(quickOpenAction, settings.shortcuts)
              }
              initialQuery={palette.initialQuery}
              placeholder="Search files & sessions, or type > for commands…"
              onClose={() => setPalette(null)}
            />
          )}
          {centerView === 'board' && (
            <BoardView
              home={active?.home}
              sessions={sessions}
              agents={agents}
              onStartSessionForCard={startSessionForCard}
              onActivateSession={(id) => {
                setActiveId(id);
                setCenterView('editor');
              }}
              onClose={() => setCenterView('editor')}
            />
          )}
          {centerView === 'canvas' && (
            <ArchitectureView
              projectPath={active?.home}
              projectName={activeProject}
              onClose={() => setCenterView('editor')}
            />
          )}
          {linkDialogs}
          {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
          {modal?.kind === 'dirty' && <DirtyCloseDialog key={modal.key} {...modal.props} />}
          {quitLocked && <QuitScrim />}
          {modal?.kind === 'confirm' && (
            <ConfirmDialog
              key={modal.key}
              state={modal.state}
              onClose={() => slot.close(modal.key)}
            />
          )}
          {movePicker && (
            <ProjectPicker
              session={sessions.find((x) => x.id === movePicker.sessionId)}
              projects={state?.projects ?? []}
              at={movePicker.at}
              onMoveSession={moveSessionToSpace}
              onClose={closeMovePicker}
            />
          )}
          {iconPickerSessionId &&
            (() => {
              const pickerSession = sessions.find((s) => s.id === iconPickerSessionId);
              return pickerSession ? (
                <IconPickerModal
                  currentIcon={pickerSession.iconOverride}
                  onSelect={(name) =>
                    post({ type: 'setSessionIcon', id: pickerSession.id, icon: name })
                  }
                  onClear={() => post({ type: 'setSessionIcon', id: pickerSession.id, icon: null })}
                  onClose={() => setIconPickerSessionId(null)}
                />
              ) : null;
            })()}
          {timedMessageFor &&
            (() => {
              const target = sessions.find((s) => s.id === timedMessageFor);
              return target ? (
                <TimedMessageDialog
                  session={target}
                  onClose={() => setTimedMessageFor(null)}
                  requestConfirm={showConfirm}
                />
              ) : null;
            })()}
          <Toasts>
            <ApprovalCard
              announce={(t) => {
                if (navLiveRef.current) navLiveRef.current.textContent = t;
              }}
            />
          </Toasts>
        </div>
      </WorkbenchChromeProvider>
    </SidebarTreeProvider>
  );
}
