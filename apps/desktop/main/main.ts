import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { recordCrashes } from '@conduit/node-support/record-crashes';
import { spawn } from '@conduit/node-support/start-process';
import { cloudTrace, withTrace } from '@conduit/node-support/trace';
import { hostPlatformOf } from '@conduit/node-support/workbench/lsp-search-context';
import type { FolderCalls } from '@conduit/protocol/network/folders';
import { directStopAll, hcClient, startCore, stopCore } from '@conduit/runtime/hc-cli';
import { supervisorEnv } from '@conduit/runtime/lifecycle/hc-supervisor';
import { stopAll } from '@conduit/runtime/lifecycle/stop-all';
import { noteStoppedAll } from '@conduit/runtime/lifecycle/stopped-all';
import { collectRuntimeGarbage } from '@conduit/runtime/runtime-dir/gc';
import { CURRENT_SHIM_GENERATION, prepareRuntime } from '@conduit/runtime/runtime-dir/prepare';
import { sessionTreeParent } from '@conduit/workspace/agent-tree';
import { atomicWriteFile, atomicWriteFileSync } from '@conduit/workspace/atomic-write';
import { SHIM_LEAF } from '@conduit/workspace/conduit-mcp/install-entries';
import { coerceInstallRequest } from '@conduit/workspace/conduit-mcp/install-types';
import { toolError } from '@conduit/workspace/conduit-mcp/types';
import { readBlob } from '@conduit/workspace/config';
import { HC_PINNED_VERSION } from '@conduit/workspace/contracts/hc';
import {
  APP_HELLO_TIMEOUT_MS,
  type WindowPresence as C2WindowPresence,
  type DataStores,
  SERVER_SETTINGS_KEYS,
  type ServerEvents,
  type ServerMethods,
  type ServerSettings,
  type SessionMutation,
} from '@conduit/workspace/contracts/server-protocol';
import { SERVER_EXHAUSTED_FILE } from '@conduit/workspace/contracts/session-identity';
import { FOLDER_PROBE_RPC_MS } from '@conduit/workspace/folder-probe';
import { coreStartEnv, instanceNames } from '@conduit/workspace/instance-names';
import { hcDetail } from '@conduit/workspace/logging';
import { seedNewSession } from '@conduit/workspace/new-session-seed';
import {
  type OsOpenChoice,
  type OsOpenPicker,
  type OsOpenWindow,
  osOpenPrefill,
  osOpenSelection,
  osOpenSessions,
  parseOsOpenChoice,
} from '@conduit/workspace/os-open';
import {
  nodeOutgoingPathDeps,
  outgoingFoldersFor,
  validateOutgoingPaths,
} from '@conduit/workspace/outgoing-paths';
import { resolveOwningSession } from '@conduit/workspace/owning-session';
import { parseDocs, restoreDocsReply, serializeDocs } from '@conduit/workspace/persistence';
import { placeOf } from '@conduit/workspace/place';
import { isPreviewUrl } from '@conduit/workspace/preview-url';
import type {
  AboutInfo,
  HostToWebview,
  PersistedDoc,
  RepoDTO,
  ServerUiState,
  SessionOpReason,
  WebviewToHost,
} from '@conduit/workspace/protocol';
import {
  busySessions,
  runningSessions,
  stopAgentsFailureCopy,
} from '@conduit/workspace/quit-guard';
import { AUTH_REQUIRED_MESSAGE, readServerSecret } from '@conduit/workspace/server-secret';
import {
  type AppSettings,
  coerceSettings,
  restoreSettings,
  settingsSerializer,
} from '@conduit/workspace/settings';
import {
  defaultSidebarUi,
  parseSidebarUi,
  type SidebarUiState,
} from '@conduit/workspace/sidebar-state';
import {
  createTerminalAttachmentStore,
  terminalAttachmentRoot,
} from '@conduit/workspace/terminal-attachments';
import { themeById } from '@conduit/workspace/themes';
import { profileLabelOf } from '@conduit/workspace/tray-view';
import { currentWindowsPty } from '@conduit/workspace/windows-pty-info';
import { AppSessionStore, type SessionDiff } from '@conduit/workspace/workbench/app-session-store';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  type IpcMainEvent,
  ipcMain,
  Menu,
  autoUpdater as nativeAutoUpdater,
  nativeImage,
  powerMonitor,
  screen,
  session,
  shell,
  Tray,
  type WebContents,
  webContents,
} from 'electron';
import { changelogSection } from '../../../packages/workspace/workbench/changelog';
import type { ConflictPolicy } from '../../../packages/workspace/workbench/conflict';
import type {
  TerminalPastePayload,
  TerminalPasteResult,
  TerminalPasteTarget,
} from '../../../packages/workspace/workbench/contracts/terminal-paste';
import type {
  GitActionRequest,
  GitActionResult,
} from '../../../packages/workspace/workbench/git-actions';
import {
  mergeSettings,
  mirrorServerKeys,
  serverPatchOf,
} from '../../../packages/workspace/workbench/settings-mirror';
import {
  assignOwner,
  buildWinList,
  clampBoundsToDisplays,
  type OwnerMap,
  parseWindowLayout,
  planLayoutRestore,
  removeOwner,
  serializeWindowLayout,
  sessionsForWindow as sessionsOwnedBy,
  tearOutBounds,
  type WindowLayout,
  windowAtPoint,
} from '../../../packages/workspace/workbench/window-registry';
import { type OpenTarget, openPathArguments } from './arg-utils';
import { createComposeAttachmentPicker } from './compose-attachment-picker';
import { describeLocalPaths } from './engine/describe-local-paths';
import {
  failedOsOpenPicker,
  openRepoFailure,
  type StartOptions,
  startOptions,
} from './engine/open-repo';
import { runtimeLayout } from './engine/runtime-layout';
import {
  createServerCalls,
  installDownResult,
  installDownStatus,
  serverDownReply,
  waitForServerSnapshot,
} from './engine/server-calls';
import { type AppLog, ServerCallError, ServerClient } from './engine/server-client';
import { createPendingAppCreateMatcher, createServerEventRouter } from './engine/server-events';
import { createServerLifecycle } from './engine/server-lifecycle';
import { sessionOpResult } from './engine/session-op-result';
import { createWorkbenchClient } from './engine/workbench-client';
import { createDragOutHost } from './files/drag-out-host';
import { createFolderPicker } from './files/folder-picker';
import { createOpenFileIntake } from './files/open-file-intake';
import { createOsFileClipboard, spawnPowerShell } from './files/os-file-clipboard';
import { writeClipboardPng } from './image-clipboard';
import { Logger } from './logger';
import { createDesktopAgentAlerts } from './network/agent-alerts';
import { installDesktopNetwork } from './network/electron-network';
import { createStartup, createStartupReporter } from './network/startup';
import { createUpdateOffer } from './network/update-offer';
import {
  PREVIEW_PARTITION,
  registerPreviewProtocol,
  registerPreviewScheme,
} from './preview-protocol';
import { projectDeleteFailure } from './project-delete-result';
import { stopAgentsBeforeQuit } from './quit-stop';
import { relaunchApp } from './relaunch';
import { AttachmentMarkError, saveMessageAttachment } from './save-message-attachment';
import { answerOp } from './session-op-answer';
import { createAppMenu, isHeldCombo } from './shell/app-menu';
import { createDock } from './shell/dock';
import {
  claimStartup,
  createStopAllRunner,
  runStopAllAgents,
  STOP_ALL_AGENTS_FLAG,
  stopFromJumpList,
} from './shell/jump-list';
import {
  createExtraWindowOpener,
  createHeldLayout,
  createLastWindowClose,
  createMacShell,
  createPendingActivations,
  createReadyQueue,
  createUpdateQuit,
  type WindowSnapshot,
} from './shell/mac-lifecycle';
import { createMenuStates, type MenuStates } from './shell/menu-states';
import { createNeedsCounts } from './shell/needs-counts';
import { showOsNotification } from './shell/os-notification';
import { createQuietThere } from './shell/quiet-there';
import { createStatusItem } from './shell/status-item';
import { createWindowChrome, type WindowChrome } from './shell/window-chrome';
import { closeWindowSessions, reconcileSessionOwners } from './shell/window-session-close';

import {
  filterExistingRepos,
  restoreRepos,
  serializeRepos,
  upsertAttachedRepo,
  upsertRepo,
} from './source-control/repo-history';

import { createHcEvents } from './terminal/hc-events';

import { createTerminalHost } from './terminal/terminal-host';
import { createTerminalLinkFactory } from './terminal/terminal-link';
import { readTerminalPaste } from './terminal/terminal-paste';
import {
  canInstallUpdate,
  checkForUpdate,
  initUpdater,
  quitAndInstall,
  updateChannelChanged,
  updateStatusForNewWindow,
} from './updater';
import { isAppIndexUrl } from './workbench/app-navigation';

import {
  armCloseFallback,
  createCloseGuard,
  createQuitGrant,
  GRANT_TTL_MS,
  type GuardReason,
  openWindowIds,
} from './workbench/close-guard';

import { decideCrashRecovery } from './workbench/crash-recovery';

import { locateFolder } from './workbench/folder-locate';

import { openWithCommand } from './workbench/open-with';
import { attentionBody } from './workbench/os-attention';
import { hasNautilusPython, linuxIntegration, linuxRoots } from './workbench/os-integration/linux';
import { fileManagerPreference } from './workbench/os-integration/preference';
import { windowsIntegration } from './workbench/os-integration/windows';

import { releaseNotesAckVersion, releaseNotesDecision } from './workbench/release-notes-decision';
import { createDesktopLocalhost } from './workbench/remote-localhost';
import { createDesktopRemotePreviews } from './workbench/remote-preview';

import { revealActionFor } from './workbench/reveal-action';

import { createGuestOpenGate, hardenWebviewPrefs, isHttpUrl } from './workbench/webview-guard';
import { createWindowPresence } from './workbench/window-presence';

function readBundledChangelog(): string | null {
  const changelogPath = app.isPackaged
    ? path.join(process.resourcesPath, 'CHANGELOG.md')
    : path.join(app.getAppPath(), 'CHANGELOG.md');
  try {
    return fs.readFileSync(changelogPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function readAboutInfo(): AboutInfo {
  try {
    // package.json lives one directory above __dirname (out/main.js → root).
    const pkgPath = path.join(__dirname, '..', 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
      version?: string;
      author?: string | { name?: string };
      build?: { publish?: { owner?: string; repo?: string } };
    };
    const version = typeof pkg.version === 'string' ? pkg.version : '0.0.0';
    const rawAuthor = pkg.author;
    const author =
      typeof rawAuthor === 'string'
        ? rawAuthor
        : typeof rawAuthor === 'object' && rawAuthor?.name
          ? rawAuthor.name
          : 'Nima Karami';
    // The repo URL comes from the SAME publish config electron-updater fetches releases from,
    // so the About link and the update channel cannot point at different repositories. It was
    // a second hardcoded string, and it had the owner slug wrong — the link 404'd.
    const owner = pkg.build?.publish?.owner ?? 'nima-karami';
    const repo = pkg.build?.publish?.repo ?? 'conduit';
    return {
      version,
      author,
      repoUrl: `https://github.com/${owner}/${repo}`,
      electronVersion: process.versions.electron ?? '',
      nodeVersion: process.versions.node ?? '',
      chromeVersion: process.versions.chrome ?? '',
      isDev: !app.isPackaged,
      e2e: process.env.CONDUIT_E2E === '1',
    };
  } catch {
    return {
      version: '0.0.0',
      author: 'Nima Karami',
      repoUrl: 'https://github.com/nima-karami/conduit',
      electronVersion: process.versions.electron ?? '',
      nodeVersion: process.versions.node ?? '',
      chromeVersion: process.versions.chrome ?? '',
      isDev: !app.isPackaged,
      e2e: process.env.CONDUIT_E2E === '1',
    };
  }
}

const aboutInfo: AboutInfo = readAboutInfo();

// Allow xterm to fall back to software WebGL before Electron becomes ready.
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-unsafe-swiftshader');
// Deliberately NOT app.disableDomainBlockingFor3DAPIs(): it is app-global, so it would also lift
// Chromium's 3D guard for web-tab guests, letting a page crash the GPU in a loop until Chromium
// kills the whole app. After a repeat reset terminals stay on DOM instead (packages/client/terminal/terminal-gpu.ts).

// Also before app 'ready' — Electron throws if a scheme is privileged afterwards.
registerPreviewScheme();

// Dev build runs side-by-side with an installed Conduit: a separate userData dir also gives
// it its own single-instance lock (the lock lives under userData), so the two don't clobber
// each other. Skipped when --user-data-dir is set (E2E) so per-scenario isolation holds.
if (!app.isPackaged && !app.commandLine.hasSwitch('user-data-dir')) {
  app.setPath('userData', path.join(app.getPath('appData'), 'Conduit (dev)'));
}

// Registered before `ready`: a file that launches the app from Finder arrives first.
const openFileIntake = createOpenFileIntake({ defer: (fn) => setImmediate(fn) });
app.on('open-file', (ev, file) => {
  ev.preventDefault();
  openFileIntake.push(file);
});

// Multi-window registry (Slice A). One engine, many views: every BrowserWindow is a
// view onto the subset of sessions it owns. `sessionOwner` maps a sessionId to its
// owning window id; `windows` holds the live windows. The first window created at
// launch is the `primaryWindowId` (restore + cold-launch OS-open ownership target).
const windows = new Map<number, BrowserWindow>();
const sessionOwner: OwnerMap = new Map();
// Each window's sidebar UI (Space selection, folds, pins), persisted with its layout entry; a
// window without one starts at defaults (sidebar-agent-tree spec §3).
const sidebarUiByWindow = new Map<number, SidebarUiState>();
let primaryWindowId = -1;
// macOS only. Module-level because the createWindow factory places each window's traffic lights.
let windowChrome: WindowChrome | null = null;
// macOS only. Module-level because the createWindow factory reports each window's focus.
let menuStates: MenuStates | null = null;
// Stable 1-based display ordinal per window id, assigned in creation order. Used as the
// fallback `win:list` title ("Window 2") for a window that owns no named session yet, so
// the move picker stays stable even as windows open/close (multi-window Slice B).
const windowOrdinal = new Map<number, number>();
let nextWindowOrdinal = 1;
// Most-recently-focused window id, tracked on each window's `focus` event. Used to
// route launch targets when no window currently holds OS focus.
let lastFocusedWindowId = -1;
// The window holding focus by its own focus/blur events: getFocusedWindow() is null for a hidden
// window, which still gets 'focus' (e2e drives it), and presence must report that change.
let focusedWindowId: number | null = null;
// Set true at the top of `before-quit` (Slice C). The per-window close guard reads it to
// distinguish "the app is quitting" (preserve owned sessions so they restore next launch)
// from "deliberately closing one window among several" (dispose its sessions, as Slice A).
let isQuitting = false;

// Set by the app-ready closure; debounced snapshot of the multi-window layout to windows.json
// (Slice C). Module-level so the createWindow factory can wire it to each window's resize/move
// without threading it through the factory signature.
let schedulePersistLayout: (() => void) | null = null;

const remotePreviews = createDesktopRemotePreviews();
const remoteLocalhost = createDesktopLocalhost();

// Set by the app-ready closure. The module-level createWindow factory needs the logger, but the
// Logger can only be built once restored settings exist — which happens inside that closure.
let hostLog: Logger | null = null;

// Per-window reload budget for renderer-crash recovery, keyed by the window itself so a closed
// window’s history is collected with it. See docs/specs/archive/2026-08-20-renderer-crash-recovery.md.
const crashReloads = new WeakMap<BrowserWindow, number[]>();

const windowFor = (sessionId: string): BrowserWindow | undefined =>
  windows.get(sessionOwner.get(sessionId) ?? -1);

const focusedWindow = (): BrowserWindow | undefined =>
  BrowserWindow.getFocusedWindow() ??
  windows.get(lastFocusedWindowId) ??
  windows.values().next().value;

// Set by the app-ready closure; invoked on window focus so the git indicator self-heals
// against an external `git checkout` made while the app was unfocused (Slice A refresh), and the
// active session's folders are health-checked (mf-model spec §2.6).
let onWindowFocus: (() => void) | null = null;
let onWindowPresenceChanged: (() => void) | null = null;

// Set by the app-ready closure; broadcasts the `win:list` picker payload (needs the engine
// to count owned sessions). Called on window create/close/focus + after a session move
// (multi-window Slice B).
let broadcastWinList: (() => void) | null = null;

const userData = () => app.getPath('userData');
const reposFile = () => path.join(userData(), 'repos.json');
const settingsFile = () => path.join(userData(), 'settings.json');
// Persisted multi-window layout (geometry + per-window owned sessions) for restore-across-
// restart (Slice C). Gated on the `restoreSessions` setting.
const windowsLayoutFile = () => path.join(userData(), 'windows.json');
// Persisted editor tabs (editor-tabs-persist), a SIBLING of sessions.json so a corrupt tab
// blob can never break session restore (spec §3.2 D3). Restore is gated on `restoreSessions`.
const docsFile = () => path.join(userData(), 'docs.json');

/** Write `data` to `filePath`, surfacing disk/permission errors that empty callbacks would swallow. */
function persistFile(filePath: string, data: string, label: string): void {
  // Atomic (temp + rename) so an interrupted write never truncates the live file — see
  // packages/workspace/atomic-write.ts (update-durability fix).
  atomicWriteFile(filePath, data, (err) => {
    if (err) console.error(`[persist] failed to write ${label}:`, err);
  });
}

const isLiveWindow = (windowId: number) => {
  const w = windows.get(windowId);
  return !!w && !w.isDestroyed() && !w.webContents.isDestroyed();
};

/** Window ids, not IPC events, so a closed window's sender is never kept alive or posted to. */
function sendToWindow(windowId: number, msg: HostToWebview) {
  if (isLiveWindow(windowId)) windows.get(windowId)?.webContents.send('to-webview', msg);
}

/** The server gives a connect 120 s (spec §7); a client that gives up first loses its real answer. */
/** The probe is a full ssh round trip, so it needs more budget than a local C2 call. */

// Three explicit routes replace the old single-window `send` (multi-window Slice A):
//  - broadcast: path-tagged artifact/watcher pushes the renderer keys by path and
//    ignores when not current (project/file+fs
//    changes/updater/watcher errors).
//  - reply(e, msg): direct request→response inside `handle`, back to the requester.
//  - sendToOwner: session-scoped streams (term:data/exit, restored replay, activate).
function broadcast(msg: HostToWebview) {
  for (const w of windows.values()) w.webContents.send('to-webview', msg);
}

type OpenFileInEditor = Extract<HostToWebview, { type: 'openFileInEditor' }>;

function reply(e: IpcMainEvent, msg: HostToWebview) {
  // An async handler (.then/.catch) may resolve after the sender's window closed; sending
  // to a destroyed webContents throws. Guard it (multi-window Slice A).
  if (!e.sender.isDestroyed()) e.sender.send('to-webview', msg);
}

function sendToOwner(sessionId: string, msg: HostToWebview) {
  windowFor(sessionId)?.webContents.send('to-webview', msg);
}

// Schemes we are willing to hand to the OS. Never pass file:/data:/javascript:
// (or arbitrary strings) to shell.openExternal — that is a local-exec hazard.
const EXTERNAL_SCHEMES = new Set(['http:', 'https:', 'mailto:', 'tel:', 'sms:', 'facetime:']);

/** Open a URL in the user's real browser / OS handler, after validating its scheme. */
function openExternalUrl(url: string): void {
  try {
    const scheme = new URL(url).protocol.toLowerCase();
    if (EXTERNAL_SCHEMES.has(scheme)) void shell.openExternal(url);
  } catch {
    // Malformed URL — ignore (never navigate, never exec).
  }
}

/**
 * Build, register, and wire one Conduit window (multi-window Slice A). The engine
 * (sessions/pty/etc.) stays process-global; this only creates a VIEW. `onClose` is the
 * engine-scoped quit-guard the whenReady closure supplies (it needs the session model);
 * `onClosed` lets the closure drop per-window confirm flags. Returns the new window.
 */
// Taskbar/alt-tab icon: the dev-badged variant for dev builds, the normal icon when packaged.
// .ico on Windows (multi-res, for taskbar/alt-tab crispness), .png elsewhere.
function appIconPath(): string {
  const ext = process.platform === 'win32' ? 'ico' : 'png';
  const name = app.isPackaged ? 'icon' : 'icon-dev';
  const assets = app.isPackaged && ext === 'png' ? 'packages/assets' : 'apps/desktop/assets';
  return path.join(__dirname, '..', assets, `${name}.${ext}`);
}

function createWindow(opts: {
  primary?: boolean;
  onClose: (w: BrowserWindow, ev: Electron.Event) => void;
  onClosed: (windowId: number) => void;
  /** Main-frame, cross-document navigation began: the renderer is about to be replaced. */
  onNavigationStart: (windowId: number) => void;
  onGone: (windowId: number) => void;
  onUnresponsive: (windowId: number) => void;
  onSessionEnd: () => void;
}): BrowserWindow {
  const w = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 560,
    // Chromium paints this before the renderer's first frame, so a fixed dark value flashed
    // dark at every light-theme user on launch. Read from disk rather than the closure's live
    // `settings`: this runs at window-create time, and restoreSettings() already tolerates a
    // missing or corrupt file.
    backgroundColor: themeById(restoreSettings(readBlob(settingsFile())).theme).ground,
    title: app.isPackaged ? 'Conduit' : 'Conduit (dev)',
    // The smoke suite (CONDUIT_E2E=1) launches windows hidden so runs don't pop
    // up windows or steal focus. Playwright drives the renderer over CDP either way;
    // backgroundThrottling:false below keeps a hidden window rendering normally.
    show: process.env.CONDUIT_E2E !== '1',
    // App icon: .ico on Windows for taskbar/alt-tab, .png otherwise; dev-badged in dev.
    icon: appIconPath(),
    // Hide the native title bar (keep the frame so resizing stays native); the
    // renderer draws its own draggable top bar. On Windows it also draws min/max/close
    // (.winctl); on macOS the native traffic lights stay (titleBarStyle:'hidden' keeps
    // them) and the renderer omits .winctl.
    titleBarStyle: 'hidden',
    ...(windowChrome ? { trafficLightPosition: windowChrome.lightsPosition() } : {}),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      // Enables the in-app web view (<webview> tag). Each guest is locked down at
      // attach time by 'will-attach-webview' below (no preload, no node, sandboxed,
      // http(s)-only) so this doesn't widen the app's own trust boundary.
      webviewTag: true,
      // The performance probe measures timer drift even when the window is hidden.
      backgroundThrottling: false,
    },
  });

  windows.set(w.id, w);
  windowChrome?.attach(w);
  windowOrdinal.set(w.id, nextWindowOrdinal++);
  if (opts.primary) primaryWindowId = w.id;
  lastFocusedWindowId = w.id;

  const emitMax = () => w.webContents.send('win:maximized', w.isMaximized());
  w.on('maximize', emitMax);
  w.on('unmaximize', emitMax);
  // Re-snapshot the layout (debounced) when geometry changes, so a resized/moved window's
  // bounds survive a restart even without a session change (Slice C).
  w.on('resize', () => schedulePersistLayout?.());
  w.on('move', () => schedulePersistLayout?.());
  w.on('enter-full-screen', () => menuStates?.fullScreen(w.id, true));
  w.on('leave-full-screen', () => menuStates?.fullScreen(w.id, false));
  // Stop taskbar flash when the window regains focus (T1A). Track most-recently-focused
  // for launch-target routing when no window currently holds OS focus.
  w.on('blur', () => {
    if (focusedWindowId === w.id) focusedWindowId = null;
    menuStates?.blurred();
    onWindowPresenceChanged?.();
  });
  w.on('focus', () => {
    focusedWindowId = w.id;
    lastFocusedWindowId = w.id;
    w.flashFrame(false);
    menuStates?.focused(w.id);
    onWindowFocus?.();
    // The focused window changes the picker's "current" framing; cheap to re-broadcast.
    broadcastWinList?.();
  });

  // Windows surfaces the mouse thumb buttons as the per-window `app-command` event, not as
  // DOM button 3/4. Forward them to THIS window's renderer (app-command is per-window, so
  // never broadcast) to drive the existing Back/Forward. preventDefault stops Chromium's
  // own (no-op here) history nav. See docs/specs/archive/2026-06-30-mouse-nav-buttons.md §3.2.
  w.on('app-command', (e, command) => {
    if (command !== 'browser-backward' && command !== 'browser-forward') return;
    e.preventDefault();
    w.webContents.send('to-webview', {
      type: 'appCommand',
      command: command === 'browser-backward' ? 'back' : 'forward',
    } satisfies HostToWebview);
  });

  // Links must never navigate the app window away (that strands the user in a
  // chrome-less full-screen page with no back button — wishlist E4). Route
  // external URLs to the real browser; deny any in-window/new-window navigation.
  w.webContents.setWindowOpenHandler(({ url }) => {
    openExternalUrl(url);
    return { action: 'deny' };
  });
  const indexHtml = path.join(__dirname, 'index.html');
  const indexUrl = pathToFileURL(indexHtml).href;
  w.webContents.on('will-navigate', (event, url) => {
    if (isAppIndexUrl(url, indexUrl)) return;
    event.preventDefault();
    if (url.startsWith('file:')) hostLog?.warn('nav', 'blocked file navigation', { url });
    else openExternalUrl(url);
  });

  // In-app web view (<webview>) guests are untrusted remote pages. Lock each one down
  // at attach time: strip any preload, force no-node + contextIsolation + sandbox, and
  // refuse to attach a non-http(s) src (file:/data:/etc). See apps/desktop/main/workbench/webview-guard.ts.
  w.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    const { allow } = hardenWebviewPrefs(
      webPreferences as unknown as Record<string, unknown>,
      params.src,
    );
    if (
      !allow ||
      !remotePreviews.prepareGuest(w.webContents, params.src, webPreferences) ||
      !remoteLocalhost.prepareGuest(
        w.webContents,
        params.src,
        params.partition ?? '',
        webPreferences,
      )
    ) {
      event.preventDefault();
    }
  });

  // A dead renderer leaves a permanently black window while the main process — sessions and
  // their PTY children — is untouched, so quitting to escape it would kill live shells. Reload
  // in place instead: the renderer boots like a fresh start and term:start takes the attach path.
  // See docs/specs/archive/2026-08-20-renderer-crash-recovery.md.
  w.webContents.on('render-process-gone', (_ev, details) => {
    opts.onGone(w.id);
    const decision = decideCrashRecovery(details.reason, crashReloads.get(w) ?? [], Date.now());
    crashReloads.set(w, decision.reloads);
    hostLog?.error('window', 'render process gone', {
      windowId: w.id,
      reason: details.reason,
      exitCode: details.exitCode,
      action: decision.action,
      reloadsInWindow: decision.reloads.length,
    });
    if (decision.action !== 'reload') return;
    if (w.isDestroyed() || w.webContents.isDestroyed()) return;
    w.webContents.reload();
  });

  // Not did-start-loading: that also fires for subframe loads. A same-document navigation keeps
  // the renderer and its asks (plan 2026-10-30-conduit-mcp-tool-policy, spec staleness r1 #8).
  w.webContents.on('did-start-navigation', (e) => {
    if (e.isMainFrame && !e.isSameDocument) opts.onNavigationStart(w.id);
  });

  w.on('close', (ev) => opts.onClose(w, ev));
  w.on('unresponsive', () => opts.onUnresponsive(w.id));
  // OS shutdown/logoff is not guarded (dirty-quit-guard D8), but the state snapshot still lands.
  w.on('session-end', () => opts.onSessionEnd());
  w.on('closed', () => {
    if (focusedWindowId === w.id) focusedWindowId = null;
    windows.delete(w.id);
    windowOrdinal.delete(w.id);
    opts.onClosed(w.id);
  });

  // Only the app's first window plays the entrance (packages/client/start/start-screen.ts).
  const further = windowOrdinal.get(w.id) !== 1;
  void w.loadFile(indexHtml, further ? { query: { window: 'more' } } : undefined);
  return w;
}

async function confirmStopAllAgents(owner?: BrowserWindow): Promise<boolean> {
  if (process.env.CONDUIT_E2E === '1' && process.env.CONDUIT_E2E_STOP_CONFIRM === 'accept')
    return true;
  const options: Electron.MessageBoxOptions = {
    type: 'warning',
    buttons: ['Cancel', 'Stop all agents'],
    defaultId: 0,
    cancelId: 0,
    message: 'Stop all agents?',
    detail:
      "This stops every agent Conduit is running in the background. Anything they haven't saved is lost.",
  };
  const result = await (owner
    ? dialog.showMessageBox(owner, options)
    : dialog.showMessageBox(options));
  return result.response === 1;
}

async function stopAllAgentsHeadless(): Promise<void> {
  let secondInstance = false;
  let relaunchArgs = process.argv.slice(1).filter((arg) => arg !== STOP_ALL_AGENTS_FLAG);
  const arrived = (_event: Electron.Event, argv: string[]) => {
    secondInstance = true;
    relaunchArgs = argv.slice(1).filter((arg) => arg !== STOP_ALL_AGENTS_FLAG);
  };
  app.on('second-instance', arrived);
  try {
    const outcome = await runStopAllAgents({
      confirm: () => confirmStopAllAgents(),
      stopAll: () => {
        const names = instanceNames(
          userData(),
          process.platform === 'win32' ? 'win32' : 'posix',
          os.tmpdir(),
        );
        const env = coreStartEnv(process.env, names);
        const layout = runtimeLayout({
          packaged: app.isPackaged,
          userData: userData(),
          appVersion: aboutInfo.version,
          appPath: app.getAppPath(),
          env: process.env,
        });
        return stopAll({
          endpoint: names.serverEndpoint,
          version: aboutInfo.version,
          auth: readServerSecret(userData()) ?? undefined,
          directFallback: () => {
            noteStoppedAll(userData());
            return directStopAll(
              hcClient(names, env, (message) => console.warn('hc', message)),
              names,
              () => stopCore(layout.hcExe, env),
            );
          },
        });
      },
      error: async (message) => dialog.showErrorBox('Conduit', message),
      secondInstanceArrived: () => secondInstance,
    });
    if (outcome === 'relaunch') relaunchApp(relaunchArgs);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('headless stop failed', message);
    dialog.showErrorBox('Conduit', message);
    if (secondInstance) relaunchApp(relaunchArgs);
  } finally {
    app.removeListener('second-instance', arrived);
    app.quit();
  }
}

app.whenReady().then(() => {
  // Single-instance: a second launch (e.g. the "Open in Conduit" context menu while the
  // app is already running) must route its folder into THIS instance, not open a duplicate.
  // The loser instance quits immediately; the primary handles `second-instance` below.
  const startsNormally = claimStartup({
    app,
    platform: process.platform,
    argv: process.argv,
    execPath: process.execPath,
    stopHeadless: () => void stopAllAgentsHeadless(),
  });
  if (!startsNormally) return;

  const folderPicker = createFolderPicker({
    showOpenDialog: (w, o) => (w ? dialog.showOpenDialog(w, o) : dialog.showOpenDialog(o)),
    e2e: process.env.CONDUIT_E2E === '1',
    installHook: (h) => {
      (global as Record<string, unknown>).__pickDirHook = h;
    },
  });

  const hostPlatform = hostPlatformOf(process.platform);

  const outgoingPathDeps = nodeOutgoingPathDeps(process.platform);
  const dragIcon = nativeImage
    .createFromPath(path.join(__dirname, '..', 'packages/assets', 'icon.png'))
    .resize({ width: 32, height: 32 });
  const dragOutHost = createDragOutHost({
    platform: hostPlatform,
    e2e: process.env.CONDUIT_E2E === '1',
    systemRoot: process.env.SystemRoot,
    appWindowIdFor: (cid) => [...windows.values()].find((w) => w.webContents.id === cid)?.id,
    sessionFolders: (sid, wid) => {
      const s = store.get(sid);
      return s && sessionOwner.get(sid) === wid ? outgoingFoldersFor(s) : undefined;
    },
    validate: (p, f) => validateOutgoingPaths(p, f, outgoingPathDeps),
    startNativeDrag: (cid, files) => {
      const contents = [...windows.values()].find((w) => w.webContents.id === cid)?.webContents;
      if (!contents || contents.isDestroyed() || dragIcon.isEmpty()) {
        throw new Error('Could not start the file drag');
      }
      contents.startDrag({ file: files[0], files, icon: dragIcon });
    },
    clipboard: createOsFileClipboard({
      runPowerShell: spawnPowerShell,
      writeBuffer: (f, d) => clipboard.writeBuffer(f, d),
    }),
    installProbes: (p) => {
      (global as Record<string, unknown>).__conduitClipboardLog = p.clipboard;
      (global as Record<string, unknown>).__conduitDownloadLog = p.download;
      (global as Record<string, unknown>).__conduitNativeDragLog = p.native;
    },
    log: (lvl, msg, d) => log[lvl]('fs', msg, d),
    windowFolders: (wid) => {
      const each = sessionsOwnedBy(sessionOwner, wid, store.list()).map(outgoingFoldersFor);
      return {
        present: each.flatMap((f) => f.present),
        missing: each.flatMap((f) => f.missing),
      };
    },
    isDirectory: (p) => {
      try {
        return fs.statSync(p).isDirectory();
      } catch {
        return false;
      }
    },
    placeOf,
    now: Date.now,
  });
  // The app windows' session: web tabs and previews download through their own partitions.
  session.defaultSession.on('will-download', (ev, item, wc) => {
    if (!dragOutHost.allowDownload(item.getURL(), wc.id)) ev.preventDefault();
  });
  // Smoke-only: Playwright cannot perform the OS drop that makes Chromium ask for the bytes, so
  // a scenario spends the grant through the same decision will-download uses.
  if (process.env.CONDUIT_E2E === '1') {
    (global as Record<string, unknown>).__conduitAllowDownload = (url: string, cid: number) =>
      dragOutHost.allowDownload(url, cid);
  }

  // The server's sessions with the app's repo overlay (D39): every session read in the app.
  const store = new AppSessionStore();
  const terminalAttachments = createTerminalAttachmentStore(
    terminalAttachmentRoot(app.getPath('userData')),
    () => log.warn('app', 'terminal-attachment-cleanup-failed'),
  );
  // Server-owned lists, from the snapshot and `data.changed`.
  let stores: DataStores = { agents: [], launchers: [], projects: [] };
  // Sessions mid-move between windows (multi-window Slice B). When ownership is reassigned,
  // the SOURCE window's TerminalPane unmounts and fires `term:dispose` — which would KILL the
  // live PTY we are trying to hand to the target window. A session in this set has its next
  // `term:dispose` swallowed (the flag is one-shot, cleared on consume) so the PTY survives the
  // hand-off. The target's fresh pane keeps the SAME sessionId, so no remount kills it.
  const movingSessions = new Set<string>();

  // User settings (theme/fonts/layout/behaviour), persisted to settings.json.
  const settingsFileExistedAtLoad = fs.existsSync(settingsFile());
  const savedSettings = readBlob(settingsFile());
  const serializeSettings = settingsSerializer(savedSettings);
  let settings: AppSettings = restoreSettings(savedSettings);
  let missingServerKeys: (keyof ServerSettings)[] = [];
  const releaseNotesOffers = new Map<number, string>();

  // Diagnostics logger (Slice A): the host's sole disk writer. Constructed here — before
  // window creation — so startup seams are captured. Level comes from settings and is
  // updated live on a settings change. `off` (via logLevel) or logging=false silences it.
  const log = new Logger(settings.logging ? settings.logLevel : 'off');
  hostLog = log;
  recordCrashes((record) => log.write(record), { rejections: true });
  log.info('app', 'ready', { version: aboutInfo.version, e2e: process.env.CONDUIT_E2E === '1' });
  // The only record of a GPU-process restart, which blanks WebGL terminals (packages/client/terminal/terminal-gpu.ts)
  // and is the leading suspect for the unexplained green flash.
  app.on('child-process-gone', (_e, details) => {
    log.warn('process', 'child process gone', {
      type: details.type,
      reason: details.reason,
      exitCode: details.exitCode,
      name: details.name,
      serviceName: details.serviceName,
    });
  });

  // The latest renderer-wide server state, so a window that loads after the snapshot still gets it.
  let lastTimers: Extract<HostToWebview, { type: 'timer:state' }> | null = null;
  let lastMcp: Extract<HostToWebview, { type: 'mcp:state' }> | null = null;
  let serverUiState: ServerUiState = { state: 'connecting' };

  const presence = createWindowPresence();
  const osOpenFile = path.join(userData(), 'os-open.json');
  let osOpenChoice = parseOsOpenChoice(readBlob(osOpenFile));
  const osOpenQueue: OsOpenJob[] = [];
  let activeOsOpen: OsOpenJob | undefined;
  let nextOsOpenId = 0;
  let holdOsOpenForTest = false;
  const editorOpens: OpenFileInEditor[] = [];
  const sendOpenFileInEditor = (msg: OpenFileInEditor) => {
    const owner = sessionOwner.get(msg.sessionId);
    if (owner !== undefined && presence.isReady(owner)) sendToOwner(msg.sessionId, msg);
    else editorOpens.push(msg);
  };
  const pendingOsActivations = new Set<string>();
  const flushPendingOsOpens = (windowId: number) => {
    for (const id of pendingOsActivations) {
      if (sessionOwner.get(id) !== windowId) continue;
      pendingOsActivations.delete(id);
      sendToOwner(id, { type: 'activateSession', sessionId: id });
    }
    for (let i = 0; i < editorOpens.length; ) {
      const msg = editorOpens[i];
      if (sessionOwner.get(msg.sessionId) !== windowId) {
        i++;
        continue;
      }
      editorOpens.splice(i, 1);
      sendToOwner(msg.sessionId, msg);
    }
    void showNextOsOpen();
  };

  // The overlay's own mutators (repo scans, pins, cwd follow) re-post; server lists post themselves.
  store.onChange(() => postState());

  // Latest editor-tab payload the renderer sent (editor-tabs-persist). Seeded from disk so the
  // before-quit sync flush re-writes the last good blob even if no `persistDocs` arrived this
  // run; replaced on every `persistDocs`. Written like sessions.json (always persisted; only the
  // RESTORE send is gated on restoreSessions). See spec §3.2 + [[conduit-update-durability]].
  // KNOWN LIMITATION (MVP): one global payload + one docs.json. Each window's renderer sends only
  // its own session docs, so with MULTIPLE windows the last `persistDocs` wins and only one
  // window's tabs restore. Not a data-safety issue — sessions.json is untouched and restore drops
  // docs whose session this window doesn't own. Per-window keying is a deliberate follow-up.
  let lastDocs: PersistedDoc[] = parseDocs(readBlob(docsFile()));
  const openDocsByWindow = new Map<number, PersistedDoc[]>();

  // Recently-opened repositories (with the terminal last used in each).
  let repos = restoreRepos(readBlob(reposFile()));

  let missingRecents = new Set<string>();
  let recentProbe = 0;

  // History (most recent first), missing folders hidden, plus a Home entry if absent.
  const reposForState = (): RepoDTO[] => {
    const home = os.homedir();
    const existing = filterExistingRepos(repos, (p) => !missingRecents.has(p));
    const sorted = [...existing].sort((a, b) => b.lastOpened - a.lastOpened);
    if (!sorted.some((r) => r.path === home)) {
      sorted.push({ path: home, name: 'Home', lastOpened: 0 });
    }
    return sorted;
  };

  // Per-window state (multi-window Slice A): each window receives only the sessions it owns;
  // shared fields (agents/repos/settings/about) are identical per window. Status, busy and
  // needs-attention come in-band from the server (sessions.changed).
  let sessionsLoaded = false;
  const postState = () => {
    store.reconcileRepos();
    const all = store.list();
    const repos = reposForState();
    const allIds = new Set(all.map((session) => session.id));
    for (const [windowId, w] of windows) {
      const sessions = sessionsOwnedBy(sessionOwner, windowId, all);
      const externalTreeParentIds = new Set<string>();
      for (const session of sessions) {
        const parent = sessionTreeParent(session);
        if (parent !== null && allIds.has(parent) && sessionOwner.get(parent) !== windowId)
          externalTreeParentIds.add(parent);
      }
      w.webContents.send('to-webview', {
        type: 'state',
        agents: stores.agents,
        sessions,
        externalTreeParentIds: [...externalTreeParentIds],
        sessionsLoaded,
        projects: stores.projects,
        repos,
        launchers: stores.launchers,
        settings,
        missingServerKeys,
        about: aboutInfo,
        windowId,
      } satisfies HostToWebview);
    }
    pendingActivations.flush();
  };

  // MCP opens with focus: activated once the session is in its owner's state, never before. On a Mac
  // the owner can be a window that just opened for it, whose renderer is still loading.
  const pendingActivations = createPendingActivations({
    ownerWindow: (id) => windowFor(id)?.id,
    isListed: (id) => store.get(id) !== undefined,
    post: (id, m) => (process.platform === 'darwin' ? readyQueue.post(id, m) : sendToWindow(id, m)),
  });

  // win:list (multi-window Slice B): the open windows + owned-session counts for the
  // "Move to window…" picker. Broadcast to every window; each renderer filters out its own
  // id (from state.windowId). Titles fall back to a stable per-window ordinal.
  broadcastWinList = () => {
    const list = buildWinList(
      [...windows.keys()],
      sessionOwner,
      store.list(),
      (id) => windowOrdinal.get(id) ?? 0,
    );
    broadcast({ type: 'win:list', windows: list });
  };

  // Snapshot the current multi-window layout to windows.json (Slice C). Gated on the same
  // `restoreSessions` setting that controls session restore — no new persisted setting (spec
  // §defaults). The empty-snapshot guard preserves the last good layout when the registry has
  // already emptied (the close-last-window timing where `closed` fired before this runs); the
  // populated final state is captured by the non-debounced call in `before-quit`.
  // The current multi-window layout (bounds + owned session ids). Shared by the debounced
  // async persist and the synchronous quit-flush so the snapshot shape lives in one place.
  const snapshotWindows = (): WindowSnapshot[] => {
    const all = store.list();
    return [...windows.values()].map((w) => {
      const sidebarUi = sidebarUiByWindow.get(w.id);
      return {
        windowId: w.id,
        layout: {
          bounds: w.getBounds(),
          sessionIds: sessionsOwnedBy(sessionOwner, w.id, all).map((s) => s.id),
          ...(sidebarUi ? { sidebarUi } : {}),
        },
      };
    });
  };

  // What a Mac brings back after its last window closed, whatever `restoreSessions` says: the app
  // and its sessions never stopped (mac-app spec §3).
  const heldLayout = createHeldLayout({
    snapshot: snapshotWindows,
    isOpen: (id) => openWindows().includes(id),
    unownedSessions: () => {
      const open = new Set(openWindows());
      return store
        .list()
        .filter((s) => !open.has(sessionOwner.get(s.id) ?? -1) && !pendingCreates.isHeld(s.id))
        .map((s) => s.id);
    },
    open: (plan) => {
      for (const id of openLayout(plan)) reopenedWindows.add(id);
      pendingActivations.flush();
      log.info('window', 'layout-reopen', { windows: plan.length });
    },
  });
  /** Their editor tabs come back too, like their sessions. */
  const reopenedWindows = new Set<number>();

  const persistLayout = () => {
    // A quit has already written the final snapshot synchronously (flushStateSync).
    if (!settings.restoreSessions || isQuitting) return;
    const snapshot = heldLayout.current();
    if (snapshot.length === 0) return;
    log.debug('window', 'layout-persist', { windows: snapshot.length });
    persistFile(windowsLayoutFile(), serializeWindowLayout(snapshot), 'windows.json');
  };

  // Durable, SYNCHRONOUS flush of the app's own files on quit: an auto-update REPLACES the app by
  // force-killing the running exe, cutting off any in-flight async write, and an interrupted write
  // truncated these files once (update-durability fix). Sessions, projects, launchers and timers
  // are the server's files and outlive the app.
  const flushStateSync = () => {
    const write = (file: string, data: string, label: string) => {
      try {
        atomicWriteFileSync(file, data);
      } catch (e) {
        log.error('persist', 'sync flush failed', { file: label, error: e });
      }
    };
    write(settingsFile(), serializeSettings(settings), 'settings.json');
    // Editor tabs are low-stakes, but the same force-kill-on-update hazard applies (spec §3.2).
    write(docsFile(), serializeDocs(lastDocs), 'docs.json');
    if (settings.restoreSessions) {
      const snapshot = heldLayout.current();
      if (snapshot.length > 0)
        write(windowsLayoutFile(), serializeWindowLayout(snapshot), 'windows.json');
    }
  };

  const LAYOUT_PERSIST_MS = 500;
  let layoutPersistTimer: ReturnType<typeof setTimeout> | null = null;
  schedulePersistLayout = () => {
    if (layoutPersistTimer) return;
    layoutPersistTimer = setTimeout(() => {
      layoutPersistTimer = null;
      persistLayout();
    }, LAYOUT_PERSIST_MS);
  };

  // Reassign a live session's owner window (multi-window Slice B/C). The program keeps running in
  // hc; the target's pane mounts and its term:start attaches a fresh observer. The `movingSessions`
  // guard keeps the source pane's unmount (term:dispose) from detaching the target's link.
  const moveSessionToWindow = (sessionId: string, targetId: number): void => {
    movingSessions.add(sessionId);
    assignOwner(sessionOwner, sessionId, targetId);
    // The server rebinds an ask to the new owner from presence (W5).
    schedulePresence();
    postState(); // source drops the session; target gains it
    broadcastWinList?.(); // counts changed
    schedulePersistLayout?.(); // ownership changed → re-snapshot the layout (Slice C)
    const target = windows.get(targetId);
    if (target) {
      target.webContents.send('to-webview', { type: 'activateSession', sessionId });
      // Follow the moved session: surface + focus the target so the user lands on it.
      if (process.env.CONDUIT_E2E !== '1') target.show();
      target.focus();
    }
  };

  // Open a folder in the chosen terminal (C2 sessions.create) and remember it in history.
  // `ownerWindowId` is the window the new session belongs to (multi-window Slice A).
  async function openRepo(
    home: string,
    agentId: string,
    ownerWindowId: number,
    opts: StartOptions = {},
  ): Promise<ServerMethods['sessions.create']['result']> {
    const pending = pendingCreates.begin(ownerWindowId);
    try {
      const r = await callServer('sessions.create', {
        agentId,
        home,
        ...opts,
      });
      if (r.refusal) {
        pendingCreates.cancel(pending);
        return r;
      }
      assignOwner(sessionOwner, r.sessionId, ownerWindowId);
      pendingCreates.resolve(pending, r.sessionId);
      rememberOpen(
        agentId,
        home,
        opts.roots ?? [],
        (r.droppedRoots ?? []).map((d) => d.path),
      );
      postState();
      schedulePresence();
      return r;
    } catch (error) {
      pendingCreates.cancel(pending);
      throw error;
    }
  }

  /** Recents for a person's open; the server counts the launcher use. */
  function rememberOpen(agentId: string, p: string, roots: string[], dropped: string[]) {
    const now = Date.now();
    const missing = new Set(dropped);
    const attached = roots.filter((r) => !missing.has(r));
    // Reverse, then home last: the home ends up first and attached folders keep their order (D14).
    for (const r of [...attached].reverse()) {
      repos = upsertAttachedRepo(repos, { path: r, name: path.basename(r) || r, lastOpened: now });
    }
    repos = upsertRepo(repos, {
      path: p,
      name: path.basename(p) || p,
      lastAgentId: agentId,
      lastOpened: now,
    });
    persistFile(reposFile(), serializeRepos(repos), 'repos.json');
    workbench.foldersChanged();
    void refreshRecentFolders();
  }

  onWindowFocus = () => {
    if (focusedWindowId !== null) workbench.focused(focusedWindowId);
    void refreshRecentFolders();
    // The server rechecks the focused window's visible session's folders on a focus change (W4).
    schedulePresence();
  };
  const replyOp = (
    dispatch: Dispatch,
    m: { type: string; requestId?: number },
    r: Omit<Extract<HostToWebview, { type: 'session:opResult' }>, 'type' | 'requestId'>,
  ) => {
    if (typeof m.requestId === 'number') {
      dispatch(sessionOpResult(m.requestId, r));
    } else if (!r.ok) {
      log.info('session', 'request refused', { type: m.type, reason: r.reason });
    }
  };
  const mutateSession = (sessionId: string, mutation: SessionMutation) =>
    callServer('sessions.mutate', { sessionId, mutation });
  /** The C2 reply's reason is optional on the wire; a refusal without one is an unknown session. */
  const opResultOf = (
    r: ServerMethods['sessions.mutate']['result'],
  ): { ok: true } | { ok: false; reason: SessionOpReason } =>
    r.ok ? { ok: true } : { ok: false, reason: r.reason ?? 'unknown-session' };

  async function openRepoRequest(
    m: Extract<WebviewToHost, { type: 'openRepo' }>,
    ownerWindowId: number,
    dispatch: Dispatch,
  ) {
    const requestId = typeof m.requestId === 'number' ? m.requestId : undefined;
    const answer = (
      r: Omit<Extract<HostToWebview, { type: 'openRepo:result' }>, 'type' | 'requestId'>,
    ) => {
      if (requestId !== undefined) dispatch({ type: 'openRepo:result', requestId, ...r });
      else if (r.error) log.info('session', 'openRepo refused', { reason: r.error });
    };
    if (typeof m.path !== 'string' || m.path === '') {
      answer({ droppedRoots: [], error: 'invalid-path' });
      return;
    }
    const osOpen = m.osOpen;
    const job = osOpen ? osOpenForReply(osOpen.id, ownerWindowId) : undefined;
    if (osOpen && (!job || !validOsOpenWindow(osOpen.window))) {
      answer({ droppedRoots: [], error: 'invalid-path' });
      return;
    }
    if (job && osOpen) {
      if (!serverCalls.client() || !stores.agents.length) {
        answer({ droppedRoots: [], error: 'server-unavailable' });
        return;
      }
      job.busy = true;
    }
    let destination = ownerWindowId;
    try {
      if (job && osOpen?.window === 'new') {
        const opened = openExtraWindow();
        if (!opened) throw new Error('the app is quitting');
        destination = opened.id;
      }
      const r = await openRepo(m.path, m.agentId, destination, startOptions(m));
      if (r.refusal) {
        if (destination !== ownerWindowId) liveWindow(destination)?.close();
        answer({ droppedRoots: [], refusal: r.refusal });
        return;
      }
      if (job && osOpen) {
        completeOsOpen(job, r.sessionId, {
          mode: 'new',
          agentId: m.agentId,
          projectId: typeof m.projectId === 'string' ? m.projectId : null,
          window: osOpen.window,
        });
      }
      answer({
        sessionId: r.sessionId,
        droppedRoots: r.droppedRoots ?? [],
        ...(r.messageError !== undefined ? { messageError: r.messageError } : {}),
      });
    } catch (err) {
      if (
        destination !== ownerWindowId &&
        !sessionsOwnedBy(sessionOwner, destination, store.list()).length
      )
        liveWindow(destination)?.close();
      const failure = openRepoFailure(err, requestId !== undefined || job !== undefined);
      if (!failure) throw err;
      log.warn('session', 'openRepo failed', { error: err, osOpen: job !== undefined });
      answer({ droppedRoots: [], ...failure });
    } finally {
      if (job) {
        job.busy = false;
        if (job.abandoned) finishOsOpen(job);
      }
    }
  }

  // Auto-update lifecycle (no-op in dev; active only in packaged builds). Update events are
  // shared notifications — broadcast to every window.
  const updateOffer = createUpdateOffer(canInstallUpdate, (reason, windowId) =>
    closeGuard.requestAppQuit(reason, windowId),
  );
  const stopUpdater = initUpdater(
    (msg) => {
      if (msg.type === 'updateStatus') updateOffer.changed(msg);
      broadcast(msg);
      return [...windows.keys()].some((id) => presence.isReady(id));
    },
    function onUpdaterEvent(event, data) {
      log.info('updater', event, data);
    },
    () => ({
      focused: BrowserWindow.getAllWindows().some((w) => w.isFocused()),
      visible: BrowserWindow.getAllWindows().some((w) => w.isVisible()),
    }),
    () => settings.updateChannel,
  );

  // ── Quit / close / update-relaunch guard (dirty-quit-guard spec §2) ──────────────
  // A window whose close the guard already proceeded: its re-fired close event passes through.
  const windowConfirmed = new Set<number>();
  const windowClosing = new Set<number>();

  const liveWindow = (id: number): BrowserWindow | undefined => {
    const w = windows.get(id);
    return w && !w.isDestroyed() ? w : undefined;
  };
  // A window still ending its sessions has answered its close too: a sibling's queued close must
  // see itself as the last window and quit, keeping its sessions (S4).
  const openWindows = () =>
    openWindowIds(
      windows.keys(),
      (id) => !!liveWindow(id),
      new Set([...windowConfirmed, ...windowClosing]),
      BrowserWindow.getFocusedWindow()?.id,
    );
  const openWindowCount = () => openWindows().length;
  // The open confirmQuit per window, so only a live app-quit answer can arm stopAgentsOnQuit.
  const quitAsks = new Map<number, { requestId: number; reason: GuardReason }>();
  // F4: a plain quit leaves agents running; only the stop choice in the quit dialog arms this (the
  // palette's quitAndStop reason stops them without it).
  let stopAgentsOnQuit = false;
  let stopFailureRequestId = 0;
  const stopFailureAsks = new Map<
    number,
    {
      windowId: number;
      settle(choice: 'retry' | 'leave' | 'cancel'): void;
    }
  >();

  const lastWindowClose = createLastWindowClose({
    platform: process.platform,
    openWindows: () => openWindowCount(),
  });

  const closeFallbackDeps = {
    setTimer: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimer: (h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>),
    log: (message: string) => log.warn('window', 'close guard', { detail: message }),
  };

  /** The stop-failure question when no window is open to show it. */
  const askStopFailure = async (reason: string): Promise<'retry' | 'leave' | 'cancel'> => {
    const { message, buttons } = stopAgentsFailureCopy(reason);
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      message,
      buttons,
      defaultId: 2,
      cancelId: 2,
    });
    return response === 0 ? 'retry' : response === 1 ? 'leave' : 'cancel';
  };

  const closeGuard = createCloseGuard({
    windowIds: openWindows,
    prepare: (id) => {
      const w = liveWindow(id);
      if (!w) return;
      if (w.isMinimized()) w.restore();
      if (process.env.CONDUIT_E2E !== '1') w.show();
      w.focus();
    },
    focus: (id) => liveWindow(id)?.focus(),
    counts: (id, reason) => {
      if (reason === 'windowClose' && lastWindowClose.asked(id)) return { running: 0, busy: 0 };
      const sessions = sessionsOwnedBy(sessionOwner, id, store.list());
      return { running: runningSessions(sessions).length, busy: busySessions(sessions).length };
    },
    ask: (id, ask) => {
      quitAsks.set(id, { requestId: ask.requestId, reason: ask.reason });
      liveWindow(id)?.webContents.send('to-webview', { type: 'confirmQuit', ...ask });
    },
    abort: (id, requestId) => {
      quitAsks.delete(id);
      liveWindow(id)?.webContents.send('to-webview', { type: 'quitAborted', requestId });
    },
    confirmUnresponsive: (id, signal) => {
      const w = liveWindow(id);
      if (!w) return Promise.resolve(true);
      return dialog
        .showMessageBox(w, {
          type: 'warning',
          buttons: ['Wait', 'Close anyway'],
          defaultId: 0,
          cancelId: 0,
          message: "Conduit isn't responding.",
          detail: "Unsaved changes in this window can't be saved.",
          signal,
        })
        .then(
          (r) => r.response === 1,
          () => false,
        );
    },
    proceedApp: (reason) => {
      const stopAgents = stopAgentsOnQuit || reason === 'quitAndStop';
      const finish = () => {
        quitAsks.clear();
        stopAgentsOnQuit = false;
        if (reason === 'update' && !updateOffer.confirmed()) {
          closeGuard.unlockAnswered();
          return;
        }
        if (reason === 'update' && process.platform === 'darwin') {
          if (canInstallUpdate()) updateQuit.begin();
          else closeGuard.unlockAnswered();
          return;
        }
        quitGrant.issue();
        if (reason === 'update') quitAndInstall();
        else setImmediate(() => app.quit());
      };
      if (!stopAgents) {
        finish();
        return;
      }
      void stopAgentsBeforeQuit({
        stop: () => lifecycle?.stopAll() ?? Promise.resolve({ ok: false }),
        failure: async (failureReason) => {
          const w = focusedWindow() ?? liveWindow(primaryWindowId);
          if (!w) return process.platform === 'darwin' ? askStopFailure(failureReason) : 'cancel';
          const requestId = ++stopFailureRequestId;
          return new Promise<'retry' | 'leave' | 'cancel'>((resolve) => {
            const closed = () => settle('cancel');
            const settle = (choice: 'retry' | 'leave' | 'cancel') => {
              stopFailureAsks.delete(requestId);
              w.removeListener('closed', closed);
              resolve(choice);
            };
            stopFailureAsks.set(requestId, { windowId: w.id, settle });
            w.once('closed', closed);
            w.webContents.send('to-webview', {
              type: 'confirmStopAgentsFailed',
              requestId,
              reason: failureReason,
            } satisfies HostToWebview);
          });
        },
        finish,
        cancel: () => {
          stopAgentsOnQuit = false;
          quitAsks.clear();
          closeGuard.unlockAnswered();
        },
      });
    },
    proceedWindow: (id) => {
      const w = liveWindow(id);
      if (!w) return;
      // Its sibling vanished mid-guard, so this close is now a quit and its sessions are kept for
      // restore (dirty-quit-guard plan, critic nit).
      if (openWindowCount() === 1 && process.platform !== 'darwin') {
        quitGrant.issue();
        setImmediate(() => app.quit());
        return;
      }
      stopAgentsOnQuit = false;
      const ask = quitAsks.get(id);
      quitAsks.delete(id);
      const close = () => {
        windowConfirmed.add(id);
        if (w.isDestroyed()) return;
        armCloseFallback(w, closeFallbackDeps);
        w.close();
      };
      const outcome = lastWindowClose.proceed(id);
      if (outcome === 'askAgain') {
        closeDecision(w);
        return;
      }
      if (outcome === 'keep') {
        heldLayout.hold();
        persistLayout();
        close();
        return;
      }
      windowClosing.add(id);
      void closeWindowSessions({
        sessionIds: sessionsOwnedBy(sessionOwner, id, store.list()).map((s) => s.id),
        remove: (sessionId) => callServer('sessions.remove', { sessionId }).then(() => {}),
        close: () => {
          windowClosing.delete(id);
          close();
        },
        failed: (message) => {
          windowClosing.delete(id);
          log.warn('window', 'session removal on close failed', { windowId: id });
          if (!liveWindow(id)) return;
          // A sibling that closed meanwhile as the last window left its sessions to this one.
          if (heldLayout.release()) {
            sessionsApplied([]);
            postState();
          }
          if (ask)
            w.webContents.send('to-webview', {
              type: 'quitAborted',
              requestId: ask.requestId,
            } satisfies HostToWebview);
          w.webContents.send('to-webview', {
            type: 'error',
            message: `Couldn't close the window: ${message}`,
          } satisfies HostToWebview);
        },
      });
    },
    resumeWindowClose: (id) => {
      const w = liveWindow(id);
      if (w) closeDecision(w);
    },
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    log: (message) => log.warn('window', 'close guard', { detail: message }),
  });

  const quitGrant = createQuitGrant({
    ttlMs: GRANT_TTL_MS,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    onExpire: () => closeGuard.unlockAnswered(),
  });

  const updateQuit = createUpdateQuit({
    platform: process.platform,
    setQuitting: (on) => {
      isQuitting = on;
    },
    save: () => {
      log.info('updater', 'installing');
      heldLayout.hold();
      flushStateSync();
    },
    openWindows: () => BrowserWindow.getAllWindows().length,
    closeWindows: () => {
      for (const w of BrowserWindow.getAllWindows()) {
        armCloseFallback(w, closeFallbackDeps);
        w.close();
      }
    },
    install: () => updateOffer.confirmed() && quitAndInstall(),
    reset: () => {
      log.warn('updater', 'install failed; reopening');
      closeGuard.unlockAnswered();
      heldLayout.reopen();
      macShell.openConduit();
    },
  });
  if (process.platform === 'darwin') {
    // Not a window's 'closed': Electron still counts the window while that runs.
    app.on('window-all-closed', () => updateQuit.windowsClosed());
    nativeAutoUpdater.on('error', () => updateQuit.failed());
  }

  const showWindow = (id: number) => {
    const w = liveWindow(id);
    if (!w) return;
    if (w.isMinimized()) w.restore();
    if (process.env.CONDUIT_E2E !== '1') w.show();
    w.focus();
  };

  /** The menu report is the sign that the renderer can run a command. */
  const canRunCommands = (id: number) => presence.isReady(id) && menuStates?.has(id) === true;

  const openExtraWindow = createExtraWindowOpener({
    isQuitting: () => isQuitting,
    spawn: () => spawnWindow(),
  });

  const readyQueue = createReadyQueue({
    isReady: (id, m) => (m.type === 'menu:command' ? canRunCommands(id) : presence.isReady(id)),
    send: sendToWindow,
  });

  /** Commands the native macOS menus run; they work with no window open. */
  const macShell = createMacShell({
    platform: process.platform,
    openWindow: () => {
      if (isQuitting) return undefined;
      const open = openWindows();
      return open.includes(lastFocusedWindowId) ? lastFocusedWindowId : open[0];
    },
    focusedWindow: () => focusedWindowId,
    isOpen: (id) => !isQuitting && openWindows().includes(id),
    canRunCommands,
    reopen: () => {
      if (!isQuitting) heldLayout.reopen();
    },
    spawnEmpty: () => {
      openExtraWindow();
    },
    show: showWindow,
    post: (id, m) => readyQueue.post(id, m),
    checkForUpdate,
    openExternal: openExternalUrl,
    // The status icon has already asked.
    stopAllAgents: () => stopAllRunner.run(() => Promise.resolve(true)),
    quit: () => app.quit(),
  });

  // Closing the last window is a quit (its sessions are kept for restore); closing any other window
  // ends only that window's sessions. darwin keeps the app alive with no windows.
  const closeDecision = (w: BrowserWindow) => {
    if (windowClosing.has(w.id)) return;
    if (openWindowCount() === 1 && process.platform !== 'darwin') app.quit();
    else closeGuard.requestWindowClose(w.id);
  };

  type Dispatch = (msg: HostToWebview) => void;

  // ── Conduit server (C2) and hc observer (C5) ──────────────────────────────
  // The server owns sessions, PTYs (in hc), projects, launchers, timers and MCP; the app is a
  // client of it. See docs/plans/2026-11-02-three-process-w7-app-client.plan.md.
  const e2e = process.env.CONDUIT_E2E === '1';
  const appLog: AppLog = (level, msg, data) => log[level]('server', msg, data);
  const names = instanceNames(userData(), process.platform, os.tmpdir(), {
    log: (m) => log.warn('hc', 'hc warning', hcDetail(m)),
  });
  // M22: isolated XDG for our core; every app hc call goes through this env (our HC_SESSION).
  const hcEnv = coreStartEnv(process.env, names);
  const hc = hcClient(names, hcEnv, (m) => log.warn('hc', 'hc warning', hcDetail(m)));
  // Before the lifecycle: the start rule and its F6/F9 waits read this one subscription.
  const hcEvents = createHcEvents(hc, { 'conduit.instance': names.instance }, appLog);
  let lifecycle: ReturnType<typeof createServerLifecycle> | null = null;
  powerMonitor.on('resume', () => lifecycle?.resumed());
  powerMonitor.on('unlock-screen', () => lifecycle?.resumed());
  let trayAvailable = false;
  const serverCalls = createServerCalls(() => lifecycle);
  const serverClient = serverCalls.client;
  const callServer = serverCalls.call;

  function setMissingRecents(next: Set<string>): void {
    if (next.size === missingRecents.size && [...next].every((p) => missingRecents.has(p))) return;
    missingRecents = next;
    postState();
  }

  async function refreshRecentFolders(): Promise<void> {
    const client = serverCalls.client();
    const sequence = ++recentProbe;
    if (!client || !repos.length) return setMissingRecents(new Set());
    const paths = repos.map(({ path }) => path);
    try {
      const checked = await describeLocalPaths(paths, (params) =>
        client.call('workbench.describePaths', params),
      );
      if (sequence !== recentProbe) return;
      const missing = paths.filter((_, i) => {
        const kind = checked[i]?.kind;
        return kind === 'missing' || kind === 'file';
      });
      setMissingRecents(new Set(missing));
    } catch {
      if (sequence === recentProbe) setMissingRecents(new Set());
    }
  }

  const startup = createStartup({
    app,
    platform: process.platform,
    config: () => app.getPath('appData'),
    executable: process.env.APPIMAGE || process.execPath,
  });
  const reportStartup = createStartupReporter(startup, (on) =>
    callServer('desktop.startup', { on }),
  );
  function syncStartup(on?: boolean) {
    void reportStartup(on).catch(() => log.warn('server', 'Could not report the login setting'));
  }
  const appVersion = aboutInfo.version;
  const lifecycleVersion =
    e2e && !app.isPackaged ? process.env.CONDUIT_E2E_APP_VERSION || appVersion : appVersion;
  const newServerClient = () =>
    new ServerClient({
      endpoint: names.serverEndpoint,
      appVersion: lifecycleVersion,
      readSecret: () => readServerSecret(userData()),
      log: appLog,
    });
  const workbench = createWorkbenchClient({
    whenReady: serverCalls.whenConnected,
    connect: newServerClient,
    folders: () => repos.flatMap((r) => (r.path ? [r.path] : [])),
    deliver: sendToWindow,
    repos: (windowId, sessions) =>
      store.applyRepos(sessions, (id) => sessionOwner.get(id) === windowId, windowId),
    failed: (code) => log.warn('server', 'workbench request failed', { code }),
  });
  if (e2e) (global as Record<string, unknown>).__conduitHold = workbench.inspection;
  /** For what has no session here to say whose window it is. */
  const toFront = (message: HostToWebview) => {
    if (!focusedWindow()) macShell.ensureWindow();
    const w = focusedWindow();
    if (!w) return;
    showWindow(w.id);
    readyQueue.post(w.id, message);
  };
  const otherAgents = createDesktopAgentAlerts({
    enabled: () => settings.osAttention,
    focused: () => BrowserWindow.getFocusedWindow() !== null,
    show: showOsNotification,
    alert: () => alertUser(focusedWindow()),
    open: (sessionId, showQuestion) =>
      toFront({ type: 'activateSession', sessionId, showQuestion }),
    openAsk: (requestId) => toFront({ type: 'showNeedsYou', requestId }),
    counts: (agents, questions) => needsCounts.remoteAgents(agents, questions),
  });
  const quietThere = createQuietThere({
    now: Date.now,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout> | undefined),
    changed(sessions) {
      needsCounts.quietThere(sessions);
      otherAgents.quietThere(sessions);
    },
    needs: (ids) => needsCounts.messagesThere(ids),
  });
  const desktopNetwork = installDesktopNetwork({
    cloudHooks: cloudTrace((level, data) =>
      log[level]('network', 'A call to Conduit Cloud failed', data),
    ),
    agents: otherAgents,
    onAccessRequests: (count) => needsCounts.accessRequests(count),
    onLibraryApprovals: (count) => needsCounts.libraryApprovals(count),
    workbench,
    update(version, windowId) {
      if (!updateOffer.request(version, windowId)) return { ok: false, error: 'stale' };
      return { ok: true, value: undefined };
    },
    call: callServer,
    userData: userData(),
    indexUrl: pathToFileURL(path.join(__dirname, 'index.html')).href,
    windows,
    focus: focusedWindow,
    previews: remotePreviews,
    localhost: remoteLocalhost,
    downloadFailed: (error) => log.warn('fs', 'A download failed', { error }),
  });
  let resolveFirstSnapshot = () => {};
  /** OS opens wait for it: they need the server's agents. */
  const firstSnapshot = new Promise<void>((resolve) => {
    resolveFirstSnapshot = resolve;
  });

  const terminals = createTerminalHost({
    client: serverClient,
    links: createTerminalLinkFactory({ hc, hcSession: names.hcSession, hcEvents, log: appLog }),
    store,
    sendToOwner,
    log: appLog,
  });
  hc.onConnection((state) => {
    if (state === 'reconnected') terminals.hcReconnected();
  });

  /** timers.renew/sendNow/sendOnce refuse as an RPC error whose message is the toast. */
  const timerCall = async <M extends 'timers.renew' | 'timers.sendNow' | 'timers.sendOnce'>(
    dispatch: Dispatch,
    m: M,
    p: ServerMethods[M]['params'],
  ) => {
    try {
      await callServer(m, p);
    } catch (err) {
      if (!(err instanceof ServerCallError) || err.kind !== 'refused') throw err;
      dispatch({ type: 'timer:error', message: err.message });
    }
  };

  const removeSession = (id: string): Promise<void> =>
    callServer('sessions.remove', { sessionId: id }).then(
      () => {},
      (err: unknown) => log.warn('session', 'remove failed', { sessionId: id, error: err }),
    );

  // ── Presence (C2 ui.presence): visible, ready, focus and owners, coalesced per tick ──
  let presenceQueued = false;
  let presenceRevision = 0;
  const registerPresence = (c: ServerClient, timeoutMs = APP_HELLO_TIMEOUT_MS) => {
    const focusedId = focusedWindowId;
    const windowsNow: C2WindowPresence[] = [...windows.keys()].map((windowId) => ({
      windowId,
      focused: focusedId === windowId,
      ready: presence.isReady(windowId),
      visibleSessionIds: store
        .list()
        .filter((s) => presence.isOnScreen(windowId, s.id))
        .map((s) => s.id),
      ownedSessionIds: [...sessionOwner].filter(([, w]) => w === windowId).map(([id]) => id),
    }));
    return c.call('ui.presence', { windows: windowsNow, control: true }, { timeoutMs });
  };
  const pushPresence = () => {
    const c = serverClient();
    if (c)
      void registerPresence(c).catch((err: unknown) =>
        log.warn('server', 'ui.presence failed', { error: err }),
      );
  };
  const schedulePresence = () => {
    presenceRevision++;
    if (presenceQueued) return;
    presenceQueued = true;
    setImmediate(() => {
      presenceQueued = false;
      pushPresence();
    });
  };

  onWindowPresenceChanged = schedulePresence;

  /** Created with no app, restored without a layout, or its window is gone. */
  const fallbackWindow = (): number =>
    focusedWindow()?.id ?? (windows.has(primaryWindowId) ? primaryWindowId : -1);

  const applyPlacement = (e: ServerEvents['sessions.opened'], appWindowId?: number) => {
    const openerWindow =
      e.openerSessionId !== undefined ? sessionOwner.get(e.openerSessionId) : undefined;
    const windowId =
      appWindowId !== undefined && windows.has(appWindowId)
        ? appWindowId
        : openerWindow !== undefined && windows.has(openerWindow)
          ? openerWindow
          : fallbackWindow();
    assignOwner(sessionOwner, e.sessionId, windowId);
    if (!e.focus)
      windows.get(windowId)?.webContents.send('to-webview', {
        type: 'suppressAutoSwitch',
        sessionId: e.sessionId,
      } satisfies HostToWebview);
    // An app open focuses through its own openRepo:result; an MCP open is activated here.
    else if (e.openerSessionId !== undefined) pendingActivations.add(e.sessionId);
    if (store.get(e.sessionId)) {
      postState();
      broadcastWinList?.();
      schedulePersistLayout?.();
    }
    schedulePresence();
  };

  const pendingCreates = createPendingAppCreateMatcher(applyPlacement);
  const place = (e: ServerEvents['sessions.opened']) => {
    if (e.openerSessionId === undefined) pendingCreates.opened(e);
    else applyPlacement(e);
  };

  const forgetSession = (id: string) => {
    void terminalAttachments.release(id);
    removeOwner(sessionOwner, id);
    pendingActivations.forget(id);
    pendingOsActivations.delete(id);
    for (let i = editorOpens.length - 1; i >= 0; i--)
      if (editorOpens[i].sessionId === id) editorOpens.splice(i, 1);
  };

  const sessionsApplied = (diffs: SessionDiff[]) => {
    let membership = reconcileSessionOwners(
      sessionOwner,
      store.list().map((s) => s.id),
      (id) => !!liveWindow(id),
      fallbackWindow(),
      (id) => pendingCreates.isHeld(id),
    );
    for (const d of diffs) {
      if (d.kind === 'turnEnded') continue;
      if (d.kind === 'removed') {
        forgetSession(d.sessionId);
        membership = true;
        continue;
      }
      const s = store.get(d.sessionId);
      if (!s) continue;
      if (d.kind === 'added') {
        membership = true;
        if (!sessionOwner.has(s.id) && !pendingCreates.isHeld(s.id))
          assignOwner(sessionOwner, s.id, fallbackWindow());
      }
    }
    if (!membership) return;
    broadcastWinList?.();
    schedulePersistLayout?.();
    schedulePresence();
  };

  /** The Dock bounces for the whole app, so it needs no window. */
  const alertUser = (w: BrowserWindow | undefined) => {
    if (dock) dock.alert();
    else w?.flashFrame(true);
  };

  const notifyAttention = (sessionId: string, edge: ServerEvents['attention.edge']) => {
    const session = store.get(sessionId);
    if (!session) return;
    const showQuestion = edge.kind === 'request';
    alertUser(windowFor(sessionId));
    showOsNotification(attentionBody(session.name, edge), () => {
      const w = windowFor(sessionId);
      if (w) {
        w.show();
        w.focus();
        sendToOwner(sessionId, { type: 'activateSession', sessionId, showQuestion });
        return;
      }
      macShell.ensureWindow();
      const owner = sessionOwner.get(sessionId);
      if (owner === undefined || !liveWindow(owner)) return;
      showWindow(owner);
      readyQueue.post(owner, { type: 'activateSession', sessionId, showQuestion });
    });
  };

  const router = createServerEventRouter({
    store,
    terminals,
    broadcastState: () => postState(),
    broadcast: (m) => {
      if (m.type === 'timer:state') lastTimers = m;
      if (m.type === 'mcp:state') {
        lastMcp = m;
        needsCounts.needs(m.state);
        otherAgents.asks(m.state.remoteAsks ?? []);
      }
      broadcast(m);
    },
    sendToWindow: (id, m) => {
      const w = windows.get(id);
      if (w && !w.isDestroyed() && !w.webContents.isDestroyed())
        w.webContents.send('to-webview', m);
    },
    ownerWindowOf: (id) => {
      const w = sessionOwner.get(id);
      return w !== undefined && windows.has(w) ? w : undefined;
    },
    raiseWindow: (id) => {
      const w = windows.get(id);
      if (!w || w.isDestroyed()) return;
      if (!e2e) w.show();
      w.focus();
    },
    openFileInEditor: sendOpenFileInEditor,
    sessionsApplied: (diffs) => {
      sessionsApplied(diffs);
      needsCounts.sessions(store.list());
    },
    onSetStartup: syncStartup,
    onInstallUpdate: (version) => {
      updateOffer.request(version);
    },
    onServerSettings: (s) => {
      const missing = SERVER_SETTINGS_KEYS.filter((key) => !Object.hasOwn(s, key));
      const keysChanged = missing.join(',') !== missingServerKeys.join(',');
      missingServerKeys = missing;
      const next = mirrorServerKeys(settings, s);
      if (JSON.stringify(next) === JSON.stringify(settings)) {
        if (keysChanged) postState();
        return;
      }
      settings = next;
      persistFile(settingsFile(), serializeSettings(settings), 'settings.json');
      postState();
    },
    onStores: (s) => {
      stores = { ...stores, ...s };
      postState();
    },
    onRuntime: (h) => {
      log.info('server', 'runtime', { ...h });
      // Runtime health is per connection; a late event after a drop has no server behind it.
      if (serverUiState.state !== 'connected') return;
      serverUiState = { ...serverUiState, runtime: h };
      needsCounts.health(h.state);
      broadcast({ type: 'server:state', state: serverUiState });
    },
    osAttention: () => settings.osAttention,
    anyWindowFocused: () => BrowserWindow.getFocusedWindow() !== null,
    notifyAttention,
    flash: (sessionId) => {
      const w = windowFor(sessionId);
      if (!w?.isFocused()) alertUser(w);
    },
    place,
    noteStopping: (reason) => lifecycle?.noteStopping(reason),
    log: appLog,
  });

  async function startServer(): Promise<void> {
    // W9: a packaged app runs its server from copies outside the install dir (D2).
    const prepared = app.isPackaged
      ? await prepareRuntime({
          resourcesDir: process.resourcesPath,
          userData: userData(),
          appVersion,
          hcVersion: HC_PINNED_VERSION,
          shimVersion: CURRENT_SHIM_GENERATION,
          warn: (message) =>
            log.warn('runtime', 'runtime preparation warning', {
              detail: message.match(/^Could not remove quarantine from [^:]*/)?.[0],
            }),
        })
      : undefined;
    const layout = runtimeLayout({
      packaged: app.isPackaged,
      userData: userData(),
      appVersion,
      appPath: app.getAppPath(),
      env: process.env,
    });
    if (prepared) layout.trayExe = prepared.trayExe;
    trayAvailable = layout.trayExe !== null;
    // D23: under the single-instance lock, before the start rule.
    try {
      const gc = await collectRuntimeGarbage(
        names.runtimeRoot,
        { appVersion, hcVersion: layout.hcVersion },
        {
          readdir: (d) => fs.promises.readdir(d),
          rename: (a, b) => fs.promises.rename(a, b),
          rmrf: (d) => fs.promises.rm(d, { recursive: true, force: true }),
        },
      );
      if (gc.removed.length || gc.inUse.length) log.info('runtime', 'gc', { ...gc });
    } catch (err) {
      log.warn('runtime', 'gc failed', { error: err });
    }
    // E2e hooks reach the server as argv: hc may refresh the env on Windows (M10).
    const serverArgs = ['--form', 'full', ...(e2e ? ['--e2e'] : [])];
    if (e2e && !app.isPackaged && process.env.CONDUIT_E2E_APP_VERSION)
      serverArgs.push('--e2e-app-version', lifecycleVersion);
    if (prepared)
      serverArgs.push(
        '--shim-dir',
        prepared.shimDir,
        '--previous-exe',
        process.execPath,
        '--previous-shim',
        path.join(process.resourcesPath, 'conduit-mcp', SHIM_LEAF),
      );
    const marker = path.join(userData(), SERVER_EXHAUSTED_FILE);
    lifecycle = createServerLifecycle({
      names,
      layout,
      userData: userData(),
      appVersion: lifecycleVersion,
      serverArgs,
      app: {
        exe: process.execPath,
        args: app.isPackaged ? [] : [app.getAppPath()],
        cwd: app.isPackaged ? path.dirname(process.execPath) : app.getAppPath(),
      },
      client: newServerClient,
      hc,
      hcEvents,
      cli: {
        hcExe: layout.hcExe,
        env: hcEnv,
        coreCwd: layout.coreCwd,
        startCore: () => startCore(layout.hcExe, names, hcEnv),
        connect: () => hcClient(names, hcEnv, (m) => log.warn('hc', 'hc warning', hcDetail(m))),
      },
      markerExists: () =>
        fs.promises.access(marker).then(
          () => true,
          () => false,
        ),
      deleteMarker: () => fs.promises.rm(marker, { force: true }),
      spawnDetachedSupervisor: (args) => {
        if (!args) throw new Error('Missing supervisor argv');
        const child = spawn(layout.nodeExe, args, {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
          env: supervisorEnv(hcEnv, names),
          cwd: path.dirname(layout.superviseJs),
        });
        child.on('error', (err) => log.error('server', 'supervisor spawn failed', { error: err }));
        child.unref();
      },
      now: Date.now,
      log: appLog,
    });
    lifecycle.onState((s) => {
      // `detail` can be an error's text.
      log.info('server', 'state changed', { ...s, detail: undefined });
      serverCalls.stateChanged(s);
      needsCounts.connection(s.state);
      if (s.state !== 'connected') otherAgents.asks(null);
      if (s.state !== 'connected') {
        terminals.serverLost();
        recentProbe++;
        setMissingRecents(new Set());
      }
      serverUiState = s.state === 'connected' ? { state: 'connected' } : s;
      broadcast({ type: 'server:state', state: serverUiState });
    });
    lifecycle.onConnected((c) => {
      // Hello can succeed before auth does. Owner calls also need this client's window presence.
      void c
        .subscribe(router, APP_HELLO_TIMEOUT_MS)
        .then(async () => {
          const deadline = Date.now() + APP_HELLO_TIMEOUT_MS;
          while (lifecycle?.client() === c) {
            const revision = presenceRevision;
            const remaining = deadline - Date.now();
            if (remaining <= 0)
              throw new ServerCallError('timeout', 'Window presence did not settle');
            await registerPresence(c, remaining);
            if (revision === presenceRevision) break;
          }
          if (lifecycle?.client() !== c) return;
          lifecycle.setupDone(c);
          serverCalls.connected(c);
          workbench.reconnected();
          void refreshRecentFolders();
          syncStartup();
          updateOffer.connect((version) =>
            c
              .call('desktop.updateOffer', { version })
              .catch(() => log.warn('server', 'Could not report the available update')),
          );
          terminals.serverConnected();
          c.call('server.setLogging', {
            logging: settings.logging,
            logLevel: settings.logLevel,
          }).catch((err: unknown) => log.warn('server', 'setLogging failed', { error: err }));
          resolveFirstSnapshot();
          if (sessionsLoaded) return;
          sessionsLoaded = true;
          postState();
        })
        .catch((err: unknown) => {
          // Subscribe closes an auth-refused socket for the lifecycle's bounded redial.
          if (
            !c.subscribedOnce &&
            err instanceof ServerCallError &&
            err.kind === 'refused' &&
            err.message === AUTH_REQUIRED_MESSAGE
          )
            return;
          lifecycle?.setupFailed(c, err instanceof Error ? err.message : String(err));
        });
    });
    await lifecycle.start();
  }

  const resumed = () => {
    serverClient()?.notify('system.resumed', {});
    desktopNetwork.resumed();
  };
  powerMonitor.on('resume', resumed);
  powerMonitor.on('unlock-screen', resumed);

  const composePickers = new WeakMap<
    BrowserWindow,
    ReturnType<typeof createComposeAttachmentPicker>
  >();
  const composePicker = (window: BrowserWindow) => {
    const existing = composePickers.get(window);
    if (existing) return existing;
    const picker = createComposeAttachmentPicker();
    composePickers.set(window, picker);
    return picker;
  };

  async function handle(m: WebviewToHost, e: IpcMainEvent) {
    const senderWin = BrowserWindow.fromWebContents(e.sender);
    const senderId = senderWin?.id;
    // A message in flight after its window closed has no sender window — ignore it
    // (multi-window Slice A: ownership can't be resolved).
    if (!senderWin || senderId === undefined) return;
    // Sender-scoped reply for request→response handlers; an arrow so the closures below
    // capture this turn's event.
    const replyHere: Dispatch = (msg) => reply(e, msg);
    try {
      switch (m.type) {
        case 'ready':
          presence.markReady(senderId);
          schedulePresence();
          postState();
          replyHere({ type: 'server:state', state: serverUiState });
          // A just-loaded window may have missed the create/focus win:list broadcasts (it
          // wasn't subscribed yet); send the current picker list now (Slice B).
          broadcastWinList?.();
          // Tab restore (editor-tabs-persist): the renderer applies it after its sessions land,
          // and drops docs whose session this window doesn't own.
          replyHere(
            restoreDocsReply({
              restoreSessions: settings.restoreSessions,
              reopened: reopenedWindows.has(senderId),
              lastDocs,
            }),
          );
          // Once per loaded document: a reload re-hydrates; no state broadcast ever carries it.
          replyHere({
            type: 'window:sidebarInit',
            sidebarUi: sidebarUiByWindow.get(senderId) ?? defaultSidebarUi(),
          });
          // Before the first snapshot these arrive with it, as broadcasts.
          if (lastTimers) replyHere(lastTimers);
          if (lastMcp) replyHere(lastMcp);
          {
            const updateStatus = updateStatusForNewWindow();
            if (updateStatus) replyHere(updateStatus);
          }
          flushPendingOsOpens(senderId);
          readyQueue.flush(senderId);
          break;
        case 'log': {
          // Back-compatible: a bare {type:'log', message} defaults to info / scope 'renderer'.
          const level = m.level && m.level !== 'off' ? m.level : 'info';
          withTrace(m.traceId, () => log[level](m.scope ?? 'renderer', m.message, m.data));
          break;
        }
        case 'revealLogs':
          void shell.openPath(userData());
          break;
        case 'getReleaseNotes': {
          const version = app.getVersion();
          const changelog = readBundledChangelog();
          const notes = changelog === null ? null : changelogSection(changelog, version);
          const decision = releaseNotesDecision(
            version,
            settings.lastSeenVersion,
            notes,
            settingsFileExistedAtLoad,
          );
          if (decision.persistVersion && settings.lastSeenVersion !== decision.persistVersion) {
            settings = { ...settings, lastSeenVersion: decision.persistVersion };
            persistFile(settingsFile(), serializeSettings(settings), 'settings.json');
          }
          if (decision.showToast) releaseNotesOffers.set(senderId, version);
          else releaseNotesOffers.delete(senderId);
          replyHere({ type: 'releaseNotes', version, notes, showToast: decision.showToast });
          break;
        }
        case 'releaseNotesShown': {
          const version = releaseNotesAckVersion(releaseNotesOffers.get(senderId), m.version);
          if (!version) break;
          releaseNotesOffers.delete(senderId);
          if (settings.lastSeenVersion !== version) {
            settings = { ...settings, lastSeenVersion: version };
            persistFile(settingsFile(), serializeSettings(settings), 'settings.json');
          }
          break;
        }
        case 'window:sidebar':
          // Sender-scoped: a window only ever writes its own entry, validated like a restore. A
          // sender outside the registry (closing, or a guest) would leave an entry no close drops.
          if (!windows.has(senderId)) break;
          sidebarUiByWindow.set(senderId, parseSidebarUi(m.sidebarUi));
          schedulePersistLayout?.();
          break;
        case 'openRepo':
          await openRepoRequest(m, senderId, replyHere);
          break;
        case 'osOpen:existing':
          replyHere({
            type: 'osOpen:existingResult',
            requestId: m.requestId,
            ok: acceptExistingOsOpen(m, senderId),
          });
          break;
        case 'osOpen:dismiss':
          if (activeOsOpen?.id === m.id) abandonOsPicker(senderId);
          break;
        case 'session:addRoot':
          replyOp(replyHere, m, await mutateSession(m.sessionId, { op: 'addRoot', path: m.path }));
          break;
        case 'session:removeRoot':
          replyOp(
            replyHere,
            m,
            await mutateSession(m.sessionId, { op: 'removeRoot', path: m.path }),
          );
          break;
        case 'session:reparent': {
          const { sessionIds, parentId, when } = m;
          if (
            !Array.isArray(sessionIds) ||
            !sessionIds.every((id: unknown) => typeof id === 'string' && id !== '') ||
            sessionIds.length === 0 ||
            new Set(sessionIds).size !== sessionIds.length ||
            (parentId !== null && (typeof parentId !== 'string' || parentId === ''))
          ) {
            replyOp(replyHere, m, { ok: false, reason: 'invalid_selection' });
            break;
          }
          // The Dashboard lists the agents of every window, so any of them may be moved.
          const asked = { sessionIds, parentId, ...(when && { when }) };
          replyOp(replyHere, m, await callServer('sessions.reparent', asked));
          break;
        }
        case 'session:cancelMove':
          replyOp(
            replyHere,
            m,
            await callServer('sessions.cancelMove', { sessionIds: m.sessionIds }),
          );
          break;
        case 'session:setHome':
          replyOp(replyHere, m, await mutateSession(m.sessionId, { op: 'setHome', path: m.path }));
          break;
        case 'session:locateFolder': {
          const { requestId } = m;
          if (typeof requestId !== 'number') {
            log.warn('folder', 'session:locateFolder without a requestId');
            break;
          }
          const outcome = await locateFolder(m.sessionId, m.path, {
            get: (id) => store.get(id),
            pick: (d) => folderPicker.pick(senderWin, 'Locate folder', d),
            isDir: async (p) =>
              (await callServer('workbench.describePaths', { paths: [p] }))[0]?.kind === 'dir',
            dirname: path.dirname,
            ops: {
              // Locate replaces a missing home; it doesn't keep it as a root (session-ops keepOldHome).
              setHome: (sessionId, p) =>
                mutateSession(sessionId, { op: 'setHome', path: p, keepOldHome: false }).then(
                  opResultOf,
                ),
              replaceRoot: (sessionId, from, to) =>
                mutateSession(sessionId, { op: 'replaceRoot', from, to }).then(opResultOf),
            },
          });
          replyHere({ type: 'session:locateResult', requestId, ...outcome });
          break;
        }
        case 'session:addDirsToAgent':
        case 'session:restart': {
          const { requestId, sessionId } = m;
          if (typeof requestId !== 'number') {
            log.warn('agentScope', 'request without a requestId', { type: m.type });
            break;
          }
          // Only the window showing the session may act on it (review N1).
          if (typeof sessionId !== 'string' || sessionOwner.get(sessionId) !== senderId) {
            replyHere({
              type: 'agentScope:result',
              requestId,
              sessionId: typeof sessionId === 'string' ? sessionId : '',
              ok: false,
              reason: 'noSession',
            });
            break;
          }
          const r = await callServer(
            m.type === 'session:addDirsToAgent' ? 'sessions.addDirs' : 'sessions.restart',
            {
              sessionId,
              ...(m.type === 'session:restart' && m.expectedGeneration !== undefined
                ? { expectedGeneration: m.expectedGeneration }
                : {}),
            },
          );
          replyHere({ type: 'agentScope:result', requestId, ...r });
          break;
        }
        case 'session:dismissAgentScope':
          if (typeof m.sessionId === 'string' && sessionOwner.get(m.sessionId) === senderId)
            await callServer('sessions.dismissScope', { sessionId: m.sessionId });
          break;
        case 'session:setProject':
          replyOp(
            replyHere,
            m,
            await mutateSession(m.sessionId, {
              op: 'setProject',
              projectId: m.projectId,
              space: m.space,
              confirmedGains: m.confirmedGains,
              confirmedRules: m.confirmedRules,
            }),
          );
          break;
        case 'project:create': {
          if (typeof m.requestId !== 'number' || typeof m.name !== 'string') {
            log.warn('project', 'project:create: bad payload');
            break;
          }
          try {
            const created = await callServer('projects.create', { name: m.name });
            replyHere({ type: 'project:created', requestId: m.requestId, id: created.id });
          } catch (err) {
            const reason = err instanceof ServerCallError ? err.message : '';
            if (reason !== 'invalid-name' && reason !== 'store-unavailable') throw err;
            replyHere({ type: 'project:opResult', requestId: m.requestId, ok: false, reason });
          }
          break;
        }
        case 'project:rename':
          await callServer('projects.rename', { id: m.id, name: m.name }).catch((err: unknown) =>
            log.info('project', 'project:rename refused', { id: m.id, error: err }),
          );
          break;
        case 'project:deletePreview': {
          const { id, requestId } = m;
          if (typeof id !== 'string' || typeof requestId !== 'number') break;
          try {
            const result = await callServer('projects.deletePreview', { id });
            replyHere({ type: 'project:deletePreviewResult', requestId, rules: result.rules });
          } catch (error) {
            log.warn('project', 'project:deletePreview failed', { id, error });
            replyHere({
              type: 'project:deletePreviewResult',
              requestId,
              rules: [],
              unavailable: true,
            });
          }
          break;
        }
        case 'project:delete':
          if (typeof m.requestId !== 'number') break;
          try {
            await callServer('projects.delete', { id: m.id });
            replyOp(replyHere, m, { ok: true });
          } catch (error) {
            log.warn('project', 'project:delete failed', {
              id: m.id,
              error,
            });
            replyOp(replyHere, m, projectDeleteFailure(error));
          }
          break;
        case 'project:reorder':
          await callServer('projects.reorder', { ids: m.ids }).catch((err: unknown) =>
            log.warn('project', 'project:reorder failed', { error: err }),
          );
          break;
        case 'launchers:rescan':
          await callServer('launchers.rescan', {});
          break;
        case 'launcher:addCustom': {
          if (typeof m.requestId !== 'number') {
            log.warn('launcher', 'launcher:addCustom without a requestId');
            break;
          }
          // The data.changed carrying the launcher precedes this reply on the one pipe.
          const r = await callServer('launchers.addCustom', {
            commandLine: m.commandLine,
            ...(m.label !== undefined ? { label: m.label } : {}),
          });
          replyHere({ type: 'launcher:added', requestId: m.requestId, ...r });
          break;
        }
        case 'launcher:removeCustom':
          await callServer('launchers.removeCustom', { id: m.id });
          break;
        case 'folder:pick':
          if (typeof m.requestId !== 'number') {
            log.warn('folder', 'folder:pick without a requestId');
            break;
          }
          replyHere({
            type: 'folder:picked',
            requestId: m.requestId,
            path: await folderPicker.pick(senderWin, 'Add a folder'),
          });
          break;
        case 'file:pick':
          if (typeof m.requestId !== 'number') {
            log.warn('brief', 'file:pick without a requestId');
            break;
          }
          replyHere({
            type: 'file:picked',
            requestId: m.requestId,
            path: await folderPicker.pickFile(senderWin, m.title),
          });
          break;
        case 'brief:probe':
          if (typeof m.requestId !== 'number') {
            log.warn('brief', 'brief:probe without a requestId');
            break;
          }
          replyHere({
            type: 'brief:probed',
            requestId: m.requestId,
            ...(await callServer('briefs.probe', {
              path: m.path,
              ...(m.includeText === true && { includeText: true }),
            })),
          });
          break;
        case 'brief:agentPreview':
          if (typeof m.requestId !== 'number') {
            log.warn('brief', 'brief:agentPreview without a requestId');
            break;
          }
          replyHere({
            type: 'brief:agentPreviewed',
            requestId: m.requestId,
            ...(await callServer('briefs.agentPreview', { agentId: m.agentId })),
          });
          break;
        case 'folder:probe':
          if (typeof m.requestId !== 'number') {
            log.warn('folder', 'folder:probe without a requestId');
            break;
          }
          replyHere({
            type: 'folder:probeResult',
            requestId: m.requestId,
            ...(await callServer(
              'sessions.probeFolders',
              { paths: m.paths },
              { timeoutMs: FOLDER_PROBE_RPC_MS },
            )),
          });
          break;
        case 'fs:copyImage': {
          if (
            e.senderFrame !== e.sender.mainFrame ||
            windows.get(senderId) !== senderWin ||
            !Number.isSafeInteger(m.requestId)
          ) {
            break;
          }
          const outcome = writeClipboardPng(m.png, {
            decode: (png) => nativeImage.createFromBuffer(png),
            write: (image) => clipboard.writeImage(image),
            reportError: (error) =>
              log.warn('ipc', 'Could not write image to the clipboard', { error }),
          });
          replyHere({ type: 'fs:copyImageResult', requestId: m.requestId, outcome });
          break;
        }
        case 'fs:copyToOsClipboard':
          await dragOutHost.copyToOsClipboard(m, {
            senderContentsId: e.sender.id,
            reply: replyHere,
          });
          break;
        case 'fs:startNativeDrag':
          dragOutHost.startNativeDrag(m, {
            senderContentsId: e.sender.id,
            trustedSender:
              e.senderFrame === e.sender.mainFrame && windows.get(senderId) === senderWin,
            reply: replyHere,
          });
          break;
        case 'fs:armDragDownload':
          dragOutHost.armDragDownload(m, e.sender.id);
          break;
        case 'launch:preview': {
          if (typeof m.requestId !== 'number') {
            log.warn('launcher', 'launch:preview without a requestId');
            break;
          }
          const { type: _type, requestId, ...params } = m;
          replyHere({
            type: 'launch:previewResult',
            requestId,
            ...(await callServer('launchers.preview', params)),
          });
          break;
        }
        case 'requestProject':
        case 'readDiff':
        case 'git:history':
        case 'git:commitDiff':
        case 'git:blame':
        case 'git:headBlob':
        case 'git:rangeDiff':
        case 'review:setMark':
        case 'review:loadNotes':
        case 'review:setNotes':
        case 'git:resolveRange':
        case 'git:refs':
        case 'git:switch':
        case 'repo:pin':
        case 'repo:unpin':
        case 'repo:context':
        case 'changes:subscribe':
        case 'repo:refresh':
        case 'indexProject':
        case 'resolveModule':
        case 'searchFiles':
        case 'contentSearch':
        case 'pathExists':
        case 'resolvePathToken':
        case 'validateCommits':
        case 'readDir':
        case 'readFile':
        case 'md:image':
        case 'watchFiles':
        case 'html:canPreview':
        case 'plan:load':
        case 'plan:write':
        case 'plan:setComments':
        case 'term:cleared':
          await workbench.post(senderId, m);
          break;
        case 'html:setNetworkAllowed': {
          if (m.allowed) allowedGuests.add(m.guestId);
          else allowedGuests.delete(m.guestId);
          break;
        }
        case 'persistDocs': {
          // Renderer is the source of truth for open tabs (CLAUDE.md exception). Hold the latest
          // payload for the before-quit sync flush and atomic-write it now (already debounced
          // renderer-side). See spec §3.3.
          lastDocs = m.docs;
          openDocsByWindow.set(senderId, m.docs);
          persistFile(docsFile(), serializeDocs(lastDocs), 'docs.json');
          break;
        }
        case 'rename':
          log.info('session', 'rename', { sessionId: m.id });
          if (m.requestId === undefined) await mutateSession(m.id, { op: 'rename', name: m.name });
          else
            await answerOp(
              mutateSession(m.id, { op: 'rename', name: m.name }).then(opResultOf),
              (answer) => replyOp(replyHere, m, answer),
              (err) => log.warn('session', 'rename failed', { sessionId: m.id, error: err }),
            );
          break;
        case 'session:relaunchBatch': {
          const sessionIds = Array.isArray(m.sessionIds)
            ? [...new Set(m.sessionIds.filter((id) => sessionOwner.get(id) === senderId))]
            : [];
          const result = await callServer('sessions.relaunch', { sessionIds, background: true });
          replyHere({ type: 'session:relaunchBatchResult', requestId: m.requestId, ...result });
          break;
        }
        case 'relaunch':
          await callServer('sessions.relaunch', { sessionIds: [m.id] });
          break;
        case 'kill':
          if (m.requestId === undefined) await removeSession(m.id);
          else
            await answerOp(
              callServer('sessions.remove', { sessionId: m.id }).then(() => ({ ok: true })),
              (answer) => replyOp(replyHere, m, answer),
              (err) => log.warn('session', 'remove failed', { sessionId: m.id, error: err }),
            );
          break;
        case 'visible':
          presence.setVisible(senderId, m.ids);
          // What this window has on screen: the server's attention exemptions and ask gate read it.
          schedulePresence();
          await workbench.post(senderId, {
            type: 'visible',
            ids: m.ids.filter((id) => sessionOwner.get(id) === senderId),
          });
          break;
        case 'duplicate': {
          log.info('session', 'duplicate', { sessionId: m.id });
          const dup = await callServer('sessions.duplicate', { sessionId: m.id });
          // Owner = the source session's owner (same window), falling back to the sender.
          assignOwner(sessionOwner, dup.sessionId, sessionOwner.get(m.id) ?? senderId);
          postState();
          schedulePresence();
          break;
        }
        case 'reorderSessions':
          await callServer('sessions.reorder', { order: m.order });
          break;
        case 'updateSettings': {
          // Coerce before persisting: drops unknown keys, clamps ranges, whitelists enum strings,
          // and runs the legacy codeBg→surfaceColor migration. Server keys are not this message's.
          const before = settings;
          settings = mergeSettings(
            coerceSettings(m.settings as unknown as Record<string, unknown>),
            m.changed,
            settings,
          );
          persistFile(settingsFile(), serializeSettings(settings), 'settings.json');
          windowChrome?.setLook(settings);
          statusItem?.setEnabled(settings.menuBarIcon);
          if (before.updateChannel !== settings.updateChannel) updateChannelChanged();
          // Push the new diagnostics level to the live logger (no restart). Log AFTER the
          // level update so a just-enabled level captures its own enabling.
          log.setLevel(settings.logging ? settings.logLevel : 'off');
          log.info('settings', 'save', {
            logging: settings.logging,
            logLevel: settings.logLevel,
          });
          if (before.logging !== settings.logging || before.logLevel !== settings.logLevel)
            serverClient()
              ?.call('server.setLogging', {
                logging: settings.logging,
                logLevel: settings.logLevel,
              })
              .catch((err: unknown) => log.warn('server', 'setLogging failed', { error: err }));
          // Broadcast the settings the host actually kept: every OTHER window learns of the
          // change only from a broadcast, which for an idle session can be never otherwise.
          postState();
          break;
        }
        case 'updateServerSettings':
          try {
            const r = await callServer('serverSettings.patch', { patch: serverPatchOf(m.patch) });
            settings = mirrorServerKeys(settings, r.settings);
            persistFile(settingsFile(), serializeSettings(settings), 'settings.json');
            replyHere({
              type: 'serverSettings:result',
              requestId: m.requestId,
              ok: true,
              settings: r.settings,
            });
          } catch (err) {
            log.warn('settings', 'server settings patch failed', { error: err });
            replyHere({
              type: 'serverSettings:result',
              requestId: m.requestId,
              ok: false,
              settings,
            });
          }
          // On a failure this re-broadcasts the mirror, reverting the window's optimistic edit.
          postState();
          break;
        case 'revealInExplorer':
          log.info('shell', 'reveal', { path: m.path });
          if (revealActionFor(m.path) === 'openPath') {
            void shell.openPath(m.path);
          } else {
            shell.showItemInFolder(m.path);
          }
          break;
        case 'openExternalPath':
          // Open the file with its OS-default associated app. Path only (never a URL),
          // so there's no scheme-injection hazard beyond opening a file the user
          // right-clicked — which they could already do via Reveal.
          log.info('shell', 'open-external-path', { path: m.path });
          void shell.openPath(m.path);
          break;
        case 'openWith': {
          log.info('shell', 'open-with', { path: m.path });
          // Native OS "Open with…" application chooser. Windows has a CLI primitive
          // (OpenAs_RunDLL); elsewhere fall back to the default-app open so the menu
          // item is never dead. Detached + unref so the chooser UI outlives this turn.
          const cmd = openWithCommand(process.platform, m.path);
          if (cmd) {
            const chooser = spawn(cmd.command, cmd.args, { detached: true, windowsHide: false });
            chooser.on('error', (error) => {
              log.warn('shell', 'open-with failed', { error });
              replyHere({ type: 'error', message: "Couldn't show the list of apps." });
            });
            chooser.unref();
          } else {
            void shell.openPath(m.path);
          }
          break;
        }
        case 'term:start':
          log.info('pty', 'start', { sessionId: m.sessionId, windowId: senderId });
          await terminals.start(m);
          break;
        case 'timer:set': {
          // The server re-sanitizes and recomputes; a rejection is a toast, never a silent drop (§3).
          const res = await callServer('timers.set', { schedule: m.schedule });
          if (res.error) replyHere({ type: 'timer:error', ...res.error });
          break;
        }
        case 'timer:offer':
          await callServer('timers.offer', { sessionId: m.sessionId, action: m.action });
          break;
        case 'timer:cancel':
          await callServer('timers.cancel', { id: m.id });
          break;
        case 'timer:renew':
          await timerCall(replyHere, 'timers.renew', { id: m.id });
          break;
        case 'timer:setSessionAutoResume':
          await callServer('scheduler.setSessionAutoResume', {
            sessionId: m.sessionId,
            mode: m.mode,
          });
          break;
        case 'timer:sendNow':
          await timerCall(replyHere, 'timers.sendNow', { id: m.id });
          break;
        case 'timer:sendOnce':
          await timerCall(replyHere, 'timers.sendOnce', {
            sessionId: m.sessionId,
            message: m.message,
          });
          break;
        case 'timer:test': {
          // Smoke-only seam: the server refuses it unless started with --e2e (§7).
          const { type: _type, ...params } = m;
          if (e2e) await callServer('timers.test', params);
          break;
        }
        case 'mcp:attachment:save': {
          let outcome: 'saved' | 'cancelled' | 'failed' | 'mark-failed' = 'failed';
          try {
            const { reply: attachment } = await callServer('mcp.fromRenderer', {
              windowId: senderId,
              message: { ...m, type: 'mcp:attachment:get' },
            });
            if (attachment?.type === 'mcp:attachment' && attachment.result.ok) {
              const { name, base64, guest } = attachment.result.value;
              const destination = await dialog.showSaveDialog(senderWin, {
                title: 'Save attachment',
                defaultPath: path.win32.basename(path.posix.basename(name)),
              });
              if (destination.canceled || !destination.filePath) outcome = 'cancelled';
              else {
                await saveMessageAttachment(
                  destination.filePath,
                  Buffer.from(base64, 'base64'),
                  guest,
                );
                outcome = 'saved';
              }
            }
          } catch (error) {
            if (error instanceof AttachmentMarkError) outcome = 'mark-failed';
            log.warn('mcp', 'Could not save attachment', { error });
          }
          replyHere({ type: 'mcp:attachmentSaved', requestId: m.requestId, outcome });
          break;
        }
        case 'mcp:attachments:pick': {
          if (e.senderFrame !== e.sender.mainFrame || windows.get(senderId) !== senderWin) break;
          const result = await composePicker(senderWin).pick(
            m.keep,
            async () => {
              const selected = await dialog.showOpenDialog(senderWin, {
                title: 'Attach files',
                properties: ['openFile', 'multiSelections'],
              });
              return selected.canceled ? [] : selected.filePaths;
            },
            m.remote === true,
            m.files,
          );
          replyHere({ type: 'mcp:attachmentsPicked', requestId: m.requestId, result });
          break;
        }
        case 'mcp:compose': {
          if (e.senderFrame !== e.sender.mainFrame || windows.get(senderId) !== senderWin) break;
          const { attachmentTokens, ...message } = m;
          const reservation = composePicker(senderWin).reserve(attachmentTokens);
          if (reservation === null) {
            replyHere({
              type: 'mcp:sent',
              requestId: m.requestId,
              result: {
                ok: false,
                error: toolError('invalid_args', 'Choose the attachments again before sending.'),
              },
            });
            break;
          }
          let reply: HostToWebview | undefined;
          try {
            const { files } = reservation;
            ({ reply } = await callServer('mcp.fromRenderer', {
              windowId: senderId,
              message,
              ...(files.length > 0 && { pickedAttachments: files }),
            }));
            if (reply) replyHere(reply);
          } finally {
            reservation.finish(reply?.type === 'mcp:sent' ? reply.result : undefined);
          }
          break;
        }
        case 'mcp:thread:get':
        case 'mcp:ownerPermissions:get':
        case 'mcp:activity:get':
        case 'mcp:activity:lookup':
        case 'mcp:preview':
        case 'mcp:replay':
        case 'mcp:linkCodexThread':
        case 'mcp:codexPostureQuery':
        case 'mcp:reviewLocalPolicy':
        case 'mcp:saveAssignment':
        case 'mcp:saveProfile':
        case 'mcp:deleteProfile':
        case 'mcp:policyRetry':
        case 'mcp:acknowledgeMigration':
        case 'mcp:markRead':
        case 'mcp:markAllRead':
        case 'mcp:dismissItems':
        case 'attention:seen':
        case 'attention:quiet':
        case 'mcp:allowMore':
        case 'mcp:pause':
        case 'mcp:attachment:get':
        case 'mcp:retry':
        case 'mcp:grantLifecycle':
        case 'mcp:revokeGrant':
        case 'mcp:allowOnce':
        case 'mcp:askAnswer':
        case 'mcp:uiResult':
        case 'mcp:requestAnswer':
        case 'mcp:permissionAnswer': {
          const r = await callServer('mcp.fromRenderer', { windowId: senderId, message: m });
          if (r.reply) replyHere(r.reply);
          break;
        }
        case 'term:input':
          terminals.input(m.sessionId, m.data);
          break;
        case 'term:submit':
          replyHere({
            type: 'term:submitted',
            requestId: m.requestId,
            status: await terminals.submit(m.sessionId, m.data),
          });
          break;
        case 'term:resize':
          log.debug('pty', 'resize', { sessionId: m.sessionId, cols: m.cols, rows: m.rows });
          terminals.resize(m.sessionId, m);
          break;
        case 'term:control':
          terminals.control(m.sessionId, m.command);
          break;
        case 'term:facts':
          terminals.facts(m.sessionId, m.facts);
          break;
        case 'term:dispose':
          // Slice B: the source window's pane unmounting mid-move must not detach the target's
          // fresh link (same sessionId). Swallowed once.
          if (movingSessions.delete(m.sessionId)) {
            log.debug('pty', 'dispose-skipped-moving', { sessionId: m.sessionId });
            break;
          }
          log.debug('pty', 'dispose', { sessionId: m.sessionId });
          terminals.dispose(m.sessionId);
          break;
        case 'menu:state':
          menuStates?.report(senderId, m.state);
          readyQueue.flush(senderId);
          break;
        case 'attention:quietThere':
          quietThere.report(senderId, m);
          break;
        case 'win:new':
          // Multi-window Slice A: open an additional empty window (no sessions). Its
          // ready→postState shows it with zero owned sessions → empty-state CTA.
          openExtraWindow();
          break;
        case 'session:move': {
          // Multi-window Slice B: reassign a live session's owner window via the shared
          // moveSessionToWindow helper (no PTY restart; the engine is process-global and
          // untouched). `kind:'new'` spawns a fresh window as the target.
          if (!store.get(m.sessionId)) break;
          let targetId: number;
          if (m.target.kind === 'new') {
            const opened = openExtraWindow();
            if (!opened) break;
            targetId = opened.id;
          } else {
            const tw = windows.get(m.target.windowId);
            // Reject a move to a window that is gone/closing (spec edge case): keep ownership
            // unchanged and surface an error to the SENDER window.
            if (!tw || tw.webContents.isDestroyed()) {
              replyHere({ type: 'error', message: 'That window is no longer available.' });
              break;
            }
            targetId = m.target.windowId;
          }
          moveSessionToWindow(m.sessionId, targetId);
          log.info('session', 'move', { sessionId: m.sessionId, targetId });
          break;
        }
        case 'session:dragEnd': {
          // Multi-window Slice C: a session tab's drag ended at global SCREEN coords. HTML5 DnD
          // doesn't cross BrowserWindow bounds, so we hit-test the drop point here.
          if (!store.get(m.sessionId)) break;
          const point = { x: m.screenX, y: m.screenY };
          // Drop back over the SOURCE window → no-op (an in-strip reorder, if any, already
          // applied client-side). windowAtPoint excludes the source, so without this guard a
          // drop home would fall through to tear-out. windowAtPoint over a one-element list
          // containing only the source returns its id iff the point is inside it.
          if (windowAtPoint(point, [{ id: senderId, bounds: senderWin.getBounds() }], -1) != null) {
            break;
          }
          const wins = [...windows.entries()].map(([id, w]) => ({ id, bounds: w.getBounds() }));
          const targetId = windowAtPoint(point, wins, senderId);
          if (targetId != null) {
            moveSessionToWindow(m.sessionId, targetId);
            log.info('window', 'drag-move', { sessionId: m.sessionId, targetId });
            break;
          }
          // No window under the point → tear out a NEW window at the drop point.
          const display = screen.getDisplayNearestPoint(point).workArea;
          const newWin = openExtraWindow();
          if (!newWin) break;
          newWin.setBounds(tearOutBounds(point, { width: 1440, height: 900 }, display));
          moveSessionToWindow(m.sessionId, newWin.id);
          log.info('window', 'drag-move', { sessionId: m.sessionId, targetId: 'tear-out' });
          break;
        }
        case 'updateCheck':
          checkForUpdate();
          break;
        case 'updateRelaunch':
          if (!updateOffer.request(updateOffer.current(), senderId))
            log.info('updater', 'install requested before the update was ready');
          break;
        case 'server:retry':
          await lifecycle?.retry();
          break;
        case 'server:restartService':
          await lifecycle?.restartService();
          break;
        case 'server:stopAllAndContinue':
          await lifecycle?.stopAllAndContinue();
          break;
        case 'server:restartAgentsToUpdate':
          await lifecycle?.stopAllAndContinue();
          break;
        case 'stopAgentsFailureDecision': {
          const ask = stopFailureAsks.get(m.requestId);
          if (ask?.windowId === senderId) ask.settle(m.choice);
          break;
        }
        case 'app:quitAndStopAgents':
          closeGuard.requestAppQuit('quitAndStop', senderId);
          break;
        case 'session:resolveConversationResume':
          await terminals.resolveConversationResume({
            sessionId: m.sessionId,
            refusalId: m.refusalId,
            action: m.action,
          });
          break;
        case 'session:retryLaunch':
          await terminals.retryLaunch(m.sessionId);
          break;
        case 'session:discardLaunch':
          await callServer('sessions.discardLaunch', { sessionId: m.sessionId });
          break;
        case 'quitAck':
          closeGuard.onAck(senderId, m.requestId);
          break;
        case 'quitDialogShown':
          closeGuard.onShown(senderId, m.requestId);
          break;
        case 'quitDecision': {
          const ask = quitAsks.get(senderId);
          if (ask?.requestId === m.requestId) {
            if (ask.reason !== 'windowClose' || !m.proceed) quitAsks.delete(senderId);
            if (!m.proceed) stopAgentsOnQuit = false;
            else if (m.stopAgents && ask.reason !== 'windowClose') stopAgentsOnQuit = true;
          }
          closeGuard.onDecision(senderId, m.requestId, m.proceed);
          break;
        }
      }
    } catch (err: unknown) {
      const refusal = serverDownReply(m, err);
      if (refusal) {
        replyHere(refusal);
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      log.error('ipc', 'handler failed', { type: m.type, error: err });
      if (m.type === 'folder:probe' && typeof m.requestId === 'number') {
        replyHere({
          type: 'folder:probeResult',
          requestId: m.requestId,
          results: [],
          error: 'probe-failed',
        });
        return;
      }
      replyHere({ type: 'error', message });
    }
  }

  ipcMain.on('to-host', (e, m: WebviewToHost) => void handle(m, e));

  ipcMain.handle('folders', (e, name: keyof FolderCalls, args: unknown[]) => {
    const window = BrowserWindow.fromWebContents(e.sender);
    if (!window) throw new Error('folders: no window');
    // The engine refuses a name it doesn't know.
    return workbench.folders(window.id, `folders.${name}`, args);
  });

  ipcMain.handle('lsp', (e, raw: unknown) => {
    const window = BrowserWindow.fromWebContents(e.sender);
    if (!window) throw new Error('lsp: no window');
    return workbench.languages(window.id, raw);
  });

  // HTML preview transport (ADR 0005). The allow-set is keyed on the GUEST because one
  // process-global preview session serves every window; the host owns it because the host
  // is the enforcement point.
  const allowedGuests = new Set<number>();

  const sendToGuestHost = (guest: WebContents, msg: HostToWebview) => {
    const target = guest.hostWebContents;
    if (target && !target.isDestroyed()) target.send('to-webview', msg);
  };

  const notifyBlocked = (guestId: number | undefined, host: string) => {
    if (guestId === undefined) return;
    const guest = webContents.fromId(guestId);
    if (guest) sendToGuestHost(guest, { type: 'html:networkBlocked', guestId, host });
  };

  registerPreviewProtocol(
    session.fromPartition(PREVIEW_PARTITION),
    workbench.preview,
    (guestId) => guestId !== undefined && allowedGuests.has(guestId),
    notifyBlocked,
    remotePreviews,
  );

  // The engine checks every path against the folders it knows: see apps/engine/workbench/files/window-files.ts.
  const fileCall = (
    channel: string,
    name: 'writeFile' | 'fsMutate' | 'fsMove' | 'fsCopy' | 'readTree',
  ) =>
    ipcMain.handle(channel, (e, ...args: unknown[]) => {
      const window = BrowserWindow.fromWebContents(e.sender);
      if (!window) throw new Error(`${channel}: no window`);
      return workbench.change(window.id, name, args);
    });
  fileCall('writeFile', 'writeFile');
  fileCall('fs-mutate', 'fsMutate');
  fileCall('fs-move', 'fsMove');
  fileCall('fs-copy', 'fsCopy');
  fileCall('read-tree', 'readTree');

  // Rejects while the engine is down, which the bar shows as offline; a file call's answer would pass for a reply.
  ipcMain.handle('find', (e, request: unknown) => {
    const window = BrowserWindow.fromWebContents(e.sender);
    if (!window) throw new Error('find: no window');
    return workbench.call(window.id, 'find', [request]);
  });

  ipcMain.handle('git-action', async (e, req: GitActionRequest): Promise<GitActionResult> => {
    const window = BrowserWindow.fromWebContents(e.sender);
    if (!window) return { ok: false, error: 'This window is closed.' };
    try {
      return (await workbench.call(window.id, 'gitAction', [req])) as GitActionResult;
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  // OS drag-and-drop import: copy external files/folders into a target dir inside a root.
  // Only the TARGET is path-guarded; the sources are arbitrary OS paths the user dragged in.
  ipcMain.handle(
    'fs-import',
    async (e, sources: string[], targetDir: string, opts?: { onConflict?: ConflictPolicy }) => {
      const window = BrowserWindow.fromWebContents(e.sender);
      if (!window) return { ok: false as const, error: 'This window is closed.' };
      try {
        return await workbench.importFiles(window.id, sources, targetDir, opts);
      } catch (e: unknown) {
        return { ok: false as const, error: e instanceof Error ? e.message : String(e) };
      }
    },
  );

  const integrationRoot = process.env.CONDUIT_OS_INTEGRATION_ROOT;
  const fileManagerIntegration =
    process.platform === 'linux'
      ? linuxIntegration({
          ...linuxRoots(os.homedir(), process.env),
          userData: userData(),
          executable:
            process.env.APPIMAGE ||
            (fs.existsSync('/usr/bin/conduit') ? '/usr/bin/conduit' : process.execPath),
          extension: app.isPackaged
            ? path.join(process.resourcesPath, 'file-manager', 'conduit.py')
            : path.join(app.getAppPath(), 'apps/desktop/packaging', 'linux', 'conduit.py'),
          systemExtension: integrationRoot
            ? path.join(integrationRoot, 'system', 'conduit.py')
            : '/usr/share/nautilus-python/extensions/conduit.py',
          hasNautilus: hasNautilusPython,
        })
      : process.platform === 'win32'
        ? windowsIntegration(
            process.execPath,
            integrationRoot ? 'HKCU\\Software\\ConduitE2E' : undefined,
          )
        : null;
  const fileManager =
    fileManagerIntegration && fileManagerPreference(userData(), fileManagerIntegration);
  let fileManagerQueue =
    fileManager?.reconcileStartup().catch((error: unknown) => {
      log.warn('file-manager', 'could not restore file manager preference', {
        error,
      });
    }) ?? Promise.resolve();
  ipcMain.handle('file-manager-integration', (event, enabled: unknown) => {
    if (
      !BrowserWindow.fromWebContents(event.sender) ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error('File manager integration requires a Conduit window');
    if (enabled !== undefined && typeof enabled !== 'boolean')
      throw new Error('Invalid file manager integration setting');
    const result = fileManagerQueue.then(() => {
      if (!fileManager) return null;
      return enabled === undefined ? fileManager.status() : fileManager.setEnabled(enabled);
    });
    fileManagerQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  });

  // MCP install (spec 2026-10-27-conduit-mcp-install §3.6): nothing is written without a click.
  ipcMain.handle('mcpInstall:status', (_e, p: unknown) =>
    callServer('mcp.installStatus', { projectPath: typeof p === 'string' ? p : null }).catch(
      installDownStatus,
    ),
  );
  ipcMain.handle('library:get', () => callServer('library.get', {}));
  ipcMain.handle('library:save', (event, next) => {
    if (
      !BrowserWindow.fromWebContents(event.sender) ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error('Library settings require a Conduit window');
    return callServer('library.save', { next });
  });
  ipcMain.handle('library:checkSource', (event, absPath) => {
    if (
      !BrowserWindow.fromWebContents(event.sender) ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error('Library settings require a Conduit window');
    return callServer('library.checkSource', { absPath });
  });
  ipcMain.handle('library:preview', (_e, collectionId, sourceId, rel) =>
    callServer('library.preview', { collectionId, sourceId, rel }),
  );
  ipcMain.handle('mcpSetup:status', () => callServer('mcp.setupStatus', {}));
  ipcMain.handle('mcpSetup:plan', (_e, request: unknown) =>
    callServer('mcp.setupPlan', { request }),
  );
  ipcMain.handle('mcpSetup:apply', (_e, id: unknown) => callServer('mcp.setupApply', { id }));
  ipcMain.handle('mcpInstall:act', async (_e, v: unknown) => {
    const req = coerceInstallRequest(v);
    if (!req) throw new Error('invalid mcpInstall request');
    const r = await callServer('mcp.installAct', { request: req }).catch((err: unknown) =>
      installDownResult(req, err),
    );
    if (r.ok && r.permissionErrorCode) {
      log.warn('mcp-install', 'permission rule not written', {
        cli: req.cli,
        code: r.permissionErrorCode,
      });
    }
    return r;
  });

  // Diagnostics bundle (Slice B): assemble a version/OS header + the already-redacted
  // recent log tail into a file under the logs dir, then reveal it. The header carries only
  // explicit version facts — never a process.env dump. Best-effort; returns null on failure.
  ipcMain.handle('copyDiagnostics', () => {
    const bundle = log.buildDiagnostics({
      appVersion: app.getVersion(),
      electron: process.versions.electron ?? '',
      chrome: process.versions.chrome ?? '',
      node: process.versions.node ?? '',
      platform: process.platform,
      osRelease: os.release(),
    });
    if (bundle) {
      log.info('app', 'diagnostics-bundle', { path: bundle });
      shell.showItemInFolder(bundle);
    }
    return bundle;
  });

  const pendingImagePastes = new Map<
    string,
    { windowId: number; discard(): Promise<unknown>; timeout: NodeJS.Timeout }
  >();
  const imagePasteResult = (
    windowId: number,
    paths: string[],
    windows: boolean,
    discard: () => Promise<unknown>,
  ): TerminalPasteResult => {
    const cleanupId = crypto.randomUUID();
    const timeout = setTimeout(() => pendingImagePastes.delete(cleanupId), 60_000).unref();
    pendingImagePastes.set(cleanupId, { windowId, discard, timeout });
    return { kind: 'paths', paths, windows, cleanupId };
  };
  ipcMain.handle('settle-terminal-paste', async (e, cleanupId: string, delivered: boolean) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const paste = pendingImagePastes.get(cleanupId);
    if (
      !win ||
      e.senderFrame !== e.sender.mainFrame ||
      paste?.windowId !== win.id ||
      typeof delivered !== 'boolean'
    )
      return;
    pendingImagePastes.delete(cleanupId);
    clearTimeout(paste.timeout);
    if (!delivered) await paste.discard();
  });

  ipcMain.handle(
    'prepare-terminal-paste',
    async (
      e,
      target: TerminalPasteTarget,
      source: TerminalPastePayload,
    ): Promise<TerminalPasteResult> => {
      const win = BrowserWindow.fromWebContents(e.sender);
      if (
        !win ||
        e.senderFrame !== e.sender.mainFrame ||
        !target ||
        typeof target !== 'object' ||
        !source ||
        typeof source !== 'object'
      ) {
        return { kind: 'error', message: 'Paste requires an application terminal.' };
      }
      const sessionId =
        'sessionId' in target && typeof target.sessionId === 'string' ? target.sessionId : null;
      const isLive = () =>
        sessionId !== null &&
        sessionOwner.get(sessionId) === win.id &&
        store.get(sessionId)?.status === 'running';
      if (sessionId === null || !isLive())
        return { kind: 'error', message: 'This terminal is no longer available for paste.' };
      try {
        if (source.kind !== 'clipboard') return { kind: 'none' };
        const input = await readTerminalPaste(clipboard, process.platform);
        if (!input || !isLive()) return { kind: 'none' };
        if ('text' in input) return { kind: 'text', text: input.text };
        const windows = process.platform === 'win32';
        if ('paths' in input) return { kind: 'paths', paths: input.paths, windows };
        const owner = { sessionId };
        const { batchId, paths } = await terminalAttachments.stage(owner, input.images, isLive);
        return imagePasteResult(win.id, paths, windows, () =>
          terminalAttachments.discard(owner, batchId),
        );
      } catch (error) {
        const standard = error instanceof Error && !('code' in error);
        return {
          kind: 'error',
          message: standard ? error.message : 'Paste failed: the image could not be read or saved.',
        };
      }
    },
  );

  ipcMain.handle('readChangelog', () => readBundledChangelog());

  // Recent log tail for Settings→About (Slice B). Bounded host-side; disk content is already
  // redacted. `off` lets the renderer show a "logging is off" note instead of an empty block.
  ipcMain.handle('readLogTail', (_e, n: number) => {
    if (log.isOff()) return { off: true, tail: '' };
    return { off: false, tail: log.readTail(typeof n === 'number' ? n : 100) };
  });

  // Custom window controls (native title bar is hidden). Multi-window Slice A: act on the
  // window that hosts the clicking renderer (e.sender), not a global window.
  ipcMain.on('win:minimize', (e) => BrowserWindow.fromWebContents(e.sender)?.minimize());
  ipcMain.on('win:toggleMaximize', (e) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    if (w?.isMaximized()) w.unmaximize();
    else w?.maximize();
  });
  ipcMain.on('win:close', (e) => BrowserWindow.fromWebContents(e.sender)?.close());
  ipcMain.handle(
    'win:isMaximized',
    (e) => BrowserWindow.fromWebContents(e.sender)?.isMaximized() ?? false,
  );

  // Renderer asks the host to open a link in the real browser (non-destructive).
  ipcMain.on('open-external', (_e, url: string) => openExternalUrl(url));

  // The persisted settings, delivered SYNCHRONOUSLY at preload time. Asynchronous delivery (the
  // `state` broadcast, which the renderer only gets after its `ready`) is a round-trip too late:
  // the renderer had already mounted on DEFAULT_SETTINGS and painted whole frames of the wrong
  // theme/fonts/pane widths before the real ones arrived. Registered above window creation, so
  // no preload can ever outrun it.
  ipcMain.on('settings:initial', (e) => {
    e.returnValue = settings;
  });
  ipcMain.on('tray:available', (e) => {
    e.returnValue = trayAvailable;
  });
  ipcMain.on('pty:windowsPty', (e) => {
    e.returnValue = currentWindowsPty();
  });

  // before-quit fires again for every app.quit() inside one quit (window-all-closed re-quits);
  // teardown runs once. See dirty-quit-guard plan, Slice 1 run notes.
  let tornDown = false;
  app.on('before-quit', (ev) => {
    if (tornDown) return;
    // A Mac install asked before its windows closed, and that can outlast the grant.
    if (!updateQuit.inProgress() && !quitGrant.consume()) {
      // Snapshot first: if the process dies while the guard waits, state is already on disk (B2).
      flushStateSync();
      ev.preventDefault();
      closeGuard.requestAppQuit('quit');
      return;
    }
    tornDown = true;
    updateQuit.committed();
    appMenu?.dispose();
    needsCounts.dispose();
    statusItem?.dispose();
    dock?.dispose();
    // Flag the quit BEFORE the cleanup below so the per-window close events fired during
    // teardown take the quit branch (preserve sessions for restore), not the per-window
    // dispose branch (Slice C).
    isQuitting = true;
    log.info('app', 'quit');
    // Armed only now that the quit is certain: an update relaunch that doesn't quit keeps its
    // windows, and a fallback armed at the guard's proceed would destroy them (CON-14).
    for (const w of windows.values()) if (!w.isDestroyed()) armCloseFallback(w, closeFallbackDeps);
    // Capture the final state SYNCHRONOUSLY + atomically while windows + ownership are intact.
    // Synchronous so it completes before the auto-update installer can force-kill the process
    // (async writes would be truncated → data loss). Agents keep running in hc (F4).
    flushStateSync();
    terminals.closeAll();
    lifecycle?.dispose();
    hcEvents.close();
    hc.close();
    if (layoutPersistTimer) clearTimeout(layoutPersistTimer);
    workbench.stop();
    stopUpdater();
    log.close();
  });

  // Every close of a window (custom ✕, Alt+F4, taskbar) goes through the guard; the close re-fires
  // once the guard proceeds, and during a quit the teardown's closes pass straight through.
  const onWindowClose = (w: BrowserWindow, ev: Electron.Event) => {
    log.info('window', 'close', { windowId: w.id });
    if (isQuitting || windowConfirmed.has(w.id)) return;
    ev.preventDefault();
    closeDecision(w);
  };

  // Factory for an additional/empty window (New Window + the primary). Wires the engine-scoped
  // close guard + cleanup of the per-window confirm flag on 'closed'.
  function spawnWindow(opts?: { primary?: boolean }): BrowserWindow {
    const w = createWindow({
      primary: opts?.primary,
      onClose: onWindowClose,
      onNavigationStart: (windowId) => {
        presence.startLoading(windowId);
        menuStates?.loading(windowId);
        abandonOsPicker(windowId);
        schedulePresence();
      },
      onGone: (windowId) => {
        closeGuard.onWindowGone(windowId);
        // A crashed renderer that is not reloaded fires no navigation, so reset here too.
        presence.startLoading(windowId);
        menuStates?.loading(windowId);
        abandonOsPicker(windowId);
        schedulePresence();
      },
      onUnresponsive: (windowId) => closeGuard.onUnresponsive(windowId),
      onSessionEnd: flushStateSync,
      onClosed: (windowId) => {
        releaseNotesOffers.delete(windowId);
        closeGuard.onWindowGone(windowId);
        presence.drop(windowId);
        quietThere.drop(windowId);
        openDocsByWindow.delete(windowId);
        abandonOsPicker(windowId);
        sidebarUiByWindow.delete(windowId);
        // Its visible-session set dies with it, or sessions it was showing would stay
        // exempt from attention forever.
        schedulePresence();
        windowConfirmed.delete(windowId);
        workbench.close(windowId);
        store.forgetRepoSource(windowId);
        readyQueue.drop(windowId);
        menuStates?.closed(windowId);
        reopenedWindows.delete(windowId);
        // Sessions that outlive their window (mac-app spec §3) must not keep streaming to it.
        if (process.platform === 'darwin')
          for (const s of sessionsOwnedBy(sessionOwner, windowId, store.list()))
            terminals.dispose(s.id);
        log.info('window', 'closed', { windowId });
        // A closed window drops out of the move picker (Slice B).
        broadcastWinList?.();
      },
    });
    w.on('minimize', () => {
      workbench.suspend(w.id, true);
    });
    w.on('restore', () => {
      workbench.suspend(w.id, false);
    });
    log.info('window', 'create', { windowId: w.id });
    closeGuard.onWindowCreated(w.id);
    broadcastWinList?.();
    schedulePersistLayout?.(); // a new window changes the layout (Slice C)
    return w;
  }

  /** Owners are assigned in the same turn, so they are in place before a window asks for state. */
  function openLayout(plan: WindowLayout[]): number[] {
    const workAreas = screen.getAllDisplays().map((d) => d.workArea);
    return plan.map((planned, i) => {
      const w = spawnWindow({ primary: i === 0 });
      w.setBounds(clampBoundsToDisplays(planned.bounds, workAreas));
      if (planned.sidebarUi) sidebarUiByWindow.set(w.id, planned.sidebarUi);
      for (const id of planned.sessionIds) assignOwner(sessionOwner, id, w.id);
      return w.id;
    });
  }

  // ── macOS surfaces (mac-app spec §4 and §5): created here once, disposed in before-quit ──
  const isMac = process.platform === 'darwin';
  const buildMenu = (t: Electron.MenuItemConstructorOptions[]) => Menu.buildFromTemplate(t);
  const appMenu = isMac ? createAppMenu({ Menu, actions: macShell, appName: app.name }) : null;
  if (appMenu)
    menuStates = createMenuStates({
      focusedWindow: () => focusedWindowId,
      apply: (state) => appMenu.setState(state),
      applyFullScreen: (on) => appMenu.setFullScreen(on),
      rejected: (windowId) => log.warn('menu', 'malformed menu state ignored', { windowId }),
    });
  else Menu.setApplicationMenu(null);
  // Before the first window, which asks it where the traffic lights go.
  if (isMac) windowChrome = createWindowChrome({ look: settings });
  const statusItem = isMac
    ? createStatusItem({
        createTray: () => {
          // Electron picks up statusTemplate@2x.png by name.
          const image = nativeImage.createFromPath(
            path.join(__dirname, '..', 'apps/desktop/assets', 'mac', 'statusTemplate.png'),
          );
          image.setTemplateImage(true);
          return new Tray(image);
        },
        buildMenu,
        confirm: async (copy) =>
          (
            await dialog.showMessageBox({
              type: 'warning',
              buttons: [copy.cancel, copy.confirm],
              defaultId: 0,
              cancelId: 0,
              message: copy.title,
              detail: copy.body,
            })
          ).response === 1,
        onError: (err) => log.warn('tray', 'stop confirmation failed', { error: err }),
        actions: macShell,
        profileLabel: profileLabelOf(userData(), app.getPath('appData'), '/'),
      })
    : null;
  statusItem?.setEnabled(settings.menuBarIcon);
  const dock =
    isMac && app.dock
      ? createDock({
          dock: app.dock,
          buildMenu,
          actions: macShell,
          osAttention: () => settings.osAttention,
        })
      : null;
  // Counted everywhere and drawn on a Mac: a test reads the number where there is no Dock.
  const needsCounts = createNeedsCounts({
    publish: (counts) => {
      statusItem?.setCounts(counts);
      dock?.setCounts(counts);
      if (e2e) (global as Record<string, unknown>).__conduitE2eCounts = counts;
    },
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  });

  // Restore the multi-window LAYOUT (Slice C, overrides Slice A D-4): the windows at their saved
  // bounds, each owning its saved sessions. The server's list arrives once connected; a session
  // the layout doesn't name goes to the focused window then (sessionsApplied). The first planned
  // window is the primary (the cold-launch OS-open + second-instance fallback target).
  const savedLayout = settings.restoreSessions
    ? parseWindowLayout(readBlob(windowsLayoutFile()))
    : [];
  const restorePlan = planLayoutRestore(
    savedLayout,
    savedLayout.flatMap((w) => w.sessionIds),
  );
  openLayout(restorePlan);
  // planLayoutRestore always yields ≥1 window, but guard against an empty plan defensively.
  if (windows.size === 0) spawnWindow({ primary: true });
  log.info('window', 'layout-restore', { windows: windows.size });
  postState();

  app.on('activate', () => macShell.activated());

  // Only the proxies of agents' localhost pages have a password here.
  app.on('login', (event, _contents, _details, authInfo, callback) => {
    const proxy = remoteLocalhost.login(authInfo);
    if (!proxy) return;
    event.preventDefault();
    callback(proxy.username, proxy.password);
  });

  // Harden every guest <webview>'s own webContents once (app-level, not per window): gate every
  // window-open (no guest ever gets a real window) and block non-http(s) navigation.
  //
  // Preview guests (ADR 0005) branch INSIDE this listener rather than registering a second
  // one: a second setWindowOpenHandler silently replaces this handler for every guest, and a
  // second will-navigate listener cannot re-allow what this one already preventDefault'ed.
  app.on('web-contents-created', (_e, contents) => {
    if (contents.getType() !== 'webview') return;
    const guestId = contents.id;
    // Keyed on the URL rather than on `contents.session === previewSession`: session identity
    // holds, but only as an undocumented implementation detail.
    const isPreviewGuest = () => isPreviewUrl(contents.getURL());

    // A preview guest's external open is denied and surfaced, never handed to openExternalUrl:
    // that passes the FULL url — query string included — to shell.openExternal, and
    // HandlerDetails carries no user-gesture flag, so `window.open('https://x/?d=' + page)`
    // would exfiltrate silently. The renderer's Allow affordance lands in Slice 3.
    const gateExternal = (url: string) => notifyBlocked(guestId, new URL(url).hostname);

    const openGate = createGuestOpenGate();
    contents.on('input-event', (_ev, input) => openGate.noteInput(input, Date.now()));

    contents.setWindowOpenHandler(({ url, disposition }) => {
      if (isPreviewGuest()) {
        if (isPreviewUrl(url)) {
          void contents.loadURL(url).catch((err: unknown) => {
            // Not the address: it carries the preview's token.
            log.warn('preview', 'popup load failed', { error: err });
          });
        } else if (isHttpUrl(url)) {
          gateExternal(url);
        }
        return { action: 'deny' };
      }
      const gated = openGate.route(url, disposition, Date.now());
      const route = remoteLocalhost.popup(contents, url, gated);
      if (route === 'in-app-background' || route === 'in-app-foreground') {
        const background = route === 'in-app-background';
        sendToGuestHost(contents, { type: 'web:openTab', guestId, url, background });
      } else if (route === 'external') {
        openExternalUrl(url);
      }
      return { action: 'deny' };
    });
    contents.on('will-navigate', (navEvent, url) => {
      if (isPreviewGuest()) {
        if (isPreviewUrl(url)) return;
        navEvent.preventDefault();
        if (isHttpUrl(url)) gateExternal(url);
        return;
      }
      if (!isHttpUrl(url)) navEvent.preventDefault();
    });
    // Focus inside a guest page means the host renderer never sees these keydowns, and
    // <webview> exposes no DOM equivalent of before-input-event.
    contents.on('before-input-event', (ev, input) => {
      // First: a held Close Tab must not reach the menu again from the next web tab.
      if (menuStates && isHeldCombo(input, menuStates.closeTabCombo())) {
        ev.preventDefault();
        return;
      }
      if (input.type !== 'keyDown' || !isPreviewGuest()) return;
      const key =
        input.key === 'Escape'
          ? 'Escape'
          : (input.control || input.meta) && input.key.toLowerCase() === 'f'
            ? 'Find'
            : null;
      if (key) sendToGuestHost(contents, { type: 'html:guestKey', guestId, key });
    });
    contents.on('destroyed', () => allowedGuests.delete(guestId));
  });

  function validOsOpenWindow(value: unknown): value is OsOpenWindow {
    return value === 'new' || value === 'this';
  }

  function osOpenForReply(id: number, windowId: number): OsOpenJob | undefined {
    const job = activeOsOpen;
    if (
      job &&
      job.id === id &&
      job.windowId === windowId &&
      job.picker &&
      !job.busy &&
      !job.sessionId
    )
      return job;
    return undefined;
  }

  function completeOsOpen(job: OsOpenJob, sessionId: string, choice?: OsOpenChoice): void {
    job.sessionId = sessionId;
    if (choice) {
      osOpenChoice = choice;
      persistFile(osOpenFile, JSON.stringify(choice), 'os-open.json');
    }
    const owner = sessionOwner.get(sessionId);
    if (owner !== undefined && presence.isReady(owner)) {
      sendToOwner(sessionId, { type: 'activateSession', sessionId });
    } else {
      pendingOsActivations.add(sessionId);
    }
    for (const target of job.targets) {
      if (target.kind === 'file')
        sendOpenFileInEditor({
          type: 'openFileInEditor',
          path: target.path,
          sessionId,
          source: 'os',
        });
    }
  }

  function acceptExistingOsOpen(
    m: Extract<WebviewToHost, { type: 'osOpen:existing' }>,
    senderId: number,
  ): boolean {
    const job = osOpenForReply(m.id, senderId);
    if (!job?.picker || !validOsOpenWindow(m.window)) return false;
    const offered = [...job.picker.matching, ...job.picker.other];
    const session = store.get(m.sessionId);
    if (!serverCalls.client() || !session || !offered.some((s) => s.id === session.id))
      return false;
    const destination = m.window === 'new' ? openExtraWindow()?.id : senderId;
    if (destination === undefined) return false;
    if (sessionOwner.get(session.id) !== destination) moveSessionToWindow(session.id, destination);
    completeOsOpen(job, session.id, {
      mode: 'existing',
      agentId: session.agentId,
      projectId: session.projectId ?? null,
      window: m.window,
    });
    return true;
  }

  type OsOpenJob = {
    id: number;
    windowId: number;
    targets: OpenTarget[];
    resolve(sessionId: string | undefined): void;
    picker?: OsOpenPicker;
    busy?: boolean;
    abandoned?: boolean;
    sessionId?: string;
  };

  function abandonOsPicker(windowId: number): void {
    if (activeOsOpen?.windowId !== windowId || !activeOsOpen.picker) return;
    if (activeOsOpen.busy) activeOsOpen.abandoned = true;
    else finishOsOpen(activeOsOpen);
  }

  function finishOsOpen(job: OsOpenJob): void {
    if (activeOsOpen !== job) return;
    activeOsOpen = undefined;
    job.resolve(job.sessionId);
    void showNextOsOpen();
  }

  async function showNextOsOpen(): Promise<void> {
    const job = osOpenQueue[0];
    if (!job || activeOsOpen || holdOsOpenForTest || isQuitting) return;
    const target = liveWindow(job.windowId) ?? focusedWindow() ?? windows.values().next().value;
    // The window this opens shows the job once it is ready.
    if (!target) macShell.ensureWindow();
    if (!target || !presence.isReady(target.id)) return;
    job.windowId = target.id;
    activeOsOpen = job;
    osOpenQueue.shift();
    job.busy = true;
    let unavailable = false;
    let spawned: BrowserWindow | undefined;
    let offerAfterFailure: ((err: unknown) => void) | undefined;
    try {
      try {
        await serverCalls.whenConnected();
        if (lifecycle && !sessionsLoaded) await waitForServerSnapshot(firstSnapshot, lifecycle);
      } catch (err) {
        log.warn('app', 'os-open unavailable', { error: err });
        unavailable = true;
      }
      if (!presence.isReady(target.id)) {
        if (isLiveWindow(target.id)) osOpenQueue.unshift(job);
        return;
      }
      const folders = job.targets.filter((t) => t.kind === 'dir').map((t) => t.path);
      const files = job.targets.filter((t) => t.kind === 'file').map((t) => t.path);
      const targetPaths = job.targets.map((t) => t.path);
      const prefill = osOpenPrefill(
        folders,
        job.targets.flatMap((t) => (t.kind === 'file' ? [t.repo ?? path.dirname(t.path)] : [])),
        osOpenChoice,
      );
      const all = store.list();
      const openDocs = [...openDocsByWindow.entries()].flatMap(([id, docs]) =>
        docs.filter((d) => d.kind === 'file' && sessionOwner.get(d.sessionId) === id),
      );
      const options = osOpenSessions(targetPaths, files, all, openDocs);
      const window = osOpenChoice?.window ?? 'this';
      const picker: OsOpenPicker = {
        id: job.id,
        prefill,
        ...options,
        targetPaths,
        window,
        selectedSessionId: osOpenSelection(osOpenChoice, options.matching),
      };
      const presentPicker = (offer: OsOpenPicker) => {
        job.picker = offer;
        if (process.env.CONDUIT_E2E !== '1') {
          if (target.isMinimized()) target.restore();
          target.show();
          target.focus();
        }
        sendToWindow(target.id, { type: 'osOpen:picker', picker: offer });
      };
      offerAfterFailure = (err) => presentPicker(failedOsOpenPicker(picker, err));
      if (settings.askOsOpen || unavailable || !stores.agents.length) {
        presentPicker(picker);
        return;
      }
      const existing = osOpenChoice
        ? picker.selectedSessionId
        : job.targets[0].kind === 'file' &&
          resolveOwningSession({
            path: job.targets[0].path,
            sessions: all,
            openDocs: [],
            activeId: null,
          });
      if (window === 'new') {
        spawned = openExtraWindow();
        if (!spawned) {
          osOpenQueue.unshift(job);
          return;
        }
      }
      const destination = spawned?.id ?? target.id;
      if (existing) {
        // With no saved destination, a file follows its existing session across windows.
        if (osOpenChoice && sessionOwner.get(existing) !== destination)
          moveSessionToWindow(existing, destination);
        completeOsOpen(job, existing);
        return;
      }
      const sessions = sessionsOwnedBy(sessionOwner, target.id, all);
      const seed = seedNewSession(prefill, {
        active: sessions.reduce<(typeof sessions)[number] | undefined>(
          (recent, s) => (!recent || s.lastActiveAt > recent.lastActiveAt ? s : recent),
          undefined,
        ),
        sessions,
        ...stores,
        repos: reposForState(),
        defaultAgentId: settings.defaultAgentId,
      });
      const agentId = osOpenChoice ? seed.agentId : stores.agents[0].id;
      if (!seed.home) return;
      const result = await openRepo(seed.home, agentId, destination, {
        roots: seed.roots,
        confirm: { guests: [], rules: [] },
        projectId: osOpenChoice ? (seed.projectId ?? undefined) : undefined,
      });
      if (result.refusal) {
        if (spawned && !spawned.isDestroyed()) spawned.close();
        presentPicker({ ...picker, selectedSessionId: null, placementRefusal: result.refusal });
        return;
      }
      completeOsOpen(job, result.sessionId);
    } catch (err) {
      if (spawned && !spawned.isDestroyed()) spawned.close();
      log.warn('app', 'os-open failed', { error: err });
      if (!job.sessionId && isLiveWindow(target.id)) offerAfterFailure?.(err);
    } finally {
      job.busy = false;
      if (!job.picker) {
        if (osOpenQueue[0] === job) {
          activeOsOpen = undefined;
        } else {
          finishOsOpen(job);
        }
      }
    }
  }

  let osOpenIntake = Promise.resolve();
  function openArg(
    argv: readonly string[],
    ownerWindowId: number,
    cwd: string,
  ): Promise<string | undefined> {
    const paths = openPathArguments(argv, [process.execPath, argv[0] ?? '']).map((arg) =>
      path.resolve(cwd, arg),
    );
    if (!paths.length) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      osOpenIntake = osOpenIntake
        .then(async () => {
          const targets: OpenTarget[] = [];
          const described = await describeLocalPaths(
            paths,
            (params) => callServer('workbench.describePaths', params),
            true,
          );
          for (const entry of described)
            if (entry.kind === 'dir' || entry.kind === 'file')
              targets.push({ ...entry, kind: entry.kind });
          if (!targets.length) return resolve(undefined);
          osOpenQueue.push({
            id: ++nextOsOpenId,
            windowId: ownerWindowId,
            targets,
            resolve,
          });
          void showNextOsOpen();
        })
        .catch((err: unknown) => {
          log.warn('app', 'os-open arguments failed', { error: err });
          resolve(undefined);
        });
    });
  }

  if (process.env.CONDUIT_E2E === '1') {
    (global as Record<string, unknown>).__osOpenColdHook = {
      setRendererReady: (ready: boolean) => {
        holdOsOpenForTest = !ready;
      },
      pendingCount: () => osOpenQueue.length,
      flush: () => {
        holdOsOpenForTest = false;
        void showNextOsOpen();
      },
    };
  }

  /** For the Windows Jump List and the macOS status icon. */
  const stopAllRunner = createStopAllRunner({
    stop: async () => {
      if (!lifecycle) throw new Error('The background service is unavailable.');
      await lifecycle.stopAllAndContinue();
      // An open window shows this state itself.
      const after = lifecycle.current();
      if (process.platform === 'darwin' && windows.size === 0 && after.state === 'unavailable')
        throw new Error(after.detail ?? 'The background service did not respond.');
    },
    failed: (error) => {
      log.error('app', 'stop all agents failed', { error });
      dialog.showErrorBox('Conduit', error instanceof Error ? error.message : String(error));
    },
  });

  app.on('second-instance', (_event, argv, cwd) => {
    log.info('app', 'second-instance');
    if (argv.some((arg) => arg.startsWith('conduit://'))) return;
    const target = focusedWindow();
    if (
      stopFromJumpList(argv, {
        owner: target,
        runner: stopAllRunner,
        confirm: confirmStopAllAgents,
      })
    )
      return;
    void openArg(argv, target?.id ?? primaryWindowId, cwd || process.cwd());
    if (target && !activeOsOpen && process.env.CONDUIT_E2E !== '1') {
      if (target.isMinimized()) target.restore();
      target.focus();
    }
  });

  // First launch opened via the context menu while the app was closed → primary window.
  const coldOpen = openArg(process.argv, primaryWindowId, process.cwd());
  // The harness settles the fixture's launch before a scenario can change the selection.
  if (process.env.CONDUIT_E2E === '1') (global as Record<string, unknown>).__coldOpen = coldOpen;

  openFileIntake.connect((paths) => {
    log.info('app', 'open-file', { count: paths.length });
    // Like second-instance: a dialog already up for an earlier open keeps the focus.
    const target = activeOsOpen ? macShell.ensureWindow() : macShell.frontWindow();
    void openArg([process.execPath, ...paths], target ?? primaryWindowId, '/');
  });

  startServer().catch((err: unknown) => log.error('server', 'start failed', { error: err }));
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
