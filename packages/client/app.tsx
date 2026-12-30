import type { Resource } from '@conduit/protocol/network/access';
import { ChannelClosed } from '@conduit/protocol/network/channel';
import type { AgentNode } from '@conduit/workspace/agent-node';
import type { AttentionEntry } from '@conduit/workspace/attention';
import {
  needYouEntries,
  presentationSessions,
  visibleSessionIds,
} from '@conduit/workspace/attention';
import { canonicalPath, pathBelow, renamedPath } from '@conduit/workspace/canonical-path';
import type { AgentCli } from '@conduit/workspace/conduit-mcp/install-types';
import type { Handle } from '@conduit/workspace/conduit-mcp/types';
import type { McpNotConnected, McpSessionBadge } from '@conduit/workspace/conduit-mcp/ui-types';
import { qualify, split } from '@conduit/workspace/contracts/machine-id';
import { folderKey } from '@conduit/workspace/folder-key';
import { langFromPath } from '@conduit/workspace/lang';
import {
  centerFacingEdge,
  parseLayout,
  type Region,
  serializeLayout,
} from '@conduit/workspace/layout';
import type {
  LspLanguageInfo,
  LspNotSyncedCause,
  LspServerStatus,
} from '@conduit/workspace/lsp-protocol';
import { isHtmlDocPath } from '@conduit/workspace/media-kind';
import { myAgents, waitingMachines } from '@conduit/workspace/network/agent-alerts';
import { type NewSessionPrefill, projectForNewSession } from '@conduit/workspace/new-session-seed';
import type { OsOpenPicker } from '@conduit/workspace/os-open';
import { resolveOwningSession } from '@conduit/workspace/owning-session';
import type {
  CommitNode,
  DiffTabScope,
  FileContentDTO,
  FileDiffDTO,
  HostToWebview,
  ServerUiState,
} from '@conduit/workspace/protocol';
import { quitConfirmState } from '@conduit/workspace/quit-guard';
import { gitOf } from '@conduit/workspace/repo-git';
import { isUnderRoot } from '@conduit/workspace/repo-rel';
import { normalizeRoot } from '@conduit/workspace/review-marks';
import { coupledAdapterId } from '@conduit/workspace/session-agent-identity';
import { sessionNameFromPath } from '@conduit/workspace/session-name';
import {
  type AppSettings,
  type ChangesViewMode,
  DEFAULT_SETTINGS,
  type RightPaneTab,
} from '@conduit/workspace/settings';
import {
  agentOwnState,
  defaultNewAgentProject,
  parseSidebarUi,
  type SidebarUiState,
} from '@conduit/workspace/sidebar-state';
import { THEMES } from '@conduit/workspace/themes';
import { formatDuration } from '@conduit/workspace/timed-messages';
import type { AgentDefinition, Project, Session } from '@conduit/workspace/types';
import { normalizeUrl } from '@conduit/workspace/web-url';
import { LayoutDashboard } from 'lucide-react';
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
import { activeCwd, gitRootForSession } from '../workspace/workbench/active-cwd';
import { PLANS_DIR, planRootFromPath } from '../workspace/workbench/plan-path';
import {
  retainSessionScopes,
  type SearchScope,
  scopeChipFolders,
} from '../workspace/workbench/search-scope';
import { DRAG_STAY_INSET_PX, pointWellInside } from '../workspace/workbench/window-registry';
import { activeTarget } from './active-target';
import type { McpTabId } from './agent-setup/agent-setup-strings';
import { planCloseFiles, runCloseFiles, useMcpUi } from './agent-setup/mcp-ui';
import { useAgentRuntime } from './agent-setup/use-agent-runtime';
import {
  activateSessionTerminal,
  routeAttention,
  type TerminalActivation,
} from './attention/attention-route';
import { canSnooze, flushMarks, seeAgent, setMarkSource, unmute } from './attention/mark-state';
import { markedSessions, useOverlay } from './attention/marks-store';
import { NeedsYou, projectBellNeeds, useNeedsYou } from './attention/needs-you';
import { withRemoteNeeds } from './attention/remote-needs';
import { useShareQuiet } from './attention/share-quiet';
import {
  attachSession,
  callsOn,
  desktopAccount,
  fsDndCopy,
  fsDndMove,
  fsMutate,
  isBrowserShell,
  isDesktop,
  isHosted,
  localLibrary,
  localLibraryCopy,
  onAgentLink,
  openExternal,
  personAsks,
  post,
  subscribe,
  subscribeAccessLoss,
  subscribeSessionLoss,
  trayHintFromHost,
  win,
} from './bridge';
import { ConfirmDialog, type ConfirmState } from './components/confirm-dialog';
import {
  ContextMenu,
  type MenuEntry,
  type MenuItem,
  type MenuState,
} from './components/context-menu';
import { ErrorBoundary } from './components/error-boundary';
import { hangOn, isSecondPress } from './components/menu-button';
import { removingRow } from './components/row-removal';
import { ToastStack, Toasts } from './components/toasts';
import {
  getPinnedDiffs,
  pruneDiffs,
  readToShow,
  rereadsOnFocus,
  setNewest,
  subscribePinnedDiffs,
  usePrunedFiles,
} from './content-cache';
import { AGENTS_STR } from './dashboard/agents/agents-strings';
import { LibraryProvider } from './dashboard/library/provider';
import { prefetchDashboard } from './dashboard/sections';
import {
  consumesRepeat,
  decideShortcut,
  type ShortcutContext,
  shortcutFocusContext,
} from './decide-shortcut';
import { leftDropTarget, pointerInsertionIndex } from './drag-drop/reorder-drop';
import { AUTO_SAVE_COPY } from './editor/auto-save-copy';
import { afterCloseSave, type CloseStep, dirtyCloseStep } from './editor/auto-save-policy';
import { closeAllIds, closeOthersIds } from './editor/bulk-close';
import { closeAfterSave } from './editor/close-after-save';
import { sessionExitAction, shouldConfirmClose } from './editor/close-decision';
import { type ClosedTab, nextReopenTarget, pushClosedTab, toClosedTab } from './editor/closed-tabs';
import { clearDirty, getDirtySnapshot, subscribeDirty } from './editor/dirty-store';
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
} from './editor/doc-groups';
import type { DocKind, DocsState, OpenDoc, OpenMode } from './editor/docs';
import {
  backgroundOpenOutcome,
  commitDiffPath,
  docsReducer,
  filePathsClosedWithSession,
  GIT_HISTORY_DOC_PATH,
  idOf,
  initialDocs,
  isDocDirty,
  REVIEW_DOC_ID,
  REVIEW_DOC_PATH,
  type ReviewSource,
  requestDocPath,
  shownKeepsDoc,
  toPersistedDocs,
} from './editor/docs';
import { editing, savesBeforeQuit, unsaved } from './editor/editing';
import { tabStateKey } from './editor/editor-group-context';
import {
  type CursorPos,
  coalescesEntries,
  findOpenDoc,
  type NavEntry,
  navAnnouncement,
  navEntryFor,
} from './editor/editor-nav';
import {
  asKeyboardLanding,
  dropDocFocusUnless,
  requestDocFocus,
  shownFocusKeys,
  terminalFocusKey,
  terminalTabFocusKey,
} from './editor/focus-targets';
import { asksBeforeLeaving, keepText } from './editor/kept-text';
import { lastCursor, liveCursor, revealInNavEditor, setCursorJumpSink } from './editor/nav-editors';
import { clearReveal, peekReveal, setDefinitionOpener, setReveal } from './editor/reveals';
import {
  activeDocPath as activeSaveKey,
  getSaveEntry,
  onFileSaved,
  revertDocByPath,
  saveActiveDoc,
  saveAllDirtyDocs,
} from './editor/save-registry';
import { SPLIT_COPY } from './editor/split-editor-copy';
import { closeTabSelection } from './editor/tab-close-selection';
import { endTabDrag } from './editor/tab-drag';
import { TERMINAL_TABID } from './editor/tab-overflow';
import {
  captureTabState,
  carryTabState,
  dropTabState,
  pinTabStateForMove,
  restoreTabState,
} from './editor/tab-view-state';
import { runToolOpen, useDrainAfterCommit } from './editor/tool-open-focus';
import { documentRoot, draftPaths } from './editor/unsaved-drafts';
import { sessionDirtyPaths } from './editor/unsaved-files';
import { useBackgroundOpenFeedback } from './editor/use-background-open-feedback';
import { useDirtyClose } from './editor/use-dirty-close';
import { useKeptText, useTextLeftBehind } from './editor/use-kept-text';
import { useSavedTabs } from './editor/use-saved-tabs';
import { clipboardPathText } from './files/clipboard-paths';
import {
  type DeleteOutcome,
  permanentConfirmMessage,
  trashConfirmMessage,
} from './files/delete-confirm';
import { canUseLocalFileManager, clearBrowserDownloads, downloadFile } from './files/download-file';
import { shouldReplaceContent } from './files/file-freshness';
import { type FileOpenRequest, planFileOpen } from './files/file-open-request';
import { buildRowChangeMap } from './files/file-tree';
import { affectedDirs, createUndoHistory, type FsOp, type InverseAction } from './files/fs-undo';
import { createReconnectRereads } from './files/reconnect-rereads';
import { shownFilePaths } from './files/watched-files';
import { subscribeAccessAnswers } from './host/access-request-events';
import { droppedForSave, isNewestRead } from './host/file-reads';
import { subscribeMachineBack, subscribeMachineStatus } from './host/machine-store';
import { reason } from './host/remote-session';
import { createStateMerger } from './host/router';
import { rememberWith } from './host/start-over';
import { requestHost } from './host-request';
import {
  bumpHtmlReload,
  getHtmlView,
  type HtmlView,
  setHtmlView,
  toggleHtmlView,
} from './html/html-view-store';
import {
  IconBranch,
  IconCheck,
  IconClock,
  IconClose,
  IconCommand,
  IconCompare,
  IconCopy,
  IconDoc,
  IconDownload,
  IconDuplicate,
  IconExternal,
  IconFolder,
  IconKeyboard,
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
} from './icons';
import {
  languageCatalogFor,
  restartableLanguages,
  servedLanguageIds,
  trustLanguageFor,
  useLspLanguages,
  useLspStatuses,
  useLspTrust,
  useRemoteLspCatalogs,
} from './language-tools/lsp-status';
import type { LspDocInput } from './language-tools/lsp-sync';
import { createLiveAnnouncer } from './live-region';
import {
  beginLoad,
  diffLoad,
  drawnLoad,
  fileLoad,
  leaveLoad,
  sessionLoad,
  terminalLoad,
  useSessionLoad,
} from './load-times';
import { log } from './log';
import {
  closeTabOrWindow,
  createMenuReporter,
  menuStateOf,
  refuseMenuKeys,
  runHistoryCommand,
} from './menu-bridge';
import { displayHandle } from './messages/display-handle';
import { MCP_FIRST } from './messages/mcp-first-strings';
import { formatMention } from './messages/mention';
import { setMentionSink } from './messages/mention-bus';
import { pickedFilter, unreadNotListed } from './messages/messages-scope';
import {
  cancelTimedMessage,
  describeArmed,
  getTimerSnapshot,
  nextArmedFor,
  renewTimedMessage,
  subscribeTimerEvents,
  waitingCountFor,
} from './messages/timer-store';
import { hasMessagingState, useConduitMcp } from './messages/use-conduit-mcp';
import { MotionStage } from './motion/stage';
import type { PaletteSearch } from './navigation/command-palette';
import type { ApplyResult } from './navigation/nav-history';
import { sessionRow } from './navigation/palette-state';
import {
  acceptSearchResults,
  CorpusRequests,
  type FolderCorpus,
  pruneCorpus,
  quickOpenFileRows,
} from './navigation/quick-open-folders';
import {
  pushRecentDoc,
  type RecentDoc,
  recentPaletteId,
  recentSubtitle,
} from './navigation/recent-docs';
import type { PaletteEntry } from './navigation/search-results';
import { hasEverything, onDemand, useOnDemand } from './on-demand';
import { onDemandDialog, onDemandView, onDemandViews } from './on-demand-view';
import { dismissTopOverlay, getOverlays } from './overlays/overlay-store';
import { dismissToast, pushToast } from './overlays/toast-store';
import { focusOpenModal, nextModalKey, useModalSlot } from './overlays/use-modal-slot';
import { findPage } from './pages/pages';
import { SignInPage } from './pages/sign-in';
import { createPaneQueue } from './pane-queue';
import { probePathExists } from './path-probe';
import type { MachinePolicies } from './permissions/machine-policies';
import type { ActivityScope } from './permissions/permissions-activity';
import type { AgentStage, AssignmentExceptionSeed } from './permissions/permissions-assignments';
import { type OpenPermissions, SessionPermissions } from './permissions/session-permissions';
import { sessionPolicy, settingsOf } from './permissions/session-policy';
import { hasUpgradeNews, type UpgradeSessions } from './permissions/upgrade-notice';
import { usePermissionRefusals } from './permissions/use-permission-refusals';
import { foldersOf, foldersOnlyOf } from './prewarm/session-folders';
import { readAhead, usePrewarm } from './prewarm/use-prewarm';
import { type MoveSession, projectAnnouncer } from './project-announcer';
import type { UpdateStatus } from './release-notes/update-card';
import type { ReleaseNotesView } from './release-notes/whats-new-dialog';
// Never on demand: a download that fails would hide a question someone waits on.
import { requestAskFocus, useAsks } from './requests/mcp-ask-store';
import { openRequest, setRequestOpeners } from './requests/request-open';
import { sortRequests } from './requests/request-view-model';
import { useQuestionOf } from './requests/use-question-of';
import { createHunkActionHost } from './review/hunk-action-host';
import { setHunkActionHost } from './review/hunk-actions';
import { subscribeNoteTarget } from './review/review-note-target';
import { loadNotesFor } from './review/review-notes-store';
import { reviewRepoChangesFor } from './review/review-repos';
import {
  diffKey,
  type ReviewScope,
  scopeDiffArgs,
  scopeFromDiffArgs,
  workingSource,
} from './review/review-scope';
import { useReviewModeLayout } from './review/use-review-mode-layout';
import type { SearchPaneToggles, SearchScopeModel } from './search/search-pane';
import { selectionInActiveDoc } from './selection-registry';
import { selectionSourceFor } from './selection-source';
import { keepActiveSession, pickAutoSwitch } from './sessions/auto-switch';
import { directoryAgents } from './sessions/directory-agents';
import { MOVE_STR } from './sessions/move-strings';
import {
  closableSessionIds,
  closeLocation,
  controlReason,
  remoteSessionLookup,
  sessionRestrictions,
  unavailable,
} from './sessions/session-access';
import { SessionControl } from './sessions/session-control';
import { sessionMachine } from './sessions/session-machine';
import {
  buildPermissionsSubmenu,
  buildSelectionMenu,
  buildSessionMenu,
  canOpenSessionPermissions,
  type SessionMenuAction,
  sessionPermissionSummary,
} from './sessions/session-menu';
import { sessionMcpLink, sessionSnoozeInput } from './sessions/session-menu-input';
import {
  folderForPath,
  foldersLeft,
  presentFolders,
  sessionSections,
} from './sessions/session-sections';
import { NO_SCOPE, type RowMenuScope } from './sessions/sidebar-selection';
import { SIDEBAR_STR } from './sessions/sidebar-strings';
import {
  INITIAL_SIDEBAR_UI_SYNC,
  pruneSidebarUi,
  type SidebarTreeContextValue,
  SidebarTreeProvider,
  stepSidebarUi,
} from './sessions/sidebar-tree-state';
import {
  autoRelaunchTargets,
  canRelaunch,
  relaunchableSessionIds,
  staleSessionIds,
} from './sessions/stale-sessions';
import { useSnooze } from './sessions/use-snooze';
import { useWithheld } from './sessions/withheld';
import { useSettings } from './settings/settings';
import { useSettingsMachines } from './settings/settings-machines';
import type { SettingsTab } from './settings/settings-page';
import { nameOf as shareNameOf } from './sharing/access';
import { useAccessRequests } from './sharing/cloud-values';
import { createAccessLoss } from './shell/access-loss';
import { AccountMenu } from './shell/account-menu';
import { createAgentArrival, whyNotHere } from './shell/agent-arrival';
import { AppBar } from './shell/app-bar';
import { showsCenterEmptyState } from './shell/center-empty-state';
import { CHROME_STR } from './shell/chrome-strings';
import { DashboardFrame } from './shell/dashboard-frame';
import { quietPointerFocus } from './shell/dashboard-pointer-focus';
import { reorderDock } from './shell/dock-reorder';
import { EditorOutline } from './shell/editor-outline';
import { type Where, whereIs } from './shell/location';
import { personAsked, webAgent, webTarget } from './web/web-target';
import './shell/compact-editor.css';
import { useBrowserTabMemory, useDesktopTabMemory } from './shell/browser-tab-memory';
import { type EditorHistory, useAppNavigation } from './shell/navigation';
import type { DockHandlers } from './shell/panel-frame';
import {
  buildPanelToggleItems,
  type HideablePanel,
  paletteCommandTitle,
} from './shell/panel-visibility';
import { keepReturnPlace } from './shell/passkey';
import { usePhoneViewport } from './shell/phone-viewport';
import { createQuitResponder } from './shell/quit-responder';
import { QuitScrim } from './shell/quit-scrim';
import { quitStopFailureDialog } from './shell/quit-stop-dialog';
import { remoteTabState } from './shell/remote-tabs';
import { createRestoreGate } from './shell/restore-gate';
import type { RightPaneHandle } from './shell/right-pane';
import { type RightPanelEvent, rightPanelTransition } from './shell/right-panel-toggle';
import {
  type Dialogs,
  DialogsContext,
  NavigationContext,
  type NetworkStore,
  NetworkStoreContext,
  type PhoneTab,
  useDirectory,
  useNetworkStore,
} from './shell/seams';
import { ServerBanner } from './shell/server-banner';
import { createSignedOutNetwork } from './shell/signed-out-network';
import { buildStatusBarModel } from './shell/status-bar-model';
import { watchTypedText } from './shell/typed-text';
import { UpdateIcon } from './shell/update-icon';
import { useCompactEditor } from './shell/use-compact-editor';
import { ViewSwitch } from './shell/view-switch';
import { useWindowSize } from './shell/window-size';
import {
  type WorkbenchChromeContextValue,
  WorkbenchChromeProvider,
} from './shell/workbench-chrome-state';
import {
  ariaKeyShortcut,
  comboHint,
  comboLabel,
  EDITOR_ONLY_ACTIONS,
  effectiveCombo,
  isMac,
  isWindows,
  matchCombo,
  SHORTCUT_ACTIONS,
  WORKSPACE_NAVIGATION_ACTIONS,
  waitsForDialog,
} from './shortcuts';
import { useJoinedNews } from './sign-in/joined-news';
import { goToChangeInActiveDoc } from './source-control/change-nav-registry';
import {
  applyRepoDelta,
  changesModel,
  repoChangesOf,
  type SessionSnapshots,
} from './source-control/changes-view-model';
import {
  createDiffReadQueue,
  type DiffReadQueue,
  diffReadTargets,
} from './source-control/diff-read-queue';
import { diffTabKey } from './source-control/diff-tab-scope';
import { requestHistoryReveal } from './source-control/history-reveal';
import { historyRepoFor, orderRepos, repoLabel, repoSetKey } from './source-control/repo-display';
import { useGitActions } from './source-control/use-git-actions';
import { Start } from './start/start';
import {
  hasRegisteredTerminal,
  openDetectedLinkIn,
  requestTerminalFocus,
  selectionInTerminal,
  shouldFocusActiveTerminal,
  showInTerminal,
  subscribeTerminalBus,
} from './terminal/terminal-bus';
import { terminalControl, typeToAgent } from './terminal/terminal-control';
import { applyTerminalFontChange } from './terminal/terminal-fonts';
import { gridViewOf } from './terminal/terminal-grid';
import { holdKeyboard, releaseKeyboard } from './terminal/terminal-start-focus';
import { ThemeGround } from './themes/theme-ground';
import { isDialogEntry, isTerminalEntry } from './typing-guard';
import { useStableCallback } from './use-stable-callback';
import { fileViewStateIds, renameViewState } from './view-state-store';
import { whenIdle } from './when-idle';
import { type Rect, triggerMenu } from './workbench/menu-position';
import { platformWords, rendererPlatform } from './workbench/platform-words';
import { insertionEdge, isUnchangedInsertion, moveBefore } from './workbench/reorder';
import { lastSessionTarget, plainShellTarget } from './workbench/start-routes';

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
  /** For a web page file, in place of the view its tab had. */
  htmlView?: HtmlView;
}

const joinPath = (base: string, rel: string) =>
  `${base.replace(/[\\/]+$/, '')}/${rel}`.replace(/\\/g, '/');

/** Quiet period after a watched root reports a change before the index tops itself up. Short
 *  enough that a file an agent just wrote is navigable by the time the user looks for it,
 *  long enough that a multi-file write lands as one top-up. */
const INCREMENTAL_INDEX_DEBOUNCE_MS = 500;
// OS wording (trash, file manager) for this host; see packages/client/workbench/platform-words.ts.
const OS_WORDS = platformWords(rendererPlatform);

/** Stable empty badges, so the rail doesn't re-render on every state before messaging loads. */
const NO_MCP_BADGES: Readonly<Record<string, McpSessionBadge>> = {};
const NO_NOT_CONNECTED: Readonly<Record<string, McpNotConnected>> = {};
const NO_PALETTE_ENTRIES: PaletteEntry[] = [];

/** A terminal link's "in <space>" for a session. Panes call it while rendering. */
const sessionHintLookup =
  (sessions: readonly Session[], projects: readonly Project[]) =>
  (sessionId: string): string | undefined => {
    const projectId = sessions.find((s) => s.id === sessionId)?.projectId;
    const name = projects.find((p) => p.id === projectId)?.name;
    return name !== undefined ? `in ${name}` : undefined;
  };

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
 * `packages/client/plans/plan-store.ts` keys on. Several sessions can share one project; the active one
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
  editing.now()?.fileSaves.dispose(path);
  clearReveal(path);
}

/** Spec §10: a user activation lands keyboard focus in the view of tab `id` (null: the Terminal). */
function focusView(sessionId: string, group: GroupIndex, id: string | null): void {
  requestDocFocus(id === null ? terminalFocusKey(sessionId) : tabStateKey(id, group));
}

/** A file tab's per-path state follows its file to a new path, without a React render between.
 *  View state is keyed per group (split-editor plan P5), so both groups' keys move. */
function moveFileTab(from: string, to: string): boolean {
  const code = editing.now();
  if (code && !code.moveFileBuffer(from, to)) return false;
  const toIds = fileViewStateIds(to);
  fileViewStateIds(from).forEach((id, i) => {
    for (const g of [1, 2] as const) renameViewState(tabStateKey(id, g), tabStateKey(toIds[i], g));
  });
  clearReveal(from);
  return true;
}

// Icons for the pure session menu builder (packages/client/sessions/session-menu.ts); onSessionContextMenu binds
// every action to its session.
const SESSION_MENU_ICONS: Record<SessionMenuAction | 'mcpTools', React.ReactNode> = {
  select: <IconTerminal size={14} />,
  split: <IconSidebar size={14} />,
  relaunch: <IconSparkle size={14} />,
  releaseControl: <IconKeyboard size={14} />,
  snooze: <IconClock size={14} />,
  approval: <IconWarning size={14} />,
  timed: <IconClock size={14} />,
  messages: <IconMail size={14} />,
  pauseMcp: <IconPause size={14} />,
  mcpTools: <IconSettings size={14} />,
  setupMcp: <IconSettings size={14} />,
  pin: <IconPin size={14} />,
  rename: <IconPencil size={14} />,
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

// Drawn on demand, so the Dashboard shows before the Editor's code has come (docs/plans/2026-12-22-one-network.plan.md T2.3).
const permissionStoreNotice = onDemand(() =>
  import('./permissions/permission-store-notice').then((m) => m.PermissionStoreNotice),
);

const ApprovalCard = onDemandView(() =>
  import('./requests/approval-card').then((m) => m.ApprovalCard),
);
const changesActions = onDemand(() => import('./source-control/changes-actions'));
// One download: a bar that came after the terminal would move and resize it.
const editorView = onDemandViews(async () => {
  const [center, bar, right, sidebar, compact, frame, rail, bottom] = await Promise.all([
    import('./shell/center-pane').then(({ CenterPane }) => ({ CenterPane })),
    import('./sessions/session-bar').then(({ SessionBar }) => ({ SessionBar })),
    import('./shell/right-pane').then(({ RightPane }) => ({ RightPane })),
    import('./sessions/sidebar').then(({ Sidebar }) => ({ Sidebar })),
    import('./shell/compact-editor').then(({ CompactEditorHeader }) => ({ CompactEditorHeader })),
    import('./shell/panel-frame').then(({ PanelFrame }) => ({ PanelFrame })),
    import('./shell/right-rail').then(({ RightRail }) => ({ RightRail })),
    import('./shell/bottom-bar').then(({ BottomBar }) => ({ BottomBar })),
    changesActions.load(),
    readAhead.load(),
  ]);
  return {
    ...center,
    ...bar,
    ...right,
    ...sidebar,
    ...compact,
    ...frame,
    ...rail,
    ...bottom,
  };
});
const CenterPane = editorView((code) => code.CenterPane);
const CompactEditorHeader = editorView((code) => code.CompactEditorHeader);
const SessionBar = editorView((code) => code.SessionBar);
const PanelFrame = editorView((code) => code.PanelFrame);
const RightRail = editorView((code) => code.RightRail);
const BottomBar = editorView((code) => code.BottomBar);
const RightPane = editorView((code) => code.RightPane);
const Sidebar = editorView((code) => code.Sidebar);
const BranchChip = onDemandView(() =>
  import('./source-control/branch-chip').then((m) => m.BranchChip),
);
/** All that has to be here before the Editor's panels are drawn. */
const editorCode = onDemand(async () => {
  const [code] = await Promise.all([editing.load(), CenterPane.preload()]);
  return code;
});
/** Brings the Editor's code, or says that it couldn't. */
const EditorCode = onDemandView<{ shortcuts: AppSettings['shortcuts']; outline: React.ReactNode }>(
  async () => (await editorCode.load()).NavKeybindings,
  ({ outline }) => outline,
);
/** The Editor before anyone asks for it. If it can't come, the one who asks is told. */
const prefetchEditor = () => void Promise.allSettled([EditorCode.preload()]);
const DesktopSignInDialog = onDemandDialog(() =>
  import('./sign-in/desktop-sign-in').then((m) => m.DesktopSignInDialog),
);
const SettingsPage = onDemandDialog(() =>
  import('./settings/settings-page').then((m) => m.SettingsPage),
);
const NewSessionModal = onDemandDialog(() =>
  import('./new-session/new-session-modal').then((m) => m.NewSessionModal),
);
const SearchBar = onDemandDialog(() => import('./navigation/search-bar').then((m) => m.SearchBar));
const WhatsNewDialog = onDemandDialog(() =>
  import('./release-notes/whats-new-dialog').then((m) => m.WhatsNewDialog),
);
const TimedMessageDialog = onDemandDialog(() =>
  import('./messages/timed-message-dialog').then((m) => m.TimedMessageDialog),
);
const PermissionsUpgradeDialog = onDemandDialog(
  () => import('./permissions/permissions-upgrade-dialog').then((m) => m.PermissionsUpgradeDialog),
  (props) => props.onDone(),
);
const ReadMachinePolicies = onDemandView(() =>
  import('./permissions/machine-policies').then((m) => m.ReadMachinePolicies),
);
const LinksReplacedNotice = onDemandView(() =>
  import('./pages/links-replaced-notice').then((m) => m.LinksReplacedNotice),
);
const SignOutHere = onDemandDialog(
  () => import('./pages/sign-out-dialog').then((m) => m.SignOutHere),
  (props) => props.onClose(false),
);
const ProjectPicker = onDemandDialog(() =>
  import('./navigation/project-picker').then((m) => m.ProjectPicker),
);
const DirtyCloseDialog = onDemandDialog(
  () => import('./editor/dirty-close-dialog').then((m) => m.DirtyCloseDialog),
  (props) => props.onCancel(),
);
const ShareDialog = onDemandDialog(() =>
  import('./sharing/share-dialog').then((m) => m.ShareDialog),
);
const WebPromptModal = onDemandDialog(() =>
  import('./web/web-prompt-modal').then((m) => m.WebPromptModal),
);

const browserDrops = onDemand(() =>
  import('./files/browser-drop').then(({ BrowserDropDialog }) => ({ BrowserDropDialog })),
);

const thisComputer = callsOn(null);

async function readMachineLanguages(machine: string) {
  const result = await callsOn(machine).lsp({ type: 'lsp:statusSnapshot' });
  if ('languages' in result) return result.languages;
  return [];
}

/** Shared, so an App without a network keeps one store for its whole life. */
const SIGNED_OUT = createSignedOutNetwork();
const noLibraryApprovals = () => undefined;

const guardKeptText = (event: BeforeUnloadEvent) => {
  if (asksBeforeLeaving()) event.preventDefault();
};

export function App({ network = SIGNED_OUT }: { network?: NetworkStore }) {
  useEffect(() => {
    let afterPaint = 0;
    const frame = requestAnimationFrame(() => {
      afterPaint = requestAnimationFrame(() => {
        void clearBrowserDownloads();
        void browserDrops
          .load()
          .catch((error: unknown) => log.error('renderer', 'code failed to load', { error }));
      });
    });
    window.addEventListener('beforeunload', guardKeptText);
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(afterPaint);
      window.removeEventListener('beforeunload', guardKeptText);
    };
  }, []);
  const drops = useOnDemand(browserDrops, false);
  const status = useSyncExternalStore(network.subscribe, network.status);
  // A page may give up its address before the person is done with it.
  const [page] = useState(() => findPage(location.pathname));
  // Desktop works without an account. A browser has nothing to show before it is signed in.
  const locked = !isDesktop && network.origin !== null && status === 'signed-out';
  useTextLeftBehind(locked);
  return (
    <NetworkStoreContext value={network}>
      {page ? <page.Page /> : locked ? <SignInPage /> : <Workbench />}
      {locked && <ToastStack />}
      {(page || locked) && <Start ready />}
      {drops && <drops.BrowserDropDialog />}
    </NetworkStoreContext>
  );
}

const sayJoined = (message: string) => pushToast({ message, variant: 'info' });
function JoinedNews({ account }: { account: NonNullable<typeof desktopAccount> }) {
  useJoinedNews(account, sayJoined);
  return null;
}

// Another machine's agent has no window here to move to, and a browser has one window.
const canMoveWindows = (sessionId: string) => isDesktop && split(sessionId).machine === null;

function Workbench() {
  useEffect(prefetchDashboard, []);
  const networkStore = useNetworkStore();
  const directory = useDirectory();
  const networkStatus = useSyncExternalStore(networkStore.subscribe, networkStore.status);
  const [signInOpen, setSignInOpen] = useState(false);
  const closeSignIn = useCallback(() => setSignInOpen(false), []);
  const remoteOf = useMemo(() => remoteSessionLookup(directory), [directory]);
  /** The engine takes a resume from the machine's owner only. */
  const mayArmResume = (sessionId: string) => {
    const { machine } = split(sessionId);
    return (
      machine === null ||
      directory?.machines.some(({ id, access }) => id === machine && access === 'owner') === true
    );
  };
  const code = useOnDemand(editing, false);
  const editorHere = useOnDemand(editorCode, false) !== null;
  const [state, setState] = useState<StateMsg | null>(null);
  const [serverState, setServerState] = useState<ServerUiState>({ state: 'connecting' });
  const [activeId, setActiveId] = useState<string | undefined>();
  // A remote session is never a local Session id: it is shown through its own state, so no local
  // file or git code ever sees it (plan CON-41 decision 7).
  const docOwnerId = activeId ?? '';
  const [messagesScope, setMessagesScope] = useState<
    { kind: 'picked' } | { kind: 'route'; handle: Handle | null; owner: string } | null
  >({ kind: 'picked' });
  const setMessagesFilterHandle = useCallback(
    (handle: Handle | null) => setMessagesScope(handle === null ? null : { kind: 'picked' }),
    [],
  );
  useEffect(() => {
    setMessagesScope((scope) =>
      scope?.kind === 'route' && scope.owner !== docOwnerId ? { kind: 'picked' } : scope,
    );
  }, [docOwnerId]);
  const [snapshots, setSnapshots] = useState<SessionSnapshots>({});
  // Read by the once-registered subscribe below; assigned where `visible` is posted.
  const visibleIdsRef = useRef<string[]>([]);
  // What was drawn last: the agents and the machine are already gone when their loss is told.
  const drawn = useRef({ sessions: state?.sessions, machines: directory?.machines });
  drawn.current = { sessions: state?.sessions, machines: directory?.machines };
  const windowSize = useWindowSize();
  const ahead = useOnDemand(readAhead, false);
  const [accessLoss] = useState(() =>
    createAccessLoss({
      sessions: () => drawn.current.sessions ?? [],
      shown: () => visibleIdsRef.current,
      machineName: (id) => drawn.current.machines?.find((machine) => machine.id === id)?.name,
      say: (message) => pushToast({ message, variant: 'error' }),
    }),
  );
  useEffect(() => {
    const stops = [
      subscribeAccessLoss((machine, why) => {
        const there = (path: string) => split(path).machine === machine;
        readAhead.now()?.trees.erase(there);
        readAhead.now()?.diffs.erase(there);
        accessLoss.machine(machine, why);
      }),
      subscribeSessionLoss((id, why) => {
        const gone = foldersOnlyOf(drawn.current.sessions ?? [], id);
        readAhead.now()?.trees.erase((root) => gone.has(root));
        readAhead.now()?.diffs.forget(id);
        accessLoss.session(id, why);
      }),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  }, [accessLoss]);
  const killSession = useCallback(
    (id: string) => {
      const name = drawn.current.sessions?.find((session) => session.id === id)?.name ?? '';
      accessLoss.closing(id);
      void requestHost(
        (requestId) => ({ type: 'kill', id, requestId }),
        ['session:opResult'],
        15_000,
      ).then((reply) => {
        if (reply?.ok) return;
        const stays = accessLoss.settled(id);
        if (reply || stays) pushToast({ message: AGENTS_STR.stop.failed(name), variant: 'error' });
      });
    },
    [accessLoss],
  );
  // The new-session flow. `null` = closed; the prefill shape is the public contract other
  // callers pass (mf-new-session spec §3.1).
  const [newSession, setNewSession] = useState<NewSessionPrefill | null>(null);
  const [osOpenPicker, setOsOpenPicker] = useState<OsOpenPicker | null>(null);
  const shownOsOpen = newSession ? undefined : (osOpenPicker ?? undefined);
  const sessionPrefill = newSession ?? shownOsOpen?.prefill;
  const openNewSession = useCallback((home?: string) => setNewSession(home ? { home } : {}), []);
  const [sharing, setSharing] = useState<Resource | null>(null);
  // The implicit New agent (sidebar, Mod+N, palette) defaults to the selected Space; explicit
  // contexts (MCP caller, folder menu) keep their own (sidebar-agent-tree spec §3).
  // Assigned once the sidebar state exists, below.
  const newAgentRef = useRef<() => void>(() => openNewSession());

  const [settingsMachineId, setSettingsMachineId] = useState<string | undefined>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsPage, setSettingsPage] = useState<string | null>(null);
  const [activityExceptionSeed, setActivityExceptionSeed] =
    useState<AssignmentExceptionSeed | null>(null);
  const [migrationDismissed, setMigrationDismissed] = useState(false);
  const [webPromptOpen, setWebPromptOpen] = useState(false);
  const [docState, dispatchDocs] = useReducer(docsReducer, initialDocs);
  // Latest docs for effects that must read them without re-firing on every docs change (the
  // closeSession view-state eviction sweep is keyed on the session set, not on docs).
  const docsRef = useRef(docState.docs);
  const closeRetiredTabs = useCallback(() => dispatchDocs({ type: 'closeRetiredLinks' }), []);
  docsRef.current = docState.docs;
  const [files, setFiles] = useState<Map<string, FileContentDTO>>(new Map());
  usePrunedFiles(files, setFiles, docState.docs);
  const [diffs, setDiffs] = useState<Map<string, FileDiffDTO>>(new Map());
  // Every re-read of an open diff tab goes through here (spec 2026-09-22-scoped-diff-tabs §3).
  const diffReadQueueRef = useRef<DiffReadQueue>(
    createDiffReadQueue((t) =>
      post({
        type: 'readDiff',
        path: t.path,
        ...(t.auto && { auto: true }),
        ...scopeDiffArgs(t.diffScope ?? 'all'),
      }),
    ),
  );
  const rereadOpenDiffs = useCallback((match: (doc: OpenDoc) => boolean) => {
    for (const t of diffReadTargets(docsRef.current, match))
      diffReadQueueRef.current.request({ ...t, auto: true });
  }, []);
  useEffect(() => {
    for (const t of diffReadTargets(docState.docs, (d) => !diffs.has(diffTabKey(d))))
      diffReadQueueRef.current.ensure(t);
  }, [docState.docs, diffs]);
  // Content outlives its tab only as a bounded cache; see content-cache.ts for what stays.
  const reviewDiffPins = useSyncExternalStore(subscribePinnedDiffs, getPinnedDiffs, getPinnedDiffs);
  // biome-ignore lint/correctness/useExhaustiveDependencies: diffs re-trigger it so a reply for a closed tab is pruned on arrival
  useEffect(() => {
    setDiffs((m) => pruneDiffs(m, docState.docs, reviewDiffPins));
  }, [docState.docs, diffs, reviewDiffPins]);
  // After the close dispatch, so releaseFileTab has already dropped the path's dirty/save state.
  useEffect(() => code?.syncOpenFileTabs(docState.docs), [code, docState.docs]);
  const filesRef = useRef(files);
  filesRef.current = files;
  // A file open in a tab may have changed on disk. The fileContent handler's dirty-buffer
  // protection still withholds clobbering an unsaved buffer.
  const rereadChanged = useStableCallback((path: string) => {
    post({ type: 'readFile', path, auto: true });
    // The guest re-fetches from disk, so the nonce — not doc.content — is the signal:
    // readFile truncates at MAX_BYTES (packages/workspace/files/file-service.ts:17), so two versions of a
    // large file sharing their first 2 MB, or a byte-identical rewrite, would produce
    // no change to compare.
    const changed = docStateRef.current.docs.find(
      (d) => d.kind === 'file' && d.path === path && isHtmlDocPath(d.path),
    );
    if (changed) {
      for (const g of tabGroupsOf(docStateRef.current, changed.id)) {
        bumpHtmlReload(tabStateKey(changed.id, g));
      }
    }
  });
  const [reconnectRereads] = useState(() => createReconnectRereads(rereadChanged));
  const openFilePaths = useStableCallback(() =>
    docsRef.current.flatMap((d) =>
      d.kind === 'file' && filesRef.current.has(d.path) ? [d.path] : [],
    ),
  );
  useEffect(() => {
    const offLost = subscribeMachineStatus((machine) =>
      reconnectRereads.lost(machine, openFilePaths()),
    );
    const offBack = subscribeMachineBack(reconnectRereads.back);
    return () => {
      offLost();
      offBack();
    };
  }, [reconnectRereads, openFilePaths]);
  const [palette, setPalette] = useState<{ initialQuery: string } | null>(null);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>();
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
  const [signingOut, setSigningOut] = useState(false);
  /** The person chose to sign out without saving. */
  const letTextGo = useRef(false);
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
  const openIncomingNotes = useStableCallback(() => {
    if (updateStatus?.version && updateStatus.releaseNotes?.trim()) {
      setReleaseNotesView({
        version: updateStatus.version,
        notes: updateStatus.releaseNotes,
        incoming: true,
      });
    }
  });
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
  const [movePicker, setMovePicker] = useState<{
    sessionId: string;
    at: { x: number; y: number };
  } | null>(null);
  const closeMovePicker = useCallback(() => setMovePicker(null), []);
  const [timedMessageFor, setTimedMessageFor] = useState<string | null>(null);
  const [workspacePermissions, setWorkspacePermissions] = useState<OpenPermissions | null>(null);
  const permissionsRevision = useRef(0);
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
    permissionsRevision.current += 1;
    setWorkspacePermissions({
      sessionId,
      stage,
      opener,
      revision: permissionsRevision.current,
    });
  };

  /** The palette acts on the ACTIVE session; the session bar, the card menu and the stale card name one. */
  const openTimedMessages = useStableCallback((sessionId?: string) => {
    const target = sessionId ?? activeId;
    if (!target) {
      pushToast({ message: 'Open a session first.', variant: 'error' });
      return;
    }
    setTimedMessageFor(target);
  });

  // see split-editor spec §4: a switch mid-drag abandons it (its source tab may never see dragend).
  // biome-ignore lint/correctness/useExhaustiveDependencies: the deps are the triggers, not inputs.
  useEffect(() => endTabDrag(), [activeId]);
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
  const dirtyClose = useDirtyClose({ saves: unsaved, rootOf, slot });
  const dirtyCloseRef = useRef(dirtyClose);
  dirtyCloseRef.current = dirtyClose;
  const sessionDirty = useCallback((ids: readonly string[]) => {
    const paths = new Set(sessionDirtyPaths(docsRef.current, ids, getDirtySnapshot()));
    const sessions = [
      ...sessionsRef.current.map((session) => ({
        id: session.id,
        running: session.status === 'running',
        roots: [session.home, ...session.roots],
      })),
    ];
    const retained = new Set(
      sessions
        .filter((session) => session.running && !ids.includes(session.id))
        .flatMap(({ roots }) => roots.map(documentRoot)),
    );
    for (const session of sessions) {
      if (!ids.includes(session.id)) continue;
      for (const root of session.roots)
        if (!retained.has(documentRoot(root))) for (const path of draftPaths(root)) paths.add(path);
    }
    return [...paths];
  }, []);
  const moveAgentRef = useRef<Dialogs['moveAgent']>(() => false);
  const dialogs = useMemo<Dialogs>(
    () => ({
      newAgent: ({ machine, space } = {}) =>
        setNewSession({
          ...(machine && machine !== networkStore.thisMachine && { machineId: machine }),
          ...(space && { space }),
        }),
      share: setSharing,
      moveAgent: (agent, to) => moveAgentRef.current(agent, to),
      endWithUnsavedText(session, end) {
        const paths = sessionDirty([session]);
        if (paths.length === 0) return false;
        void dirtyCloseRef.current
          .ask({ reason: 'agentStop', paths, running: 1, busy: 0 })
          .then(async (answer) => {
            if (answer === 'cancel') return;
            accessLoss.closing(session);
            if (!(await end())) accessLoss.settled(session);
          });
        return true;
      },
    }),
    [networkStore, sessionDirty, accessLoss],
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
  const [browserPickedAgent, setBrowserPickedAgent] = useState<string>();
  const attachTimeout = useRef<{ session: string; message: string } | null>(null);
  const [questionOf, setQuestionOf] = useState<string | null>(null);
  const selectAgent = useStableCallback((sessionId: string) => {
    if (!isDesktop) setBrowserPickedAgent(sessionId);
    showSession(sessionId);
    setActiveId(sessionId);
  });
  // An agent coming back by itself never pulls the person out of Dashboard.
  const reselectAgent = useStableCallback((sessionId: string) => {
    if (editorShown()) selectAgent(sessionId);
    else setActiveId(sessionId);
  });
  /** A clicked notice: its agent, and what that agent asks if the notice told of a question. */
  const openNoticed = useStableCallback((sessionId: string, showQuestion: boolean) => {
    // An agent elsewhere has to be asked for; selecting it alone would not fetch it.
    if (split(sessionId).machine === null) selectAgent(sessionId);
    else appNavigation.navigation.go({ view: 'editor', session: sessionId });
    setQuestionOf(showQuestion ? sessionId : null);
  });
  const accessRequestCount = useRef(0);
  const needsYouCount = useRef(0);
  const [quitLocked, setQuitLocked] = useState(false);
  const flushTabsRef = useRef(() => {});
  const responder = useMemo(
    () =>
      createQuitResponder({
        post,
        autoSaveMode: () => settingsRef.current.autoSave,
        flushPending: () => {
          flushMarks();
          flushSettings();
          flushTabsRef.current();
        },
        saves: savesBeforeQuit,
        dirtyPaths: () => [...getDirtySnapshot()],
        askDirty: (req) => dirtyCloseRef.current.ask(req),
        accessRequests: () => accessRequestCount.current,
        needsYou: () => needsYouCount.current,
        askSessions: ({ reason, running, busy, accessRequests, needsYou, onShown, signal }) =>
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
                accessRequests,
                needsYou,
              }),
            });
          }),
        focusDialog: focusOpenModal,
        setLocked: setQuitLocked,
        wait: (ms) => new Promise((r) => setTimeout(r, ms)),
        log: (message) => log.warn('quit', 'quit delayed', { detail: message }),
      }),
    [slot, flushSettings],
  );

  // ---- App-level undo/redo for file-explorer operations ----
  const [fsCan, setFsCan] = useState({ undo: false, redo: false });

  // Subscribe to the shared dirty set so we can check dirty state on tab close.
  const dirtySet = useSyncExternalStore(subscribeDirty, getDirtySnapshot, getDirtySnapshot);

  // Panel visibility is persisted LAYOUT state (mirrors panel order/widths), so a
  // hidden panel stays hidden across reloads. The center column is flex, so
  // filtering a hidden region out of `visibleOrder` reflows the center wider.
  const sidebarCollapsed = settings.sidebarCollapsed;
  const explorerCollapsed = settings.explorerCollapsed;
  const toggleSidebar = useStableCallback((opener?: HTMLElement) => {
    if (!compactEditor.narrow) return update({ sidebarCollapsed: !settings.sidebarCollapsed });
    if (drawer === 'sessions') compactEditor.drawers.close();
    else {
      showView('editor');
      compactEditor.drawers.open('sessions', opener);
    }
  });
  // Set once useReviewModeLayout runs, far below (needs rightPaneRef/reviewMode); reached via a
  // ref so this declaration doesn't have to move past everything that already closes over it.
  const userToggledExplorerRef = useRef<() => void>(() => {});
  const toggleExplorer = useStableCallback(() => {
    if (compactEditor.narrow) {
      if (drawer === 'explorer') compactEditor.drawers.close();
      else {
        showView('editor');
        compactEditor.drawers.open('explorer');
      }
      return;
    }
    userToggledExplorerRef.current();
    update({ explorerCollapsed: !settings.explorerCollapsed });
  });
  const togglePanel = useCallback(
    (panel: HideablePanel) => (panel === 'sessions' ? toggleSidebar() : toggleExplorer()),
    [toggleSidebar, toggleExplorer],
  );

  useEffect(() => {
    const mergeState = createStateMerger<StateMsg>(!!window.agentDeck);
    return subscribe((msg, machine = null) => {
      if (msg.type === 'state') {
        setState(mergeState(msg, machine));
        if (!machine) hydrate(msg.settings);
      } else if (msg.type === 'win:list') setWinList(msg.windows);
      else if (msg.type === 'window:sidebarInit')
        applySidebarUi({ kind: 'init', ui: parseSidebarUi(msg.sidebarUi) });
      else if (msg.type === 'repoDelta') {
        setSnapshots((prev) => applyRepoDelta(prev, msg, visibleIdsRef.current));
      } else if (msg.type === 'fileContent') {
        if (msg.requestId !== undefined) return;
        if (!isNewestRead(msg)) {
          if (droppedForSave(msg.doc.path))
            post({ type: 'readFile', path: msg.doc.path, auto: true });
          return;
        }
        // K3 dirty-buffer protection: a fresh disk read must NOT replace the map entry
        // for a path whose Monaco buffer is dirty — CodeViewer's seed effect is keyed on
        // `doc.content`, so re-seeding would destroy the user's unsaved edits. A clean
        // path picks up the fresh content. See file-freshness.ts.
        const path = msg.doc.path;
        if (shouldReplaceContent(path, getDirtySnapshot().has(path))) {
          setFiles((m) => new Map(m).set(path, msg.doc));
        }
      } else if (msg.type === 'fileDiff') {
        // Read ahead: prewarm/read-ahead.ts takes it.
        if (msg.maxBytes !== undefined) return;
        const key = diffKey(msg.doc.path, scopeFromDiffArgs(msg));
        setDiffs((m) => setNewest(m, key, msg.doc));
        diffReadQueueRef.current.settle(key);
      } else if (msg.type === 'searchResults') {
        setCorpus((c) => acceptSearchResults(c, msg, presentFolders(activeRef.current)));
      } else if (msg.type === 'projectFiles' && !msg.error) {
        // Content to the language worker as extraLibs — NOT a Monaco model per project file
        // (that loop was what made opening a file janky). See packages/client/language-tools/ts-project.ts.
        for (const path of msg.removed ?? [])
          editing
            .now()
            ?.forgetIndexedPath(path, (p) =>
              docStateRef.current.docs.some(
                (d) => d.kind === 'file' && pathBelow(d.path, p) === '',
              ),
            );
        editing.now()?.applyProjectFiles(msg);
      } else if (msg.type === 'session:attachTimedOut') {
        attachTimeout.current = { session: msg.sessionId, message: msg.message };
      } else if (msg.type === 'error') {
        // A host-side failure (e.g. a failed `.conduit/` save) must be VISIBLE, not
        // silently dropped (ADR §5), so the user never "thinks it saved and didn't."
        // Not the message: it can be an error's text.
        log.info('renderer', 'host error');
        showConfirm({
          title: 'Something went wrong',
          message: msg.message,
          confirmLabel: 'Dismiss',
          hideCancel: true,
          onConfirm: () => {},
        });
      } else if (msg.type === 'activateSession') {
        // Host requests the renderer to bring a session into focus — e.g. after the
        // user clicks an OS notification for a backgrounded session (T1A).
        openNoticed(msg.sessionId, msg.showQuestion === true);
      } else if (msg.type === 'showNeedsYou') {
        setNeedsFocus(msg.requestId ? { id: msg.requestId } : undefined);
        setNeedsOpen(true);
      } else if (msg.type === 'suppressAutoSwitch') {
        // Sent before the state post that introduces the session, so the autoSwitch effect sees
        // the id when that session first appears (control-tools spec §3.1, focus).
        suppressedAutoSwitchRef.current.add(msg.sessionId);
      } else if (msg.type === 'restoreDocs') {
        // editor-tabs-persist: buffer the persisted tabs and apply once this window's sessions
        // are known (see applyRestore).
        restoreGateRef.current.answer(msg.docs);
        applyRestoreRef.current();
      } else if (msg.type === 'osOpen:picker') {
        setOsOpenPicker(msg.picker);
      } else if (msg.type === 'openFileInEditor') {
        // OS "Open with Conduit" or an MCP open_file: enqueue the open; the flush effect opens it
        // once the target session is present in state (it may have just been created host-side).
        pendingOsOpensRef.current.push(msg);
        flushOsOpensRef.current();
      } else if (msg.type === 'fileChanged') {
        rereadChanged(msg.path);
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
        if (msg.state.state === 'connected') reconnectRereads.back(null);
        else reconnectRereads.lost(null, openFilePaths());
      } else if (msg.type === 'serverSettings:result') {
        settleServerPatch(msg.requestId, msg.ok, msg.settings);
      } else if (msg.type === 'quitAborted') {
        responder.onQuitAborted(msg.requestId);
      }
    });
  }, [
    hydrate,
    showConfirm,
    responder,
    settleServerPatch,
    applySidebarUi,
    openNoticed,
    rereadChanged,
    reconnectRereads,
    openFilePaths,
  ]);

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
    return onFileSaved((path, content, hash) => {
      setFiles((m) => {
        const existing = m.get(path);
        if (!existing) return m;
        return new Map(m).set(path, {
          ...existing,
          content,
          ...(hash === undefined ? {} : { hash }),
        });
      });
    });
  }, []);

  useEffect(
    () => code?.fileSaves.configure({ mode: settings.autoSave, delayMs: settings.autoSaveDelay }),
    [code, settings.autoSave, settings.autoSaveDelay],
  );

  useEffect(() => {
    const onBlur = () => {
      void editing.now()?.fileSaves.flushAll('windowBlur');
    };
    window.addEventListener('blur', onBlur);
    return () => window.removeEventListener('blur', onBlur);
  }, []);

  const meRef = useRef<string>(undefined);
  if (directory) meRef.current = directory.me;
  // A browser has no Editor without an account, so the sign-in page takes this one's place.
  useEffect(
    () => () => {
      if (networkStore.status() !== 'signed-out' || letTextGo.current || !meRef.current) return;
      const texts = editing.now()?.fileSaves.unsavedTexts() ?? [];
      keepText(
        meRef.current,
        texts.flatMap((file) => {
          const owner = docsRef.current.find((d) => d.kind === 'file' && d.path === file.path);
          return owner ? [{ ...file, session: owner.sessionId }] : [];
        }),
      );
      for (const { path } of texts) releaseFileTab(path);
    },
    [networkStore],
  );
  const signedIn = directory !== null;
  useEffect(() => {
    let was = networkStore.status();
    return networkStore.subscribe(() => {
      const before = was;
      was = networkStore.status();
      // Only the change: a computer that never signed in keeps what it holds.
      if (was === 'signed-out' && before !== 'signed-out') terminalControl.forgetAllUnsent();
    });
  }, [networkStore]);
  useEffect(
    () =>
      networkStore.subscribe(() => {
        if (networkStore.status() !== 'signed-out') return;
        void import('./messages/compose-drafts').then(
          ({ forgetComposeDrafts, forgetPersonMailReceipts }) => {
            forgetComposeDrafts();
            if (meRef.current) forgetPersonMailReceipts(meRef.current);
          },
        );
      }),
    [networkStore],
  );
  // Desktop stays open across a sign-out, and what was let go then says nothing about later text.
  useEffect(() => {
    if (signedIn) letTextGo.current = false;
  }, [signedIn]);

  // Best-effort save-all on unload: a browser also asks the person, and under Electron it is the
  // backstop for every path where the close guard gives up. Only a Don't Save answer skips it
  // (dirty-quit-guard spec D2, B3).
  useEffect(() => {
    const onUnload = (event: BeforeUnloadEvent) => {
      if (letTextGo.current || (isHosted && responder.discarded())) return;
      const dirty = getDirtySnapshot();
      if (dirty.size === 0) return;
      void saveAllDirtyDocs(dirty);
      // A save to another machine can't finish while the page goes, so the browser asks first.
      if (!isDesktop) event.preventDefault();
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [responder]);

  // Files ask by themselves; a message or a name on its way has only its field.
  useEffect(() => {
    if (isDesktop) return;
    const typed = watchTypedText();
    const onUnload = (event: BeforeUnloadEvent) => {
      if (typed.waiting()) event.preventDefault();
    };
    window.addEventListener('beforeunload', onUnload);
    return () => {
      typed.stop();
      window.removeEventListener('beforeunload', onUnload);
    };
  }, []);

  const [restoredAgents, setRestoredAgents] = useState<readonly string[]>([]);
  const sessionsLoaded = state?.sessionsLoaded === true;
  const marks = useOverlay();
  const hostSessions: Session[] = useMemo(() => {
    const all = markedSessions(state?.sessions ?? [], marks);
    if (!restoredAgents.length) return all;
    const positions = new Map(restoredAgents.map((id, index) => [id, index]));
    return [...all].sort(
      (a, b) => (positions.get(a.id) ?? Infinity) - (positions.get(b.id) ?? Infinity),
    );
  }, [state, restoredAgents, marks]);
  const mcp = useConduitMcp();
  // Snooze is applied here, above everything that reads a session's attention state, so the
  // rail and the topbar's aggregate chip can never disagree about who is waiting (D16).
  const {
    sessions,
    snooze,
    snoozed,
    here: snoozedHere,
  } = useSnooze(hostSessions, mcp.state?.quiet);
  useQuestionOf(questionOf, setQuestionOf, activeId, mcp.state);
  const policyNotice = mcp.state?.policy;
  const PermissionStoreNotice = useOnDemand(
    permissionStoreNotice,
    !!(policyNotice?.saveError || policyNotice?.backupWarning || policyNotice?.readOnly),
  );
  const reachable = networkStatus === 'online' ? directory : null;
  const waitingElsewhere = useMemo(
    () => waitingMachines(reachable, networkStore.thisMachine),
    [reachable, networkStore],
  );
  const askingElsewhere = useMemo(
    () =>
      myAgents(reachable, networkStore.thisMachine).filter((a) => a.needsYou || a.questions > 0),
    [reachable, networkStore],
  );
  const [needsOpen, setNeedsOpen] = useState(false);
  const needs = useNeedsYou(
    mcp,
    useSettingsMachines(),
    waitingElsewhere,
    askingElsewhere.map((a) => `${a.key}:${a.questions}`).join(),
    { open: needsOpen, asking: askingElsewhere.map((a) => a.machine).join() },
  );
  const accessRequests = useAccessRequests(directory !== null);
  const incomingAccess = accessRequests.value?.filter(({ from }) => from !== directory?.me);
  const libraryApprovals = useSyncExternalStore(
    networkStore.subscribe,
    networkStore.libraryApprovals ?? noLibraryApprovals,
  );
  accessRequestCount.current = incomingAccess?.length ?? 0;
  useEffect(
    () =>
      subscribeAccessAnswers(({ on, allowed }) => {
        const current = networkStore.directory();
        if (!current) return;
        const resource = shareNameOf(current, on);
        const name = current.people.find(({ id }) => id === resource?.owner)?.name;
        pushToast({
          message: `${name ?? 'The owner'} ${allowed ? 'allowed' : 'declined'} your access request.`,
          variant: 'info',
        });
      }),
    [networkStore],
  );
  const [needsFocus, setNeedsFocus] = useState<{ id: string }>();
  // A phone has no room for two terminals.
  const shownSplitId = windowSize === 'phone' ? null : splitId;
  // Once for the whole app: every dialog and field reads the one height it publishes.
  usePhoneViewport(windowSize !== 'full');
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
      tab: SettingsTab | undefined,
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
      if (opts?.machineId) personAsks(opts.machineId);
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

  /** The Agents page of the machine a session runs on, at that session. */
  const openAgentSettings = (sessionId: string) => {
    openSettingsAt('mcp', undefined, { mcpTab: 'agents', ...settingsOf(sessionId) });
  };

  /** Conduit is set up per machine, so for an agent it opens on the one that agent runs on. */
  const openSetUp = (cli: AgentCli | undefined, sessionId: string) => {
    openSettingsAt('mcp', cli, { machineId: settingsOf(sessionId).machineId });
  };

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
      const machineId = scope.sessionId && settingsOf(scope.sessionId).machineId;
      openSettingsAt('mcp', undefined, { mcpTab: 'activity', machineId });
    },
    [openSettingsAt],
  );
  const { refusalsBySession, openRefusal } = usePermissionRefusals(hostSessions, openActivity);
  const [machinePolicies, setMachinePolicies] = useState<MachinePolicies>(new Map());
  const policyOf = (sessionId: string) =>
    sessionPolicy(sessionId, mcp.state?.policy, machinePolicies);
  const hasPermissions = (sessionId: string) =>
    canOpenSessionPermissions(sessionId, hostSessions, policyOf(sessionId)?.sessions);
  // The row menu can outlive a policy change; its Permissions submenu reads the live one.
  const permissionsRef = useRef({ policyOf, hasPermissions });
  permissionsRef.current = { policyOf, hasPermissions };
  const serverStateRef = useRef(serverState.state);
  serverStateRef.current = serverState.state;
  const asks = useAsks();
  const agents: AgentDefinition[] = state?.agents ?? [];

  const permissionsOpen =
    workspacePermissions !== null &&
    !settingsOpen &&
    hasPermissions(workspacePermissions.sessionId);
  useEffect(() => {
    if (workspacePermissions && !permissionsOpen) closeWorkspacePermissions();
  }, [workspacePermissions, permissionsOpen, closeWorkspacePermissions]);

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
          killSession(s.id);
        } else if (action === 'warn' && sessionDirty([s.id]).length > 0) {
          guardSessionRemoval([s.id], 'sessionClose', () => killSession(s.id), {
            exitedSession: s.name,
          });
        } else if (action === 'warn') {
          showConfirm({
            title: 'Terminal exited',
            message: `"${s.name}" exited and has open editor tabs. Close the session and its tabs?`,
            confirmLabel: 'Close session',
            danger: true,
            onConfirm: () => killSession(s.id),
          });
        }
      }
    }
    prevStatusRef.current = new Map(sessions.map((s) => [s.id, s.status]));
  }, [sessions, docState.docs, showConfirm, sessionDirty, guardSessionRemoval, killSession]);

  // Relaunch all sessions that are currently stale (manual trigger — also used by
  // the "Relaunch all stale" command palette entry).
  const relaunchAllStale = useStableCallback(() => {
    const targets = relaunchableSessionIds(sessions);
    for (const id of targets) {
      post({ type: 'relaunch', id });
    }
  });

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
  const runInPane = useStableCallback(
    (tab: RightPaneTab, action: (pane: RightPaneHandle) => void, open: boolean) => {
      paneQueue.push(action);
      setPaneQueueSeq((n) => n + 1);
      if (phoneSurface) {
        if (open && activeId)
          appNavigation.navigation.go({ view: 'editor', session: activeId, phone: tab });
        return;
      }
      if (compactEditor.narrow) {
        setRightTab(tab);
        if (open) compactEditor.drawers.open('explorer');
        return;
      }
      const cur = settingsRef.current;
      const next = rightPanelTransition(
        { open: !cur.explorerCollapsed, view: tab, remembered: cur.rightPaneTab },
        { kind: 'imperative', view: tab, open },
      );
      setRightTab(next.view);
      if (next.open === cur.explorerCollapsed) update({ explorerCollapsed: !next.open });
    },
  );
  // Open global search: ensure the Explorer panel is visible, then focus the Search tab.
  const openGlobalSearch = useCallback(
    (seed?: string, toggles?: SearchPaneToggles) =>
      runInPane('files', (pane) => pane.openSearch(seed, toggles), true),
    [runInPane],
  );
  // The Messages tab lives in the Explorer panel: it opens first, as openGlobalSearch does.
  const openMessages = useStableCallback(
    (filterHandle: Handle | null, threadId?: string, to?: Handle) =>
      runInPane(
        'messages',
        (pane) => {
          setMessagesScope({ kind: 'route', handle: filterHandle, owner: docOwnerId });
          pane.showMessages(threadId ?? null, to);
        },
        true,
      ),
  );

  // Declared ahead of every producer so each can record; the deps are assigned once `applyNav`
  // exists (the closeDocRef precedent).
  const editorHistoryRef = useRef<EditorHistory>({
    currentDoc: () => null,
    isLive: () => false,
    isOnScreen: () => false,
    apply: async () => 'dead',
    hasSession: () => false,
    attachSession: async () => false,
    openSession: () => {},
    openSettings: () => {},
  });
  const [arrival] = useState(() =>
    createAgentArrival({
      has: (id) => editorHistoryRef.current.hasSession(id),
      attach: (id) => attachSession(id, 'person'),
      say: (id) => {
        const toast = pushToast({
          message: CHROME_STR.agentLoading(agentNameRef.current(id)),
          variant: 'info',
          durationMs: 0,
        });
        return () => dismissToast(toast);
      },
    }),
  );
  const agentNameRef = useRef((_id: string): string | undefined => undefined);
  agentNameRef.current = (id) => {
    const at = split(id);
    return directory?.sessions.find(
      (one) => one.session === at.id && one.machine === (at.machine ?? networkStore.thisMachine),
    )?.title;
  };
  const appNavigation = useAppNavigation(
    networkStore,
    activeId ?? null,
    editorHistoryRef,
    isDesktop ? 'editor' : 'dashboard',
    windowSize === 'phone',
    !isDesktop,
  );
  const compactEditor = useCompactEditor(windowSize, appNavigation);
  const {
    surface: phoneSurface,
    tab: phoneTab,
    page: phonePage,
    explorer: phoneExplorer,
  } = compactEditor;
  const narrow = compactEditor.narrow;
  const { drawer } = compactEditor.drawers;
  const explorerOpen = narrow ? drawer === 'explorer' : !settings.explorerCollapsed;
  // Child effects adopt their tab and handles before a queued pane action lands.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the deps are the drain triggers.
  useEffect(() => {
    paneQueue.drain(rightPaneRef.current, !!phoneExplorer || explorerOpen);
  }, [paneQueueSeq, explorerOpen, phoneExplorer]);
  // What a person opens into Editor brings it forward; what an agent opens there never does.
  const { view, editorShown, showSession, recordNav, recordJump, show: showView } = appNavigation;
  const { back: goBack, forward: goForward } = appNavigation.navigation;
  useEffect(
    () => rememberWith(() => keepReturnPlace(appNavigation.navigation.place)),
    [appNavigation.navigation],
  );
  // Desktop draws the Editor behind Dashboard from the start; a browser once a person goes there.
  const [editorOpened, setEditorOpened] = useState(hasEverything);
  if (!editorOpened && view === 'editor' && appNavigation.settled) setEditorOpened(true);
  const dashboardStands = view === 'dashboard' && directory !== null;
  useEffect(() => (dashboardStands ? whenIdle(prefetchEditor) : undefined), [dashboardStands]);

  const changePhoneTab = useStableCallback((tab: PhoneTab) => {
    if (phoneSurface && activeId)
      appNavigation.navigation.go({ view: 'editor', session: activeId, phone: tab });
  });

  // R5.5: open the Review-changes view as a singleton editor tab (not a center-view
  // overlay). Open/activate the review doc. Opening it again just re-activates the one tab.
  // `openReviewTab` stays argument-less: it is wired straight to onClick in several places,
  // where an extra parameter would be handed a MouseEvent.
  // Session-explicit: an MCP open names its caller, which may not be the shown session; only an
  // open into the shown session navigates.
  // A Review already on screen doesn't remount when reopened, so it only takes focus when newly
  // shown — what its own mount focus once did.
  const reviewShownIn = useCallback(
    (sessionId: string, g: GroupIndex) =>
      showsDoc(docStateRef.current, activeIdRef.current ?? null, sessionId, g, REVIEW_DOC_ID),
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
      if (!background && sessionId === shown && (byUser || editorShown())) {
        recordNav({ sessionId, doc: { kind: 'review', path: REVIEW_DOC_PATH } });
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
    [recordNav, reviewShownIn, editorShown],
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
    (
      sessionId: string,
      repoRoot?: string,
      reveal?: CommitNode,
      group?: GroupIndex,
      byUser = true,
    ) => {
      const shown = activeIdRef.current ?? '';
      if (sessionId === shown && (byUser || editorShown())) {
        recordNav({ sessionId, doc: { kind: 'git-history', path: GIT_HISTORY_DOC_PATH } });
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
    [recordNav, editorShown],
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
      kind: DocKind,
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
  // a just-created-session open is never dropped (open-after-ready). See apps/desktop/main/main.ts.
  const pendingOsOpensRef = useRef<FileOpenRequest[]>([]);

  // editor-tabs-persist: the first `restoreDocs` payload, buffered until this window's
  // sessions land (so owner sessionIds resolve). `applyRestoreRef`
  // lets the message handler trigger the apply without depending on the (sessions-keyed) callback.
  const restoreGateRef = useRef(createRestoreGate());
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
   *  rather than xterm, as a click on that button does. 'strip' is a close by key on a tab: the
   *  strip focuses a neighbour itself while it has one. */
  const closeTabsByUser = useCallback(
    async (
      ids: readonly string[],
      group: GroupIndex,
      terminalLanding: 'xterm' | 'button' | 'strip' = 'xterm',
    ) => {
      const sessionId = docStateRef.current.docs.find((d) => d.id === ids[0])?.sessionId;
      if (sessionId === undefined) return false;
      const gone: string[] = [];
      for (const id of [...ids].reverse()) {
        if (!(await closeTabRef.current(id, group))) continue;
        gone.push(id);
      }
      if (gone.length === 0) return false;
      // Whether or not the closes have rendered yet, this is the state after them: the reducer
      // ignores a close whose tab is already gone.
      const after = layoutOf(
        gone.reduce((s, id) => docsReducer(s, { type: 'close', id, group }), docStateRef.current),
        sessionId,
      );
      const g = after.groups[group - 1] ? group : 1;
      const next = after.groups[g - 1]?.active ?? null;
      if (terminalLanding === 'strip' && after.groups[group - 1]?.tabs.length) return true;
      if (next === null && terminalLanding !== 'xterm') {
        requestDocFocus(terminalTabFocusKey(sessionId));
      } else {
        focusView(sessionId, g, next);
      }
      return true;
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
      what: Parameters<typeof MCP_FIRST.opened>[1],
      opened: (d: OpenDoc) => boolean,
      open: (group: GroupIndex) => void,
    ) => {
      const panes =
        sessionId === activeIdRef.current
          ? Array.from(document.querySelectorAll('.centerpane'))
          : [];
      const landed = runToolOpen(() => docStateRef.current, sessionId, panes, opened, open);
      if (landed === null) return;
      focusView(sessionId, landed.group, landed.id);
      const handle =
        mcpSessionsRef.current?.[sessionId]?.handle ??
        sessionsRef.current.find((s) => s.id === sessionId)?.name;
      announceToolOpen(MCP_FIRST.opened(handle, what));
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
          `Timed message scheduled${e.schedule.message ? `: ${e.schedule.message}` : ''}, in ${formatDuration(e.schedule.nextAt - Date.now())}`,
        );
        return;
      }
      if (e.kind === 'autoArmed') {
        const when = timeFmt.format(new Date(e.schedule.nextAt));
        pushToast({
          message: `Scheduled: ${e.schedule.message} at ${when}`,
          variant: 'info',
          action: { label: 'Undo', run: () => cancelTimedMessage(e.schedule.id) },
        });
        // The one thing here that happens without the user asking, so it says it was automatic
        // and that Undo exists (§10).
        announce(`Automatically scheduled: ${e.schedule.message} at ${when}. Undo available.`);
        return;
      }
      if (e.kind === 'cancelled') {
        announce(
          e.schedule.message
            ? `Timed message cancelled — ${e.schedule.message}`
            : 'Timed message cancelled',
        );
        return;
      }
      if (e.kind === 'waiting') {
        announce(`Timed message waiting — ${nameOf(e.schedule.sessionId)} isn't running`);
        return;
      }
      // A fire. `e.schedule` is the PRE-fire record (the host broadcasts timer:fired before
      // timer:state), so its nextAt is the time this was scheduled for.
      const name = nameOf(e.fire.sessionId);
      const text = e.schedule?.message || 'the message';
      const lateBy = e.schedule ? formatDuration(e.fire.at - e.schedule.nextAt) : '';
      if (e.fire.reason === 'accessUnavailable') {
        const message = `Timed message to ${name} missed (couldn't check access).`;
        pushToast({ message, variant: 'error' });
        announce(message);
        return;
      }
      if (e.fire.reason === 'accessEnded') {
        const message = `Timed message to ${name} skipped because ${e.schedule?.setterName ?? 'the sender'} lost access.`;
        pushToast({ message, variant: 'error' });
        announce(message);
        return;
      }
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
    showView('editor');
    if (id === state.activeId) focusView(sessionId, group, id);
    else activateDocByUser(id, sessionId, group);
    return true;
  }, [activateDocByUser, showView]);

  const switchView = useCallback(() => {
    showView(editorShown() ? 'dashboard' : 'editor');
  }, [showView, editorShown]);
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
    // A custom history binding can reach the app even while an editor has focus.
    const runHistory = (command: 'undo' | 'redo', explorer: () => void) =>
      runHistoryCommand(command, {
        focused: document.activeElement,
        editors: editing.now()?.monacoEditor.getEditors() ?? [],
        explorer,
      });
    return {
      openSearch: () => setPalette({ initialQuery: '' }),
      openCommands: () => setPalette({ initialQuery: '>' }),
      // Alt+Left/Right parity for the mouse thumb buttons; guarded against modal surfaces
      // inside navBack/navForward (the keydown form-field guard alone misses non-input modals).
      navBack: () => navBackRef.current(),
      navForward: () => navForwardRef.current(),
      openSoonestRequest: () => openSoonestRequestRef.current(),
      openReview: openReviewTab,
      openGitHistory: () => openGitHistoryTab(),
      openEditor: () => showView('editor'),
      switchView,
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
      openSettings: () => openSettingsAt(undefined),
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
      // Stable refs keep the later file handlers available as a fallback.
      undo: () => runHistory('undo', () => doUndoRef.current()),
      redo: () => runHistory('redo', () => doRedoRef.current()),
      closeTab: () =>
        closeTabOrWindow({
          activeId: editorShown() ? docStateRef.current.activeId : null,
          mac: isMac,
          dismissOverlay: dismissTopOverlay,
          dialogOpen: isMac && isDialogEntry(document.activeElement),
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
          showView('editor');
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
    editorShown,
    showView,
    switchView,
  ]);
  const behindDialog = useRef<(action: string) => boolean>(() => false);
  behindDialog.current = (action) =>
    waitsForDialog(action, {
      stack: getOverlays(),
      mac: isMac,
    });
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
        if (!editorShown() && EDITOR_ONLY_ACTIONS.has(action.id)) continue;
        if (behindDialog.current(action.id)) continue;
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
      dispatch(e, { inTerminal: false, ...shortcutFocusContext(target) });
    };
    window.addEventListener('keydown', onKeyCapture, true);
    window.addEventListener('keydown', onKeyBubble, false);
    return () => {
      window.removeEventListener('keydown', onKeyCapture, true);
      window.removeEventListener('keydown', onKeyBubble, false);
    };
  }, [actionMap, activateDocByUser, editorShown]);

  // Keep a valid active session selected, and keep the center view coherent with
  // the session count. Closing the last session must land on the same initial
  // start state as a fresh launch (empty editor), so when the count hits zero we
  // clear the active id.
  const standInRef = useRef<string>(undefined);
  useEffect(() => {
    const lost = activeId !== undefined && !sessions.some((s) => s.id === activeId);
    const standby = lost ? keepActiveSession(sessions, undefined) : undefined;
    if (lost && !accessLoss.isClosing(activeId) && standby) {
      standInRef.current = standby;
      holdKeyboard();
    } else if (activeId !== standInRef.current) {
      standInRef.current = undefined;
      releaseKeyboard();
    }
    if (sessions.length === 0) {
      setActiveId(undefined);
    } else if (!activeId || lost) {
      // Functional: a removal and an add can land in one state, and the auto-switch to the added
      // session may already have set the id in this render; only replace an id that's gone.
      setActiveId((cur) => keepActiveSession(sessions, cur));
    }
  }, [sessions, activeId, accessLoss]);

  useKeptText({
    directory,
    sessions,
    open: ({ path, session }) =>
      dispatchDocs({
        type: 'open',
        kind: 'file',
        path,
        sessionId: session,
        mode: 'permanent',
        shown: activeIdRef.current,
      }),
    isOpen: (path) => docsRef.current.some((d) => d.kind === 'file' && d.path === path),
    show: (doc) => setFiles((m) => new Map(m).set(doc.path, doc)),
  });

  // When a session is removed, close the editors/docs it owned so they don't
  // orphan onto another session (close session B → B's tabs go, A's untouched).
  const prevSessionIdsRef = useRef(new Set<string>());
  const awayDrafts = useRef(new Map<string, Session | undefined>());
  const workbenchSession = useStableCallback((id: string) =>
    hostSessions.find((session) => session.id === id),
  );
  const [returningDrafts] = useState(
    () =>
      new Map<
        string,
        {
          session: string;
          controller: AbortController;
        }
      >(),
  );
  useEffect(
    () =>
      subscribeMachineStatus((machine, status) => {
        const dirty = getDirtySnapshot();
        for (const doc of docsRef.current) {
          if (
            doc.kind !== 'file' ||
            split(doc.sessionId).machine !== machine ||
            !dirty.has(doc.path)
          )
            continue;
          returningDrafts.get(doc.path)?.controller.abort();
          returningDrafts.delete(doc.path);
          if (status === 'offline' && !awayDrafts.current.has(doc.path))
            awayDrafts.current.set(doc.path, workbenchSession(doc.sessionId));
        }
      }),
    [workbenchSession, returningDrafts],
  );
  useEffect(
    () => () => {
      for (const { controller } of returningDrafts.values()) controller.abort();
      returningDrafts.clear();
    },
    [returningDrafts],
  );
  useEffect(() => {
    const current = new Map(hostSessions.map((session) => [session.id, session]));
    const previous = prevSessionIdsRef.current;
    const departed = new Set([...previous].filter((id) => !current.has(id)));
    const reread = new Map<string, string>();
    const stillAway = new Map<string, Session | undefined>();
    const dirty = getDirtySnapshot();
    for (const doc of docsRef.current) {
      const id = doc.sessionId;
      if (!split(id).machine) continue;
      const phase = remoteTabState(id, directory, networkStatus);
      if ((networkStatus === 'signed-out' && meRef.current) || phase === 'gone') {
        departed.add(id);
      } else if (doc.kind === 'file' && dirty.has(doc.path)) {
        const session = current.get(id);
        const wasAway = awayDrafts.current.has(doc.path);
        const before = awayDrafts.current.get(doc.path);
        // A disconnected workbench can leave its old sessions on screen.
        if (!session || phase === 'waiting' || (wasAway && before === session)) {
          stillAway.set(doc.path, wasAway ? before : session);
        } else if (wasAway || !previous.has(id)) {
          reread.set(doc.path, id);
        }
      }
    }
    awayDrafts.current = stillAway;
    for (const [path, { session, controller }] of returningDrafts)
      if (!current.has(session) || departed.has(session) || stillAway.has(path)) {
        controller.abort();
        returningDrafts.delete(path);
      }
    const code = editing.now();
    if (code)
      for (const [path, session] of reread) {
        returningDrafts.get(path)?.controller.abort();
        const controller = new AbortController();
        returningDrafts.set(path, { session, controller });
        void code.checkReturningDraft(code.fileSaves, path, controller.signal).finally(() => {
          if (returningDrafts.get(path)?.controller === controller) returningDrafts.delete(path);
        });
      }
    for (const id of departed) {
      if (
        split(id).machine &&
        !accessLoss.isClosing(id) &&
        !(networkStatus === 'signed-out' && meRef.current) &&
        remoteTabState(id, directory, networkStatus) !== 'gone'
      )
        continue;
      terminalControl.forgetUnsent(id);
      for (const d of docsRef.current) {
        if (d.sessionId !== id) continue;
        dropTabState(d, 1);
        dropTabState(d, 2);
      }
      const paths = filePathsClosedWithSession(docsRef.current, id);
      // What was unsaved there was asked about before.
      const letGo = accessLoss.settled(id) || letTextGo.current;
      if (split(id).machine !== null && !letGo && meRef.current)
        keepText(
          meRef.current,
          (editing.now()?.fileSaves.unsavedTexts() ?? [])
            .filter(({ path }) => paths.includes(path))
            .map((file) => ({ ...file, session: id })),
        );
      for (const path of paths) releaseFileTab(path);
      dispatchDocs({ type: 'closeSession', sessionId: id });
    }
    prevSessionIdsRef.current = new Set(current.keys());
  }, [hostSessions, accessLoss, directory, networkStatus, returningDrafts]);

  useEffect(() => {
    if (!sessionsLoaded) return;
    ahead?.trees.list(sessions.flatMap(foldersOf));
    ahead?.diffs.list(sessions.map(({ id }) => id));
  }, [ahead, sessions, sessionsLoaded]);

  // Tell the host which sessions this window has on screen: it exempts them from
  // "needs you" and treats seeing one as acknowledgment. Sent even when empty, so a
  // closed/killed session stops being reported as visible. No-op in the browser
  // preview (the mock ignores it).
  useEffect(() => {
    const ids = view === 'editor' ? visibleSessionIds(activeId, shownSplitId) : [];
    visibleIdsRef.current = ids;
    post({ type: 'visible', ids });
  }, [view, activeId, shownSplitId]);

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

  // Editor tabs are scoped to their session: only the active session's docs are shown,
  // so you never see another session's editors. Switching sessions restores that
  // session's remembered view (its last active doc, or the Terminal).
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
  useSessionLoad(
    view === 'editor' ? active?.id : undefined,
    activeDoc?.kind === 'file' && planRootFromPath(activeDoc.path) === null
      ? fileLoad(activeDoc.path)
      : activeDoc?.kind === 'diff'
        ? diffLoad(activeDoc.path, scopeDiffArgs(activeDocScope ?? 'all'))
        : !activeDoc && active?.status === 'running'
          ? terminalLoad(active.id)
          : null,
  );
  // Keyed on primitives: the doc object is replaced on every dirty/title change.
  const activeTargetValue = useMemo(
    () =>
      activeTarget(
        activeDocKind !== undefined && activeDocPath !== undefined
          ? { kind: activeDocKind, path: activeDocPath, diffScope: activeDocScope }
          : null,
      ),
    [activeDocKind, activeDocPath, activeDocScope],
  );
  // see split-editor spec D6
  const reviewMode =
    groupActive(docState, activeId ?? '', 1) === REVIEW_DOC_ID ||
    groupActive(docState, activeId ?? '', 2) === REVIEW_DOC_ID;
  const reviewDocOpen = docState.docs.some((d) => d.kind === 'review');
  const wantsLines =
    reviewDocOpen ||
    phoneExplorer === 'changes' ||
    (rightTab === 'changes' && !settings.explorerCollapsed);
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
    reviewMode: reviewMode && !phoneSurface && !narrow,
    reviewDocOpen,
    explorerCollapsed: settings.explorerCollapsed,
    setExplorerCollapsed: setExplorerCollapsedSetting,
    showChanges: showChangesInPane,
  });
  userToggledExplorerRef.current = userToggledExplorer;

  // Header toggles (sidebar-agent-tree spec §7): an explicit pick is remembered, the active
  // view closes the panel. Review mode tracks either as a user toggle.
  const applyPanelEvent = useStableCallback((ev: RightPanelEvent, opener?: HTMLElement) => {
    const cur = settingsRef.current;
    const next = rightPanelTransition(
      { open: explorerOpen, view: rightTabRef.current, remembered: cur.rightPaneTab },
      ev,
    );
    setRightTab(next.view);
    if (narrow) {
      if (next.open) compactEditor.drawers.open('explorer', opener);
      else compactEditor.drawers.close();
      return;
    }
    if (next.userToggled) userToggledExplorerRef.current();
    if (next.open === cur.explorerCollapsed) update({ explorerCollapsed: !next.open });
    if (next.persist) update({ rightPaneTab: next.persist });
  });
  const openPanel = useCallback(
    (tab: RightPaneTab, remember: boolean) =>
      applyPanelEvent({ kind: 'open', view: tab, remember }),
    [applyPanelEvent],
  );
  const toggleRightView = useCallback(
    (tab: RightPaneTab, opener?: HTMLElement) => {
      if (editorShown()) applyPanelEvent({ kind: 'toggle', view: tab }, opener);
      else {
        showView('editor');
        applyPanelEvent({ kind: 'open', view: tab, remember: true }, opener);
      }
    },
    [applyPanelEvent, editorShown, showView],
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
  const focusedTerminalId =
    focusedHostId !== null && (focusedHostId === activeId || focusedHostId === shownSplitId)
      ? focusedHostId
      : null;
  const viewedTerminalId =
    windowLooking && view === 'editor' && layout.groups[0]?.activeDocId === null
      ? (focusedTerminalId ?? undefined)
      : undefined;
  const viewedTerminalIds = useMemo(
    () => new Set(viewedTerminalId === undefined ? [] : [viewedTerminalId]),
    [viewedTerminalId],
  );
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
  const projectsList = state?.projects;
  const listedAgents = useMemo(
    () =>
      markedSessions(
        directoryAgents(directory, networkStore.thisMachine, projectsList ?? []),
        marks,
      ),
    [directory, networkStore.thisMachine, projectsList, marks],
  );
  const sidebarAgents = useMemo(() => {
    const attached = new Set(treeSessions.map(({ id }) => id));
    return [...treeSessions, ...listedAgents.filter(({ id }) => !attached.has(id))];
  }, [treeSessions, listedAgents]);
  const nextAgentRuntime = useAgentRuntime({
    sessionsLoaded,
    sessions: sidebarAgents,
    askSessionIds,
    viewedTerminalIds,
  });
  // The Agents list's own "done", so an agent is never new there and seen in the bell.
  const finished = useMemo(
    () =>
      sidebarAgents.flatMap((s: AgentNode) => {
        const seen = nextAgentRuntime.seen[s.id] ?? Number.POSITIVE_INFINITY;
        if (agentOwnState(s, seen, askSessionIds.has(s.id)) !== 'done') return [];
        return [{ id: s.id, name: s.remote && `${s.name} on ${s.remote.machineName}` }];
      }),
    [sidebarAgents, nextAgentRuntime, askSessionIds],
  );
  useEffect(() => {
    const viewed = hostSessions.find((s) => s.id === viewedTerminalId);
    // `mcp.state` says when its machine can be told.
    if (viewed && mcp.state) seeAgent(viewed);
  }, [hostSessions, viewedTerminalId, mcp.state]);
  const needYou = useMemo(
    () =>
      needYouEntries(
        hostSessions,
        mcp.state?.attention ?? [],
        snoozedHere,
        Date.now(),
        asks,
        openRequests.map((r) => ({
          id: r.id,
          session: r.session,
          observedAttend: r.kind === 'attend' && r.source === 'observed',
        })),
        mcp.state?.quiet,
        finished,
      ),
    [hostSessions, mcp.state, snoozedHere, asks, openRequests, finished],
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
  const moveSessionToSpace: MoveSession = (sessionId, projectId, text) =>
    projectAnnouncer.moveSession(sessionId, projectId, text, showConfirm);
  const askWithheld = useWithheld({
    sessions,
    showConfirm,
  });
  moveAgentRef.current = ({ machine, session, title }, to) => {
    const here = machine === networkStore.thisMachine;
    const entry = networkStore.directory()?.machines.find(({ id }) => id === machine);
    // This computer's own list says whether its engine has the space yet. Another machine looks for itself.
    const copy = to && here ? state?.projects.find(({ space }) => space === to.id)?.id : null;
    if (copy === undefined || (!here && !(entry && 'online' in entry && entry.online)))
      return false;
    const target = to && !here ? { space: to.id } : copy;
    const text = { session: title, target: to?.name ?? SIDEBAR_STR.noSpace };
    moveSessionToSpace(qualify(here ? null : machine, session), target, text);
    return true;
  };
  const messagingSessionId = active?.id;
  const messagingBadge = messagingSessionId ? mcp.state?.sessions[messagingSessionId] : null;
  const selectedAgentHandle = messagingBadge?.handle ?? null;
  const messagesFilterHandle =
    messagesScope?.kind === 'route' && messagesScope.owner === docOwnerId
      ? messagesScope.handle
      : messagesScope && docOwnerId
        ? pickedFilter(selectedAgentHandle, hasMessagingState(split(docOwnerId).machine))
        : null;
  const shownAddress = activeId ? split(activeId) : undefined;
  const shownDevice = shownAddress?.machine
    ? sessionMachine(
        directory?.machines.find(({ id }) => id === shownAddress.machine),
        directory?.sessions.find(
          ({ machine, session }) => machine === shownAddress.machine && session === shownAddress.id,
        ),
      )
    : undefined;
  const shownMachine =
    shownDevice?.name ?? (isDesktop && !shownAddress?.machine ? CHROME_STR.machine : null);
  const statusModel = useMemo(
    () =>
      buildStatusBarModel({
        sessions,
        activeId,
        machine: shownMachine,
        entries: needYou,
        waitingUntil: openRequests.find((r) => r.waitingUntil !== null)?.waitingUntil ?? null,
      }),
    [sessions, activeId, shownMachine, needYou, openRequests],
  );
  useEffect(() => {
    if (!sessionsLoaded || !sidebarSync.hydrated) return;
    const ui = sidebarSyncRef.current.ui;
    const knownIds = new Set([...hostSessions, ...listedAgents].map((s) => s.id));
    const next = pruneSidebarUi(ui, knownIds, new Set((projectsList ?? []).map((p) => p.id)));
    if (next !== ui) updateSidebarUi(next);
  }, [sessionsLoaded, sidebarSync, hostSessions, listedAgents, projectsList, updateSidebarUi]);

  const setAgentsView = useCallback<SidebarTreeContextValue['setAgentsView']>(
    (next) => update({ sidebarAgentsView: next }),
    [update],
  );
  const setSpacesView = useCallback<SidebarTreeContextValue['setSpacesView']>(
    (next) => update({ sidebarSpacesView: next }),
    [update],
  );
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
      setAgentsView,
      setSpacesView,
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
      setAgentsView,
      setSpacesView,
      reportVisibleIds,
    ],
  );

  const sessionHistory = useRef<string[]>([]);
  const activeTreeId = activeId;
  useLayoutEffect(() => {
    const live = new Set(sessions.map(({ id }) => id));
    const history = sessionHistory.current.filter((id) => live.has(id) && id !== activeTreeId);
    if (activeTreeId && live.has(activeTreeId)) history.unshift(activeTreeId);
    sessionHistory.current = history;
  }, [activeTreeId, sessions]);
  const openAsLeft = useStableCallback((id: string) => {
    selectAgent(id);
    const state = docStateRef.current;
    const group = activeGroupOf(state, id);
    focusView(id, group, groupActive(state, id, group));
  });
  sessionNavigation.current = (direction) => {
    const live = sessionsRef.current.map(({ id }) => id);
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
    if (!target || (target === current && editorShown())) return;
    openAsLeft(target);
  };
  // The request pop-up and tab reach the doc state and the terminal only through these openers.
  useEffect(() => {
    setRequestOpeners({
      openTab: (r) => {
        const shown = activeIdRef.current ?? '';
        const sessionId = r.session ?? shown;
        if (sessionId !== shown && sessionId !== '') setActiveId(sessionId);
        const path = requestDocPath(r.id);
        if (sessionId !== '') recordNav({ sessionId, doc: { kind: 'request', path } });
        else showView('editor');
        dispatchDocs({ type: 'open', kind: 'request', path, sessionId, shown: sessionId || shown });
      },
      openTerminal: goToTerminal,
      showEditor: () => showView('editor'),
      closeTab: (requestId) =>
        dispatchDocs({ type: 'close', id: `request:${requestDocPath(requestId)}` }),
    });
    return () => setRequestOpeners(null);
  }, [goToTerminal, recordNav, showView]);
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
  // REQ-D13 (Mod+Shift+Y): the soonest waiting request, else the Needs you list.
  const openSoonestRequest = useStableCallback(() => {
    const waiting = openRequests.find((r) => r.waiting);
    if (waiting) openRequest(waiting.id);
    else setNeedsOpen(true);
  });
  useEffect(() => {
    openSoonestRequestRef.current = openSoonestRequest;
  }, [openSoonestRequest]);
  const openInstalledNotes = useStableCallback(() => {
    if (installedNotes)
      setReleaseNotesView({
        version: installedNotes.version,
        notes: installedNotes.notes ?? '',
        incoming: false,
      });
  });
  const dismissInstalledToast = useCallback(() => setInstalledToastDismissed(true), []);
  const chrome = useMemo<WorkbenchChromeContextValue>(
    () => ({
      rightOpen: !!phoneExplorer || explorerOpen,
      rightTab: compactEditor.explorerTab ?? rightTab,
      togglePanel: toggleRightView,
      openPanel,
      status: statusModel,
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
                open: openInstalledNotes,
                dismiss: dismissInstalledToast,
              }
            : undefined,
      },
    }),
    [
      explorerOpen,
      settings.shortcuts,
      rightTab,
      phoneExplorer,
      compactEditor.explorerTab,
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
      openInstalledNotes,
      dismissInstalledToast,
    ],
  );
  useShareQuiet(mcp.state, snoozedHere, isDesktop);
  const reportMenu = useMemo(
    () => createMenuReporter((menu) => post({ type: 'menu:state', state: menu })),
    [],
  );
  const reportMenuRef = useRef<() => void>(() => {});
  reportMenuRef.current = () => {
    const hasOther = (ids: readonly string[]) => ids.some((id) => id !== activeTreeId);
    const live = sessions.map(({ id }) => id);
    const noSession = activeId === undefined;
    const { docs, activeId: docId } = docStateRef.current;
    reportMenu(
      menuStateOf({
        shortcuts: settings.shortcuts,
        focused: document.activeElement,
        explorer: fsCan,
        unavailable: {
          openShell: !plainShellTarget(state?.repos ?? [], agents, settings.defaultAgentId),
          reopenClosedTab: closedTabsRef.current.length === 0,
          save: activeSaveKey(docs, docId) === null,
          openGlobalSearch: noSession,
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
  useEffect(() => (isMac ? refuseMenuKeys(window, () => bindingsRef.current) : undefined), []);
  useEffect(
    () =>
      subscribe((msg) => {
        if (msg.type !== 'menu:command') return;
        if (msg.command === 'openAbout') openSettingsAt('about');
        else if (msg.command === 'openReleaseNotes')
          openSettingsAt('about', undefined, { releaseNotes: true });
        else if (behindDialog.current(msg.command)) return;
        else if (msg.byKey) asKeyboardLanding(actionMap[msg.command]);
        else actionMap[msg.command]();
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
    () => shownFilePaths(docState.docs, visibleSessionIds(activeId, shownSplitId)).join('\n'),
    [docState.docs, activeId, shownSplitId],
  );
  useEffect(() => {
    const paths = openFilePathsKey ? openFilePathsKey.split('\n') : [];
    post({ type: 'watchFiles', paths });
    reconnectRereads.show(paths);
  }, [openFilePathsKey, reconnectRereads]);

  // Language-server doc sync is keyed on the open TABS, not on mounted editors — only the active
  // tab has a CodeViewer (plan 2026-09-22-language-server-go "Sync is keyed on the tab list").
  const lspLanguages = useLspLanguages();
  const lspStatuses = useLspStatuses();
  const lspTrust = useLspTrust();
  const lspNetworkState = useSyncExternalStore(networkStore.subscribe, networkStore.status);
  const lspMachineKey = useMemo(() => {
    if (lspNetworkState !== 'online') return '';
    const machines = new Set<string>();
    for (const doc of docState.docs) {
      if (doc.kind !== 'file') continue;
      const { machine } = split(doc.path);
      if (!machine) continue;
      const entry = directory?.machines.find((row) => row.id === machine);
      if (
        (entry?.access === 'owner' || entry?.access === 'control-start') &&
        entry.online &&
        entry.remoteAccess
      ) {
        machines.add(machine);
      }
    }
    return [...machines].sort().join(',');
  }, [directory, docState.docs, lspNetworkState]);
  const remoteLspCatalogs = useRemoteLspCatalogs(lspMachineKey, readMachineLanguages);
  useEffect(() => code?.initLspClient(), [code]);
  useEffect(() => {
    const catalogs = [lspLanguages, ...remoteLspCatalogs.values()];
    const hover = code?.registerLspHoverProvider([...servedLanguageIds(catalogs.flat())]);
    return () => hover?.dispose();
  }, [code, lspLanguages, remoteLspCatalogs]);
  useEffect(() => {
    if (!code) return;
    const inputs: LspDocInput[] = [];
    const unsynced = new Map<string, LspNotSyncedCause>();
    const seen = new Set<string>();
    for (const d of docState.docs) {
      if (d.kind !== 'file' || seen.has(d.path)) continue;
      seen.add(d.path);
      const dto = files.get(d.path);
      const languageId = code.syncLanguageFor(
        d.path,
        dto?.language ?? langFromPath(d.path),
        servedLanguageIds(languageCatalogFor(d.path, lspLanguages, remoteLspCatalogs)),
      );
      if (languageId === null) continue;
      const cause = dto ? code.syncSkipCause(dto) : null;
      if (cause) {
        unsynced.set(d.path, cause);
        continue;
      }
      const model = code.monacoEditor.getModel(code.fileUri(d.path));
      const text =
        model && dirtySet.has(d.path) ? model.getValue() : (dto?.content ?? model?.getValue());
      if (text !== undefined) inputs.push({ path: d.path, languageId, text });
    }
    code.reconcileLspDocs(inputs, unsynced);
  }, [code, docState.docs, files, lspLanguages, remoteLspCatalogs, dirtySet]);

  // The path of the active editor/markdown tab (undefined when the active doc is the
  // Terminal, a diff, or the review view).
  const activeFilePath = useMemo(() => {
    const d = docState.docs.find((x) => x.id === docState.activeId);
    return d?.kind === 'file' ? d.path : undefined;
  }, [docState.docs, docState.activeId]);
  const onScreen = useMemo(
    () =>
      (view === 'editor' ? visibleSessionIds(activeId, shownSplitId) : []).flatMap(
        (id) => sessions.find((s) => s.id === id) ?? [],
      ),
    [view, activeId, shownSplitId, sessions],
  );
  usePrewarm(ahead, onScreen, {
    openFile: activeFilePath,
    snapshots,
    onDiff(target, doc) {
      const key = diffTabKey(target);
      if (docState.docs.some((d) => d.kind === 'diff' && diffTabKey(d) === key))
        setDiffs((m) => (m.has(key) ? m : setNewest(m, key, doc)));
    },
  });
  const activeFileLanguage = activeFilePath
    ? (files.get(activeFilePath)?.language ?? langFromPath(activeFilePath))
    : null;
  // The file each editor group shows. Drives the on-focus re-read below.
  const visibleFilePaths = useMemo(() => {
    if (view !== 'editor') return [];
    const paths = new Set<string>();
    for (const g of [1, 2] as const) {
      const id = groupActive(docState, activeId ?? '', g);
      const d = id === null ? undefined : docState.docs.find((x) => x.id === id);
      if (d?.kind === 'file') paths.add(d.path);
    }
    return [...paths];
  }, [docState, activeId, view]);
  // When a tab becomes visible in either group, re-read it so we show the latest on-disk content
  // (an agent or external editor may have changed it while another tab was shown). The
  // fileContent handler's dirty-buffer protection still withholds clobbering an unsaved buffer.
  const visibleFilePathsRef = useRef<readonly string[]>([]);
  useEffect(() => {
    for (const path of visibleFilePaths) {
      if (!visibleFilePathsRef.current.includes(path) && rereadsOnFocus(filesRef.current.get(path)))
        post(readToShow(path, filesRef.current.get(path)));
    }
    visibleFilePathsRef.current = visibleFilePaths;
  }, [visibleFilePaths]);
  // Not gated on document.visibilityState: the host learns minimize itself (plan
  // 2026-10-08-language-coverage, Spec staleness).
  useEffect(() => code?.setLspVisible(visibleFilePaths), [code, visibleFilePaths]);

  // Tell the host the active cwd moved (it arms the watch and rescans repos).
  // activeCwd(active) prefers the live cd-tracked dir (cwd) over home.
  // Depend on home + cwd (not the whole session object) so a rename
  // does NOT retrigger a potentially-expensive project reload.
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
  const refreshChanges = useStableCallback((auto = false) => {
    if (active)
      post({
        type: 'requestProject',
        auto: auto === true,
        path: activeCwd(active),
        sessionId: active.id,
      });
  });

  // The explicit Refresh/Retry re-read git now; the rest of the time the host pushes changes.
  const retryRepo = useStableCallback((root: string) => {
    if (activeId) post({ type: 'repo:refresh', sessionId: activeId, root });
  });
  const refreshRepos = useStableCallback(() => {
    for (const r of active?.repos ?? []) retryRepo(r.root);
    refreshChanges();
  });

  // ---- FS undo/redo: record, execute, and refresh ----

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
      post({ type: 'readDir', path: dir, auto: true });
    }
    const cur = activeRef.current;
    if (cur)
      post({
        type: 'requestProject',
        path: activeCwd(cur),
        sessionId: cur.id,
      });
  }, []);

  const [fsHistory] = useState(() =>
    createUndoHistory({
      run: execActions,
      failed: (error) =>
        pushToast({
          message:
            error instanceof ChannelClosed
              ? reason(error.code ?? 'machine_offline')
              : error instanceof Error
                ? error.message
                : String(error),
          variant: 'error',
        }),
      done: refreshAfterFsOp,
      nothingTo: (what) => pushToast({ message: `Nothing to ${what}.`, variant: 'info' }),
      changed: setFsCan,
    }),
  );
  /** Record a successful fs op into the undo stack (called by FilesView on success). */
  const recordFsOp = fsHistory.record;

  // Wire the stable refs so actionMap's undo/redo delegates hit the latest handlers.
  doUndoRef.current = () => void fsHistory.undo();
  doRedoRef.current = () => void fsHistory.redo();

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
        if (rereadsOnFocus(filesRef.current.get(path)))
          post({ type: 'readFile', path, auto: true });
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
  const onSearchScope = useStableCallback((scope: SearchScope) => {
    if (activeId) setSearchScopeBySession((prev) => ({ ...prev, [activeId]: scope }));
  });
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
  const hintProjectName = state?.projects.find((p) => p.id === hintProjectId)?.name;
  const openAsSessionHint = hintProjectName !== undefined ? `in ${hintProjectName}` : undefined;
  // A terminal path link's "Open as new session": prefilled into the clicked session's project,
  // never launched; Escape returns focus to that terminal (spec 2026-10-16-terminal-path-links
  // §3.4).
  const openAsSessionFromTerminal = useStableCallback(
    (home: string, originSessionId: string, returnFocus: HTMLElement | null) => {
      newSessionReturnFocus.current = returnFocus;
      const path = split(home);
      const projectId = sessions.find((s) => s.id === originSessionId)?.projectId ?? null;
      setNewSession({
        home: path.id,
        ...(path.machine && { machineId: path.machine }),
        projectId,
      });
    },
  );
  const openAsSessionHintFor = useMemo(
    () => sessionHintLookup(sessions, state?.projects ?? []),
    [sessions, state?.projects],
  );
  const rowChanges = useMemo(() => buildRowChangeMap({ repoChanges }), [repoChanges]);

  // Hunk-level stage/unstage/discard reach app-level capabilities through a module store rather
  // than props — the editor's change peek is four prop hops away, and the ops must be awaited.
  // See packages/client/review/hunk-actions.ts and spec 2026-08-27-review-supercharge §2 Lane E.
  // biome-ignore lint/correctness/useExhaustiveDependencies: active is read via its fine-grained fields, as everywhere else in this file
  useEffect(() => {
    const host = createHunkActionHost({
      repos: active?.repos ?? [],
      fallbackRoot: active ? gitRootForSession(active) : '',
      repoChanges: repoChanges ?? [],
      showConfirm,
      refreshChanges,
      setDiffs,
      rereadOpenDiffs,
    });
    return setHunkActionHost(host);
  }, [
    active?.home,
    active?.cwd,
    active?.activeRepoRoot,
    active?.repos,
    repoChanges,
    showConfirm,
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
  const closeDirtyUnprompted = useStableCallback(
    (id: string): Promise<Exclude<CloseStep, { type: 'save' }>> => {
      const doc = docState.docs.find((d) => d.id === id);
      if (!doc) return Promise.resolve({ type: 'close' });
      const path = doc.path;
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
                run(afterCloseSave(ok, getDirtySnapshot().has(path), unsaved.getStatus(path))),
              );
          }
        };
        run(dirtyCloseStep(settings.autoSave, unsaved.getStatus(path), entry !== undefined));
      });
    },
  );

  const closeDoc = useStableCallback((id: string): Promise<boolean> => {
    const doc = docState.docs.find((d) => d.id === id);
    if (!doc) return Promise.resolve(true);
    const path = doc.path;
    if (!dirtySet.has(path)) {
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
          message: reason === null ? message : `${AUTO_SAVE_COPY.closeFallback(reason)} ${message}`,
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
            void closeAfterSave(entry, {
              unsaved: () => getDirtySnapshot().has(path),
              close,
              askAgain: () => prompt(null),
              stay: () => resolve(false),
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
  });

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
    if (!code) return;
    code.setDocCloser((p) => {
      const d = docStateRef.current.docs.find((x) => x.kind === 'file' && x.path === p);
      if (d) forceCloseDoc(d.id);
    });
    return () => code.setDocCloser(null);
  }, [code, forceCloseDoc]);

  const indexedRoots = useRef<Set<string>>(new Set());
  /** Index a project's sources once per window. Fires when a session becomes active rather
   *  than on the first code-file open, so the language worker is already loaded by the time
   *  the user asks it anything — waiting for the first F12 to start indexing is what made
   *  that first F12 feel broken. `seeds` orders the reply so their imports stream first; there
   *  are none on the session-open path (nothing is on screen yet), only when a file is opened
   *  in a root that hasn't been indexed. */
  const indexProjectOnce = useCallback((root: string, seeds: string[] = []) => {
    const code = editing.now();
    const key = folderKey(root);
    if (!code || indexedRoots.current.has(key)) return;
    indexedRoots.current.add(key);
    code.expectIndexRoot(root);
    post({ type: 'indexProject', root, seeds });
  }, []);
  // The index may drop a root (budget, or no session presents it); asking again must re-index it.
  useEffect(() => code?.onIndexRootEvicted((key) => indexedRoots.current.delete(key)), [code]);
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
    if (windowRootKeys !== null)
      code?.retainIndexRoots(windowRootKeys ? windowRootKeys.split('\n') : []);
  }, [code, windowRootKeys]);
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
    code?.setActiveIndexRoots(folders);
    if (!code || folders.length === 0) return;
    // Deliberately behind the session's own startup (PTY spawn, git interrogation, first
    // paint): indexing reads every source file in the project, and racing it against those
    // makes opening a session feel slower to buy latency nobody is waiting on yet.
    const t = setTimeout(() => {
      for (const f of folders) indexProjectOnce(f);
    }, 1500);
    return () => clearTimeout(t);
  }, [code, presentKeys, indexProjectOnce]);
  useEffect(() => code?.setCompilerOptionsRoot(active?.home), [code, active?.home]);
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
  const openFile = useStableCallback(
    (rawPath: string, targetSessionId?: string, mode: OpenMode = 'preview', nav?: FileOpenNav) => {
      // Every route into a file tab funnels through here — tree click, terminal link, quick
      // open, go to definition — and `docs.ts` keys tabs by the path STRING, so they all have
      // to spell it the same way (spec 2026-08-21 contract 4).
      const path = canonicalPath(rawPath);
      const background = mode === 'background';
      // If a target session is provided and differs from the active one, switch first.
      const effectiveSessionId = targetSessionId ?? activeIdRef.current ?? '';
      const g = nav?.group ?? openTargetGroup(docStateRef.current, effectiveSessionId);
      // Before the open, so the viewer reads it on its first render.
      if (nav?.htmlView) setHtmlView(tabStateKey(`file:${path}`, g), nav.htmlView);
      const shown = activeIdRef.current ?? '';
      const intoShown = effectiveSessionId === shown;
      // Record BEFORE staging the reveal: setReveal moves a mounted editor's cursor
      // synchronously, which would corrupt the "from" side (nav-history plan, Settled decisions).
      // A background open is not a navigation, nor is one into a session nobody is looking at.
      if (
        !background &&
        nav?.record !== false &&
        (nav?.keepActive ? intoShown && editorShown() : true)
      ) {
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
      const onScreen =
        intoShown &&
        filesRef.current.has(path) &&
        groupActive(docStateRef.current, effectiveSessionId, g) === `file:${path}`;
      // A plan is read by its own store.
      if (!background && !nav?.keepActive && !onScreen && planRootFromPath(path) === null)
        beginLoad(fileLoad(path), 'file', path);
      post(readToShow(path, filesRef.current.get(path)));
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
      const load = diffLoad(path, scopeDiffArgs(diffScope ?? 'all'));
      const shownDoc = groupActive(docStateRef.current, effectiveSessionId, g);
      const onScreen = shownDoc === idOf({ kind: 'diff', diffScope }, path, effectiveSessionId);
      if (!background && !onScreen) beginLoad(load, 'diff', path);
      const warm = readAhead.now()?.diffs.get({ path, diffScope });
      if (warm) {
        const key = diffTabKey({ path, diffScope });
        setDiffs((m) => (m.has(key) ? m : setNewest(m, key, warm)));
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
      byUser = true,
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
      if ((sessionId === shown || tabIndex !== undefined) && (byUser || editorShown())) {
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
    [recordNav, reportBackgroundOpen, editorShown],
  );

  const targetOf = (url: string, sessionId: string) =>
    webTarget(url, webAgent(sessionId, networkStore.directory()));
  // The person's own open, so the address may load even where an agent's request would wait.
  const openClickedPage = useStableCallback((url: string, sessionId: string, mode?: OpenMode) => {
    personAsked(sessionId, url);
    openWeb(url, sessionId, mode);
  });
  // A browser opens a new tab only on the click itself, so a public page gets no tab here.
  const openAskedPage = useStableCallback((url: string) => {
    if (isBrowserShell() && targetOf(url, activeIdRef.current ?? '').kind === 'direct')
      openExternal(url);
    else openClickedPage(url, activeIdRef.current ?? '');
  });
  // A link in a terminal or a file: the agent's `localhost` is its machine, not this computer.
  const takeAgentPage = useStableCallback((url: string) => {
    const id = activeIdRef.current ?? '';
    if (targetOf(url, id).kind === 'direct') return false;
    openWeb(normalizeUrl(url) ?? url, id);
    return true;
  });
  useEffect(() => onAgentLink(takeAgentPage), [takeAgentPage]);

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
        log.error('nav', 'reopen closed tab failed', { error });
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
  // uses).
  const openMatch = useCallback(
    (abs: string, line: number, column: number, mode: OpenMode = 'preview') => {
      openFile(abs, undefined, mode, { reveal: { line, column } });
    },
    [openFile],
  );

  // R3 Review: open a changed file in the editor revealed at a hunk's WORK line, through the
  // same reveal seam as search-jump / go-to-definition.
  const jumpToHunk = useCallback(
    (abs: string, line: number, mode: OpenMode = 'preview') => {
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
  // (and optionally col) was given.
  const openTerminalFileLink = useStableCallback(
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
      openFile(
        path,
        owningId ?? undefined,
        mode,
        line === undefined ? undefined : { reveal: { line, column: col ?? 1 } },
      );
    },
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
  useEffect(() => {
    const told = (root: string, slug: string) => {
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
            const owner = sessionOwningRoot(sessionsRef.current, root, activeIdRef.current ?? null);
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
    };
    if (code) return code.planExternalChanges().subscribe(told);
    // No plan is open yet, so there is nothing for plan-store to compare it with.
    return subscribe((msg) => {
      if (msg.type === 'plan:doc' && msg.origin === 'external') told(msg.root, msg.slug);
    });
  }, [code]);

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
    return () => setCursorJumpSink(null);
  }, [recordJump]);
  useEffect(() => {
    if (!code) return;
    // `activeIdRef`, not `activeId`: adding the id to the dependency array would re-run this
    // effect on every session switch, re-registering the Monaco-GLOBAL opener and providers.
    code.setUnresolvedResolver((fromFile, specifier) =>
      code.resolveModuleOnDemand(activeIdRef.current ?? null, fromFile, specifier),
    );
    // Monaco-global, not per editor: the opener is what makes every built-in navigation
    // command able to leave the current file, and the providers add the two commands
    // monaco's TS mode never registered.
    const disposables = [
      code.registerConduitEditorOpener(),
      ...code.registerTsNavigationProviders(),
    ];
    return () => {
      code.setUnresolvedResolver(null);
      for (const d of disposables) d.dispose();
    };
  }, [code]);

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
  const flushOsOpens = useStableCallback(() => {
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
              openFile(req.path, req.sessionId, p.mode, {
                ...(p.reveal ? { reveal: p.reveal } : {}),
                keepActive: true,
                group,
              });
            },
          );
        } else {
          openFile(req.path, req.sessionId, p.mode, p.reveal ? { reveal: p.reveal } : undefined);
        }
      } else {
        remaining.push(req);
      }
    }
    pendingOsOpensRef.current = remaining;
  });
  const flushOsOpensRef = useRef(flushOsOpens);
  flushOsOpensRef.current = flushOsOpens;
  useDrainAfterCommit(flushOsOpens, sessions);

  // MCP app-control's renderer step (spec 2026-10-30-conduit-mcp-app-control §2.3): every open
  // names the caller's session and never calls setActiveId; it moves DOM focus only to replace a
  // focused element it hid (§2.1 "Focus").
  useMcpUi({
    hasSession: (id) => sessionsRef.current.some((s) => s.id === id),
    dirtyPathsOf: (id) => sessionDirty([id]),
    kill: (id) => killSession(id),
    closeFiles: (id, target) =>
      runCloseFiles(planCloseFiles(docStateRef.current.docs, id, target), {
        kindOf: (d) => docStateRef.current.docs.find((x) => x.id === d)?.kind,
        pathOf: (d) => {
          const doc = docStateRef.current.docs.find((x) => x.id === d);
          return doc?.path;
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
    openGitHistory: (id, root, commit, focus = true) =>
      landToolOpen(
        id,
        'History',
        (d) => d.kind === 'git-history',
        (group) => {
          if (focus) return openGitHistoryIn(id, root, commit ?? undefined, group, false);
          if (commit) requestHistoryReveal(id, root, commit);
          reportBackgroundOpen('git-history', GIT_HISTORY_DOC_PATH, id, group);
          dispatchDocs({
            type: 'open',
            kind: 'git-history',
            path: GIT_HISTORY_DOC_PATH,
            sessionId: id,
            repoRoot: root,
            mode: 'background',
            group,
          });
        },
      ),
    openUrl: (id, url, foreground) =>
      landToolOpen(
        id,
        'web page',
        (d) => d.kind === 'web' && d.path === url,
        (group) => {
          // As open_file: a focused open into the shown session brings the editor forward.
          openWeb(url, id, foreground ? undefined : 'background', group, undefined, false);
        },
      ),
  });

  // editor-tabs-persist: apply the buffered `restoreDocs` once this window's sessions are known,
  // so each persisted doc attaches to its (restored, stale) session and orphans are dropped.
  // Runs from the message handler and again whenever `sessions` changes (the first `state` after
  // restore), mirroring flushOsOpens. switchSession then reveals the active session's tab.
  const applyRestore = useStableCallback(() => {
    if (!sessionsLoaded && sessions.length === 0) return;
    const pending = restoreGateRef.current.take();
    if (!pending) return;
    const known = new Set(sessions.map(({ id }) => id));
    for (const { path, sessionId, kind } of pending) {
      const machine = split(sessionId).machine;
      if (
        machine &&
        (kind === 'web' || (kind === 'file' && split(path).machine === machine)) &&
        remoteTabState(sessionId, directory, networkStatus) !== 'gone'
      )
        known.add(sessionId);
    }
    dispatchDocs({ type: 'restore', docs: pending, knownSessionIds: [...known] });
    dispatchDocs({
      type: 'switchSession',
      sessionId: activeIdRef.current ?? sessions[0]?.id ?? '',
    });
  });
  applyRestoreRef.current = applyRestore;
  const restoreBrowser = useCallback(
    (docs: Parameters<typeof restoreGateRef.current.answer>[0], agents: readonly string[]) => {
      setRestoredAgents(agents);
      restoreGateRef.current.answer(docs);
      applyRestoreRef.current();
    },
    [],
  );
  const browserAgents = useMemo(() => sessions.map(({ id }) => id), [sessions]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: sessions is the trigger
  useEffect(() => {
    applyRestore();
  }, [applyRestore, sessions, sessionsLoaded]);

  const persistedDocs = useMemo(() => toPersistedDocs(docState), [docState]);
  useDesktopTabMemory(
    isDesktop && persistedDocs.some(({ sessionId }) => split(sessionId).machine),
    networkStore,
    browserAgents,
    persistedDocs,
  );
  useBrowserTabMemory({
    person: !isDesktop && networkStore.origin !== null ? (directory?.me ?? null) : null,
    network: networkStore,
    agents: browserAgents,
    selected: activeId,
    picked: browserPickedAgent,
    docs: persistedDocs,
    onRestore: restoreBrowser,
    onSelect: reselectAgent,
  });
  flushTabsRef.current = useSavedTabs(
    persistedDocs,
    (docs) => post({ type: 'persistDocs', docs }),
    () => restoreGateRef.current.hasPending(),
  );

  const copyToClipboard = useCallback((text: string) => {
    void navigator.clipboard?.writeText(text);
  }, []);

  /** A person's close, which a listed row shows as their removal. */
  const closeByHand = useStableCallback((id: string) => {
    removingRow(id);
    killSession(id);
  });
  // Close a session — confirm only when there's something to lose (a running agent or
  // open editor tabs); a plain idle shell closes silently. See shouldConfirmClose.
  const requestKill = useStableCallback((id: string) => {
    // Unsaved files ask regardless of confirmCloseRunning (dirty-quit-guard spec A9).
    if (sessionDirty([id]).length > 0) {
      guardSessionRemoval([id], 'sessionClose', () => closeByHand(id));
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
        title: `Close session${closeLocation([remoteOf(id)])}?`,
        message: hasOpenEditors
          ? `"${s.name}" has open editor tabs. Closing it will terminate the session and close its tabs.`
          : `"${s.name}" is running. Closing it will terminate its terminal.`,
        confirmLabel: 'Close session',
        danger: true,
        onConfirm: () => closeByHand(id),
      });
    } else {
      closeByHand(id);
    }
  });

  // Close a set of sessions via the single-close path (`kill` per id) so each pty is
  // torn down properly. Confirm once (not per-session) if the setting is on and any
  // target is running, mirroring single-close's `confirmCloseRunning` gate.
  const closeSessions = useStableCallback(
    (ids: string[], confirmTitle: string, confirmMessage: string) => {
      if (ids.length === 0) return;
      const killAll = () => {
        for (const id of ids) closeByHand(id);
      };
      if (sessionDirty(ids).length > 0) {
        guardSessionRemoval(ids, 'sessionClose', killAll);
        return;
      }
      const anyRunning = ids.some((id) => sessions.find((x) => x.id === id)?.status === 'running');
      if (anyRunning && settings.confirmCloseRunning) {
        showConfirm({
          title: confirmTitle + closeLocation(ids.map(remoteOf)),
          message: confirmMessage,
          confirmLabel: confirmTitle,
          danger: true,
          onConfirm: killAll,
        });
      } else {
        killAll();
      }
    },
  );

  // Close every stale session (dead restored records) in one action. Reuses the shared
  // close path so persistence updates; stale sessions are never running, so closeSessions
  // never prompts. No-op when nothing is stale.
  const closeAllStale = useStableCallback(() => {
    closeSessions(
      closableSessionIds(staleSessionIds(sessions), remoteOf),
      'Close all stale sessions',
      'Close all stale sessions?',
    );
  });

  // Multi-window Slice B: "Move to new window" + one "Move to {title}" entry per OTHER open
  // window (this window's own id comes from state.windowId). The move never restarts the PTY —
  // the host reassigns ownership and the target re-mounts the same sessionId.
  const moveMenuItems = (sessionId: string): MenuItem[] => {
    if (!canMoveWindows(sessionId)) return [];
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
  // `scope` is the row's multi-selection and subagents (CON-167); a multi-selection gets its own menu.
  const openSessionMenu = (
    s: Session,
    at:
      | { x: number; y: number }
      | (Pick<MenuState, 'trigger'> & { anchor: Rect; keyboard: boolean }),
    scope: RowMenuScope = NO_SCOPE,
  ) => {
    const point = 'anchor' in at ? { x: at.anchor.left, y: at.anchor.bottom } : at;
    const showMenu = (items: MenuEntry[]) =>
      setMenu(
        'anchor' in at
          ? { ...triggerMenu(at.anchor), trigger: at.trigger, keyboard: at.keyboard, items }
          : { ...at, items },
      );
    const move = scope.move;
    const remote = remoteOf(s.id);
    const editReason = controlReason(
      scope.selectedIds.length >= 2 ? scope.selectedIds : [s.id],
      remoteOf,
    );
    const mixedMachines = (ids: readonly string[]) =>
      new Set(ids.map((id) => split(id).machine)).size > 1
        ? 'Choose sessions on the same machine'
        : undefined;
    const moveUnder: MenuEntry | undefined = move
      ? {
          label: SIDEBAR_STR.menu.moveUnder,
          ...unavailable(editReason),
          icon: <IconSidebar size={14} />,
          submenu: () => [
            ...(move.pending
              ? [
                  ...(move.pending.ended
                    ? []
                    : [{ label: MOVE_STR.now, onClick: move.pending.now }]),
                  {
                    label: move.pending.ended ? MOVE_STR.dismiss : MOVE_STR.cancelMove,
                    onClick: move.pending.cancel,
                  },
                ]
              : []),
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
          closeReason: editReason,
          startReason:
            mixedMachines(eligible.map((row) => row.id)) ??
            eligible.map((row) => sessionRestrictions(remoteOf(row.id)).start).find(Boolean),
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
    const ids = closeAllIds(sessions.map((x) => x.id));
    const all = closableSessionIds(ids, remoteOf);
    const badge = mcp.state?.sessions[s.id];
    const notConnected = mcp.state?.notConnected[s.id];
    const pinned = sidebarUi.pinnedIds.includes(s.id);
    const armed = nextArmedFor(getTimerSnapshot(), s.id);
    const items = buildSessionMenu({
      revealFolder: canUseLocalFileManager(s.home),
      remote,
      closeReasons: {
        closeAll: all.length ? undefined : controlReason(ids, remoteOf),
        closeOthers: editReason ?? controlReason(others, remoteOf),
        closeSubAgents: editReason ?? controlReason(scope.subAgentIds, remoteOf),
      },
      platform: rendererPlatform,
      name: s.name,
      maySplit: windowSize !== 'phone' && s.status === 'running' && s.id !== activeId,
      canRelaunch: canRelaunch(s),
      canRelease: terminalControl.get(s.id)?.you === true,
      pinned,
      hasApproval: askSessionIds.has(s.id),
      ...(canSnooze(s.id)
        ? sessionSnoozeInput(
            hostSessions.find((x) => x.id === s.id) ?? s,
            askSessionIds.has(s.id),
            snoozed,
            Date.now(),
          )
        : {}),
      waitingTimers: waitingCountFor(getTimerSnapshot(), s.id),
      timedNext: armed ? describeArmed(armed, Date.now()) : undefined,
      // Messaging (spec §9 card menu): only a session with a handle can be messaged or paused.
      hasMcp: badge !== undefined,
      mcpHandle: badge?.handle ?? null,
      mcpPaused: badge?.paused === true,
      // Offered before any launch: a switchable session may not have a handle yet (spec §4).
      permissionsUnread: machinePolicies.get(split(s.id).machine ?? '') === null,
      permissionsSubmenu: hasPermissions(s.id)
        ? () => {
            const policy = permissionsRef.current.policyOf(s.id);
            const summary = sessionPermissionSummary(policy, s.id);
            if (!policy || !summary || !permissionsRef.current.hasPermissions(s.id)) return [];
            const toDrawer = (stage?: AgentStage) => openWorkspacePermissions(s.id, stage);
            return buildPermissionsSubmenu({
              name: s.name,
              roles: policy.profiles,
              summary,
              readOnly:
                policy.readOnly ||
                (split(s.id).machine === null && serverStateRef.current !== 'connected'),
              onPick: (profileId) =>
                toDrawer(profileId === summary.profileId ? undefined : { kind: 'role', profileId }),
              onReset: () => toDrawer({ kind: 'reset' }),
              onCustomize: () => toDrawer(),
            });
          }
        : undefined,
      mcpPermissions: sessionPermissionSummary(policyOf(s.id), s.id),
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
        select: () => {
          if (phoneSurface) changePhoneTab('terminal');
          goToTerminal(s.id);
        },
        split: () => setSplitId(s.id),
        relaunch: () => {
          goToTerminal(s.id);
          post({ type: 'relaunch', id: s.id });
        },
        releaseControl: () => terminalControl.release(s.id),
        snooze: () => snooze(s.id),
        approval: () => requestAskFocus(),
        timed: () => openTimedMessages(s.id),
        messages: () => openMessages(badge?.handle ?? null),
        pauseMcp: () => mcp.pause(s.id, badge?.paused !== true),
        setupMcp: () => openSetUp(notConnected?.cli, s.id),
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
        duplicate: () => post({ type: 'duplicate', id: s.id }),
        // Beside the row it was picked from (12e); a bare call has only the right-click point.
        moveSpace: (a) =>
          setMovePicker({
            sessionId: s.id,
            at: a ? { x: a.rect.right, y: a.rect.top } : point,
          }),
        copyHome: () => copyToClipboard(clipboardPathText(s.home)),
        copyName: () => copyToClipboard(s.name),
        reveal: () => post({ type: 'revealInExplorer', path: s.home }),
        close: () => requestKill(s.id),
        closeSubAgents: () => {
          const ids = [...scope.subAgentIds];
          closeSessions(
            ids,
            'Close subagents',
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
    // A phone has no tab row, so this is the way back to a web page left open. A file has Files.
    const pages =
      phoneSurface && s.id === activeId
        ? docState.docs.filter((doc) => doc.kind === 'web' && doc.sessionId === s.id)
        : [];
    showMenu([
      ...pages.map((doc) => ({
        key: doc.id,
        label: doc.title,
        icon: <IconExternal size={14} />,
        onClick: () => openWeb(doc.path, s.id),
      })),
      ...items.map((item, i) =>
        i === 0 && pages.length ? { ...item, separatorBefore: true } : item,
      ),
      ...(mcp.state?.quiet?.sessions[s.id] === 'muted'
        ? [{ label: 'Unmute', onClick: () => unmute({ sessionId: s.id }) }]
        : []),
    ]);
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
          onClick: () => copyToClipboard(clipboardPathText(doc.path)),
        },
        {
          label: 'Copy name',
          icon: <IconCopy size={14} />,
          onClick: () => copyToClipboard(baseName(clipboardPathText(doc.path))),
        },
        ...(canUseLocalFileManager(doc.path)
          ? [
              {
                label: OS_WORDS.reveal,
                icon: <IconExternal size={14} />,
                onClick: () => post({ type: 'revealInExplorer', path: doc.path }),
              },
            ]
          : doc.kind === 'file'
            ? [
                {
                  label: 'Download',
                  icon: <IconDownload size={14} />,
                  onClick: () => void downloadFile(doc.path),
                },
              ]
            : []),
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
              ...(canUseLocalFileManager(doc.path)
                ? [
                    {
                      label: 'Open externally',
                      icon: <IconExternal size={14} />,
                      onClick: () => post({ type: 'openExternalPath', path: doc.path }),
                    },
                  ]
                : []),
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
    const { control, start } = sessionRestrictions(remoteOf(s.id));
    // Only the tabs of the strip the Terminal tab sits in: this session's group 1.
    const docIds = groupDocs(docState, s.id, 1).map((d) => d.id);
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          label: 'Rename',
          ...unavailable(control),
          icon: <IconPencil size={14} />,
          onClick: () => setRenamingId(s.id),
        },
        {
          label: 'Timed message…',
          ...unavailable(control),
          icon: <IconClock size={14} />,
          onClick: () => openTimedMessages(s.id),
        },
        {
          label: 'Duplicate agent',
          ...unavailable(start),
          icon: <IconDuplicate size={14} />,
          onClick: () => post({ type: 'duplicate', id: s.id }),
        },
        ...moveMenuItems(s.id),
        ...(canUseLocalFileManager(s.home)
          ? [
              {
                label: OS_WORDS.reveal,
                icon: <IconExternal size={14} />,
                separatorBefore: true,
                onClick: () => post({ type: 'revealInExplorer', path: s.home }),
              },
            ]
          : []),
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
          ...unavailable(control),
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
      typeToAgent(active.id, `${ref} `);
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
        if (pathBelow(d.path, path) === null) continue;
        if (d.kind === 'file' && dirty.has(d.path)) {
          editing.now()?.fileSaves.markConflict(d.path, 'deleted');
          kept.add(d.path);
        } else forceCloseDoc(d.id);
      }
      editing.now()?.forgetIndexedPath(path, (p) => kept.has(p));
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
            for (const node of stuck) removingRow(node.path);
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
          for (const node of nodes) removingRow(node.path);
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
        if (dirty.has(d.path)) editing.now()?.fileSaves.markConflict(d.path, 'deleted');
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
          editing.now()?.fileSaves.markConflict(replaced.path, 'changed');
          leftBehind(d);
          continue;
        }
        if (replaced) forceCloseDoc(replaced.id);
        if (moveFileTab(d.path, to)) moves.push({ from: d.path, to });
        else leftBehind(d);
      }
      const movedFrom = new Set(moves.map((m) => m.from));
      const openFiles = new Set(docs.filter((d) => d.kind === 'file').map((d) => d.path));
      editing
        .now()
        ?.moveIndexedPath(fromPath, toPath, (p) => openFiles.has(p) && !movedFrom.has(p));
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
      for (const m of moves) post({ type: 'readFile', path: m.to, auto: true });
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

  const { changesOfRepo, onGitAction } = useGitActions({
    active,
    repoChanges,
    showConfirm,
    refreshChanges,
    rereadOpenDiffs,
  });

  const repoBulkItems = (repoRoot: string): MenuItem[] => {
    const changes = changesOfRepo(repoRoot);
    return withBulkIcons(
      changesActions.now()?.buildBulkMenuItems(
        changes.filter((c) => c.staged),
        changes.filter((c) => !c.staged),
        (intent) => void onGitAction(intent),
        () => {},
        { kind: 'repo', repoRoot },
      ) ?? [],
    );
  };

  const pathMenuItems = (abs: string): MenuItem[] => [
    {
      label: 'Copy path',
      icon: <IconCopy size={14} />,
      separatorBefore: true,
      onClick: () => copyToClipboard(clipboardPathText(abs)),
    },
    ...(canUseLocalFileManager(abs)
      ? [
          {
            label: OS_WORDS.reveal,
            icon: <IconExternal size={14} />,
            onClick: () => post({ type: 'revealInExplorer', path: abs }),
          },
        ]
      : []),
  ];

  /** At the pointer for a right click; on the button or heading otherwise. */
  const menuPlace = (e: React.MouseEvent | React.KeyboardEvent) =>
    e.type === 'contextmenu' && 'clientX' in e
      ? { x: e.clientX, y: e.clientY }
      : {
          ...hangOn(e.currentTarget),
          keyboard: !('clientX' in e) || e.detail === 0,
        };

  const onChangeContextMenu = (
    e: React.MouseEvent,
    rel: string,
    repoRoot: string,
    diffScope: DiffTabScope | undefined,
  ) => {
    e.preventDefault();
    if (!active) return;
    const abs = joinPath(repoRoot, rel);
    const [firstBulk, ...restBulk] = repoBulkItems(repoRoot);
    setMenu({
      ...menuPlace(e),
      items: [
        {
          label: 'Open diff',
          icon: <IconBranch size={14} />,
          onClick: () => openDiff(abs, undefined, { diffScope }),
        },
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
    setMenu({
      ...menuPlace(e),
      items: [...repoBulkItems(repoRoot), ...pathMenuItems(repoRoot)],
    });
  };

  const changesViewModel = useMemo(
    () => changesModel({ session: active, repoChanges, view: settings.changesView }),
    [active, repoChanges, settings.changesView],
  );
  const reviewCombo = comboLabel('openReview', settings.shortcuts);
  const reviewTitle = reviewCombo ? `Review changes (${reviewCombo})` : 'Review changes';

  const onRepoContext = useStableCallback((root: string) => {
    if (active) post({ type: 'repo:context', sessionId: active.id, path: root });
  });
  const onPickActiveRepo = useStableCallback((root: string | null) => {
    if (!active) return;
    post(
      root === null
        ? { type: 'repo:unpin', sessionId: active.id }
        : { type: 'repo:pin', sessionId: active.id, repoRoot: root },
    );
  });
  // The All view has no pin control, so a pin left behind would silently freeze the active
  // repo (spec §13 D15).
  const onSetChangesView = useStableCallback((view: ChangesViewMode) => {
    update({ changesView: view });
    if (view === 'all' && active?.repoPinned) post({ type: 'repo:unpin', sessionId: active.id });
  });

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
      findOpenDoc(docStateRef.current.docs, e) !== undefined ||
      (e.doc.kind === 'file' && sessionsRef.current.some((s) => s.id === e.sessionId)),
    [],
  );

  // A Terminal tab shows no entry, so Back from there lands on the current one.
  const isNavOnScreen = useCallback(
    (e: NavEntry): boolean => {
      const live = currentNavEntry();
      if (!live) return false;
      const state = docStateRef.current;
      const doc = findOpenDoc(state.docs, e);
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
    const doc = findOpenDoc(state.docs, e);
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
    const g = openTargetGroup(docStateRef.current, e.sessionId);
    openFileRef.current(e.doc.path, e.sessionId, 'preview', { reveal: e.pos, record: false });
    focusView(e.sessionId, g, `file:${canonicalPath(e.doc.path)}`);
    announce(baseName(e.doc.path));
    return 'applied';
  }, []);
  editorHistoryRef.current = {
    currentDoc: currentNavEntry,
    isLive: isNavLive,
    isOnScreen: isNavOnScreen,
    apply: applyNav,
    hasSession: (id) => sessionsRef.current.some((s) => s.id === id),
    attachSession: async (id) => {
      if (attachTimeout.current?.session === id) attachTimeout.current = null;
      beginLoad(sessionLoad(id), 'session', id);
      const how = await arrival.wait(id);
      if (how === 'failed') drawnLoad(sessionLoad(id), true);
      else if (how === 'left') leaveLoad(sessionLoad(id));
      if (how === 'failed') {
        const timeout = attachTimeout.current?.session === id ? attachTimeout.current : null;
        if (timeout) attachTimeout.current = null;
        pushToast({
          message:
            timeout?.message ??
            reason(whyNotHere(id, networkStore.directory(), networkStore.status())),
          variant: 'error',
        });
      }
      return how === 'here';
    },
    openSession: openAsLeft,
    openSettings: (section, machine) =>
      openSettingsAt(section, undefined, {
        machineId: machine === networkStore.thisMachine ? undefined : machine,
      }),
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: both lists are what `hasSession` reads
  useLayoutEffect(arrival.changed, [arrival, sessions]);

  // Any open overlay swallows the nav inputs: the keydown form-field guard only catches focused
  // inputs (docs/specs/archive/2026-09-22-editor-nav-history.md §4, AC10).
  const navBack = useStableCallback(() => {
    if (getOverlays().length === 0) goBack();
  });
  const navForward = useStableCallback(() => {
    if (getOverlays().length === 0) goForward();
  });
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

  // Built only while the palette shows them. One entry per project file, each holding this render,
  // is too much to rebuild on every `state` message and to keep with it.
  const paletteOpen = palette !== null;
  const languageMachine =
    activeFilePath !== undefined
      ? split(activeFilePath).machine
      : activeId
        ? split(activeId).machine
        : null;
  const languageEntry = directory?.machines.find((machine) => machine.id === languageMachine);
  const languageOwner = languageMachine === null ? isDesktop : languageEntry?.access === 'owner';
  const languageLabel =
    languageMachine && languageEntry && 'name' in languageEntry ? languageEntry.name : null;
  const [machineLanguage, setMachineLanguage] = useState<{
    machine: string;
    servers: readonly LspServerStatus[];
    languages: readonly LspLanguageInfo[];
    trusted: readonly string[];
  } | null>(null);
  useEffect(() => {
    if (!paletteOpen || !languageMachine) return;
    let current = true;
    const target = callsOn(languageMachine);
    void Promise.all([
      target.lsp({ type: 'lsp:statusSnapshot' }),
      languageOwner ? target.lsp({ type: 'lsp:trustState' }) : Promise.resolve({ trusted: [] }),
    ]).then(
      ([snapshot, trust]) => {
        if (current && 'servers' in snapshot && 'trusted' in trust)
          setMachineLanguage({ machine: languageMachine, ...snapshot, trusted: trust.trusted });
      },
      () => {
        if (current) setMachineLanguage(null);
      },
    );
    return () => {
      current = false;
    };
  }, [paletteOpen, languageMachine, languageOwner]);
  const selectedLanguage = machineLanguage?.machine === languageMachine ? machineLanguage : null;

  const searchItems: PaletteEntry[] = useMemo(() => {
    if (!paletteOpen) return NO_PALETTE_ENTRIES;
    const sessionEntries: PaletteEntry[] = sidebarAgents.map((s) => ({
      id: `session:${s.id}`,
      title: s.name,
      subtitle: s.home ? baseName(s.home) : undefined,
      group: 'Sessions',
      session: s.id,
      machine: split(s.id).machine,
      lastActive: s.lastActiveAt,
      ...sessionRow(s, agents, activeId, { runtime: nextAgentRuntime, askSessionIds }),
      run: () => openNoticed(s.id, false),
    }));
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
    paletteOpen,
    sidebarAgents,
    sessions,
    agents,
    activeId,
    corpus,
    sections,
    openFile,
    docState.docs,
    openNoticed,
    nextAgentRuntime,
    askSessionIds,
  ]);

  // Recently opened documents for the active session (shown when the query is empty).
  const recentItems: PaletteEntry[] = useMemo(() => {
    if (!paletteOpen) return NO_PALETTE_ENTRIES;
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
  }, [paletteOpen, recentsBySession, activeId, openDiff, openFile]);

  const searchPlaces: Omit<PaletteSearch, 'machines' | 'find'> = {
    agent: activeId ?? undefined,
    folders: presentFolders(sessions.find((s) => s.id === activeId)),
    openFile: (hit, background) => {
      // An agent elsewhere has to be asked for before a tab can go to it.
      if (!background && hit.session !== activeId && split(hit.session).machine !== null)
        openNoticed(hit.session, false);
      openFile(
        hit.path,
        hit.session,
        background ? 'background' : 'preview',
        hit.kind === 'text' ? { reveal: { line: hit.line, column: hit.column } } : undefined,
      );
    },
    openTerminal: (hit, { term, matchCase }) => {
      openNoticed(hit.session, false);
      dispatchDocs({ type: 'activate', id: null, sessionId: hit.session, group: 1 });
      showInTerminal(hit.session, {
        term,
        matchCase,
        text: hit.text,
        sameBelow: hit.sameBelow,
      });
    },
    openInFiles: (term, toggles) => openGlobalSearch(term, toggles),
  };

  // Command set (accessed via the `>` prefix).
  // A terminal registers on mount, outside React state: the registry is read through the bus.
  const activeGridKey = activeId;
  const activeHasTerminal = useSyncExternalStore(subscribeTerminalBus, () =>
    activeGridKey ? hasRegisteredTerminal(activeGridKey) : false,
  );
  const activeGrid = activeGridKey ? gridViewOf(activeGridKey) : undefined;
  const canClaimGrid =
    activeGrid !== undefined &&
    activeGrid.owner.owner !== 'you' &&
    !terminalControl.needsControl(activeGridKey ?? '');
  const commandItems: PaletteEntry[] = useMemo(() => {
    if (!paletteOpen) return NO_PALETTE_ENTRIES;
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
        run: () => showView('editor'),
      },
      ...(appNavigation.signedIn
        ? [
            {
              id: 'cmd:switchView',
              title: view === 'editor' ? 'Show Dashboard' : 'Show Editor',
              keywords: ['dashboard', 'editor', 'view'],
              group: 'Commands',
              icon: <LayoutDashboard size={14} aria-hidden />,
              combo: comboFor('switchView'),
              run: switchView,
            },
          ]
        : []),
      {
        id: 'cmd:web',
        title: 'Open web page…',
        keywords: ['browser', 'url', 'website'],
        group: 'Commands',
        icon: <IconExternal size={14} />,
        run: () => setWebPromptOpen(true),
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
        id: 'cmd:animations',
        title: settings.animationsEnabled ? 'Animations: off' : 'Animations: on',
        keywords: ['motion', 'accessibility'],
        group: 'Commands',
        icon: <IconSparkle size={14} />,
        run: () => update({ animationsEnabled: !settings.animationsEnabled }),
      },
      {
        id: 'cmd:reduceMotion',
        title: settings.reduceMotion ? 'Reduce motion: off' : 'Reduce motion: on',
        keywords: ['animation', 'accessibility'],
        group: 'Commands',
        icon: <IconSparkle size={14} />,
        run: () => update({ reduceMotion: !settings.reduceMotion }),
      },
      ...(THEMES.length > 1
        ? [
            {
              id: 'cmd:cycleTheme',
              title: 'Cycle theme',
              keywords: ['appearance', 'color scheme'],
              group: 'Commands',
              icon: <IconSettings size={14} />,
              run: () => {
                const i = THEMES.findIndex((t) => t.id === settings.theme);
                update({ theme: THEMES[(i + 1) % THEMES.length].id });
              },
            },
          ]
        : []),
    ];
    if (isDesktop) {
      cmds.push(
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
      );
    }
    if (activeGridKey && activeHasTerminal) {
      cmds.push({
        id: 'cmd:terminal-open-link',
        title: 'Terminal: Open Detected Link…',
        keywords: ['path', 'file link', 'keyboard'],
        group: 'Commands',
        icon: <IconDoc size={14} />,
        run: () => {
          openDetectedLinkIn(activeGridKey);
        },
      });
    }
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
    if (active) {
      cmds.push(
        ...(canUseLocalFileManager(active.home)
          ? [
              {
                id: 'cmd:reveal',
                title: OS_WORDS.revealProject,
                keywords: ['finder', 'file manager', 'show in folder'],
                group: 'Commands' as const,
                icon: <IconExternal size={14} />,
                run: () => post({ type: 'revealInExplorer', path: active.home }),
              },
            ]
          : []),
        {
          id: 'cmd:close',
          title: 'Close active session',
          keywords: ['kill session', 'end session'],
          group: 'Commands',
          icon: <IconTrash size={14} />,
          run: () => requestKill(active.id),
        },
      );
      if (canMoveWindows(active.id))
        cmds.push({
          id: 'cmd:moveSessionNewWindow',
          title: 'Move session to new window',
          keywords: ['detach', 'pop out'],
          group: 'Commands',
          icon: <IconExternal size={14} />,
          run: () =>
            guardSessionRemoval([active.id], 'sessionMove', () =>
              post({ type: 'session:move', sessionId: active.id, target: { kind: 'new' } }),
            ),
        });
      if (canRelaunch(active))
        cmds.push({
          id: 'cmd:relaunch',
          title: 'Relaunch active session',
          keywords: ['restart', 'reload session'],
          group: 'Commands',
          icon: <IconSparkle size={14} />,
          run: () => post({ type: 'relaunch', id: active.id }),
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
            title: canUseLocalFileManager(activeDoc.path) ? 'Open externally' : 'Download',
            keywords: ['browser', 'preview', 'default app'],
            group: 'Commands',
            icon: canUseLocalFileManager(activeDoc.path) ? (
              <IconExternal size={14} />
            ) : (
              <IconDownload size={14} />
            ),
            run: () =>
              canUseLocalFileManager(activeDoc.path)
                ? post({ type: 'openExternalPath', path: activeDoc.path })
                : void downloadFile(activeDoc.path),
          },
        );
      }
      cmds.push(
        ...(canUseLocalFileManager(activeDoc.path)
          ? [
              {
                id: 'cmd:revealFile',
                title: OS_WORDS.revealActiveFile,
                keywords: ['show file'],
                group: 'Commands' as const,
                icon: <IconExternal size={14} />,
                run: () => post({ type: 'revealInExplorer', path: activeDoc.path }),
              },
            ]
          : []),
        {
          id: 'cmd:copyFile',
          title: 'Copy active file path',
          keywords: ['copy path'],
          group: 'Commands',
          icon: <IconCopy size={14} />,
          run: () => copyToClipboard(clipboardPathText(activeDoc.path)),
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
            revertDocByPath(activeDoc.path);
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
    if (closableSessionIds(staleSessionIds(sessions), remoteOf).length > 0) {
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
    for (const l of restartableLanguages(
      languageMachine
        ? (selectedLanguage?.servers ?? [])
        : lspStatuses.filter((s) => !split(s.root).machine),
      languageMachine ? (selectedLanguage?.languages ?? []) : lspLanguages,
    )) {
      if (!languageOwner) continue;
      cmds.push({
        id: `cmd:restartLsp:${l.languageId}`,
        title: languageLabel
          ? `Restart ${l.displayName} language server on ${languageLabel}`
          : `Restart ${l.displayName} language server`,
        keywords: [l.binary, l.languageId, 'lsp', 'language server'],
        group: 'Commands',
        icon: <IconRefresh size={14} />,
        run: () =>
          void callsOn(languageMachine)
            .lsp({ type: 'lsp:restart', languageId: l.languageId })
            .catch(() =>
              pushToast({ message: 'Could not restart the language server.', variant: 'error' }),
            ),
      });
    }
    // Workspace Trust (docs/specs/archive/2026-09-23-workspace-trust.md). "Trust" only asks the host to
    // raise its prompt — the host picks the folder and owns the decision.
    const trustLanguage = trustLanguageFor(
      activeFileLanguage,
      activeFilePath
        ? languageCatalogFor(activeFilePath, lspLanguages, remoteLspCatalogs)
        : lspLanguages,
    );
    const trustTarget = activeFilePath ?? active?.home;
    if (languageOwner && trustLanguage && trustTarget) {
      cmds.push({
        id: 'cmd:trustCurrentFolder',
        title: 'Workspace Trust: Trust Current Folder',
        keywords: ['restricted mode', 'trust', 'language server'],
        group: 'Commands',
        run: () =>
          editing
            .now()
            ?.requestTrust(
              split(trustTarget).machine ? trustTarget : qualify(languageMachine, trustTarget),
              trustLanguage.languageId,
            ),
      });
    }
    if (languageOwner)
      cmds.push({
        id: 'cmd:manageTrust',
        title: languageLabel
          ? `Manage Workspace Trust on ${languageLabel}`
          : 'Manage Workspace Trust',
        keywords: ['restricted mode', 'trusted folders'],
        group: 'Commands',
        // After the palette closes on this run, reopen it narrowed to the trusted folders.
        run: () => setTimeout(() => setPalette({ initialQuery: '>Workspace Trust: Remove' }), 0),
      });
    for (const folder of languageOwner
      ? languageMachine
        ? (selectedLanguage?.trusted ?? [])
        : lspTrust.trusted.filter((path) => !split(path).machine)
      : []) {
      cmds.push({
        id: `cmd:untrust:${folder}`,
        title: languageLabel
          ? `Workspace Trust: Remove ${folder} on ${languageLabel}`
          : `Workspace Trust: Remove ${folder}`,
        keywords: ['untrust', 'revoke', 'restricted mode'],
        group: 'Commands',
        run: () =>
          void callsOn(languageMachine)
            .lsp({ type: 'lsp:trustRevoke', path: folder })
            .then((result) => {
              if ('ok' in result && result.ok && languageMachine)
                setMachineLanguage((current) =>
                  current?.machine === languageMachine
                    ? { ...current, trusted: current.trusted.filter((path) => path !== folder) }
                    : current,
                );
            })
            .catch(() =>
              pushToast({ message: 'Could not update Workspace Trust.', variant: 'error' }),
            ),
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
        run: () => openSettingsAt(undefined),
      },
      {
        id: 'set:library',
        title: 'Open Settings: Library',
        keywords: ['collections', 'shared files', 'agent access'],
        group: 'Settings',
        icon: <IconSettings size={14} />,
        run: () => openSettingsAt('library'),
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
        id: 'set:mcp',
        title: MCP_FIRST.setupCommand,
        keywords: ['mcp', 'claude', 'codex', 'opencode', 'cursor'],
        group: 'Settings',
        icon: <IconSettings size={14} />,
        run: () => openSettingsAt('mcp'),
      },
    ];
    const themeCmds: PaletteEntry[] = (THEMES.length > 1 ? THEMES : []).map((t) => ({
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
      ...sessionRow(s, agents, activeId, { runtime: nextAgentRuntime, askSessionIds }),
      run: () => selectAgent(s.id),
    }));
    const splitCmds: PaletteEntry[] = sessions
      .filter((s) => windowSize !== 'phone' && s.status === 'running' && s.id !== activeId)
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
    paletteOpen,
    windowSize,
    actionMap,
    openActivity,
    layout,
    splitRight,
    moveTabToGroup,
    closeEditorGroup,
    joinEditorGroups,
    focusGroupByCommand,
    active,
    selectAgent,
    nextAgentRuntime,
    askSessionIds,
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
    showView,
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
    remoteOf,
    openTimedMessages,
    lspStatuses,
    lspLanguages,
    lspTrust,
    languageMachine,
    languageOwner,
    languageLabel,
    selectedLanguage,
    remoteLspCatalogs,
    activeFilePath,
    activeFileLanguage,
    guardSessionRemoval,
    appNavigation.signedIn,
    switchView,
    view,
  ]);

  // ---- Dockable layout: render the three regions in the persisted order ----
  const order = parseLayout(settings.layout);
  const visibleOrder = order.filter(
    (r) => !(r === 'sessions' && sidebarCollapsed && !phoneSurface && !narrow),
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

  const sessionsWidth = narrow
    ? '--narrow-sidebar-width'
    : phoneSurface
      ? '--compact-panel-width'
      : '--left-w';
  const explorerWidth = phoneSurface
    ? '--compact-panel-width'
    : narrow || explorerCollapsed
      ? '--rail-w'
      : '--right-w';
  const editorOutline = !phoneSurface && (
    <EditorOutline
      agent={active !== undefined}
      sides={visibleOrder
        .filter((region) => region !== 'sessions' || !narrow)
        .map((region) => ({
          region,
          widthVar: region === 'sessions' ? sessionsWidth : explorerWidth,
        }))}
    />
  );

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
          id={phoneTab && 'compact-terminal'}
          role={phoneTab === 'terminal' ? 'tabpanel' : undefined}
          aria-labelledby={phoneTab === 'terminal' ? 'compact-tab-terminal' : undefined}
          data-dock-region="center"
          data-reorder-edge={reorderEdge}
        >
          {/* Guard the center pane: a render/teardown throw here (e.g. the xterm
            WebGL addon failing to dispose when a running session is closed) would
            otherwise blank the whole React root to black. The boundary catches it
            instead of a void. */}
          <ErrorBoundary>
            <CenterPane
              remoteOf={remoteOf}
              refusalsBySession={refusalsBySession}
              onRefusalClick={openRefusal}
              serverState={serverState}
              onRetryLaunch={(sessionId) => post({ type: 'session:retryLaunch', sessionId })}
              onDiscardLaunch={(sessionId) => post({ type: 'session:discardLaunch', sessionId })}
              mcpNotConnected={mcp.state?.notConnected ?? NO_NOT_CONNECTED}
              mcpEnabled={mcp.state?.enabled ?? false}
              onOpenMcpSettings={openSetUp}
              sessions={sessions}
              hasDiscoverableAgents={listedAgents.length > 0}
              agents={agents}
              repos={state?.repos ?? []}
              activeId={activeId}
              layout={layout}
              phone={!!phoneSurface}
              phoneTerminal={phoneTab === 'terminal'}
              files={files}
              diffs={diffs}
              onFocusGroup={focusGroup}
              onSplitRight={splitRight}
              editorSplitRatio={settings.editorSplitRatio}
              onSplitRatioCommit={(editorSplitRatio) => update({ editorSplitRatio })}
              // A pointer click on the Terminal button leaves focus on the button (main's behaviour,
              // pinned by editor-nav-history-lifecycle); a keyboard landing on it focuses xterm.
              onSelectDoc={(id, group) => activateDocByUser(id, docOwnerId, group, id !== null)}
              onCloseDoc={(id, group, byKey) =>
                closeTabsByUser([id], group, byKey ? 'strip' : 'button')
              }
              onRelaunch={(id) => post({ type: 'relaunch', id })}
              onOpenTimedMessages={openTimedMessages}
              renderSessionBar={(session, visible, split) => {
                const handle = mcp.state?.sessions[session.id]?.handle ?? session.mcpHandle;
                const isAgent = !!session.agentId && !session.agentId.startsWith('shell:');
                const role = isAgent
                  ? sessionPermissionSummary(policyOf(session.id), session.id)?.roleName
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
                    name={
                      isAgent && handle
                        ? displayHandle(handle, directory, networkStore.thisMachine)
                        : session.name
                    }
                    role={role}
                    namingStatus={namingStatus}
                    visible={visible}
                    phone={!!phoneSurface}
                    split={split}
                    control={
                      <SessionControl
                        phone={!!phoneSurface}
                        sessionId={session.id}
                        onTaken={goToTerminal}
                      />
                    }
                    autoResume={
                      isAgent && mayArmResume(session.id)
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
                    onSessionMenu={(button, keyboard) => {
                      const place = hangOn(button);
                      if (isSecondPress(menu, place)) setMenu(null);
                      else openSessionMenu(session, { ...place, keyboard });
                    }}
                    onPermissions={(opener) =>
                      openWorkspacePermissions(session.id, undefined, opener)
                    }
                    onOpen={() => openTimedMessages(session.id)}
                    onScheduleMenu={(next) =>
                      setMenu((open) => (isSecondPress(open, next) ? null : next))
                    }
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
              splitId={shownSplitId}
              onCloseSplit={() => setSplitId(null)}
              onOpenFile={(p, mode) => openFile(p, undefined, mode)}
              onOpenFileAt={openTerminalFileLink}
              onSearchAllFiles={(q) => setPalette({ initialQuery: `/${q}` })}
              onFindInFiles={openGlobalSearch}
              onOpenAsSessionFromTerminal={openAsSessionFromTerminal}
              openAsSessionHintFor={openAsSessionHintFor}
              onOpenWeb={openClickedPage}
              flashTab={backgroundFeedback.flashTab}
              onRevealFolder={(path) => {
                if (canUseLocalFileManager(path)) post({ type: 'revealInExplorer', path });
              }}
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
              onRetryReviewRepo={retryRepo}
              onCloseReview={closeReviewTab}
              onSetReviewSource={setReviewSource}
              onNewSession={() => openNewSession()}
              onOpenCommitFile={openCommitFile}
              onRetargetHistory={retargetGitHistory}
              onReviewCommit={(sha, subject, repoRoot, sessionId) =>
                openReviewForCommit(sha, sessionId, subject, repoRoot, undefined, true)
              }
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
          {!phoneSurface && active && (
            <BottomBar
              {...statusModel}
              branchMenu={(() => {
                const repo = active.repos?.find((r) => r.root === active.activeRepoRoot);
                const git = repo && gitOf(active, repo.root);
                if (!repo || !git) return undefined;
                return (
                  <BranchChip
                    inBar
                    sessionId={active.id}
                    repo={repo}
                    headName={repo.name}
                    git={git}
                    onViewHistory={openGitHistoryTab}
                    onSwitched={refreshChanges}
                    onActivate={() => onRepoContext(repo.root)}
                  />
                );
              })()}
              connection={
                shownDevice?.online === undefined
                  ? undefined
                  : shownDevice.online
                    ? 'Online'
                    : 'Offline'
              }
            />
          )}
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
          widthVar={sessionsWidth}
          compact={!!phoneSurface || narrow}
          hidden={narrow && drawer !== 'sessions'}
          drawer={drawer === 'sessions' ? drawer : undefined}
          edge={centerFacingEdge(visibleOrder, 'sessions')}
          width={settings.leftWidth}
          standardWidth={DEFAULT_SETTINGS.leftWidth}
          onWidthCommit={(w) => commitWidth('sessions', w)}
          onClose={() => togglePanel('sessions')}
          dock={sdock}
          reorderEdge={reorderEdge}
          onPanelContextMenu={onPanelTogglesMenu}
          barless
        >
          <Sidebar
            remoteOf={remoteOf}
            refusalsBySession={refusalsBySession}
            onRefusalClick={openRefusal}
            sessions={treeSessions}
            expandTreeParent={expandTreeParent}
            externalTreeParentIds={state?.externalTreeParentIds}
            projects={state?.projects ?? []}
            windowCount={Math.max(1, winList.length)}
            onNewInProject={(projectId) => setNewSession({ projectId })}
            onConfirm={showConfirm}
            agents={agents}
            activeId={activeId}
            moveGrip={{ onDragStart: sdock.onDragStart, onDragEnd: sdock.onDragEnd }}
            onSelect={selectAgent}
            onNew={() => newAgentRef.current()}
            startInCenter={
              windowSize !== 'phone' &&
              listedAgents.length === 0 &&
              showsCenterEmptyState(sessions.length, layout.groups[0]?.activeDocId ?? null)
            }
            onKill={requestKill}
            onCloseAll={() => {
              const ids = closableSessionIds(closeAllIds(sessions.map((s) => s.id)), remoteOf);
              closeSessions(
                ids,
                'Close all sessions',
                `Close all ${ids.length} session${ids.length === 1 ? '' : 's'}? Running terminals will be terminated.`,
              );
            }}
            onCloseAllStale={closeAllStale}
            onRename={(id, name) => post({ type: 'rename', id, name })}
            onRelaunch={(id) => {
              goToTerminal(id);
              post({ type: 'relaunch', id });
            }}
            onContextMenu={onSessionContextMenu}
            onRowMenu={openSessionMenu}
            sessionsLoaded={sessionsLoaded}
            mcpBadges={mcp.state?.sessions ?? NO_MCP_BADGES}
            quietSessions={mcp.state?.quiet?.sessions}
            mcpNotConnected={mcp.state?.notConnected ?? NO_NOT_CONNECTED}
            mcpEnabled={mcp.state?.enabled ?? false}
            renamingId={renamingId}
            onSetRenaming={(id) => setRenamingId(id ?? undefined)}
            directoryAgents={listedAgents}
            thisMachine={networkStore.thisMachine}
            onSelectDirectory={(id) => appNavigation.navigation.go({ view: 'editor', session: id })}
            onWithheld={askWithheld}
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
        widthVar={explorerWidth}
        compact={!!phoneSurface || narrow || explorerCollapsed}
        tabPanel={
          phoneTab
            ? { id: 'compact-explorer', labelledBy: `compact-tab-${phoneExplorer ?? 'files'}` }
            : undefined
        }
        edge={centerFacingEdge(visibleOrder, 'explorer')}
        width={settings.rightWidth}
        standardWidth={DEFAULT_SETTINGS.rightWidth}
        onWidthCommit={(w) => commitWidth('explorer', w)}
        onClose={() => togglePanel('explorer')}
        dock={edock}
        reorderEdge={reorderEdge}
        onPanelContextMenu={(e) => onPanelTogglesMenu(e, 'explorer')}
        barless
      >
        <div className="right-card" data-edge={centerFacingEdge(visibleOrder, 'explorer')}>
          {!phoneSurface && (
            <RightRail
              changesModel={changesViewModel}
              reviewMode={reviewMode}
              mcpState={mcp.state}
              unreadOutsideScope={
                mcp.state
                  ? unreadNotListed(mcp.state, sessions, sidebarUi.selection, messagesFilterHandle)
                  : undefined
              }
            />
          )}
          {(!explorerCollapsed || explorerOpen || phoneExplorer || compactEditor.explorerMounted) &&
            ahead && (
              <RightPane
                hidden={!phoneExplorer && !explorerOpen && !phoneSurface}
                drawer={drawer === 'explorer' ? drawer : undefined}
                phone={!!phoneSurface}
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
                trees={ahead.trees}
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
                onOpenFile={(p, mode, htmlView) =>
                  openFile(p, undefined, mode, htmlView && { htmlView })
                }
                onOpenMatch={openMatch}
                paneRef={rightPaneRef}
                mcp={mcp}
                messageNetwork={networkStore}
                messageDirectory={directory}
                sessions={sessions}
                sidebarSelection={sidebarUi.selection}
                sidebarSpaceName={sidebarSpaceName}
                selectedAgentHandle={selectedAgentHandle}
                messagesFilterHandle={messagesFilterHandle}
                onMessagesFilterHandleChange={setMessagesFilterHandle}
                onOpenSettings={() => openSettingsAt('mcp')}
                onOpenDiff={(repoRoot, rel, diffScope, mode) =>
                  openDiff(joinPath(repoRoot, rel), undefined, { diffScope, mode })
                }
                setMenu={setMenu}
                menuButton={menu?.trigger?.current}
                revealPath={(path) => post({ type: 'revealInExplorer', path })}
                openExternalApp={(path) => post({ type: 'openExternalPath', path })}
                openWithChooser={(path) => post({ type: 'openWith', path })}
                openAsSession={openNewSession}
                copyToClipboard={copyToClipboard}
                onDeleteFiles={onDeleteFiles}
                onFileRenamed={onFileRenamed}
                onChangeContextMenu={onChangeContextMenu}
                onReviewScope={openReviewScoped}
                onCloseReview={closeReviewTab}
                reviewMode={reviewMode}
                recordFsOp={recordFsOp}
                onContextPath={(p) =>
                  active && post({ type: 'repo:context', sessionId: active.id, path: p })
                }
              />
            )}
        </div>
      </PanelFrame>
    );
  };

  const upgradePolicy = mcp.state?.policy;
  const upgradeSessions: UpgradeSessions =
    upgradePolicy?.migration?.acknowledged === false
      ? Object.fromEntries(
          hostSessions.map((session) => [
            session.id,
            {
              name: session.name,
              onScreenOnly:
                upgradePolicy.assignments.find(
                  ({ point }) => point.kind === 'session' && point.sessionId === session.id,
                )?.assignment.onScreenOnly === true,
            },
          ]),
        )
      : {};
  // Which agents are still here is known only once the sessions are.
  const pendingPermissionUpgrade =
    !migrationDismissed &&
    upgradePolicy?.migration?.acknowledged === false &&
    (!sessionsLoaded || hasUpgradeNews(upgradePolicy.migration, upgradeSessions));
  const permissionUpgradeReady =
    !pendingPermissionUpgrade &&
    (mcp.state ? !mcp.state.loading : state?.sessionsLoaded === true && !state.settings.conduitMcp);
  const policyForUpgrade =
    pendingPermissionUpgrade &&
    sessionsLoaded &&
    !releaseNotesOpen &&
    !settingsOpen &&
    !workspacePermissions &&
    mcp.state?.policy;
  const migration =
    policyForUpgrade && !policyForUpgrade.migration?.acknowledged
      ? policyForUpgrade.migration
      : null;
  const modal = slot.current;
  const pickedAgent: Where = active
    ? {
        parent: state?.projects?.find(({ id }) => id === active.projectId)?.name,
        name: active.name,
      }
    : null;
  const me = directory?.people.find(({ id }) => id === directory.me) ?? null;
  const signIn = desktopAccount ? () => setSignInOpen(true) : undefined;
  const signOut = async () => {
    // On Desktop only what is open from other machines goes with the account.
    const losing = [...getDirtySnapshot()].filter((path) => !isDesktop || split(path).machine);
    if (losing.length > 0) {
      const answer = await dirtyClose.ask({
        reason: 'sessionClose',
        paths: losing,
        running: 0,
        busy: 0,
      });
      if (answer === 'cancel') return;
      letTextGo.current = answer === 'discarded';
    }
    setSigningOut(true);
  };
  const accountMenu = (
    <AccountMenu
      person={me}
      settingsCombo={comboHint('openSettings', settings.shortcuts)}
      openSettings={(opener) => {
        settingsOpenerRef.current = opener;
        openSettingsAt(undefined);
      }}
      signIn={signIn}
      signOut={() => void signOut()}
    />
  );
  const agentAttention = withRemoteNeeds(
    needYou.filter((entry) => entry.kind !== 'request'),
    myAgents(reachable, networkStore.thisMachine),
    snoozedHere,
    mcp.state?.quiet,
  );
  setMarkSource({
    sessions: sidebarAgents,
    done: new Set(finished.map(({ id }) => id)),
    entries: [...needYou.filter((entry) => entry.kind === 'request'), ...agentAttention],
    snoozed: snoozedHere,
    owns: (machine) =>
      machine === null ||
      directory?.machines.some(
        (m) => m.id === machine && 'owner' in m && m.owner === directory.me,
      ) === true,
  });
  needsYouCount.current = projectBellNeeds({
    needs,
    accessRequests: incomingAccess,
    libraryApprovals,
    agentAttention,
    mcp,
    sessions,
    spaceNames,
  }).count;
  const needsYou = (
    <NeedsYou
      needs={needs}
      accessRequests={incomingAccess}
      libraryApprovals={libraryApprovals}
      onLibraryApproval={({ network, id }) =>
        appNavigation.navigation.go({
          view: 'dashboard',
          section: 'library',
          page: 'changes',
          review: { network, id },
        })
      }
      agentAttention={agentAttention}
      onAgentAttention={focusAttention}
      mcp={mcp}
      sessions={sessions}
      spaceNames={spaceNames}
      focus={needsFocus}
      open={needsOpen}
      onOpenChange={(open) => {
        setNeedsOpen(open);
        if (!open) setNeedsFocus(undefined);
      }}
    />
  );
  // On a phone Dashboard's own header holds these two and the app bar is not drawn.
  const folderOf = (on: Resource): string | undefined => {
    if (on.kind !== 'session') return undefined;
    if (on.machine === networkStore.thisMachine)
      return sessions.find((session) => session.id === on.session)?.home;
  };
  const toolsInDashboard = windowSize === 'phone' && view === 'dashboard';
  return (
    <NavigationContext value={appNavigation.navigation}>
      <DialogsContext value={dialogs}>
        <LibraryProvider
          calls={localLibrary}
          copy={localLibraryCopy}
          cloudOrigin={networkStore.origin ?? undefined}
        >
          <SidebarTreeProvider value={sidebarTree}>
            <WorkbenchChromeProvider value={chrome}>
              {migration && policyForUpgrade && !modal && (
                <PermissionsUpgradeDialog
                  migration={migration}
                  editToken={policyForUpgrade.editToken}
                  acknowledge={mcp.acknowledgeMigration}
                  sessions={upgradeSessions}
                  onReview={() => openSettingsAt('mcp', undefined, { mcpTab: 'agents' })}
                  onReviewSession={(id) => {
                    if (!permissionsRef.current.hasPermissions(id)) return;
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
                    updateStatus?.status === 'ready' &&
                    updateStatus.version === releaseNotesView.version
                  }
                  onClose={() => setReleaseNotesView(null)}
                  onShowAllNotes={() => {
                    setReleaseNotesView(null);
                    openSettingsAt('about', undefined, { releaseNotes: true });
                  }}
                />
              )}
              <ThemeGround />
              <MotionStage />
              <Start ready={sessionsLoaded} />
              {/* Each keyed child's key starts with its kind: shell-keys.test.ts. */}
              <div
                className="shell"
                data-phone={view === 'editor' ? phoneSurface : undefined}
                inert={Boolean(migration && policyForUpgrade && !modal)}
              >
                <div ref={navLiveRef} className="sr-only" aria-live="polite" role="status" />
                <div
                  ref={backgroundFeedback.statusRef}
                  className="sr-only bg-open-status"
                  aria-live="polite"
                  role="status"
                />
                <AppBar
                  isDev={!!state?.about?.isDev}
                  where={whereIs(
                    appNavigation.navigation.place,
                    directory,
                    pickedAgent,
                    settingsOpen && (settingsPage ?? true),
                  )}
                  searchHint={comboLabel('openSearch', settings.shortcuts)}
                  searchKeys={ariaKeyShortcut('openSearch', settings.shortcuts)}
                  onSearch={() => setPalette({ initialQuery: '' })}
                  onBack={goBack}
                  onForward={goForward}
                  viewSwitch={appNavigation.signedIn && <ViewSwitch view={view} show={showView} />}
                  canBack={appNavigation.canBack}
                  canForward={appNavigation.canForward}
                  windowButtons={win !== undefined}
                  onContextMenu={onPanelTogglesMenu}
                >
                  {narrow && view === 'editor' && (
                    <button
                      type="button"
                      className="iconbtn"
                      data-editor-drawer-toggle
                      aria-label="Agents pane"
                      aria-controls="editor-agents"
                      title="Agents pane"
                      aria-expanded={drawer === 'sessions'}
                      onClick={(event) => toggleSidebar(event.currentTarget)}
                    >
                      <IconSidebar size={16} />
                    </button>
                  )}
                  <UpdateIcon
                    status={updateStatus}
                    open={
                      updateStatus?.status === 'ready' && updateStatus.releaseNotes?.trim()
                        ? openIncomingNotes
                        : revealUpdate
                    }
                  />
                  {!toolsInDashboard && needsYou}
                  {!toolsInDashboard && accountMenu}
                </AppBar>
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
                {PermissionStoreNotice && (
                  <PermissionStoreNotice
                    saveError={mcp.state?.policy.saveError ?? null}
                    backupWarning={mcp.state?.policy.backupWarning ?? null}
                    readOnly={mcp.state?.policy.readOnly ?? false}
                    onRetry={mcp.retryPolicy}
                  />
                )}
                <div className="views">
                  <div
                    className="workbench"
                    data-phone={phoneSurface}
                    data-narrow={narrow || undefined}
                    data-rail-edge={narrow ? centerFacingEdge(visibleOrder, 'explorer') : undefined}
                    data-covered={view === 'dashboard' || undefined}
                    inert={settingsOpen || view === 'dashboard'}
                    // Panel drags belong to the layout even over children with their own drop handlers.
                    onDragOverCapture={onDockDragOver}
                    onDragLeave={(e) => {
                      if (dragRegionRef.current && leftDropTarget(e)) setDockInsertion(null);
                    }}
                    onDropCapture={onDockDrop}
                    {...quietPointerFocus}
                  >
                    {editorOpened && (
                      <EditorCode
                        shortcuts={settings.shortcuts}
                        outline={!editorHere && editorOutline}
                      />
                    )}
                    {editorOpened && editorHere && (phoneTab || phonePage) && view === 'editor' && (
                      <CompactEditorHeader
                        tab={phoneTab}
                        name={
                          phonePage === 'document'
                            ? (activeDoc?.title ?? pickedAgent?.name ?? 'Document')
                            : (pickedAgent?.name ?? 'Agent')
                        }
                        machine={shownMachine}
                        rename={
                          !phonePage && active && renamingId === active.id
                            ? (draft) => {
                                setRenamingId(undefined);
                                if (draft?.trim())
                                  post({ type: 'rename', id: active.id, name: draft.trim() });
                              }
                            : undefined
                        }
                        changes={
                          changesViewModel.kind === 'ready' ? changesViewModel.count : undefined
                        }
                        back={compactEditor.back}
                        pick={compactEditor.pick}
                        menu={
                          active &&
                          ((event) => {
                            const place = hangOn(event.currentTarget);
                            if (isSecondPress(menu, place)) setMenu(null);
                            else
                              openSessionMenu(active, { ...place, keyboard: event.detail === 0 });
                          })
                        }
                      />
                    )}
                    {editorOpened && editorHere && visibleOrder.map(renderRegion)}
                    {hostSessions.some(({ id }) => split(id).machine !== null) && (
                      <ReadMachinePolicies sessions={hostSessions} onRead={setMachinePolicies} />
                    )}
                    <SessionPermissions
                      open={permissionsOpen ? workspacePermissions : null}
                      sessions={hostSessions}
                      policy={mcp.state?.policy}
                      mcp={mcp}
                      serverConnected={serverState.state === 'connected'}
                      onClose={closeWorkspacePermissions}
                      onOpenInSettings={({ sessionId, opener }) => {
                        if (opener?.isConnected) settingsOpenerRef.current = opener;
                        closeWorkspacePermissions();
                        openAgentSettings(sessionId);
                      }}
                      onOpenActivity={openSessionActivity}
                      onRelaunch={relaunchPermissionSession}
                    />
                  </div>
                  {appNavigation.signedIn && (
                    <DashboardFrame
                      place={appNavigation.dashboard}
                      shown={view === 'dashboard'}
                      inert={settingsOpen}
                      tools={{ needsYou, you: accountMenu }}
                    />
                  )}
                </div>
                {sessionPrefill && (
                  <NewSessionModal
                    key={shownOsOpen ? `os-open:${shownOsOpen.id}` : 'new'}
                    prefill={sessionPrefill}
                    osOpen={shownOsOpen}
                    serverConnected={serverState.state === 'connected'}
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
                    onStarted={(id, dropped) => {
                      newSessionReturnFocus.current = null;
                      // One on this computer comes with the state, which picks it. One elsewhere has to
                      // be asked for: nothing that machine sends chooses an agent here.
                      if (settings.autoSwitchSession) {
                        if (split(id).machine === null) showSession(id);
                        else appNavigation.navigation.go({ view: 'editor', session: id });
                      }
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
                    onAddActivityException={({ row, tool, scope }, machine) => {
                      const id =
                        row.trace?.facts.principal.kind === 'session'
                          ? qualify(machine, row.trace.facts.principal.sessionId)
                          : null;
                      if (!id || !permissionsRef.current.hasPermissions(id)) return;
                      setActivityExceptionSeed({ sessionId: id, tool, scope });
                      openAgentSettings(id);
                    }}
                    initialTab={settingsTab}
                    phone={windowSize === 'phone'}
                    initialAboutReleaseNotes={settingsAboutReleaseNotes}
                    initialCli={settingsFocusCli}
                    initialMcpTab={settingsMcpTab}
                    initialAgentKey={settingsAgentKey}
                    initialMachineId={settingsMachineId}
                    onOpenSessionActivity={openSessionActivity}
                    onRelaunchPermissionSession={relaunchPermissionSession}
                    navSeq={settingsSeq}
                    about={state?.about}
                    onClose={closeSettings}
                    onPageChange={setSettingsPage}
                    signOut={() => void signOut()}
                    onCheckUpdate={() => post({ type: 'updateCheck' })}
                    onRelaunch={() => post({ type: 'updateRelaunch' })}
                    updateStatus={updateStatus}
                    serverConnected={serverState.state === 'connected'}
                    onSetChangesView={onSetChangesView}
                  />
                )}
                {webPromptOpen && (
                  <WebPromptModal
                    onClose={() => setWebPromptOpen(false)}
                    onSubmit={openAskedPage}
                  />
                )}
                {palette && (
                  <SearchBar
                    key={`palette:${palette.initialQuery}`}
                    items={searchItems}
                    commandItems={commandItems}
                    recentItems={recentItems}
                    quickOpenCombo={
                      quickOpenAction && effectiveCombo(quickOpenAction, settings.shortcuts)
                    }
                    initialQuery={palette.initialQuery}
                    search={searchPlaces}
                    onClose={() => setPalette(null)}
                  />
                )}
                {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
                {sharing && (
                  <ShareDialog
                    on={sharing}
                    folder={folderOf(sharing)}
                    onClose={() => setSharing(null)}
                  />
                )}
                {desktopAccount && signInOpen && (
                  <DesktopSignInDialog account={desktopAccount} onClose={closeSignIn} />
                )}
                {desktopAccount && <JoinedNews account={desktopAccount} />}
                {isDesktop && (
                  <LinksReplacedNotice
                    calls={thisComputer.linksReplaced}
                    permissionUpgradeReady={permissionUpgradeReady}
                    closeRetiredTabs={closeRetiredTabs}
                    account={desktopAccount}
                    signIn={signIn}
                    signingIn={signInOpen}
                  />
                )}
                {signingOut && (
                  <SignOutHere
                    onClose={(signedOut) => {
                      setSigningOut(false);
                      if (!signedOut) letTextGo.current = false;
                    }}
                  />
                )}
                {modal?.kind === 'dirty' && (
                  <DirtyCloseDialog key={`dialog:${modal.key}`} {...modal.props} />
                )}
                {quitLocked && <QuitScrim />}
                {modal?.kind === 'confirm' && (
                  <ConfirmDialog
                    key={`dialog:${modal.key}`}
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
                    sessions={sessions}
                    announce={(t) => {
                      if (navLiveRef.current) navLiveRef.current.textContent = t;
                    }}
                  />
                </Toasts>
              </div>
            </WorkbenchChromeProvider>
          </SidebarTreeProvider>
        </LibraryProvider>
      </DialogsContext>
    </NavigationContext>
  );
}
