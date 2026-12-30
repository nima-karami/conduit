import type {
  McpInstallRequest,
  McpInstallResult,
  McpInstallStatus,
} from '@conduit/workspace/conduit-mcp/install-types';
import type {
  SetupPlan,
  SetupRequest,
  SetupResult,
  SetupStatus,
} from '@conduit/workspace/conduit-mcp/setup-types';
import type { HostCalls, LibraryCopyCalls } from '@conduit/workspace/contracts/client-host';
import type { DesktopDownloadRequest } from '@conduit/workspace/contracts/download';
import type {
  LibraryConfig,
  LibraryOutcome,
  LibraryUiState,
  PreviewEntry,
  SaveResult,
  SourceCheck,
} from '@conduit/workspace/contracts/library';
import type { ReadTreeRequest, ReadTreeResult } from '@conduit/workspace/contracts/read-tree';
import type { LspCallType, LspMessage, LspResult } from '@conduit/workspace/lsp-protocol';
import type { WriteOptions, WriteResult } from '@conduit/workspace/path-guard';
import type { HostToWebview, WebviewToHost, WindowsPtyInfo } from '@conduit/workspace/protocol';
import type { AppSettings } from '@conduit/workspace/settings';
import type { ConflictPolicy } from '@conduit/workspace/workbench/conflict';
import type {
  TerminalPastePayload,
  TerminalPasteResult,
  TerminalPasteTarget,
} from '@conduit/workspace/workbench/contracts/terminal-paste';
import type { DndOpts, DndResult } from '@conduit/workspace/workbench/fs-dnd';
import type { ImportResult } from '@conduit/workspace/workbench/fs-import';
import type { FsMutationRequest, MutationResult } from '@conduit/workspace/workbench/fs-mutations';
import type { GitActionRequest, GitActionResult } from '@conduit/workspace/workbench/git-actions';
import type { FileManagerStatus } from '@conduit/workspace/workbench/os-integration/status';
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { createMachineBridge, createNetworkBridge } from './network';

const LSP_EPOCH = globalThis.crypto.randomUUID();

/** Safe bridge exposed to the renderer as `window.agentDeck`. */
const api = {
  network: createNetworkBridge(),
  machine: createMachineBridge(),
  fileDownload: (op: DesktopDownloadRequest) => ipcRenderer.invoke('desktop-file-download', op),
  permissions: (op: Parameters<HostCalls['permissions']>[0]) =>
    ipcRenderer.invoke('desktop-machine', 'permissions', op),
  config: (op: Parameters<HostCalls['config']>[0]) =>
    ipcRenderer.invoke('desktop-machine', 'config', op),
  linksReplaced: {
    get: () => ipcRenderer.invoke('desktop-machine', 'linksReplaced.get'),
    dismiss: (id: string | null) =>
      ipcRenderer.invoke('desktop-machine', 'linksReplaced.dismiss', id),
  },
  libraryMachine: (method: keyof HostCalls['library'], request: unknown) =>
    ipcRenderer.invoke('desktop-library', method, request),
  libraryCopy: {
    copy: (request: Parameters<LibraryCopyCalls['copy']>[0]) =>
      ipcRenderer.invoke('desktop-library', 'copy', request),
    copyFile: (request: Parameters<LibraryCopyCalls['copyFile']>[0]) =>
      ipcRenderer.invoke('desktop-library', 'copyFile', request),
  },
  /**
   * The persisted settings, read before the page has run a line of its own script so the
   * renderer's very first render is already on the user's theme/fonts/layout. Deliberately
   * synchronous: everything else here is async, but a promise resolves a paint too late and
   * the wrong theme reaches the screen (see test/e2e/scenarios/app-shell/theme-first-paint.e2e.mjs).
   */
  initialSettings: ipcRenderer.sendSync('settings:initial') as AppSettings | undefined,
  trayAvailable: (): boolean => ipcRenderer.sendSync('tray:available') as boolean,
  /** Synchronous for the same reason: a terminal is built with it, before its first byte. */
  windowsPty: ipcRenderer.sendSync('pty:windowsPty') as WindowsPtyInfo | undefined,
  post(msg: WebviewToHost): void {
    ipcRenderer.send('to-host', msg);
  },
  subscribe(cb: (msg: HostToWebview) => void): () => void {
    const listener = (_e: unknown, msg: HostToWebview) => cb(msg);
    ipcRenderer.on('to-webview', listener);
    return () => ipcRenderer.removeListener('to-webview', listener);
  },
  /** Open an external (http/https/OS-scheme) URL in the user's real browser. */
  openExternal(url: string): void {
    ipcRenderer.send('open-external', url);
  },
  /** Open the host logs folder in the OS file manager (diagnostics). */
  revealLogs(): void {
    ipcRenderer.send('to-host', { type: 'revealLogs' });
  },
  /**
   * Bundle the recent logs + app/OS versions into a diagnostics file, then reveal it.
   * Returns the bundle path (or null if it couldn't be written). The HOST assembles the
   * bundle from already-redacted disk logs; no process.env is dumped.
   */
  copyDiagnostics(): Promise<string | null> {
    return ipcRenderer.invoke('copyDiagnostics');
  },
  prepareTerminalPaste(
    target: TerminalPasteTarget,
    source: TerminalPastePayload,
  ): Promise<TerminalPasteResult> {
    return ipcRenderer.invoke('prepare-terminal-paste', target, source);
  },
  settleTerminalPaste(cleanupId: string, delivered: boolean): Promise<void> {
    return ipcRenderer.invoke('settle-terminal-paste', cleanupId, delivered);
  },
  fileManagerIntegration(enabled?: boolean): Promise<FileManagerStatus | null> {
    return ipcRenderer.invoke('file-manager-integration', enabled);
  },
  readChangelog(): Promise<string | null> {
    return ipcRenderer.invoke('readChangelog');
  },
  /** Read the last `n` lines of the active log (already redacted on disk) for the About tail. */
  readLogTail(n: number): Promise<{ off: boolean; tail: string }> {
    return ipcRenderer.invoke('readLogTail', n);
  },
  /** Conduit's entry in the agent CLIs' configs. The host re-validates every request. */
  library: {
    get: (): Promise<LibraryUiState> => ipcRenderer.invoke('library:get'),
    save: (next: LibraryConfig): Promise<SaveResult> => ipcRenderer.invoke('library:save', next),
    checkSource: (absPath: string): Promise<SourceCheck> =>
      ipcRenderer.invoke('library:checkSource', absPath),
    preview: (
      collectionId: string,
      sourceId: string,
      rel: string,
    ): Promise<LibraryOutcome<PreviewEntry[]>> =>
      ipcRenderer.invoke('library:preview', collectionId, sourceId, rel),
  },
  /** This computer's folders, answered by its engine like any other machine's. */
  folders: {
    list: (q) => ipcRenderer.invoke('folders', 'list', [q]),
    recent: () => ipcRenderer.invoke('folders', 'recent', []),
    details: (q) => ipcRenderer.invoke('folders', 'details', [q]),
    search: (q) => ipcRenderer.invoke('folders', 'search', [q]),
    cancelSearch: (q) => ipcRenderer.invoke('folders', 'cancelSearch', [q]),
    create: (q) => ipcRenderer.invoke('folders', 'create', [q]),
  } satisfies HostCalls['folders'],
  mcpSetup: {
    status(): Promise<SetupStatus> {
      return ipcRenderer.invoke('mcpSetup:status');
    },
    plan(request: SetupRequest): Promise<SetupPlan> {
      return ipcRenderer.invoke('mcpSetup:plan', request);
    },
    apply(id: string): Promise<SetupResult[]> {
      return ipcRenderer.invoke('mcpSetup:apply', id);
    },
  },
  mcpInstall: {
    status(projectPath: string | null): Promise<McpInstallStatus> {
      return ipcRenderer.invoke('mcpInstall:status', projectPath);
    },
    act(req: McpInstallRequest): Promise<McpInstallResult> {
      return ipcRenderer.invoke('mcpInstall:act', req);
    },
  },
  readTree: (request: ReadTreeRequest): Promise<ReadTreeResult> =>
    ipcRenderer.invoke('read-tree', request),
  find: (request: Parameters<HostCalls['find']>[0]): ReturnType<HostCalls['find']> =>
    ipcRenderer.invoke('find', request),
  /**
   * Save the editor buffer back to `path`. The HOST validates that the path stays
   * inside an open workspace root before writing (the renderer is untrusted); the
   * result reports success or a rejection/error so the dirty state is only cleared
   * on a real write.
   */
  writeFile(path: string, content: string, opts?: WriteOptions): Promise<WriteResult> {
    return ipcRenderer.invoke('writeFile', path, content, opts);
  },
  /**
   * Run a git action (stage / unstage / discard / stash) in `req.root`. The HOST
   * validates the root is a known workspace and that any path stays inside it
   * before touching git/disk. Returns ok/error so the renderer can toast failures.
   */
  gitAction(req: GitActionRequest): Promise<GitActionResult> {
    return ipcRenderer.invoke('git-action', req);
  },
  /** Language-server channel. Every message carries this page load's epoch: a webContents id
   *  survives reload(), so the host needs it to retire the previous page's docs (spec §2.3). */
  lsp(msg: LspMessage): Promise<LspResult<LspCallType>> {
    return ipcRenderer.invoke('lsp', { epoch: LSP_EPOCH, msg });
  },
  /**
   * Create / rename / delete a file or folder in the tree. The HOST validates that
   * every path stays inside a known workspace root before touching disk (the renderer
   * is untrusted). Delete goes to the OS recycle bin; returns ok/error so the renderer
   * can refresh on success and toast on failure.
   */
  fsMutate(req: FsMutationRequest): Promise<MutationResult> {
    return ipcRenderer.invoke('fs-mutate', req);
  },
  /**
   * Move a file or folder to a new location (drag-and-drop, D5). The HOST validates
   * that both paths stay inside a known workspace root before touching disk. Returns
   * ok/error; the renderer refreshes the tree on success and toasts on failure.
   */
  fsMove(from: string, to: string, opts?: DndOpts): Promise<DndResult> {
    return ipcRenderer.invoke('fs-move', from, to, opts);
  },
  /**
   * Copy a file or folder to a new location (drag-and-drop with Ctrl, D5). The HOST
   * validates that both paths stay inside a known workspace root. Returns ok/error.
   */
  fsCopy(from: string, to: string, opts?: DndOpts): Promise<DndResult> {
    return ipcRenderer.invoke('fs-copy', from, to, opts);
  },
  /**
   * Import (copy) OS files/folders dragged from outside the app into `targetDir`. The HOST
   * validates only the TARGET stays inside a workspace root — the sources are arbitrary OS
   * paths the user explicitly dragged in. Always a copy; never moves the originals.
   */
  fsImport(
    sources: string[],
    targetDir: string,
    opts?: { onConflict?: ConflictPolicy },
  ): Promise<ImportResult> {
    return ipcRenderer.invoke('fs-import', sources, targetDir, opts);
  },
  /**
   * Resolve the absolute filesystem path of a `File` from a drop's `dataTransfer` (the
   * renderer can't read it directly under context isolation; Electron 32+ removed
   * `File.path` in favour of `webUtils.getPathForFile`).
   */
  getPathForFile(file: File): string {
    return webUtils.getPathForFile(file);
  },
  win: {
    minimize: () => ipcRenderer.send('win:minimize'),
    toggleMaximize: () => ipcRenderer.send('win:toggleMaximize'),
    close: () => ipcRenderer.send('win:close'),
    /** Open a new, empty Conduit window (multi-window Slice A). */
    new: () => ipcRenderer.send('to-host', { type: 'win:new' }),
    isMaximized: (): Promise<boolean> => ipcRenderer.invoke('win:isMaximized'),
    onMaximizeChange: (cb: (maximized: boolean) => void): (() => void) => {
      const listener = (_e: unknown, maximized: boolean) => cb(maximized);
      ipcRenderer.on('win:maximized', listener);
      return () => ipcRenderer.removeListener('win:maximized', listener);
    },
  },
};

export type AgentDeckBridge = typeof api;

contextBridge.exposeInMainWorld('agentDeck', api);
