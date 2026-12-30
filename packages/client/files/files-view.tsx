import { split } from '@conduit/workspace/contracts/machine-id';
import { dropIntent, topLevelPaths } from '@conduit/workspace/drop-intent';
import { folderKey } from '@conduit/workspace/folder-key';
import { countNoun } from '@conduit/workspace/menu-selection';
import { type ChangeKind, MAX_PROBE_PATHS } from '@conduit/workspace/protocol';
import type { ConflictPolicy } from '@conduit/workspace/workbench/conflict';
import {
  DRAG_OUT_MODE,
  osFileClipboardSupported,
  platformFromNavigator,
} from '@conduit/workspace/workbench/drag-out-policy';
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ActiveTarget } from '../active-target';
import { fsDndCopy, fsDndImport, fsDndMove, isHosted, pathForDroppedFile, post } from '../bridge';
import type { MenuState } from '../components/context-menu';
import { matchNativeFileDrop, startNativeFileDrag } from '../drag-drop/native-file-drag';
import { installOsDropSeam } from '../drag-drop/os-drop-seam';
import { getDirtySnapshot } from '../editor/dirty-store';
import type { OpenMode } from '../editor/docs';
import { useMachineChoices } from '../folder-browser/machine-choices';
import { RemoteAddFolder } from '../folder-browser/remote-add-folder';
import { requestHost } from '../host-request';
import type { HtmlView } from '../html/html-view-store';
import { liftGhost } from '../motion/drag-ghost';
import { useMovingRows } from '../motion/moving-rows';
import { type Group, useUnfolding } from '../motion/unfolding';
import { createOsClipboardCopier } from '../os-clipboard-copy';
import { pushToast } from '../overlays/toast-store';
import type { TreeStore } from '../prewarm/tree-store';
import { SearchPane, type SearchPaneHandle, type SearchScopeModel } from '../search/search-pane';
import {
  type FolderSectionModel,
  folderForPath,
  missingTransitions,
} from '../sessions/session-sections';
import { SERVICE_UNAVAILABLE_COPY } from '../shell/server-unavailable';
import {
  ConflictDialog,
  type ConflictPrompt,
  type ConflictResolution,
} from '../source-control/conflict-dialog';
import { repoBaseName } from '../source-control/repo-display';
import { TERMINAL_PATH_MIME } from '../terminal/terminal-drop';
import { type DroppedPath, mapDropItems, type OsDropPlan, planOsDrop } from '../workbench/os-drop';
import { rendererPlatform } from '../workbench/platform-words';
import { subscribeToBrowserDrops, useBrowserDrop } from './browser-drop';
import { afterPaste, clipboardPathText, type FilesClipboard } from './clipboard-paths';
import type { DeleteOutcome } from './delete-confirm';
import { canUseLocalFileManager } from './download-file';
import { fileNameOf, isSearchActive, joinPath, parentDir } from './file-tree';
import { createFolderActions, type FolderActionOutcome } from './folder-actions';
import { buildFolderMenuItems } from './folder-menu';
import {
  type FilesPaneApi,
  FolderSection,
  type FolderSectionHandle,
  isOsFileDrag,
} from './folder-section';
import type { FsOp } from './fs-undo';
import { MissingFolder } from './missing-folder';

// Fallback row height (px) used before a real `.filerow` is measured; corrected on first mount.
const DEFAULT_ROW_HEIGHT = 25;
const DRAG_OUT = DRAG_OUT_MODE[platformFromNavigator(navigator.platform)];

/** Folder sections fold as one: what is in the pressed one is uncovered, those below ride. */
const FOLDERS: Group = {
  blocks: '.files-section, .files-missing',
  lines: '.files-section__tree .filerow',
  chevron: '.files__collapse svg',
  owns: (section, _row, stoodIn) => stoodIn.includes(section),
};
const rowKeyOf = (element: HTMLElement) => element.dataset.row ?? null;

const STR = {
  copiedPath: 'Copied path',
  attached: (n: string) => `Attached ${n}`,
  notFound: (n: string) => `${n} not found`,
  reconnected: (n: string) => `${n} reconnected`,
  attachToSession: 'Attach to session',
  copyInto: (n: string) => `Copy into ${n}/`,
  cancel: 'Cancel',
  attachFailed: (names: string[]) => `Couldn't attach ${names.join(', ')}`,
  attachedN: (n: number) => `Attached ${countNoun(n, 'folder', 'folders')}`,
};
// Host-local stat per path; a slow disk still answers well inside this.
const PROBE_TIMEOUT_MS = 15_000;

declare global {
  interface Window {
    /** Dev/test perf counters read by the explorer virtualization smoke check (numbers only). */
    __conduitFilesPerf?: { mountedRowCount: number; totalRowCount: number };
  }
}

export interface FilesViewHandle {
  /** Expand the owning folder's tree down to `absPath`, loading dirs as needed, and highlight it. */
  revealInTree(absPath: string): void;
  refresh(): void;
  /** In the folder that was used last, or the first. Absent where there is no folder. */
  create?(kind: 'file' | 'dir'): void;
  /** Absent where folders cannot be added. */
  attach?(): void;
}

/** Outlives this view and a session switch. `collapsed` holds folder keys. */
export interface FolderUiCache {
  trees: TreeStore;
  collapsed: Set<string>;
}

export interface FilesViewProps {
  sessionId: string;
  sections: FolderSectionModel[];
  rowChanges: ReadonlyMap<string, ChangeKind>;
  /** about?.e2e === true */
  osDropSeam: boolean;
  /** `in <project name>` */
  openAsSessionHint?: string;
  folderUi: FolderUiCache;
  activeTarget: ActiveTarget | null;
  // `mode` lets the explorer double-click open a permanent tab while single-click previews.
  onOpenFile: (absPath: string, mode?: OpenMode, htmlView?: HtmlView) => void;
  /** Multi-repo auto-follow: report a clicked file/folder path so the active repo follows it. */
  onContextPath?: (absPath: string) => void;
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
  filesPaneRef: React.MutableRefObject<FilesViewHandle | null>;
  // App owns the destructive flow (confirm + recycle-bin / permanent fallback + closing
  // any open doc tab for each deleted file). It reports each pass's outcome so the tree
  // refreshes the affected parents and announces what happened.
  onDelete: (
    nodes: { path: string; kind: 'dir' | 'file' }[],
    afterDeleted: (outcome: DeleteOutcome) => void,
  ) => void;
  // A file or folder was renamed or moved on disk; open tabs at or under it follow it.
  onRenamed: (fromPath: string, toPath: string) => void;
  // Forwarded so the parent's openSearch() can focus the search input.
  searchPaneRef: React.MutableRefObject<SearchPaneHandle | null>;
  /** Whether the search field is out; results keep it out whatever this says. */
  searchShown?: boolean;
  onSearchClose?: () => void;
  /** Record a successful fs op into the app-level undo stack. */
  recordFsOp?: (op: FsOp) => void;
  searchScope?: SearchScopeModel;
  /** A folder's branch control; nothing where it is no repository. */
  branchOf?: (section: FolderSectionModel) => React.ReactNode;
}

export function FilesView({
  sessionId,
  sections,
  rowChanges,
  osDropSeam,
  openAsSessionHint,
  folderUi,
  activeTarget,
  onOpenFile,
  onContextPath,
  onOpenMatch,
  setMenu,
  menuButton = null,
  revealPath,
  openExternalApp,
  openWithChooser,
  openAsSession,
  copyToClipboard,
  filesPaneRef,
  onDelete,
  onRenamed,
  searchPaneRef,
  searchShown = true,
  onSearchClose,
  recordFsOp,
  searchScope,
  branchOf,
}: FilesViewProps) {
  const present = sections.filter((s) => !s.missing);
  const presentRef = useRef(present);
  presentRef.current = present;
  const homePath = present[0]?.path;
  const [searchText, setSearchText] = useState('');
  const [pendingReveal, setPendingReveal] = useState<{ sessionId: string; path: string } | null>(
    null,
  );
  // D5 drag-and-drop, pane-wide so moves between folders work (spec §2.2). `draggedPaths` is the
  // internal drag set ([] for an OS-origin drag); `dropTargetPath` is the SINGLE folder path to
  // highlight — keyed on its own path so only one row or section lights up (spec M1).
  const [draggedPaths, setDraggedPaths] = useState<string[]>([]);
  const [dropTargetPath, setDropTargetPath] = useState<string | null>(null);
  // True while a drag/paste batch is committing — blocks a second drop / paste (no double-submit).
  const [committing, setCommitting] = useState(false);
  const committingRef = useRef(false);
  committingRef.current = committing;
  // The active name-collision prompt (resolves the batch loop's awaited choice), or null.
  const [conflict, setConflict] = useState<{
    prompt: ConflictPrompt;
    resolve: (r: ConflictResolution) => void;
  } | null>(null);
  // In-app cut/copy clipboard of paths (keyboard drag-alternative, WCAG 2.5.7). Not the OS clipboard.
  const [clipboard, setClipboard] = useState<FilesClipboard>(null);
  const liveRef = useRef<HTMLDivElement>(null);
  const [, setLayoutTick] = useState(0);

  const handles = useRef(new Map<string, FolderSectionHandle>());
  const lastUsed = useRef<string | null>(null);
  const handleRefs = useRef(new Map<string, (h: FolderSectionHandle | null) => void>());
  const handleRefFor = (key: string) => {
    let fn = handleRefs.current.get(key);
    if (!fn) {
      fn = (h) => {
        if (h) handles.current.set(key, h);
        else handles.current.delete(key);
      };
      handleRefs.current.set(key, fn);
    }
    return fn;
  };
  const sectionFor = useCallback((abs: string) => {
    const owner = folderForPath(
      presentRef.current.map((s) => s.path),
      abs,
    );
    return owner === undefined ? undefined : handles.current.get(folderKey(owner));
  }, []);

  // Row-list virtualization over ONE shared scroller: every section windows its own rows
  // against it (packages/client/files/tree-window.ts computeSectionWindow), so N folders stay bounded.
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const [rowHeight, setRowHeight] = useState(DEFAULT_ROW_HEIGHT);
  const rowHeightRef = useRef(rowHeight);
  rowHeightRef.current = rowHeight;

  // A callback ref re-measures and rebinds the observer on every (re)mount. The same observer
  // watches each section, so one growing re-renders the others: their offsets moved.
  const resizeObs = useRef<ResizeObserver | null>(null);
  const setScrollerRef = useCallback((el: HTMLDivElement | null) => {
    resizeObs.current?.disconnect();
    resizeObs.current = null;
    scrollerRef.current = el;
    if (!el) return;
    setViewportHeight(el.clientHeight);
    const ro = new ResizeObserver(() => {
      setViewportHeight(el.clientHeight);
      setLayoutTick((t) => t + 1);
    });
    ro.observe(el);
    resizeObs.current = ro;
  }, []);
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    const ro = resizeObs.current;
    if (!el || !ro) return;
    for (const child of el.children) ro.observe(child);
  });

  // Measure a real row's height (font-scale-dependent, so not a constant). Runs each render but
  // only writes on a change, so it self-settles.
  useLayoutEffect(() => {
    const el = scrollerRef.current?.querySelector<HTMLElement>('.filerow');
    if (!el) return;
    const h = el.getBoundingClientRect().height;
    if (h > 0 && Math.abs(h - rowHeightRef.current) > 0.5) setRowHeight(h);
  });
  // A --font-scale change (a style edit on <html>) resizes rows via CSS without a React render,
  // so re-measure on that mutation too.
  useEffect(() => {
    const remeasure = () => {
      const el = scrollerRef.current?.querySelector<HTMLElement>('.filerow');
      if (!el) return;
      const h = el.getBoundingClientRect().height;
      if (h > 0 && Math.abs(h - rowHeightRef.current) > 0.5) setRowHeight(h);
    };
    const obs = new MutationObserver(remeasure);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
    return () => obs.disconnect();
  }, []);

  const scrollTo = useCallback((top: number) => {
    const el = scrollerRef.current;
    if (!el) return;
    const rh = rowHeightRef.current;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + rh > el.scrollTop + el.clientHeight) el.scrollTop = top + rh - el.clientHeight;
    setScrollTop(el.scrollTop);
  }, []);

  // The pane's figure is the sum over every section (spec §2.2).
  const perf = useRef(new Map<string, { mountedRowCount: number; totalRowCount: number }>());
  const onPerf = useCallback(
    (key: string, counts: { mountedRowCount: number; totalRowCount: number }) => {
      if (counts.mountedRowCount === 0 && counts.totalRowCount === 0) perf.current.delete(key);
      else perf.current.set(key, counts);
      let mountedRowCount = 0;
      let totalRowCount = 0;
      for (const c of perf.current.values()) {
        mountedRowCount += c.mountedRowCount;
        totalRowCount += c.totalRowCount;
      }
      window.__conduitFilesPerf = { mountedRowCount, totalRowCount };
    },
    [],
  );

  // The pane queue can drain before this session's folder sections have mounted.
  useEffect(() => {
    if (!pendingReveal) return;
    if (pendingReveal.sessionId !== sessionId) {
      setPendingReveal(null);
      return;
    }
    const section = sectionFor(pendingReveal.path);
    if (!section) return;
    section.revealInTree(pendingReveal.path);
    setPendingReveal(null);
  });

  /** Announce an outcome via the polite live region (things only visible users get from toasts). */
  const announce = useCallback((msg: string) => {
    if (liveRef.current) liveRef.current.textContent = msg;
  }, []);

  const osCopier = useMemo(
    () =>
      createOsClipboardCopier({
        enabled: isHosted && osFileClipboardSupported(platformFromNavigator(navigator.platform)),
        request: requestHost,
        report: (message) => {
          pushToast({ message, variant: 'error' });
          announce(message);
        },
      }),
    [announce],
  );

  /** Prompt for a name collision; resolves the batch loop's awaited choice. */
  const promptConflict = (destPath: string, remaining: number) =>
    new Promise<ConflictResolution>((resolve) => {
      const existing = sectionFor(destPath)?.entryAt(destPath);
      setConflict({
        prompt: {
          name: fileNameOf(destPath),
          targetName: fileNameOf(parentDir(destPath)),
          destIsDir: existing?.isDir === true,
          destChildCount: existing?.children,
          remaining,
        },
        resolve: (r) => {
          setConflict(null);
          resolve(r);
        },
      });
    });

  const callDnd = (op: 'move' | 'copy', source: string, dest: string, policy: ConflictPolicy) =>
    op === 'copy'
      ? fsDndCopy(source, dest, { onConflict: policy })
      : fsDndMove(source, dest, { onConflict: policy });

  const refreshDir = (dir: string) => sectionFor(dir)?.refreshDir(dir);

  /**
   * Drive N single-item move/copy ops with per-item conflict resolution. First attempt uses the
   * 'error' policy to detect a collision; on EEXIST it prompts (or applies a sticky "apply to
   * all" choice). A non-conflict failure stops the batch and reports (items so far stay applied,
   * each its own undo entry). Selection + focus follow the landed items.
   */
  const runBatch = async (
    items: { source: string; op: 'move' | 'copy'; dest: string }[],
    targetDir: string,
  ) => {
    if (items.length === 0 || committingRef.current) return;
    setCommitting(true);
    let sticky: ConflictResolution['action'] | null = null;
    const landed: string[] = [];
    const refreshDirs = new Set<string>([targetDir]);
    const verb = items[0].op === 'copy' ? 'Copied' : 'Moved';
    try {
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        let res = await callDnd(it.op, it.source, it.dest, 'error');
        if (!res.ok && res.code === 'EEXIST') {
          let action = sticky;
          if (!action) {
            const r = await promptConflict(it.dest, items.length - i - 1);
            action = r.action;
            if (r.applyToAll) sticky = r.action;
          }
          if (action === 'cancel') {
            announce(`Skipped ${fileNameOf(it.source)}`);
            continue;
          }
          res = await callDnd(
            it.op,
            it.source,
            it.dest,
            action === 'replace' ? 'replace' : 'rename',
          );
        }
        if (!res.ok) {
          pushToast({
            message: `Couldn't ${it.op} ${fileNameOf(it.source)}: ${res.error}`,
            variant: 'error',
          });
          break;
        }
        recordFsOp?.({ kind: it.op, from: it.source, to: res.path });
        if (it.op === 'move') onRenamed(it.source, res.path);
        landed.push(res.path);
        if (it.op === 'move') refreshDirs.add(parentDir(it.source));
        refreshDirs.add(parentDir(res.path));
      }
    } finally {
      setCommitting(false);
    }
    for (const d of refreshDirs) refreshDir(d);
    if (landed.length > 0) {
      sectionFor(targetDir)?.selectMany(landed);
      announce(
        `${verb} ${landed.length} item${landed.length === 1 ? '' : 's'} to ${fileNameOf(targetDir)}`,
      );
    }
  };

  /** Build move/copy items from sources + a target folder, then run the batch. */
  const moveOrCopyInto = async (
    sources: string[],
    targetDir: string,
    modifiers: { ctrl?: boolean; shift?: boolean; alt?: boolean },
  ) => {
    const items = sources.flatMap((source) => {
      const intent = dropIntent({ source, targetDir, modifiers });
      return intent ? [{ source, op: intent.op, dest: intent.dest }] : [];
    });
    await runBatch(items, targetDir);
  };

  // Import OS files/folders dropped from outside into `targetDir`, one source at a time so a
  // collision opens the same conflict dialog as an internal move (spec §D).
  const importOsPaths = async (paths: string[], targetDir: string) => {
    const sources = paths.filter(Boolean);
    if (sources.length === 0) {
      pushToast({ message: 'Could not read the dropped file paths.', variant: 'error' });
      return;
    }
    if (committingRef.current) return;
    setCommitting(true);
    let sticky: ConflictResolution['action'] | null = null;
    const landed: string[] = [];
    try {
      for (let i = 0; i < sources.length; i++) {
        const src = sources[i];
        const destPath = joinPath(targetDir, fileNameOf(src));
        let res = await fsDndImport([src], targetDir, { onConflict: 'error' });
        if (!res.ok && res.code === 'EEXIST') {
          let action = sticky;
          if (!action) {
            const r = await promptConflict(destPath, sources.length - i - 1);
            action = r.action;
            if (r.applyToAll) sticky = r.action;
          }
          if (action === 'cancel') {
            announce(`Skipped ${fileNameOf(src)}`);
            continue;
          }
          res = await fsDndImport([src], targetDir, {
            onConflict: action === 'replace' ? 'replace' : 'rename',
          });
        }
        if (!res.ok) {
          pushToast({ message: `Couldn't add ${fileNameOf(src)}: ${res.error}`, variant: 'error' });
          break;
        }
        landed.push(...res.paths);
      }
    } finally {
      setCommitting(false);
    }
    refreshDir(targetDir);
    if (landed.length > 0) {
      const n = landed.length;
      announce(`Added ${n} item${n === 1 ? '' : 's'} to ${fileNameOf(targetDir)}`);
      pushToast({
        message: `Added ${n} item${n === 1 ? '' : 's'} to the project.`,
        variant: 'info',
      });
    }
  };

  const importBrowserFiles = useBrowserDrop(sessionId);
  useEffect(
    () =>
      subscribeToBrowserDrops((dir, n) => {
        const section = sectionFor(dir);
        if (!section) return;
        section.refreshDir(dir);
        announce(`Added ${n} item${n === 1 ? '' : 's'} to ${fileNameOf(dir)}`);
      }),
    [announce, sectionFor],
  );

  const endDrag = () => {
    setDraggedPaths([]);
    setDropTargetPath(null);
  };
  const pane: FilesPaneApi = {
    draggedPaths,
    dropTargetPath,
    committing,
    hasClipboard: clipboard !== null,
    setDropTarget: setDropTargetPath,
    startDrag(paths, grabbedPath, e) {
      const top = topLevelPaths(paths);
      if (isHosted && DRAG_OUT === 'native' && !split(grabbedPath).machine) {
        e.preventDefault();
        startNativeFileDrag(sessionId, top, grabbedPath, endDrag);
      } else {
        e.dataTransfer.effectAllowed = 'copyMove';
        e.dataTransfer.setData('text/plain', top.join('\n'));
        e.dataTransfer.setData(TERMINAL_PATH_MIME, grabbedPath);
        liftGhost(e, e.currentTarget as HTMLElement);
      }
      setDraggedPaths(top);
    },
    endDrag,
    dropOn(e, targetDir) {
      const native = matchNativeFileDrop(e.dataTransfer);
      const osDrop = isOsFileDrag(e);
      const sources =
        native?.paths ??
        (osDrop
          ? []
          : draggedPaths.length > 0
            ? draggedPaths
            : topLevelPaths(e.dataTransfer.getData('text/plain').split('\n').filter(Boolean)));
      endDrag();
      if (sources.length > 0) {
        void moveOrCopyInto(sources, targetDir, {
          ctrl: e.ctrlKey,
          shift: e.shiftKey,
          alt: e.altKey,
        });
        return;
      }
      if (!osDrop) return;
      if (split(targetDir).machine) {
        void importBrowserFiles(e.dataTransfer, targetDir);
        return;
      }
      // Step 1 (spec §2.7) runs synchronously: DataTransfer items go dead after the event.
      const items = mapDropItems(
        Array.from(e.dataTransfer.items ?? [])
          .filter((it) => it.kind === 'file')
          .map((it) => {
            const f = it.getAsFile();
            const entry = it.webkitGetAsEntry?.() ?? null;
            return {
              path: f ? pathForDroppedFile(f) : '',
              entry: entry ? { isDirectory: entry.isDirectory } : null,
            };
          }),
      );
      void enterAtStep2(items, targetDir, e.clientX, e.clientY);
    },
    cut(paths) {
      const eff = topLevelPaths(paths);
      if (eff.length === 0) return;
      setClipboard({ op: 'move', paths: eff });
      announce(`Cut ${eff.length} item${eff.length === 1 ? '' : 's'}`);
    },
    copy(paths) {
      const eff = topLevelPaths(paths);
      if (eff.length === 0) return;
      setClipboard({ op: 'copy', paths: eff });
      announce(`Copied ${eff.length} item${eff.length === 1 ? '' : 's'}`);
      void osCopier(sessionId, eff);
    },
    paste(targetDir) {
      if (!clipboard) return;
      const cb = clipboard;
      void moveOrCopyInto(cb.paths, targetDir, { ctrl: cb.op === 'copy' }).then(() => {
        setClipboard((now) => afterPaste(now, cb));
      });
    },
    clearClipboard: () => setClipboard(null),
    announce,
    scrollTo,
    menuButton,
    branchOf,
    closeMenu: () => setMenu(null),
    openFolderMenu(section, at, first) {
      const items = buildFolderMenuItems(
        section,
        {
          makeHome: mayAdd ? () => void actions.makeHome(section) : undefined,
          reveal: canUseLocalFileManager(section.path) ? () => revealPath(section.path) : undefined,
          copyPath: () => {
            copyToClipboard(clipboardPathText(section.path));
            announce(STR.copiedPath);
          },
          remove: () => void removeFolder(section),
          addFolder: mayAdd ? addFolder : undefined,
        },
        rendererPlatform,
      );
      setMenu({
        ...at,
        items: [
          ...first,
          ...items.map((it, n) => (n === 0 ? { ...it, separatorBefore: true } : it)),
        ],
      });
    },
  };

  const elsewhere = split(sessionId).machine;
  const machines = useMachineChoices();
  // Only a machine's owner may widen what others reach there (Network core §8).
  const mayAdd = elsewhere === null || machines.some(({ id, mine }) => id === elsewhere && mine);
  const actions = useMemo(
    () =>
      createFolderActions({
        sessionId,
        request: requestHost,
        post,
        toast: pushToast,
        dirtyPaths: getDirtySnapshot,
        mayAdd,
      }),
    [sessionId, mayAdd],
  );

  // ---- OS drop → attach or copy (spec §2.7) ----
  // Pane-wide: a second OS drop anywhere is refused from the first's probe until its menu closes.
  const dropPending = useRef(false);
  const sectionsRef = useRef(sections);
  sectionsRef.current = sections;

  const attachDropped = async (plan: OsDropPlan, targetDir: string) => {
    const { attached, failed } = await actions.attach(plan.attach);
    if (plan.copy.length > 0) await importOsPaths(plan.copy, targetDir);
    if (failed.length > 0) {
      pushToast({ message: STR.attachFailed(failed.map(repoBaseName)), variant: 'error' });
    }
    if (attached.length > 0) announce(STR.attachedN(attached.length));
  };

  const enterAtStep2 = async (
    dropped: readonly DroppedPath[],
    targetDir: string,
    x: number,
    y: number,
  ) => {
    if (dropPending.current || committingRef.current) return;
    dropPending.current = true;
    const unknown = dropped.filter((d) => d.isDir === null).map((d) => d.path);
    const probed = new Map<string, boolean>();
    for (let i = 0; i < unknown.length; i += MAX_PROBE_PATHS) {
      const paths = unknown.slice(i, i + MAX_PROBE_PATHS);
      const r = await requestHost(
        (requestId) => ({ type: 'folder:probe', requestId, paths }),
        ['folder:probeResult'],
        PROBE_TIMEOUT_MS,
      );
      if (r?.error === 'server-unavailable') {
        pushToast({ message: SERVICE_UNAVAILABLE_COPY, variant: 'error' });
        break;
      }
      // probeFolder reports `exists` only for a directory; no reply reads as a file.
      for (const res of r?.results ?? []) probed.set(res.path, res.exists);
    }
    const items = dropped.map((d) => ({
      path: d.path,
      isDir: d.isDir ?? probed.get(d.path) ?? false,
    }));
    const all = items.map((i) => i.path);
    const plan = planOsDrop(
      items,
      sectionsRef.current.map((s) => s.path),
    );
    if (plan.attach.length === 0) {
      dropPending.current = false;
      await importOsPaths(all, targetDir);
      return;
    }
    setMenu({
      x,
      y,
      keyboard: true,
      items: [
        { label: STR.attachToSession, onClick: () => void attachDropped(plan, targetDir) },
        {
          label: STR.copyInto(fileNameOf(targetDir)),
          onClick: () => void importOsPaths(all, targetDir),
        },
        { label: STR.cancel, onClick: () => {} },
      ],
      onClosed: () => {
        dropPending.current = false;
      },
    });
  };
  const enterRef = useRef(enterAtStep2);
  enterRef.current = enterAtStep2;
  useEffect(
    () => installOsDropSeam(osDropSeam, (i) => enterRef.current(i.items, i.targetDir, i.x, i.y)),
    [osDropSeam],
  );
  // A session switch cancels the drop menu (spec §4): its targets belonged to the old session.
  // biome-ignore lint/correctness/useExhaustiveDependencies: sessionId is the trigger
  useEffect(() => {
    if (dropPending.current) setMenu(null);
  }, [sessionId]);

  // Focus follows a folder the user just added or located, once its section arrives with the
  // next `state` (spec §10); a remove moves it to a neighbouring section's chevron.
  const [addingThere, setAddingThere] = useState<{ session: string; replacing?: string } | null>(
    null,
  );
  const addFolder = () =>
    elsewhere ? setAddingThere({ session: sessionId }) : void actions.add().then(onOutcome);
  /** Search hides the tree: its own state and our mirror go, so what comes next is in sight. */
  const showTree = () => {
    searchPaneRef.current?.clear();
    setSearchText('');
  };
  useImperativeHandle(filesPaneRef, () => ({
    revealInTree(absPath: string) {
      showTree();
      setPendingReveal({ sessionId, path: absPath });
    },
    refresh() {
      for (const section of handles.current.values()) section.refreshAll();
    },
    create:
      homePath === undefined
        ? undefined
        : (kind) => {
            const used =
              lastUsed.current === null ? undefined : handles.current.get(lastUsed.current);
            showTree();
            (used ?? handles.current.get(folderKey(homePath)))?.create(kind);
          },
    attach: mayAdd ? addFolder : undefined,
  }));
  const [pendingFocusKey, setPendingFocusKey] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: sections is the re-trigger; handles are refs
  useEffect(() => {
    if (pendingFocusKey === null) return;
    const h = handles.current.get(pendingFocusKey);
    if (!h) return;
    h.focusCollapse();
    setPendingFocusKey(null);
  }, [pendingFocusKey, sections]);
  const onOutcome = (o: FolderActionOutcome) => {
    if (o.kind === 'added' || o.kind === 'located') setPendingFocusKey(o.key);
    if (o.kind === 'added') announce(STR.attached(o.name));
  };
  const removingSection = useMovingRows(
    scrollerRef,
    sections.map((section) => section.key),
    rowKeyOf,
    false,
    ':scope > [data-row]:not([data-leaving])',
  );
  useUnfolding(scrollerRef, [...folderUi.collapsed].join('\n'), FOLDERS);
  const removeFolder = async (section: FolderSectionModel) => {
    const o = await actions.remove(section, removingSection(section.key));
    if (o.kind !== 'removed') return;
    const i = sections.findIndex((s) => s.key === section.key);
    const next =
      sections.slice(i + 1).find((s) => !s.missing) ??
      sections.slice(0, i).findLast((s) => !s.missing);
    if (next) handles.current.get(next.key)?.focusCollapse();
  };

  // Announce a folder going missing or coming back (spec §10). Only within one session: a
  // switch replaces the list, it doesn't transition it.
  const prevSections = useRef<{ sessionId: string; sections: FolderSectionModel[] } | null>(null);
  useEffect(() => {
    const prev = prevSections.current;
    prevSections.current = { sessionId, sections };
    if (!prev || prev.sessionId !== sessionId) return;
    const { lost, back } = missingTransitions(prev.sections, sections);
    const msgs = [...lost.map(STR.notFound), ...back.map(STR.reconnected)];
    if (msgs.length > 0) announce(msgs.join('. '));
  }, [sessionId, sections, announce]);

  const toggleCollapsed = (key: string) => {
    if (folderUi.collapsed.has(key)) folderUi.collapsed.delete(key);
    else folderUi.collapsed.add(key);
    setLayoutTick((t) => t + 1);
  };

  const searchActive = isSearchActive(searchText);

  return (
    <>
      {/* hideResultsWhenEmpty keeps the search bar compact while the tree shows below. */}
      <SearchPane
        sessionId={sessionId}
        folders={sections}
        onOpenMatch={onOpenMatch}
        paneRef={searchPaneRef}
        onTextChange={setSearchText}
        hideResultsWhenEmpty={!searchActive}
        scope={searchScope}
        hidden={!searchShown && !searchActive}
        onEscape={onSearchClose}
      />
      {/* Kept mounted while search is active so every section keeps its tree state. */}
      <div
        ref={setScrollerRef}
        hidden={searchActive}
        className="rightpane__scroll rightpane__scroll--files"
        onFocusCapture={(e) => {
          const used = e.target.closest<HTMLElement>('.files-section')?.dataset.row;
          if (used !== undefined) lastUsed.current = used;
        }}
        onScroll={() => {
          const el = scrollerRef.current;
          if (el) setScrollTop(el.scrollTop);
        }}
        onContextMenu={(e) => {
          if (e.target !== e.currentTarget || homePath === undefined) return;
          e.preventDefault();
          handles.current.get(folderKey(homePath))?.openRootMenu({ x: e.clientX, y: e.clientY });
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget) {
            for (const h of handles.current.values()) h.clearSelection();
          }
          setMenu(null);
        }}
        // Space outside every section targets home (the first present folder).
        onDragOver={(e) => {
          if (homePath === undefined) return;
          if (draggedPaths.length === 0 && !isOsFileDrag(e)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect =
            draggedPaths.length > 0 && !isOsFileDrag(e) && !e.ctrlKey ? 'move' : 'copy';
          setDropTargetPath(homePath);
        }}
        onDragLeave={(e) => {
          // Fires only when the drag leaves the scroller entirely (relatedTarget is outside
          // it), so clear whatever was highlighted — a section OR a specific folder row.
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
          setDropTargetPath(null);
        }}
        onDrop={(e) => {
          if (homePath === undefined) return;
          if (draggedPaths.length === 0 && (e.dataTransfer.files?.length ?? 0) === 0) return;
          e.preventDefault();
          pane.dropOn(e, homePath);
        }}
      >
        {sections.map((section) =>
          section.missing ? (
            <MissingFolder
              key={section.key}
              section={section}
              onLocate={
                !mayAdd
                  ? undefined
                  : elsewhere
                    ? () => setAddingThere({ session: sessionId, replacing: section.path })
                    : () => void actions.locate(section).then(onOutcome)
              }
              onRemove={section.kind === 'attached' ? () => void removeFolder(section) : undefined}
            />
          ) : (
            <FolderSection
              key={section.key}
              section={section}
              pane={pane}
              view={{ scrollTop, viewportHeight, rowHeight }}
              collapsed={folderUi.collapsed.has(section.key)}
              onToggleCollapsed={() => toggleCollapsed(section.key)}
              activeTarget={activeTarget}
              trees={folderUi.trees}
              rowChanges={rowChanges}
              openAsSessionHint={openAsSessionHint}
              onPerf={onPerf}
              handleRef={handleRefFor(section.key)}
              onOpenFile={onOpenFile}
              onContextPath={onContextPath}
              setMenu={setMenu}
              revealPath={revealPath}
              openExternalApp={openExternalApp}
              openWithChooser={openWithChooser}
              openAsSession={openAsSession}
              copyToClipboard={copyToClipboard}
              onDelete={onDelete}
              onRenamed={onRenamed}
              recordFsOp={recordFsOp}
            />
          ),
        )}
      </div>
      <div ref={liveRef} className="sr-only" aria-live="polite" role="status" />
      {addingThere && (
        <RemoteAddFolder
          sessionId={addingThere.session}
          replacing={addingThere.replacing}
          onAdded={(path) => {
            setAddingThere(null);
            // The list in front is another agent's by now.
            if (addingThere.session !== sessionId) return;
            const kind = addingThere.replacing === undefined ? 'added' : 'located';
            onOutcome({ kind, key: folderKey(path), name: repoBaseName(path) });
          }}
          onClose={() => {
            setAddingThere(null);
            if (homePath !== undefined) handles.current.get(folderKey(homePath))?.focusCollapse();
          }}
        />
      )}
      {conflict && (
        <ConflictDialog prompt={conflict.prompt} onResolve={(r) => conflict.resolve(r)} />
      )}
    </>
  );
}
