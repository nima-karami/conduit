import type { Directory } from '@conduit/protocol/network/directory';
import type { Handle } from '@conduit/workspace/conduit-mcp/types';
import { split } from '@conduit/workspace/contracts/machine-id';
import { folderKey } from '@conduit/workspace/folder-key';
import type { ChangeKind, RepoChanges } from '@conduit/workspace/protocol';
import type { SpaceSelection } from '@conduit/workspace/sidebar-state';
import type { Session } from '@conduit/workspace/types';
import { useEffect, useImperativeHandle, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import type { MenuState } from '../components/context-menu';
import { useMenuButton } from '../components/menu-button';
import type { OpenMode } from '../editor/docs';
import type { DeleteOutcome } from '../files/delete-confirm';
import { FilesView, type FilesViewHandle } from '../files/files-view';
import type { FsOp } from '../files/fs-undo';
import type { HtmlView } from '../html/html-view-store';
import { IconMore, IconPlus, IconRefresh } from '../icons';
import { changesLoad, useLoad } from '../load-times';
import { networkComposeTargets } from '../messages/conduit-mcp-view-model';
import { MessagesPane } from '../messages/messages-pane';
import type { MessagesFilter } from '../messages/messages-scope';
import { createPersonMailStatus } from '../messages/person-mail-status';
import type { ConduitMcpApi } from '../messages/use-conduit-mcp';
import { useSurface } from '../motion/surfaces';
import type { TreeStore } from '../prewarm/tree-store';
import { reviewModeStatusLabel } from '../review/review-commit';
import { getReviewNav, subscribeReviewNav } from '../review/review-nav-store';
import { ReviewNavigator } from '../review/review-navigator';
import type { ReviewScope } from '../review/review-scope';
import type { SearchPaneHandle, SearchPaneToggles, SearchScopeModel } from '../search/search-pane';
import type { FolderSectionModel } from '../sessions/session-sections';
import { ChangesView, type ChangesViewProps } from '../source-control/changes-view';
import type { ChangesModel } from '../source-control/changes-view-model';
import { CHROME_STR } from './chrome-strings';
import { type MoveGrip, panelMoveDragProps } from './panel-move-grip';
import type { NetworkStore } from './seams';
import { useMarked } from './use-marked';
import { useWorkbenchChromeState } from './workbench-chrome-state';

/** Imperative handle so App's Mod+Shift+F can switch to the Files tab and focus the search input. */
export interface RightPaneHandle {
  /** `seed` replaces the query (and runs it); without one the previous query is kept and selected. */
  openSearch(seed?: string, toggles?: SearchPaneToggles): void;
  /** Switch to the Files tab and reveal+highlight `path` in the tree. */
  revealInTree(path: string): void;
  /** Open a thread or composer in Messages. The app sets the view and its scope. */
  showMessages(threadId: string | null, to?: Handle): void;
}

/** Where the Messages tab lands; `seq` remounts the pane so a repeat jump re-applies. */
interface MessagesNav {
  threadId: string | null;
  seq: number;
  to?: Handle;
}

/** Records how long the list took from the click that asked for it. */
function ChangesLoad({ sessionId, model }: { sessionId: string; model: ChangesModel }) {
  const ready = model.kind === 'no-repos' || (model.kind === 'ready' && !model.loading);
  useLoad(changesLoad(sessionId), 'changes', sessionId, ready);
  return null;
}

export function RightPane({
  sessionId,
  hidden,
  phone = false,
  drawer,
  sections,
  trees,
  rowChanges,
  osDropSeam,
  openAsSessionHint,
  reviewRepoChanges,
  changesModel,
  onOpenFile,
  onOpenMatch,
  setMenu,
  menuButton,
  revealPath,
  openExternalApp,
  openWithChooser,
  openAsSession,
  copyToClipboard,
  onDeleteFiles,
  onFileRenamed,
  onReviewScope,
  reviewMode,
  moveGrip,
  onMoveMenu,
  paneRef,
  recordFsOp,
  onContextPath,
  activeTarget,
  searchScope,
  mcp,
  messageNetwork,
  messageDirectory,
  sessions,
  sidebarSelection,
  sidebarSpaceName,
  selectedAgentHandle,
  messagesFilterHandle,
  onMessagesFilterHandleChange,
  onOpenSettings,
  onCloseReview,
  ...changesProps
}: Omit<ChangesViewProps, 'model' | 'collapsedRepos' | 'headSlot' | 'reviewing'> & {
  sessionId: string | undefined;
  hidden?: boolean;
  phone?: boolean;
  drawer?: 'explorer';
  sections: FolderSectionModel[];
  /** The app's: this panel unmounts while it is collapsed. */
  trees: TreeStore;
  rowChanges: ReadonlyMap<string, ChangeKind>;
  osDropSeam: boolean;
  /** `in <project name>` on the explorer's Open as new session (mf-files §2.8). */
  openAsSessionHint?: string;
  /** Review mode's navigator: every repo's changes, or the session root's when none is
   *  detected (reviewRepoChangesFor). */
  reviewRepoChanges: readonly RepoChanges[] | undefined;
  changesModel: ChangesModel;
  onOpenFile: (absPath: string, mode?: OpenMode, htmlView?: HtmlView) => void;
  onOpenMatch: (abs: string, line: number, column: number, mode?: OpenMode) => void;
  setMenu: (m: MenuState | null) => void;
  /** The button whose menu is open. */
  menuButton?: Element | null;
  revealPath: (path: string) => void;
  /** Open a file with its OS-default app (shell.openPath). */
  openExternalApp: (path: string) => void;
  /** Open the OS "Open with…" application chooser for a file. */
  openWithChooser: (path: string) => void;
  /** Open the New Session flow prefilled with a folder as the working directory. */
  openAsSession: (dir: string) => void;
  copyToClipboard: (text: string) => void;
  onDeleteFiles: (
    nodes: { path: string; kind: 'dir' | 'file' }[],
    afterDeleted: (outcome: DeleteOutcome) => void,
  ) => void;
  onFileRenamed: (fromPath: string, toPath: string) => void;
  /** Review mode's navigator section icons (§2 Lane D). */
  onReviewScope: (scope: ReviewScope, repoRoot?: string) => void;
  reviewMode: boolean;
  // Barless panel: the title band is the panel-move drag surface.
  moveGrip?: MoveGrip;
  onMoveMenu?: (anchor: DOMRect) => void;
  paneRef?: React.MutableRefObject<RightPaneHandle | null>;
  /** Record a successful fs op into the app-level undo stack. */
  recordFsOp?: (op: FsOp) => void;
  /** Multi-repo auto-follow: report a clicked file/folder path so the active repo follows it. */
  onContextPath?: (absPath: string) => void;
  searchScope?: SearchScopeModel;
  /** Messaging state and requests; the Messages tab is app-wide, not per session. */
  mcp: ConduitMcpApi;
  messageNetwork?: NetworkStore;
  messageDirectory?: Directory | null;
  sessions: readonly Session[];
  sidebarSelection: SpaceSelection;
  sidebarSpaceName: string | null;
  selectedAgentHandle: Handle | null;
  messagesFilterHandle: MessagesFilter | undefined;
  onMessagesFilterHandleChange: (handle: Handle | null) => void;
  onOpenSettings: () => void;
}) {
  // Undefined on a phone, which has no title row; null until the row is there.
  const [slot, setHeadSlot] = useState<HTMLSpanElement | null>(null);
  const headSlot = phone ? undefined : slot;
  // Fully controlled: App's chrome state is the one view authority (sidebar-agent-tree plan T1.3).
  const { rightTab: tab } = useWorkbenchChromeState();
  const messagePerson = messageDirectory?.me;
  const here = messageNetwork?.thisMachine ?? null;
  const messageTargets =
    tab === 'messages' && messageDirectory
      ? networkComposeTargets(messageDirectory, here).filter(
          ({ personTarget }) =>
            !personTarget ||
            personTarget.machine !== here ||
            !mcp.state?.enabled ||
            !mcp.state.sessions[personTarget.session]?.handle,
        )
      : undefined;
  const machineId = sessionId === undefined ? null : split(sessionId).machine;
  const machine = messageDirectory?.machines.find(({ id }) => id === machineId);
  const [personMail] = useState(createPersonMailStatus);
  const mailReceipts = useSyncExternalStore(personMail.subscribe, personMail.snapshot);
  useEffect(
    () =>
      tab === 'messages' && messagePerson && messageNetwork
        ? personMail.connect(messageNetwork, messagePerson)
        : undefined,
    [tab, messagePerson, messageNetwork, personMail],
  );
  const navModel = useSyncExternalStore(subscribeReviewNav, getReviewNav);
  const [statusText, setStatusText] = useState('');
  const [messageActions, setMessageActions] = useState<HTMLSpanElement | null>(null);
  const nextStatusText =
    reviewMode && navModel ? reviewModeStatusLabel(navModel.source) : 'Changes';
  useEffect(() => {
    setStatusText(nextStatusText);
  }, [nextStatusText]);
  // Bridge to the SearchPane's input focus (lives inside FilesView when the Files tab is active).
  const searchPaneRef = useRef<SearchPaneHandle | null>(null);
  // Bridge to FilesView's reveal-in-tree (also only mounted on the Files tab).
  const filesPaneRef = useRef<FilesViewHandle | null>(null);
  // The folder bars' collapse set and the Changes repo collapse set, owned here so they
  // outlive FilesView / ChangesView (each unmounts while the other tab is active) and a session
  // switch.
  const [collapsedFolders] = useState(() => new Set<string>());
  const changesCollapsedRef = useRef<Set<string>>(new Set());
  const [messagesNav, setMessagesNav] = useState<MessagesNav>({
    threadId: null,
    seq: 0,
  });

  // Held here so the field is still out after a visit to another view.
  const [searchOpen, setSearchOpen] = useState(false);
  const filesMenu = useMenuButton(() => [
    {
      label: CHROME_STR.searchInFiles,
      onClick: (by) => {
        flushSync(() => setSearchOpen(true));
        searchPaneRef.current?.focusInput(by?.byMouse);
      },
    },
  ]);
  const newInFiles = useMenuButton(() => {
    const files = filesPaneRef.current;
    const create = files?.create;
    return [
      { label: CHROME_STR.newFile, disabled: !create, onClick: () => create?.('file') },
      { label: CHROME_STR.newFolder, disabled: !create, onClick: () => create?.('dir') },
      ...(files?.attach
        ? [{ label: CHROME_STR.attachDirectory, separatorBefore: true, onClick: files.attach }]
        : []),
    ];
  });
  const closeSearch = () => {
    searchPaneRef.current?.clear();
    setSearchOpen(false);
    filesMenu.trigger.current?.focus();
  };

  useImperativeHandle(
    paneRef,
    () => ({
      // App switches the view and opens the panel before calling any of these (runInPane).
      openSearch(seed?: string, toggles?: SearchPaneToggles) {
        setSearchOpen(true);
        // SearchPane may mount in this commit; its layout effect has published the handle by then.
        requestAnimationFrame(() => {
          const pane = searchPaneRef.current;
          if (!pane) return;
          if (seed === undefined) pane.focusInput();
          else pane.setQuery(seed, toggles);
        });
      },
      revealInTree(path: string) {
        // FilesView may have just mounted (was on Changes) — reveal next frame.
        requestAnimationFrame(() => filesPaneRef.current?.revealInTree(path));
      },
      showMessages(threadId, to) {
        setMessagesNav((cur) => ({ threadId, to, seq: cur.seq + 1 }));
      },
    }),
    [],
  );

  const viewRef = useRef<HTMLElement>(null);
  useMarked(viewRef, '.panel--explorer', 'data-has-view');
  useSurface(viewRef, { id: 'right-view', layer: 'view', home: 'right', shows: tab });

  return (
    <aside
      ref={viewRef}
      id="right-pane"
      hidden={hidden}
      data-compact-drawer={drawer}
      inert={hidden}
      className="rightpane"
      data-right-view={tab}
      aria-label={CHROME_STR.view[tab]}
      tabIndex={0}
      onKeyDown={(e) => {
        if (
          e.target === e.currentTarget &&
          (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))
        ) {
          e.preventDefault();
          onMoveMenu?.(e.currentTarget.getBoundingClientRect());
        }
      }}
    >
      {!phone && (
        <div className="panel-head" {...panelMoveDragProps(moveGrip)}>
          <span className="panel-title">{CHROME_STR.view[tab]}</span>
          {tab === 'changes' && <span ref={setHeadSlot} className="panel-head__slot" />}
          {tab === 'files' && sessionId !== undefined && (
            <span className="panel-head__actions">
              <button
                type="button"
                className="iconbtn iconbtn--sm"
                title={CHROME_STR.refreshFiles}
                aria-label={CHROME_STR.refreshFiles}
                onClick={() => filesPaneRef.current?.refresh()}
              >
                <IconRefresh size={15} />
              </button>
              <button
                {...newInFiles.pressed}
                type="button"
                className="iconbtn iconbtn--sm"
                title={CHROME_STR.newInFiles}
                aria-label={CHROME_STR.newInFiles}
              >
                <IconPlus size={15} />
              </button>
              {newInFiles.menu}
              <button
                {...filesMenu.pressed}
                type="button"
                className="iconbtn iconbtn--sm"
                title={CHROME_STR.filesMenu}
                aria-label={CHROME_STR.filesMenu}
              >
                <IconMore size={15} />
              </button>
              {filesMenu.menu}
            </span>
          )}
          {tab === 'messages' && <span ref={setMessageActions} className="panel-head__actions" />}
        </div>
      )}
      {tab === 'changes' && sessionId !== undefined && (
        <span className="sr-only" role="status">
          {statusText}
        </span>
      )}
      {tab === 'messages' ? (
        <MessagesPane
          key={`${messagesNav.seq}/${messagePerson ?? ''}`}
          api={mcp}
          headerActions={phone ? undefined : messageActions}
          networkTargets={messageTargets}
          queuePersonMail={messageNetwork?.personMail ? personMail.queue : undefined}
          mailReceipts={mailReceipts}
          dismissMailReceipt={personMail.dismiss}
          sessions={sessions}
          selection={sidebarSelection}
          spaceName={sidebarSpaceName}
          selectedAgentHandle={selectedAgentHandle}
          filterHandle={messagesFilterHandle}
          offlineMachine={
            machine && 'online' in machine && !machine.online ? machine.name : undefined
          }
          onFilterHandleChange={onMessagesFilterHandleChange}
          onOpenSettings={onOpenSettings}
          initialThreadId={messagesNav.threadId}
          initialRecipient={messagesNav.to}
        />
      ) : tab === 'changes' ? (
        sessionId === undefined || changesModel.kind === 'no-session' ? null : reviewMode ? (
          <ReviewNavigator
            model={navModel}
            repoChanges={reviewRepoChanges}
            onAction={changesProps.onAction}
            onRefresh={changesProps.onRefresh}
            onReviewScope={onReviewScope}
            headSlot={headSlot}
            reviewTitle={changesProps.reviewTitle}
            onCloseReview={onCloseReview}
          />
        ) : (
          <>
            <ChangesLoad sessionId={sessionId} model={changesModel} />
            <ChangesView
              bareRepo={!phone}
              model={changesModel}
              collapsedRepos={changesCollapsedRef.current}
              activeTarget={activeTarget}
              {...changesProps}
              onReviewScope={onReviewScope}
              headSlot={headSlot}
            />
          </>
        )
      ) : sessionId === undefined ? null : (
        <FilesView
          sessionId={sessionId}
          activeTarget={activeTarget}
          sections={sections}
          rowChanges={rowChanges}
          osDropSeam={osDropSeam}
          openAsSessionHint={openAsSessionHint}
          onOpenFile={onOpenFile}
          onOpenMatch={onOpenMatch}
          setMenu={setMenu}
          menuButton={menuButton}
          revealPath={revealPath}
          openExternalApp={openExternalApp}
          openWithChooser={openWithChooser}
          openAsSession={openAsSession}
          copyToClipboard={copyToClipboard}
          onDelete={onDeleteFiles}
          onRenamed={onFileRenamed}
          searchPaneRef={searchPaneRef}
          searchShown={phone || searchOpen}
          onSearchClose={phone ? undefined : closeSearch}
          filesPaneRef={filesPaneRef}
          folderUi={{ trees, collapsed: collapsedFolders }}
          recordFsOp={recordFsOp}
          onContextPath={onContextPath}
          searchScope={searchScope}
          branchOf={(section) => {
            const repo = sessions
              .find((s) => s.id === sessionId)
              ?.repos?.find((r) => folderKey(r.root) === section.key);
            return repo && changesProps.renderChip(repo, section.label);
          }}
        />
      )}
    </aside>
  );
}
