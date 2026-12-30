import { dropIntent } from '@conduit/workspace/drop-intent';
import { folderKey } from '@conduit/workspace/folder-key';
import { countNoun } from '@conduit/workspace/menu-selection';
import { isAncestorOf } from '@conduit/workspace/owning-session';
import type { ChangeKind } from '@conduit/workspace/protocol';
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { ActiveTarget } from '../active-target';
import { fsMutate, post, subscribe } from '../bridge';
import type { MenuItem, MenuState } from '../components/context-menu';
import { EmptyState } from '../components/empty-state';
import { useRemovable } from '../components/row-removal';
import type { OpenMode } from '../editor/docs';
import type { HtmlView } from '../html/html-view-store';
import { IconFolder, IconMore, IconPlus } from '../icons';
import { beginLoad, drawnLoad, folderLoad, leaveLoad } from '../load-times';
import { useArrivingRows } from '../loading/arriving-rows';
import { LevelWater } from '../loading/level-water';
import { Awaited } from '../loading/loading';
import { middleClickProps } from '../middle-click';
import { useMovingRows } from '../motion/moving-rows';
import { useSlidingFill } from '../motion/sliding-fill';
import { type Group, useUnfolding } from '../motion/unfolding';
import { pushToast } from '../overlays/toast-store';
import type { TreeStore } from '../prewarm/tree-store';
import type { FolderSectionModel } from '../sessions/session-sections';
import { useSettings } from '../settings/settings';
import { rendererPlatform } from '../workbench/platform-words';
import { type DeleteOutcome, deleteOutcomeAnnouncement } from './delete-confirm';
import { canUseLocalFileManager, downloadFile } from './download-file';
import { buildExplorerMenuItems, resolveExplorerTargets } from './explorer-menu';
import { FileTypeIcon } from './file-icons';
import {
  ancestorDirChain,
  fileNameOf,
  findFileByKey,
  findNode,
  joinPath,
  nearestSurvivor,
  nextVisiblePath,
  parentDir,
  pathsToRefresh,
  renameSelectionRange,
  resolveCreateTarget,
  type TreeNode,
  validateName,
  visibleOrder,
} from './file-tree';
import {
  activePath,
  clearSelection,
  EMPTY_SELECTION,
  reconcile,
  type SelectionState,
  selectAll,
  selectMany,
  selectOne,
  selectRange,
  toggle as toggleSelection,
} from './file-tree-selection';
import { FolderBar, type FolderMenuPlace } from './folder-bar';
import type { FsOp } from './fs-undo';
import { TreeChevron, TreeChevronSpacer } from './tree-chevron';
import { computeSectionWindow } from './tree-window';

// Rows mounted above/below the viewport to absorb fling without mounting the whole tree.
const OVERSCAN_ROWS = 8;
// The roving-focus movement keys, shared by the unmodified, Shift (extend) and Ctrl (preserve)
// forms so all three move focus identically.
const MOVE_KEYS: Record<string, 'up' | 'down' | 'first' | 'last' | undefined> = {
  ArrowDown: 'down',
  ArrowUp: 'up',
  Home: 'first',
  End: 'last',
};

/**
 * A transient inline edit in the tree (L2). `create` shows an empty editable row in
 * `dir` (for a new file or folder); `rename` swaps an existing row's label for a
 * prefilled input. The draft holds the typed `name` and a UI-side validation `error`.
 */
type Draft =
  | { mode: 'create'; kind: 'file' | 'dir'; dir: string; name: string; error: string | null }
  | {
      mode: 'rename';
      kind: 'file' | 'dir';
      path: string;
      dir: string;
      name: string;
      error: string | null;
    };

export interface FolderSectionHandle {
  /** Expands the section first when collapsed. */
  revealInTree(absPath: string): void;
  refreshAll(): void;
  refreshDir(dir: string): void;
  selectMany(paths: string[]): void;
  /** Starts a file or folder beside the active row, or at the root. */
  create(kind: 'file' | 'dir'): void;
  /** The bar's chevron button. */
  focusCollapse(): void;
  /** For the pane's conflict prompt, which names what already sits at the destination. */
  entryAt(path: string): { isDir: boolean; children?: number } | null;
  /** The pane's empty space (below every section) acts on the home section. */
  openRootMenu(at: { x: number; y: number }): void;
  clearSelection(): void;
}

export interface FilesPaneApi {
  draggedPaths: readonly string[];
  dropTargetPath: string | null;
  committing: boolean;
  hasClipboard: boolean;
  setDropTarget(path: string | null): void;
  startDrag(paths: string[], grabbedPath: string, e: React.DragEvent): void;
  endDrag(): void;
  dropOn(e: React.DragEvent, targetDir: string): void;
  cut(paths: string[]): void;
  copy(paths: string[]): void;
  paste(targetDir: string): void;
  clearClipboard(): void;
  announce(msg: string): void;
  /** Brings the row at this absolute content offset of the shared scroller into view. */
  scrollTo(top: number): void;
  openFolderMenu(section: FolderSectionModel, at: FolderMenuPlace, first: MenuItem[]): void;
  /** The button whose menu is open. */
  menuButton: Element | null;
  branchOf?: (section: FolderSectionModel) => React.ReactNode;
  closeMenu(): void;
}

export interface FolderSectionProps {
  /** Never missing. */
  section: FolderSectionModel;
  pane: FilesPaneApi;
  view: { scrollTop: number; viewportHeight: number; rowHeight: number };
  collapsed: boolean;
  onToggleCollapsed: () => void;
  activeTarget: ActiveTarget | null;
  trees: TreeStore;
  rowChanges: ReadonlyMap<string, ChangeKind>;
  openAsSessionHint?: string;
  onPerf: (key: string, counts: { mountedRowCount: number; totalRowCount: number }) => void;
  handleRef: (h: FolderSectionHandle | null) => void;
  onOpenFile: (absPath: string, mode?: OpenMode, htmlView?: HtmlView) => void;
  onContextPath?: (absPath: string) => void;
  setMenu: (m: MenuState | null) => void;
  revealPath: (path: string) => void;
  openExternalApp: (path: string) => void;
  openWithChooser: (path: string) => void;
  openAsSession: (dir: string) => void;
  copyToClipboard: (text: string) => void;
  onDelete: (
    nodes: { path: string; kind: 'dir' | 'file' }[],
    afterDeleted: (outcome: DeleteOutcome) => void,
  ) => void;
  onRenamed: (fromPath: string, toPath: string) => void;
  recordFsOp?: (op: FsOp) => void;
}

/** True when the drag carries OS files (from Explorer/Finder), not a tree node. */
export const isOsFileDrag = (e: React.DragEvent) => e.dataTransfer.types.includes('Files');

/** Effective destination FOLDER for a drop on `node`: a dir targets itself, a file its parent. */
const dropFolderFor = (node: { path: string; kind: 'dir' | 'file' }): string =>
  node.kind === 'dir' ? node.path : parentDir(node.path);

export function FolderSection({
  section,
  pane,
  view,
  collapsed,
  onToggleCollapsed,
  activeTarget,
  trees,
  rowChanges,
  openAsSessionHint,
  onPerf,
  handleRef,
  onOpenFile,
  onContextPath,
  setMenu,
  revealPath,
  openExternalApp,
  openWithChooser,
  openAsSession,
  copyToClipboard,
  onDelete,
  onRenamed,
  recordFsOp,
}: FolderSectionProps) {
  const { settings } = useSettings();
  const root = section.path;
  const key = section.key;
  const treeId = `files-tree-${key.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  const roots = useSyncExternalStore(
    useCallback((cb) => trees.subscribe(root, cb), [trees, root]),
    () => trees.nodes(root),
  );
  const [answered, setAnswered] = useState(false);
  const loaded = answered || trees.entries(root, root) !== undefined;
  const [failed, setFailed] = useState<string | null>(null);
  // The single active inline draft (create or rename), or null.
  const [draft, setDraft] = useState<Draft | null>(null);
  // Multi-select state (ctrl/cmd toggle + shift range). The anchor (`activePath`) drives the
  // create-target. See docs/specs/archive/2026-06-27-explorer-multiselect.md. Per section (spec §2.2).
  const [selection, setSelection] = useState<SelectionState>(EMPTY_SELECTION);
  // Roving keyboard focus over the visible rows (the row that owns tabIndex=0).
  const [focusPath, setFocusPath] = useState<string | null>(null);
  const focusPathRef = useRef<string | null>(null);
  focusPathRef.current = focusPath;
  // A deleted focus row + the visible order it was deleted from, until the refresh removes it.
  const focusRescue = useRef<{ order: string[]; gone: string } | null>(null);
  // Spring-loaded folders: a hover timer + the dir it targets + dirs this drag auto-expanded.
  const springTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const springTargetRef = useRef<string | null>(null);
  const springOpened = useRef<Set<string>>(new Set());
  // The file the tree is currently expanding toward. A ref so the dirEntries-driven
  // advance reads it without re-subscribing.
  const revealTargetRef = useRef<string | null>(null);
  // The revealed path whose scroll-into-view has already run. The revealed row is pinned into the
  // window only until then: pins widen the window contiguously, so a permanent pin on a deep file
  // would mount every row between it and wherever the user scrolls.
  const scrolledRevealRef = useRef<string | null>(null);
  const collapseRef = useRef<HTMLButtonElement>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  // The tree's first-row offset inside the shared scroller's content (spec §2.2 layout).
  const [sectionTop, setSectionTop] = useState(0);
  const sectionTopRef = useRef(0);
  sectionTopRef.current = sectionTop;
  const { rowHeight } = view;
  const rowHeightRef = useRef(rowHeight);
  rowHeightRef.current = rowHeight;

  // Runs every render, writing only on a change: an earlier section growing moves this one
  // without re-rendering it, and the pane re-renders every section when any of them resizes.
  useLayoutEffect(() => {
    const el = treeRef.current;
    const scroller = el?.closest<HTMLElement>('.rightpane__scroll--files');
    if (!el || !scroller) return;
    // A section on its way to its place counts from the place (motion/moving-rows.ts).
    const off = Number.parseFloat(el.parentElement?.style.translate.split(' ')[1] ?? '') || 0;
    const top =
      el.getBoundingClientRect().top -
      off -
      scroller.getBoundingClientRect().top +
      scroller.scrollTop;
    if (Math.abs(top - sectionTopRef.current) > 0.5) setSectionTop(top);
  });

  const scrollPathIntoView = useCallback(
    (p: string) => {
      const idx = visibleOrder(trees.nodes(root)).indexOf(p);
      if (idx < 0) return;
      pane.scrollTo(sectionTopRef.current + idx * rowHeightRef.current);
    },
    [pane, trees, root],
  );

  // Before the effect that asks: a machine that can't be reached answers at once.
  useEffect(() => {
    return subscribe((msg) => {
      if (msg.type !== 'dirEntries' || !isAncestorOf(key, folderKey(msg.path))) return;
      drawnLoad(folderLoad(msg.path));
      if (msg.error !== undefined) {
        if (msg.path === root) setFailed(msg.error);
        return;
      }
      if (msg.path === root) {
        setAnswered(true);
        setFailed(null);
      }
      trees.set(root, msg.path, msg.unread ? null : msg.entries, msg.asked);
    });
  }, [trees, key, root]);

  const waits = !loaded && !collapsed;
  const listWaits = waits && failed === null && roots.length === 0;
  const arrival = useArrivingRows(listWaits ? [key] : []);
  useLayoutEffect(() => {
    if (!waits) return;
    beginLoad(folderLoad(root), 'folder', root);
    return () => leaveLoad(folderLoad(root));
  }, [waits, root]);

  // What is kept shows at once and is read again behind it.
  useEffect(() => {
    const release = trees.hold(root);
    for (const dir of pathsToRefresh(trees.nodes(root), root))
      post({ type: 'readDir', path: dir, auto: true });
    return release;
  }, [trees, root]);

  // A kept list may be old, so opening a folder always reads it again.
  const openFolder = useCallback(
    (dir: string, auto?: true) => {
      if (!auto) beginLoad(folderLoad(dir), 'folder', dir);
      if (trees.entries(root, dir)) drawnLoad(folderLoad(dir));
      trees.expand(root, dir);
      post({ type: 'readDir', path: dir, ...(auto && { auto }) });
    },
    [trees, root],
  );

  // Prune the selection whenever the visible tree changes (collapse, refresh, rename, delete,
  // drag-move) so it never references vanished rows. reconcile returns the same reference when
  // nothing changed, so this never loops. See spec §3.
  useEffect(() => {
    const order = visibleOrder(roots);
    setSelection((s) => reconcile(s, order));
    // The delete's own refresh is what makes the row vanish, so the rescue lands here rather
    // than at delete time (selection-aware-context-menus spec §12).
    const rescue = focusRescue.current;
    if (rescue && !order.includes(rescue.gone)) {
      focusRescue.current = null;
      setFocusPath(nearestSurvivor(rescue.order, rescue.gone, new Set(order)));
    }
  }, [roots]);

  // Expand the tree down to a file, as far as the folders are known; the next answer re-drives this
  // via the roots effect below until the whole chain is present. The highlight is not set here: it
  // is derived.
  const advanceReveal = useCallback(() => {
    const target = revealTargetRef.current;
    if (!target) return;
    const chain = ancestorDirChain(target, root);
    if (chain.length === 0) return; // not under this folder (yet) — wait or skip
    let nodes = trees.nodes(root);
    if (nodes.length === 0) return; // root not loaded yet — wait for it
    for (const dir of chain.slice(1)) {
      const dirKey = folderKey(dir);
      const inNodes = (all: TreeNode[]) =>
        all.find((n) => n.kind === 'dir' && folderKey(n.path) === dirKey);
      let node = inNodes(nodes);
      if (!node) return;
      if (!node.expanded) {
        openFolder(node.path, true);
        node = findNode(trees.nodes(root), node.path);
      }
      if (!node?.children) return;
      nodes = node.children;
    }
    revealTargetRef.current = null;
  }, [trees, root, openFolder]);
  // `roots` is a re-trigger (not read here) — each tree growth re-drives the in-progress reveal.
  // biome-ignore lint/correctness/useExhaustiveDependencies: roots drives the re-run, not the body
  useEffect(() => {
    if (revealTargetRef.current) advanceReveal();
  }, [roots, advanceReveal]);

  // The focused tab's file, highlighted wherever the tree already shows it; the follow effect
  // below expands toward it (changes-active-highlight spec §14). Matched by key, so a host path's
  // separators and drive case never have to agree with the tree's.
  const targetKey = activeTarget?.key ?? null;
  const targetPath = activeTarget?.path ?? null;
  const revealedPath = useMemo(
    () =>
      targetKey !== null && !collapsed ? (findFileByKey(roots, targetKey)?.path ?? null) : null,
    [roots, targetKey, collapsed],
  );

  // Never touches the section's collapse, the selection, the roving row or focus (spec §14).
  useEffect(() => {
    if (targetPath === null || collapsed) return;
    revealTargetRef.current = targetPath;
    advanceReveal();
  }, [targetPath, collapsed, advanceReveal]);

  // Re-read root + every expanded dir on focus/visibility so files an external
  // tool/agent created or deleted while backgrounded appear on their own (J5).
  useEffect(() => {
    const doRefresh = () => {
      if (document.visibilityState === 'hidden') return;
      for (const dir of pathsToRefresh(trees.nodes(root), root)) {
        post({ type: 'readDir', path: dir, auto: true });
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') doRefresh();
    };
    window.addEventListener('focus', doRefresh);
    document.addEventListener('visibilitychange', onVisibility);
    // One fsChanged per watcher fire names every folder it touched (locked L12 B3).
    // With `dirs` only those are read again: see ../prewarm/warm-trees.ts.
    const unsub = subscribe((msg) => {
      if (msg.type === 'fsChanged' && !msg.dirs && msg.folders.some((f) => folderKey(f) === key))
        doRefresh();
    });
    return () => {
      window.removeEventListener('focus', doRefresh);
      document.removeEventListener('visibilitychange', onVisibility);
      unsub();
    };
  }, [trees, root, key]);

  const toggleExpand = (node: TreeNode) => {
    if (node.expanded) {
      trees.collapse(root, node.path);
      leaveLoad(folderLoad(node.path));
    } else openFolder(node.path);
  };

  // Pointer selection (spec §2): plain click selects + activates (open file / toggle folder);
  // Ctrl/Cmd-click toggles membership; Shift-click ranges from the anchor. Modifier clicks are
  // selection-only — they never open a file or expand a folder (VS Code parity).
  const onRowClick = (e: React.MouseEvent, node: TreeNode) => {
    onContextPath?.(node.path); // multi-repo: active repo follows the clicked file/folder
    setFocusPath(node.path); // keep keyboard focus in sync with the pointer
    if (e.shiftKey) {
      setSelection((s) => selectRange(s, node.path, visibleOrder(roots)));
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      setSelection((s) => toggleSelection(s, node.path));
      return;
    }
    setSelection(selectOne(node.path));
    if (node.kind === 'file') onOpenFile(node.path);
    else toggleExpand(node);
  };

  // Loaded immediate child names of `dir`, for UI-side collision validation. Empty if the
  // directory isn't loaded yet.
  const siblingsOf = (dir: string): string[] =>
    trees.entries(root, dir)?.map((entry) => entry.name) ?? [];

  const refreshAll = () => {
    for (const dir of pathsToRefresh(trees.nodes(root), root)) {
      post({ type: 'readDir', path: dir });
    }
  };

  const clearSpring = useCallback(() => {
    if (springTimer.current) {
      clearTimeout(springTimer.current);
      springTimer.current = null;
    }
    springTargetRef.current = null;
  }, []);

  // Spring-load: hovering a collapsed folder for 600ms during a drag expands it so nested drops
  // are reachable. Re-arms when the hovered dir changes; dirs opened this way are tracked so
  // the drag's end can re-collapse the ones not dropped into.
  const armSpring = (node: TreeNode) => {
    if (node.kind !== 'dir' || node.expanded) {
      clearSpring();
      return;
    }
    if (springTargetRef.current === node.path) return;
    clearSpring();
    springTargetRef.current = node.path;
    springTimer.current = setTimeout(() => {
      springOpened.current.add(node.path);
      openFolder(node.path);
      springTimer.current = null;
    }, 600);
  };

  // Each section owns the folders it spring-opened during the pane-wide drag.
  const dragging = pane.draggedPaths.length > 0;
  useEffect(() => {
    if (dragging) return;
    for (const dir of springOpened.current) trees.collapse(root, dir);
    springOpened.current.clear();
    clearSpring();
  }, [trees, root, dragging, clearSpring]);
  // A hover that moved to another section (or off the tree) disarms this one's timer.
  useEffect(() => {
    if (springTargetRef.current && pane.dropTargetPath !== springTargetRef.current) clearSpring();
  }, [pane.dropTargetPath, clearSpring]);

  const onDragStart = (e: React.DragEvent, node: TreeNode) => {
    // Multi-drag: grabbing a row that's part of the selection drags the whole selection;
    // grabbing an unselected row acts on (and selects) just that row.
    const set = selection.selected;
    const multi = set.has(node.path) && set.size > 1;
    if (!multi) setSelection(selectOne(node.path));
    pane.startDrag(multi ? [...set] : [node.path], node.path, e);
  };

  const onDragOver = (e: React.DragEvent, node: TreeNode) => {
    // Over a row, the row owns the drop target — stop the event before it bubbles to the
    // section/scroller root handlers, which would override this precise folder highlight.
    e.stopPropagation();
    const folder = dropFolderFor(node);
    const { draggedPaths } = pane;
    if (draggedPaths.length === 0 && isOsFileDrag(e)) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      pane.setDropTarget(folder);
      armSpring(node);
      return;
    }
    if (draggedPaths.length === 0) return;
    // Only highlight when at least one dragged item can actually land here (else invalid drop).
    const ok = draggedPaths.some((src) =>
      dropIntent({ source: src, targetDir: folder, modifiers: { ctrl: e.ctrlKey } }),
    );
    if (!ok) {
      pane.setDropTarget(null);
      clearSpring();
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = isOsFileDrag(e) || e.ctrlKey ? 'copy' : 'move';
    pane.setDropTarget(folder);
    armSpring(node);
  };

  const onDrop = (e: React.DragEvent, node: TreeNode) => {
    e.preventDefault();
    e.stopPropagation(); // see onDragOver: keep the drop on this row
    clearSpring();
    const folder = dropFolderFor(node);
    springOpened.current.delete(folder); // a dropped-into dir stays open
    pane.dropOn(e, folder);
  };

  // Expand+load a collapsed/unloaded target dir first so the new row appears in context.
  const startCreate = (dir: string, kind: 'file' | 'dir') => {
    if (collapsed) onToggleCollapsed();
    if (dir !== root) openFolder(dir);
    setDraft({ mode: 'create', kind, dir, name: '', error: null });
  };
  const startRename = (node: { path: string; kind: 'dir' | 'file' }) => {
    const dir = node.path.replace(/[\\/]+$/, '').replace(/[\\/][^\\/]+$/, '');
    setDraft({
      mode: 'rename',
      kind: node.kind,
      path: node.path,
      dir,
      name: fileNameOf(node.path),
      error: null,
    });
  };
  const cancelDraft = () => setDraft(null);

  // Commit the active draft: re-validate, call the host, refresh + reveal on success,
  // toast on failure. Blur and Escape cancel; only Enter (or a valid commit) lands here.
  const commitDraft = async (d: Draft) => {
    const self = d.mode === 'rename' ? d.name && fileNameOf(d.path) : undefined;
    const err = validateName(d.name, siblingsOf(d.dir), self ?? undefined);
    if (err) {
      setDraft({ ...d, error: err });
      return;
    }
    const name = d.name.trim();
    const targetPath = joinPath(d.dir, name);
    setDraft(null);
    if (d.mode === 'create') {
      const res = await fsMutate({
        op: d.kind === 'dir' ? 'createDir' : 'createFile',
        path: targetPath,
      });
      if (!res.ok) {
        pushToast({ message: res.error, variant: 'error' });
        return;
      }
      recordFsOp?.({ kind: 'create', path: targetPath, isDir: d.kind === 'dir' });
      openFolder(d.dir);
      if (d.kind === 'file') onOpenFile(targetPath);
    } else {
      const res = await fsMutate({ op: 'rename', from: d.path, to: targetPath });
      if (!res.ok) {
        pushToast({ message: res.error, variant: 'error' });
        return;
      }
      recordFsOp?.({ kind: 'rename', from: d.path, to: targetPath });
      openFolder(d.dir);
      onRenamed(d.path, targetPath);
    }
  };

  const relToRoot = (abs: string) =>
    abs.replace(root.replace(/[\\/]+$/, ''), '').replace(/^[\\/]+/, '');

  // Every target is acted on, per kind — files open, folders expand, exactly as Enter does
  // (spec §4.2). Multiple files open as permanent tabs: a preview tab replaces in place, so N
  // previews would leave one tab and silently discard the rest (§15).
  const openTargets = (paths: string[]) => {
    const mode: OpenMode | undefined = paths.length > 1 ? 'permanent' : undefined;
    for (const p of paths) {
      if (findNode(roots, p)?.kind === 'dir') openFolder(p);
      else onOpenFile(p, mode);
    }
  };

  /** Refresh each affected parent once, rescue the focus row, and announce (spec §4.3 step 5). */
  const applyDeleteOutcome = (outcome: DeleteOutcome) => {
    const gone = focusPathRef.current;
    if (gone && outcome.deleted.includes(gone)) {
      focusRescue.current = { order: visibleOrder(roots), gone };
    }
    for (const dir of new Set(outcome.deleted.map(parentDir))) openFolder(dir);
    const msg = deleteOutcomeAnnouncement(outcome.deleted.length, outcome.failed.length);
    if (msg) pane.announce(msg);
  };

  const deleteTargets = (paths: string[]) => {
    const nodes = paths.map((p) => ({
      path: p,
      // A target that vanished from the tree still gets its removal attempted (spec §6); the
      // kind only decides whether an open doc tab is closed.
      kind: findNode(roots, p)?.kind ?? ('file' as const),
    }));
    onDelete(nodes, applyDeleteOutcome);
  };

  const openMenu = (e: React.MouseEvent, node: { path: string; kind: 'dir' | 'file' }) => {
    e.preventDefault();
    e.stopPropagation();
    // Tree order, so clipboard writes and the delete loop follow the tree the user is looking at.
    const ordered = visibleOrder(roots).filter((p) => selection.selected.has(p));
    const { targets, collapse } = resolveExplorerTargets(ordered, node.path);
    const local = canUseLocalFileManager(node.path);
    if (collapse) setSelection(selectOne(node.path));
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: buildExplorerMenuItems({
        platform: rendererPlatform,
        node,
        targets,
        targetDir: dropFolderFor(node),
        hasClipboard: pane.hasClipboard,
        relativePath: relToRoot,
        onOpen: openTargets,
        onOpenHtml: (path, view) => onOpenFile(path, undefined, view),
        onOpenExternally: openExternalApp,
        onOpenWith: openWithChooser,
        onNewFile: (dir) => startCreate(dir, 'file'),
        onNewFolder: (dir) => startCreate(dir, 'dir'),
        onRename: startRename,
        onCut: pane.cut,
        onCopy: pane.copy,
        onPaste: pane.paste,
        onCopyText: copyToClipboard,
        onReveal: local ? revealPath : undefined,
        onDownload: local ? undefined : (path) => void downloadFile(path),
        onOpenAsSession: openAsSession,
        onDelete: deleteTargets,
        openAsSessionHint,
      }),
    });
  };

  // Create-target derives from the active item (anchor): active dir → itself, active file →
  // its parent, none → the folder root (Decision D1). `?? null` collapses an anchor that is no
  // longer in the tree to the empty case.
  const active = activePath(selection);
  const activeNode = active ? (findNode(roots, active) ?? null) : null;
  const createTarget = resolveCreateTarget(
    activeNode ? { path: activeNode.path, kind: activeNode.kind } : null,
    root,
  );

  const openRootMenu = (at: { x: number; y: number }) => {
    const target = createTarget;
    setMenu({
      x: at.x,
      y: at.y,
      items: [
        {
          label: 'New file…',
          icon: <IconPlus size={14} />,
          onClick: () => startCreate(target, 'file'),
        },
        {
          label: 'New folder…',
          icon: <IconFolder size={14} />,
          onClick: () => startCreate(target, 'dir'),
        },
      ],
    });
  };

  // The row that owns keyboard focus (roving tabindex). Falls back to the active/anchor row,
  // then the first visible row so Tab can always reach the tree.
  const rovingPath = focusPath ?? active ?? roots[0]?.path ?? null;

  // Move keyboard focus to `p` and do to the selection whatever `mode` says: 'replace' collapses
  // onto the row (an unmodified arrow), 'extend' ranges from the anchor (Shift+arrow), 'preserve'
  // leaves it alone (Ctrl+arrow). One function so all three share the scroll/mount/focus dance.
  const focusRow = (p: string | null, mode: 'replace' | 'extend' | 'preserve' = 'replace') => {
    if (!p) return;
    setFocusPath(p);
    if (mode === 'replace') setSelection(selectOne(p));
    else if (mode === 'extend') {
      setSelection((s) => selectRange(s, p, visibleOrder(trees.nodes(root))));
    }
    // Windowed list: scroll the target into the window so it mounts before we focus it.
    scrollPathIntoView(p);
    requestAnimationFrame(() => {
      for (const el of treeRef.current?.querySelectorAll<HTMLElement>('.filerow') ?? []) {
        if (el.dataset.path === p) {
          el.scrollIntoView({ block: 'nearest' });
          el.focus();
          break;
        }
      }
    });
  };

  // Full keyboard navigation + actions for the focused tree (spec §9). Editing defers to the
  // draft input. Cut/Copy/Paste are the accessible drag-alternative (WCAG 2.5.7).
  const onTreeKeyDown = (e: React.KeyboardEvent) => {
    if (draft) return;
    const mod = e.ctrlKey || e.metaKey;
    // Caps Lock makes e.key upper-case; matchCombo (shortcuts.ts) ignores letter case too.
    const clipKey = e.shiftKey ? '' : e.key.toLowerCase();
    if (mod && (clipKey === 'x' || clipKey === 'c' || clipKey === 'v')) {
      e.preventDefault();
      const sel =
        selection.selected.size > 0 ? [...selection.selected] : rovingPath ? [rovingPath] : [];
      if (clipKey === 'x') pane.cut(sel);
      else if (clipKey === 'c') pane.copy(sel);
      else pane.paste(createTarget);
      return;
    }
    const order = visibleOrder(roots);
    // Keyboard multi-select (docs/specs/archive/2026-08-17-explorer-keyboard-multiselect.md §2). Handled
    // ABOVE the guard below, and every branch preventDefaults so the app's window-level shortcut
    // handler — which bails on defaultPrevented — doesn't fire the same keystroke twice.
    const modOnly = mod && !e.shiftKey && !e.altKey;
    const shiftOnly = e.shiftKey && !mod && !e.altKey;
    if (modOnly || shiftOnly) {
      const moveDir = MOVE_KEYS[e.key];
      if (moveDir) {
        e.preventDefault();
        focusRow(nextVisiblePath(order, rovingPath, moveDir), modOnly ? 'preserve' : 'extend');
        return;
      }
      if (modOnly && (e.key === 'a' || e.key === 'A')) {
        e.preventDefault();
        setSelection((s) => selectAll(s, order));
        if (order.length > 0) pane.announce(`Selected ${countNoun(order.length, 'item', 'items')}`);
        return;
      }
      if (modOnly && e.key === ' ') {
        e.preventDefault();
        if (rovingPath) setSelection((s) => toggleSelection(s, rovingPath));
        return;
      }
    }
    // Every gesture below is an UNMODIFIED key, and each one preventDefaults. Letting a
    // modified key through the switch swallowed the app's own chords whenever the tree held
    // focus — Alt+Left/Right (nav back/forward) died on a selected file row.
    if (mod || e.altKey) return;
    const cur = rovingPath;
    const node = cur ? findNode(roots, cur) : null;
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        focusRow(nextVisiblePath(order, cur, 'down'));
        break;
      case 'ArrowUp':
        e.preventDefault();
        focusRow(nextVisiblePath(order, cur, 'up'));
        break;
      case 'Home':
        e.preventDefault();
        focusRow(nextVisiblePath(order, cur, 'first'));
        break;
      case 'End':
        e.preventDefault();
        focusRow(nextVisiblePath(order, cur, 'last'));
        break;
      case 'ArrowRight':
        e.preventDefault();
        if (node?.kind === 'dir') {
          if (!node.expanded) toggleExpand(node);
          else focusRow(nextVisiblePath(order, cur, 'down'));
        }
        break;
      case 'ArrowLeft':
        e.preventDefault();
        if (node?.kind === 'dir' && node.expanded) trees.collapse(root, node.path);
        else if (cur) {
          const par = parentDir(cur);
          if (par !== root && findNode(roots, par)) focusRow(par);
        }
        break;
      case 'Enter':
        e.preventDefault();
        if (node?.kind === 'file') onOpenFile(node.path, 'permanent');
        else if (node) toggleExpand(node);
        break;
      case 'F2':
        e.preventDefault();
        if (node) startRename({ path: node.path, kind: node.kind });
        break;
      case 'Delete': {
        e.preventDefault();
        // Same scoping rule as the menu (spec §4.4), but the roving row is not a menu target, so
        // a selection it sits outside of is left alone rather than collapsed.
        if (node) {
          const ordered = order.filter((p) => selection.selected.has(p));
          deleteTargets(resolveExplorerTargets(ordered, node.path).targets);
        }
        break;
      }
      case 'Escape':
        setSelection(clearSelection());
        pane.clearClipboard();
        break;
    }
  };

  const toggleSection = () => {
    // D3: collapsing the section collapses every subfolder too; expanding shows the top level.
    if (!collapsed) trees.collapseAll(root);
    onToggleCollapsed();
  };

  useImperativeHandle(
    handleRef,
    (): FolderSectionHandle => ({
      revealInTree(absPath: string) {
        if (collapsed) onToggleCollapsed();
        revealTargetRef.current = absPath;
        advanceReveal();
      },
      refreshAll,
      refreshDir: openFolder,
      selectMany(paths: string[]) {
        if (paths.length === 0) return;
        setSelection(selectMany(paths));
        setFocusPath(paths[paths.length - 1]);
      },
      create: (kind) => startCreate(createTarget, kind),
      focusCollapse() {
        collapseRef.current?.focus();
      },
      entryAt(p) {
        const entry = trees.entries(root, parentDir(p))?.find((e) => e.name === fileNameOf(p));
        return entry
          ? { isDir: entry.kind === 'dir', children: trees.entries(root, p)?.length }
          : null;
      },
      openRootMenu,
      clearSelection() {
        setSelection(clearSelection());
      },
    }),
  );

  const rows: { node: TreeNode; depth: number }[] = [];
  const walk = (nodes: TreeNode[], depth: number) => {
    for (const n of nodes) {
      rows.push({ node: n, depth });
      if (n.kind === 'dir' && n.expanded && n.children) walk(n.children, depth + 1);
    }
  };
  if (!collapsed) walk(roots, 0);
  // Only a selection of one row slides: the fill of several would jump from one to another as a
  // windowed list scrolls.
  useSlidingFill(treeRef, '.filerow[data-lone]');
  // A folder counts as open once its rows are here.
  const openFolders = rows.filter(({ node }) => node.expanded && node.children);
  const unfolded = useUnfolding(
    treeRef,
    openFolders.map(({ node }) => node.path).join('\n'),
    FOLDER_ROWS,
  );
  useRemovable(
    useMovingRows(
      treeRef,
      rows.map((r) => r.node.path),
      filePathOf,
      false,
      undefined,
      () => !unfolded(),
    ),
  );

  // Rows that must stay mounted regardless of scroll. An active inline draft must never unmount
  // mid-edit (its input would blur→cancel), so pin its anchor row; the revealed row is pinned until
  // the reveal-scroll effect has found it (`scrolledRevealRef`). A root-level create draft renders
  // outside the list (below) and needs no pin.
  const pins: number[] = [];
  if (draft) {
    const pinPath = draft.mode === 'rename' ? draft.path : draft.dir;
    if (pinPath && pinPath !== root) {
      const i = rows.findIndex((r) => r.node.path === pinPath);
      if (i >= 0) pins.push(i);
    }
  }
  const revealedIndex =
    revealedPath === null ? -1 : rows.findIndex((r) => r.node.path === revealedPath);
  const revealedShown = revealedIndex >= 0;
  if (revealedShown && scrolledRevealRef.current !== revealedPath) pins.push(revealedIndex);

  // Scroll the revealed row into view AFTER it commits: it is pinned into the window for this
  // render (see `pins`), so this always finds a mounted row. Nudge the shared scroller first,
  // then let the browser refine to the exact position. Keyed on the path and its visibility, not the tree: a
  // refresh re-renders the same target and must not pull the list back to it, while expanding
  // its last ancestor (shown false→true) must.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only re-run when the target changes
  useLayoutEffect(() => {
    if (!revealedShown || revealedPath === null) {
      scrolledRevealRef.current = null;
      return;
    }
    const el = treeRef.current;
    if (!el) return;
    scrolledRevealRef.current = revealedPath;
    scrollPathIntoView(revealedPath);
    for (const rowEl of el.querySelectorAll<HTMLElement>('.filerow')) {
      // Match by dataset rather than a CSS attribute selector — Windows paths carry
      // backslashes that would need escaping inside the selector string.
      if (rowEl.dataset.path === revealedPath) {
        rowEl.scrollIntoView({ block: 'nearest' });
        break;
      }
    }
  }, [revealedPath, revealedShown]);
  const win = computeSectionWindow({
    count: rows.length,
    scrollTop: view.scrollTop,
    viewportHeight: view.viewportHeight,
    rowHeight,
    overscan: OVERSCAN_ROWS,
    pins,
    sectionTop,
  });
  const windowed =
    win.endIndex >= win.startIndex ? rows.slice(win.startIndex, win.endIndex + 1) : [];
  // When the roving row is scrolled out of the window it isn't mounted to carry tabIndex=0, so
  // give the tree the tab stop instead — its onKeyDown still drives arrow nav (which scrolls
  // the target back into view), keeping the tree keyboard-reachable.
  const rovingMounted = rovingPath != null && windowed.some((r) => r.node.path === rovingPath);

  const mountedRowCount = windowed.length;
  const totalRowCount = rows.length;
  useEffect(() => {
    onPerf(key, { mountedRowCount, totalRowCount });
  }, [onPerf, key, mountedRowCount, totalRowCount]);
  useEffect(() => () => onPerf(key, { mountedRowCount: 0, totalRowCount: 0 }), [onPerf, key]);

  const draftRow = (d: Draft, depth: number) => (
    <DraftRow
      key="__draft__"
      depth={depth}
      kind={d.kind}
      value={d.name}
      error={d.error}
      onChange={(name) => setDraft({ ...d, name, error: null })}
      onCommit={() => void commitDraft(d)}
      onCancel={cancelDraft}
    />
  );

  // A create-draft renders right after its target dir's row (or at the top for a root
  // draft); a rename-draft replaces the row inline (handled in the row map below).
  const rootCreateDraft =
    draft?.mode === 'create' && draft.dir === root ? draftRow(draft, 0) : null;

  const onSectionDragOver = (e: React.DragEvent) => {
    if (pane.draggedPaths.length === 0 && !isOsFileDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect =
      pane.draggedPaths.length > 0 && !isOsFileDrag(e) && !e.ctrlKey ? 'move' : 'copy';
    pane.setDropTarget(root);
  };
  const onSectionDrop = (e: React.DragEvent) => {
    if (pane.draggedPaths.length === 0 && (e.dataTransfer.files?.length ?? 0) === 0) return;
    e.preventDefault();
    e.stopPropagation();
    pane.dropOn(e, root);
  };

  return (
    <div
      data-row={key}
      className={`files-section${pane.dropTargetPath === root ? ' files-section--droptarget' : ''}`}
      role="group"
      aria-label={section.label}
      onDragOver={onSectionDragOver}
      onDrop={onSectionDrop}
    >
      <FolderBar
        branch={pane.branchOf?.(section)}
        water={<LevelWater share={listWaits ? 'rising' : undefined} />}
        section={section}
        collapsed={collapsed}
        treeId={treeId}
        createTarget={createTarget}
        collapseRef={collapseRef}
        onToggle={toggleSection}
        onRefresh={refreshAll}
        onNewFile={() => startCreate(createTarget, 'file')}
        onNewFolder={() => startCreate(createTarget, 'dir')}
        openOn={pane.menuButton}
        onCloseMenu={pane.closeMenu}
        onMenu={(at, first) => pane.openFolderMenu(section, at, first)}
      />
      {!collapsed && (
        <div
          ref={treeRef}
          id={treeId}
          className="files-section__tree"
          // A tree with no row in it is a fault, so until there is one this is a plain group.
          role={roots.length > 0 ? 'tree' : 'group'}
          aria-multiselectable={roots.length > 0 || undefined}
          aria-label={section.label}
          tabIndex={rovingMounted ? -1 : 0}
          onKeyDown={onTreeKeyDown}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            openRootMenu({ x: e.clientX, y: e.clientY });
          }}
          onClick={(e) => {
            // Click on empty space → clear the selection.
            if (e.target === e.currentTarget) setSelection(clearSelection());
            setMenu(null);
          }}
        >
          <Awaited ready={loaded || roots.length > 0 || failed !== null} label="Loading…">
            {!loaded && roots.length === 0 && failed !== null ? (
              <EmptyState
                title={failed}
                role="alert"
                action={
                  <button
                    type="button"
                    className="btn btn--sm"
                    onClick={() => {
                      setFailed(null);
                      post({ type: 'readDir', path: root });
                    }}
                  >
                    Retry
                  </button>
                }
              />
            ) : roots.length === 0 && !rootCreateDraft ? (
              <EmptyState title="No files" />
            ) : (
              <>
                {rootCreateDraft}
                <div style={{ height: win.padTop }} aria-hidden />
                {/* Flat, so each row's identity is its path key alone. A nested array per row keys
                  it by window index too, and every window shift then remounts every row — which
                  eats a click pressed across it (no auxclick/click on a replaced element). */}
                {windowed.flatMap(({ node, depth }, index) => {
                  if (draft?.mode === 'rename' && draft.path === node.path) {
                    return draftRow(draft, depth);
                  }
                  const isSelected = selection.selected.has(node.path);
                  const isRevealed = node.kind === 'file' && node.path === revealedPath;
                  // Precise highlight (spec M1): only the ONE folder row whose own path is the drop
                  // target lights up — never its siblings.
                  const isDropTarget = node.kind === 'dir' && pane.dropTargetPath === node.path;
                  const dotKind = rowChanges.get(folderKey(node.path));
                  const arrives = arrival(key, win.startIndex + index);
                  const elems = [
                    <div
                      className={`filerow${isSelected ? ' filerow--selected' : ''}${isRevealed ? ' filerow--revealed' : ''}${isDropTarget ? ' filerow--droptarget' : ''}${node.ignored ? ' filerow--ignored' : ''} ${arrives.className}`}
                      key={node.path}
                      data-path={node.path}
                      role="treeitem"
                      aria-selected={isSelected}
                      data-lone={(isSelected && selection.selected.size === 1) || undefined}
                      aria-level={depth + 1}
                      aria-expanded={node.kind === 'dir' ? node.expanded : undefined}
                      tabIndex={node.path === rovingPath ? 0 : -1}
                      style={{ ['--depth' as string]: depth, ...arrives.style }}
                      draggable={!pane.committing}
                      onDragStart={(e) => onDragStart(e, node)}
                      onDragEnd={pane.endDrag}
                      onDragOver={(e) => onDragOver(e, node)}
                      onDrop={(e) => onDrop(e, node)}
                      onClick={(e) => onRowClick(e, node)}
                      onDoubleClick={(e) => {
                        // VS Code parity: double-click opens a permanent (non-preview) tab.
                        // The dblclick's two plain clicks first open a preview, which this
                        // promotes. Modifier clicks are selection-only, so don't promote.
                        if (node.kind === 'file' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
                          onOpenFile(node.path, 'permanent');
                        }
                      }}
                      // Opens only — no selection, focus or repo-follow change; a folder gets
                      // no middle action (spec 2026-09-22-middle-click-new-tab §9 S1).
                      {...middleClickProps(
                        node.kind === 'file' ? () => onOpenFile(node.path, 'background') : null,
                      )}
                      onContextMenu={(e) => openMenu(e, { path: node.path, kind: node.kind })}
                    >
                      {node.kind === 'dir' ? (
                        <TreeChevron open={node.expanded} />
                      ) : (
                        <TreeChevronSpacer />
                      )}
                      {node.kind === 'file' && (
                        <FileTypeIcon
                          name={node.name}
                          pack={settings.iconPack}
                          size={13}
                          className="filerow__icon"
                        />
                      )}
                      <span className="filerow__name">{node.name}</span>
                      {dotKind && (
                        <span
                          className={`filerow__dot filerow__dot--${dotKind}`}
                          aria-label={dotKind}
                        />
                      )}
                      {/* The row's menu for a pointer. Hidden from the tree's names: the
                          keyboard has Shift+F10 on the row. */}
                      <button
                        type="button"
                        className="iconbtn iconbtn--sm filerow__more"
                        title={`More for ${node.name}`}
                        aria-hidden="true"
                        tabIndex={-1}
                        onClick={(e) => openMenu(e, { path: node.path, kind: node.kind })}
                        onDoubleClick={(e) => e.stopPropagation()}
                      >
                        <IconMore size={14} />
                      </button>
                    </div>,
                  ];
                  // A create-draft targeting this expanded dir renders just under its row.
                  if (draft?.mode === 'create' && draft.dir === node.path && node.kind === 'dir') {
                    elems.push(draftRow(draft, depth + 1));
                  }
                  return elems;
                })}
                <div style={{ height: win.padBottom }} aria-hidden />
              </>
            )}
          </Awaited>
        </div>
      )}
    </div>
  );
}

const filePathOf = ({ dataset }: HTMLElement) => dataset.path ?? null;
const FOLDER_ROWS: Group = {
  blocks: '.filerow',
  lines: '.filerow',
  owns(folder, { dataset }) {
    const [outer, inner] = [folder.dataset.path, dataset.path];
    return !!outer && !!inner?.startsWith(outer) && /[\\/]/.test(inner[outer.length] ?? '');
  },
};

/** The inline editable row for a create/rename draft. Enter commits, Escape and blur cancel. */
function DraftRow({
  depth,
  kind,
  value,
  error,
  onChange,
  onCommit,
  onCancel,
}: {
  depth: number;
  kind: 'file' | 'dir';
  value: string;
  error: string | null;
  onChange: (v: string) => void;
  onCommit: () => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  // Guards the blur handler: a commit/cancel programmatically unmounts the input, whose
  // blur must not then double-fire cancel.
  const done = useRef(false);
  // Select the filename stem on mount (extension preserved), per renameSelectionRange. Mount-only:
  // re-running on each keystroke would fight the user's caret.
  // biome-ignore lint/correctness/useExhaustiveDependencies: initial selection only
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    const { start, end } = renameSelectionRange(value, kind);
    el.setSelectionRange(start, end);
  }, []);
  return (
    <div
      // A tree holds only rows.
      role="treeitem"
      tabIndex={-1}
      className={`filerow filerow--draft ${error ? 'filerow--error' : ''}`}
      style={{ ['--depth' as string]: depth }}
      title={error ?? undefined}
    >
      {kind === 'dir' ? <TreeChevron open={false} /> : <TreeChevronSpacer />}
      <input
        ref={ref}
        className="filerow__input"
        aria-label={kind === 'dir' ? 'Folder name' : 'File name'}
        value={value}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            done.current = true;
            onCommit();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            done.current = true;
            onCancel();
          }
        }}
        onBlur={() => {
          if (!done.current) onCancel();
        }}
      />
    </div>
  );
}
