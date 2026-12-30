import { describeError, type LogLevel } from '@conduit/protocol/log-record';
import { ChannelClosed } from '@conduit/protocol/network/channel';
import type { NetworkResult } from '@conduit/protocol/network/result';
import {
  AGENT_CLIS,
  type AgentCli,
  type CliInstallStatus,
  type McpInstallRequest,
  type McpInstallResult,
  type McpInstallStatus,
} from '@conduit/workspace/conduit-mcp/install-types';
import type {
  SetupPlan,
  SetupRequest,
  SetupResult,
  SetupStatus,
} from '@conduit/workspace/conduit-mcp/setup-types';
import type {
  HostCalls,
  HostTransport,
  LibraryCopyCalls,
} from '@conduit/workspace/contracts/client-host';
import type {
  DesktopLocalhostOffer,
  DesktopNetwork,
} from '@conduit/workspace/contracts/desktop-network';
import type {
  DesktopDownload,
  DesktopDownloadRequest,
} from '@conduit/workspace/contracts/download';
import type {
  LibraryConfig,
  LibraryOutcome,
  LibraryUiState,
  PreviewEntry,
  SaveResult,
  SourceCheck,
} from '@conduit/workspace/contracts/library';
import { qualify, split } from '@conduit/workspace/contracts/machine-id';
import { awaited, noAnswer } from '@conduit/workspace/contracts/no-answer';
import { sentBy } from '@conduit/workspace/contracts/sent-by';
import type { LspCallType, LspMessage, LspResult } from '@conduit/workspace/lsp-protocol';
import type { WriteOptions, WriteResult } from '@conduit/workspace/path-guard';
import { parsePreviewUrl } from '@conduit/workspace/preview-url';
import type { HostToWebview, WebviewToHost, WindowsPtyInfo } from '@conduit/workspace/protocol';
import { type AppSettings, DEFAULT_SETTINGS } from '@conduit/workspace/settings';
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
import { browserAction, refuseAction, remotePaste } from './host/browser-actions';
import { createBrowserReleases } from './host/browser-releases';
import { browserSettings } from './host/browser-settings';
import { createCloudSpaces } from './host/cloud-spaces';
import { createDesktopHost } from './host/desktop-host';
import { asRead } from './host/file-reads';
import { mapShape } from './host/qualify-message';
import {
  createLibraryCalls,
  createRemoteCalls,
  type LibraryInvoke,
  type TerminalEvent,
} from './host/remote-session';
import { createRoute, MixedMachineError, partition, routeMessage, wholeSet } from './host/router';
import type { AttachFor, createTransport } from './host/transport';
import { setHandleDisplayHost } from './messages/display-handle';
import { createMessageBus } from './messages/message-bus';
import { isMonacoCancellation } from './monaco/monaco-cancellation';
import type { NetworkStore } from './shell/seams';
import { createMachinePtys } from './terminal/machine-pty';

export interface WinControls {
  minimize(): void;
  toggleMaximize(): void;
  close(): void;
  /** Open a new, empty Conduit window (multi-window Slice A). */
  new: () => void;
  isMaximized(): Promise<boolean>;
  onMaximizeChange(cb: (maximized: boolean) => void): () => void;
}

interface HostBridge
  extends Partial<
    Pick<
      HostCalls,
      | 'permissions'
      | 'config'
      | 'linksReplaced'
      | 'machine'
      | 'folders'
      | 'upload'
      | 'readFileChunk'
      | 'readTree'
      | 'find'
      | 'previewOrigin'
      | 'pasteFiles'
    >
  > {
  network?: DesktopNetwork;
  fileDownload?: DesktopDownload;
  libraryMachine?: LibraryInvoke;
  libraryCopy?: LibraryCopyCalls;
  trayAvailable?: () => boolean;
  /** Persisted settings, available synchronously at boot (see apps/desktop/preload/index.ts). */
  initialSettings?: AppSettings;
  windowsPty?: WindowsPtyInfo;
  post(msg: WebviewToHost): void;
  subscribe(cb: (msg: HostToWebview) => void): () => void;
  win: WinControls;
  openExternal(url: string): void;
  writeFile(path: string, content: string, opts?: WriteOptions): Promise<WriteResult>;
  gitAction(req: GitActionRequest): Promise<GitActionResult>;
  lsp(msg: LspMessage): Promise<LspResult<LspCallType>>;
  fsMutate(req: FsMutationRequest): Promise<MutationResult>;
  fsMove(from: string, to: string, opts?: DndOpts): Promise<DndResult>;
  fsCopy(from: string, to: string, opts?: DndOpts): Promise<DndResult>;
  fsImport(
    sources: string[],
    targetDir: string,
    opts?: { onConflict?: ConflictPolicy },
  ): Promise<ImportResult>;
  getPathForFile(file: File): string;
  prepareTerminalPaste(
    target: TerminalPasteTarget,
    source: TerminalPastePayload,
  ): Promise<TerminalPasteResult>;
  settleTerminalPaste(cleanupId: string, delivered: boolean): Promise<void>;
  revealLogs(): void;
  copyDiagnostics(): Promise<string | null>;
  readLogTail(n: number): Promise<{ off: boolean; tail: string }>;
  fileManagerIntegration(enabled?: boolean): Promise<FileManagerStatus | null>;
  readChangelog(): Promise<string | null>;
  library?: {
    get(): Promise<LibraryUiState>;
    save(next: LibraryConfig): Promise<SaveResult>;
    checkSource(absPath: string): Promise<SourceCheck>;
    preview(
      collectionId: string,
      sourceId: string,
      rel: string,
    ): Promise<LibraryOutcome<PreviewEntry[]>>;
  };
  mcpSetup?: {
    status(): Promise<SetupStatus>;
    plan(request: SetupRequest): Promise<SetupPlan>;
    apply(id: string): Promise<SetupResult[]>;
  };
  mcpInstall: {
    status(projectPath: string | null): Promise<McpInstallStatus>;
    act(req: McpInstallRequest): Promise<McpInstallResult>;
  };
}

export function trayHintFromHost(host: Pick<HostBridge, 'trayAvailable'> | undefined): boolean {
  return host?.trayAvailable?.() ?? false;
}

declare global {
  interface Window {
    agentDeck?: HostBridge;
  }
}

type Listener = Parameters<HostTransport['subscribe']>[0];

// Messages can arrive before React mounts and subscribes (the host replies to `ready` fast).
// The bus buffers until subscribers exist, then fans the backlog out to ALL of them — see
// message-bus.ts for why the first-subscriber-only drain dropped the initial `state`.
const bus = createMessageBus<Parameters<Listener>>();
const emit = (msg: HostToWebview, machine: string | null = null) => bus.emit([msg, machine]);

/** A browser's alert was clicked; Desktop's main process sends the same message. */
export const openBell = () => emit({ type: 'showNeedsYou' });
export const openAgent = (sessionId: string, showQuestion: boolean) =>
  emit({ type: 'activateSession', sessionId, showQuestion });

/** The Electron main-process bridge (exposed via preload), or undefined in the browser preview.
 *  Guard the `window` reference so this module can be imported in a non-DOM env (e.g. a unit
 *  test pulling in a renderer module that transitively imports the bridge). */
const host: HostBridge | undefined = typeof window !== 'undefined' ? window.agentDeck : undefined;

/** True inside the desktop app (real PTY available); false in the browser preview. */
const _isHosted = !!host;

/** True in Desktop, however many machines a browser reaches. */
export const isDesktop = _isHosted;

/** True when running inside the Electron host (bridge present); false in the browser preview. */
export let isHosted = _isHosted;
type NetworkTransport = HostTransport &
  Pick<
    ReturnType<typeof import('./host/transport').createTransport>,
    'control' | 'attachSession' | 'personAsks'
  >;
let networkHost: NetworkTransport | undefined;
export function attachSession(id: string, wantedBy?: AttachFor, signal?: AbortSignal) {
  return networkHost?.attachSession(id, wantedBy, signal) ?? Promise.resolve(false);
}
/**
 * Call where a person opens something for a machine or asks for it again, never from what reruns by itself:
 * a machine that had said "off" or "no" is dialled again after this.
 */
export function personAsks(machine: string) {
  networkHost?.personAsks(machine);
}
export function controlTerminal(...args: Parameters<NetworkTransport['control']>) {
  if (!networkHost) throw new ChannelClosed('machine_offline');
  networkHost.control(...args);
}
const lost = new Set<(machine: string, reason: string) => void>();
const terminals = new Set<(id: string, event: TerminalEvent) => void>();
export function subscribeAccessLoss(cb: (machine: string, reason: string) => void) {
  lost.add(cb);
  return () => {
    lost.delete(cb);
  };
}
export function subscribeTerminal(cb: (id: string, event: TerminalEvent) => void) {
  terminals.add(cb);
  return () => {
    terminals.delete(cb);
  };
}
const lostSessions = new Set<(id: string, reason: string) => void>();
export function subscribeSessionLoss(cb: (id: string, reason: string) => void) {
  lostSessions.add(cb);
  return () => {
    lostSessions.delete(cb);
  };
}
type Left = NonNullable<Parameters<typeof createTransport>[0]['left']>;
const departures = new Set<Left>();
/** A request went to another machine. */
export const subscribeLeft = (cb: Left) => void departures.add(cb);
export const networkEvents = {
  left(...sent: Parameters<Left>) {
    for (const cb of departures) cb(...sent);
  },
  closeViews(machine: string, reason: string) {
    for (const cb of lost) cb(machine, reason);
  },
  closeSession(id: string, reason: string) {
    for (const cb of lostSessions) cb(id, reason);
  },
  terminal(id: string, event: TerminalEvent) {
    for (const cb of terminals) cb(id, event);
  },
};
export function installTransport(transport: NetworkTransport) {
  if (networkHost) throw new Error('Transport already installed');
  networkHost = transport;
  isHosted = canSave = true;
  const off = transport.subscribe((message, machine) =>
    emit(
      spaces && machine && message.type === 'state' ? spaces.place(message, machine) : message,
      machine,
    ),
  );
  return () => {
    off();
    networkHost = undefined;
    lspRequests.clear();
    visibleMachines.clear();
    isHosted = canSave = _isHosted;
  };
}
export function nativeFileDownload(request: DesktopDownloadRequest) {
  return host?.fileDownload?.(request);
}

export function callsOn(machine: string | null): HostCalls {
  if (machine === null && host) {
    const offline = createRemoteCalls(() => Promise.reject(new ChannelClosed('machine_offline')));
    return {
      ...host,
      machine: host.machine ?? offline.machine,
      library: host.libraryMachine ? createLibraryCalls(host.libraryMachine) : offline.library,
      folders: host.folders ?? offline.folders,
      permissions: host.permissions ?? offline.permissions,
      config: host.config ?? offline.config,
      linksReplaced: host.linksReplaced ?? offline.linksReplaced,
      readFileChunk: host.readFileChunk ?? offline.readFileChunk,
      readTree: host.readTree ?? offline.readTree,
      find: host.find ?? offline.find,
      upload: host.upload ?? offline.upload,
      previewOrigin: host.previewOrigin ?? offline.previewOrigin,
      pasteFiles: host.pasteFiles ?? offline.pasteFiles,
    };
  }
  return (
    networkHost?.calls(machine) ??
    createRemoteCalls(() => Promise.reject(new ChannelClosed('machine_offline')))
  );
}

/** Native window controls (minimize/maximize/close), or undefined in the preview. */
export const win: WinControls | undefined = host?.win;

/**
 * The settings the renderer boots on, before any host message has arrived. The preview has no
 * host to ask, so it starts on the defaults — the same set its mock state reports.
 */
export let initialSettings: AppSettings = host?.initialSettings ?? DEFAULT_SETTINGS;

// This computer's Windows pseudoconsole (the preview's fake shell has none), and what each machine said of its own.
const ptys = createMachinePtys(host?.windowsPty);
bus.subscribe(([message, machine]) => {
  if (machine && message.type === 'state') ptys.learn(machine, message.windowsPty);
});
export const windowsPtyOf = ptys.of;

export async function prepareTerminalPaste(
  target: TerminalPasteTarget,
  source: TerminalPastePayload,
): Promise<TerminalPasteResult> {
  const { machine, id } = split(target.sessionId);
  if (machine) return remotePaste(callsOn(machine), id, source);
  if (host) return host.prepareTerminalPaste(target, source);
  if (source.kind !== 'clipboard') return { kind: 'none' };
  const text = await navigator.clipboard.readText();
  return text ? { kind: 'text', text } : { kind: 'none' };
}

export async function settleTerminalPaste(cleanupId: string, delivered: boolean): Promise<void> {
  await host?.settleTerminalPaste(cleanupId, delivered);
}

// Desktop's and a browser's: the Cloud's spaces.
let spaces: ReturnType<typeof createCloudSpaces> | undefined;
if (host) host.subscribe((msg) => emit(spaces && msg.type === 'state' ? spaces.local(msg) : msg));

/** This computer's own Library folders; a browser has none. */
export const localLibrary = host?.libraryMachine && callsOn(null).library;
/** The Library this machine saved. Never through `callsOn`: no other machine's can be read. */
export const localLibraryCopy = host?.libraryCopy;

export function subscribe(cb: Listener): () => void {
  return bus.subscribe(([message, machine]) => cb(message, machine));
}

let browserVersion: string | undefined;
export const isBrowserShell = () => browserVersion !== undefined;
let releases: ReturnType<typeof createBrowserReleases> | undefined;
export function canReloadTabForUpdate() {
  return releases !== undefined;
}
type BrowserServices = {
  person?: string;
  network?: NetworkStore;
  notifications?: Pick<
    ReturnType<typeof import('./host/browser-host').createBrowserNotifications>,
    'permission' | 'refresh' | 'ask'
  >;
  preview?(
    frame: HTMLIFrameElement,
    target: import('./host/browser-host').PreviewTarget,
    path: string,
    warn: () => void,
    titled?: (title: string) => void,
  ): Promise<() => void>;
};
let services: BrowserServices | undefined;
let notificationRequest: object | undefined;
let notificationAttempted = false;
const notificationListeners = new Set<() => void>();

export function subscribeBrowserNotifications(listener: () => void) {
  if (!services?.notifications) return () => {};
  notificationListeners.add(listener);
  return () => notificationListeners.delete(listener);
}

export function browserNotificationState() {
  const permission = services?.notifications?.permission();
  if (!permission) return undefined;
  if (permission === 'granted' && initialSettings.osAttention) return 'on';
  if (
    (notificationAttempted || initialSettings.osAttention) &&
    (permission === 'denied' || permission === 'unsupported' || permission === 'failed')
  )
    return 'blocked';
  return 'off';
}

function notifyBrowserSettingsChanged() {
  for (const listener of notificationListeners) listener();
}

function saveBrowserNotifications(on: boolean) {
  initialSettings = { ...initialSettings, osAttention: on };
  browserSettings(services?.person).save(initialSettings, ['osAttention']);
  notifyBrowserSettingsChanged();
  emitBrowserState();
}

export function resetBrowserNotifications(on: boolean) {
  if (!isBrowserShell()) return;
  notificationRequest = undefined;
  notificationAttempted = false;
  saveBrowserNotifications(on);
}

export async function toggleBrowserNotifications() {
  const notifications = services?.notifications;
  if (!notifications) return;
  if (notificationRequest || browserNotificationState() === 'on') {
    resetBrowserNotifications(false);
    return;
  }
  const request = {};
  notificationRequest = request;
  const permission = await notifications.ask();
  if (notificationRequest !== request) {
    notifyBrowserSettingsChanged();
    return;
  }
  notificationRequest = undefined;
  notificationAttempted = true;
  saveBrowserNotifications(permission === 'granted');
}
export function mountBrowserDocument(
  frame: HTMLIFrameElement,
  path: string,
  address: string,
  warn: () => void,
) {
  const { machine } = split(path);
  const parsed = parsePreviewUrl(address);
  if (!machine || !parsed) throw Error('Invalid browser preview path.');
  return mountBrowserPreview(
    frame,
    { kind: 'document', machine, token: parsed.token },
    `/${parsed.segments.map(encodeURIComponent).join('/')}`,
    warn,
  );
}
export function mountBrowserPreview(...args: Parameters<NonNullable<BrowserServices['preview']>>) {
  if (!services?.preview) throw new Error('Browser previews are unavailable.');
  return services.preview(...args);
}
export function installBrowserShell(version: string, options: BrowserServices = {}) {
  if (host || browserVersion) throw Error('A shell is already installed');
  browserVersion = version;
  releases = createBrowserReleases(version, emit);
  services = options;
  setHandleDisplayHost(options.network);
  if (options.network) spaces = createCloudSpaces(options.network, emit, emitBrowserState);
  const settings = browserSettings(options.person);
  initialSettings = settings.load();
  const refreshNotifications = () => {
    options.notifications?.refresh();
    notifyBrowserSettingsChanged();
  };
  const syncSettings = (event: StorageEvent) => {
    if (
      event.storageArea !== globalThis.localStorage ||
      (event.key !== settings.key && event.key !== null)
    )
      return;
    const { osAttention } = settings.load();
    if (osAttention !== initialSettings.osAttention) {
      notificationRequest = undefined;
      notificationAttempted = false;
      initialSettings = { ...initialSettings, osAttention };
    }
    refreshNotifications();
  };
  let disposed = false;
  let permissionStatus: PermissionStatus | undefined;
  async function watchNotificationPermission() {
    let status: PermissionStatus | undefined;
    try {
      status = await globalThis.navigator?.permissions?.query?.({ name: 'notifications' });
    } catch {
      // Focus still refreshes permission in browsers that reject this Permissions API query.
      return;
    }
    if (!status || disposed) return;
    permissionStatus = status;
    status.addEventListener('change', refreshNotifications);
    refreshNotifications();
  }
  if (settings.key) globalThis.window?.addEventListener('storage', syncSettings);
  if (options.notifications) {
    globalThis.window?.addEventListener('focus', refreshNotifications);
    void watchNotificationPermission();
  }
  return () => {
    disposed = true;
    permissionStatus?.removeEventListener('change', refreshNotifications);
    if (settings.key) globalThis.window?.removeEventListener('storage', syncSettings);
    if (options.notifications)
      globalThis.window?.removeEventListener('focus', refreshNotifications);
    notificationRequest = undefined;
    notificationAttempted = false;
    releases?.close();
    releases = undefined;
    browserVersion = undefined;
    services = undefined;
    setHandleDisplayHost();
    spaces?.close();
    spaces = undefined;
    initialSettings = DEFAULT_SETTINGS;
  };
}
let fake: Promise<ReturnType<typeof import('./host/fake-shell')['createFakeShell']>> | undefined;
/** Nobody who uses the app needs it, so it is no part of what they download. */
const fakeShell = () =>
  (fake ??= import('./host/fake-shell').then(({ createFakeShell }) => createFakeShell(emit)));

function emitBrowserState(): void {
  if (!browserVersion) return;
  emit({
    type: 'state',
    sessions: [],
    sessionsLoaded: true,
    projects: spaces?.projects() ?? [],
    repos: [],
    agents: [],
    launchers: [],
    windowId: 1,
    settings: initialSettings,
    about: {
      version: browserVersion,
      author: 'Nima Karami',
      repoUrl: 'https://github.com/nima-karami/conduit',
      electronVersion: '',
      nodeVersion: '',
      chromeVersion: '',
      isDev: false,
      e2e: false,
    },
  });
}
const askers = new Set<(answer: string) => void>();
/** A person asks for something and waits: `answer` names what `awaited` says of the reply. */
export function subscribeAsked(cb: (answer: string) => void) {
  askers.add(cb);
  return () => {
    askers.delete(cb);
  };
}
export function post(asked: WebviewToHost): void {
  const msg = spaces ? spaces.handle(asked) : asked;
  if (!msg) return;
  const answer = askers.size && sentBy(msg) !== 'app' ? awaited(msg) : null;
  if (answer) for (const cb of askers) cb(answer);
  if (browserVersion && msg.type === 'updateSettings') {
    if (!msg.changed || msg.changed.includes('osAttention')) {
      notificationRequest = undefined;
      notificationAttempted = false;
    }
    const next = msg.changed ? { ...initialSettings } : msg.settings;
    for (const key of msg.changed ?? []) Object.assign(next, { [key]: msg.settings[key] });
    initialSettings = next;
    browserSettings(services?.person).save(msg.settings, msg.changed);
    notifyBrowserSettingsChanged();
    return;
  }
  if (releases) {
    switch (msg.type) {
      case 'getReleaseNotes':
        return void releases.installed();
      case 'releaseNotesShown':
        return void releases.shown(msg.version);
      case 'updateCheck':
        return void releases.check();
      case 'updateRelaunch':
        return void releases.reload();
    }
  }
  if (browserVersion && msg.type === 'ready') {
    emitBrowserState();
    emit({ type: 'server:state', state: { state: 'connected' } });
    return;
  }

  const set = wholeSet(msg);
  if (set) {
    if (host)
      host.post(
        [...set.groups.keys()].some(Boolean) ? set.subset(set.groups.get(null) ?? []) : msg,
      );
    if (networkHost) networkHost.post(msg);
    else if (!host && !browserVersion && ![...set.groups.keys()].some(Boolean))
      void fakeShell().then((shell) => shell.post(msg));
    return;
  }
  if (msg.type === 'persistDocs') {
    if (host) {
      const docs = msg.docs.filter((doc) => {
        const machine = split(doc.sessionId).machine;
        if (machine !== null && doc.kind === 'web') return true;
        return split(doc.path).machine === machine && (machine === null || doc.kind === 'file');
      });
      host.post(docs.length === msg.docs.length ? msg : { ...msg, docs });
    }
    return;
  }
  let route: ReturnType<typeof routeMessage>;
  try {
    route = routeMessage(msg);
  } catch (error) {
    if (!(error instanceof MixedMachineError)) throw error;
    refuseAction(msg, 'Choose items from one machine at a time.', emit);
    return;
  }
  const { machine, refused } = route;
  if (refused) {
    refuseAction(msg, refused, emit);
    return;
  }
  if (machine === null && browserVersion && browserAction(msg, emit)) return;
  if (machine !== null || (!host && networkHost)) {
    if (!networkHost) {
      if (msg.type === 'term:start')
        networkEvents.terminal(msg.sessionId, { t: 'refused', error: 'machine_offline' });
      const byItself = 'auto' in msg && msg.auto;
      const failure = byItself ? null : noAnswer(msg, 'The machine is offline');
      if (failure) emit(failure, machine);
      else if (msg.type !== 'term:start' && sentBy(msg) !== 'app')
        emit({ type: 'error', message: 'The machine is offline' }, machine);
      return;
    }
    networkHost.post(msg);
  } else if (host) {
    host.post(asRead(msg));
  } else if (!browserVersion) {
    void fakeShell().then((shell) => shell.post(msg));
  }
}

/**
 * Send a diagnostic line to the host's leveled file logger. Bare calls default to
 * level `info` / scope `renderer` on the host (back-compatible). Pass `level`/`scope`
 * to funnel a renderer error (or other seam) at the right level.
 */
export function logToHost(
  message: string,
  opts?: { level?: LogLevel; scope?: string; data?: Record<string, unknown>; traceId?: string },
): void {
  post({ type: 'log', message, ...opts });
}

/** Open the local log folder or tell the browser user where to find it. */
export function revealLogs(): void {
  if (host) host.revealLogs();
  else if (browserVersion) post({ type: 'revealLogs' });
}

/**
 * Bundle recent logs + versions into a diagnostics file and reveal it. Resolves the bundle
 * path, or null in the browser preview (no host) / on a host-side failure.
 */
export function copyDiagnostics(): Promise<string | null> {
  if (host) return host.copyDiagnostics();
  return Promise.resolve(null);
}

/**
 * Read the recent log tail for the Settings→About surface. In the browser preview (no host)
 * there is no real log file — report `off` so the UI shows the friendly note.
 */
export function readLogTail(n: number): Promise<{ off: boolean; tail: string }> {
  if (host) return host.readLogTail(n);
  return Promise.resolve({ off: true, tail: '' });
}

export function fileManagerIntegration(enabled?: boolean): Promise<FileManagerStatus | null> {
  return host?.fileManagerIntegration(enabled) ?? Promise.resolve(null);
}

export function readChangelog(): Promise<string | null> {
  if (host) return host.readChangelog();
  return releases?.history() ?? Promise.resolve(null);
}

/**
 * Save a file buffer to disk via the host bridge. In the browser preview (no host)
 * this resolves a non-ok result so callers keep the buffer dirty rather than pretend
 * to persist.
 */
export function writeFile(
  path: string,
  content: string,
  opts?: WriteOptions,
): Promise<WriteResult> {
  const { machine, id } = split(path);
  if (machine) return callsOn(machine).writeFile(id, content, opts);
  if (host) return host.writeFile(path, content, opts);
  return Promise.resolve({ ok: false, error: 'No host: cannot save in the browser preview.' });
}

function onOneMachine<T>(run: () => Promise<T>): Promise<T | { ok: false; error: string }> {
  try {
    return run();
  } catch (error) {
    if (!(error instanceof MixedMachineError)) throw error;
    return Promise.resolve({ ok: false, error: 'Choose items from one machine at a time.' });
  }
}

export function gitAction(req: GitActionRequest): Promise<GitActionResult> {
  return onOneMachine<GitActionResult>(() => {
    const route = createRoute();
    const root = route.strip(req.root);
    const strip = (value: string) =>
      split(value).machine || /^(?:[a-z]:[\\/]|[\\/])/i.test(value) ? route.strip(value) : value;
    const request = mapShape(req, { path: true, paths: true }, strip);
    if (route.machine) return callsOn(route.machine).gitAction({ ...request, root });
    if (host) return host.gitAction(req);
    if (browserVersion)
      return Promise.resolve({
        ok: false,
        error: 'Choose a machine before changing a repository.',
      });
    return Promise.resolve({ ok: true });
  });
}

/** The preview has no language servers: every language reads as having none installed. */
const LSP_PREVIEW: { [K in LspCallType]: LspResult<K> } = {
  'lsp:open': { serverKey: null, state: 'absent' },
  'lsp:change': { ok: true },
  'lsp:close': { ok: true },
  'lsp:request': { kind: 'unavailable', reason: 'missing' },
  'lsp:cancel': { ok: true },
  'lsp:statusSnapshot': { servers: [], languages: [] },
  'lsp:restart': { ok: true },
  'lsp:trustState': { trusted: [], prompt: null },
  'lsp:trustRequest': { ok: false, promptId: null },
  'lsp:trustAnswer': { ok: false },
  'lsp:trustRevoke': { ok: true },
  'lsp:visible': { ok: true },
};

const lspRequests = new Map<string, string>();
const visibleMachines = new Set<string>();
async function visiblePaths(msg: LspMessage<'lsp:visible'>) {
  const groups = partition(msg.paths);
  const tasks = [];
  const destinations = new Set(visibleMachines);
  visibleMachines.clear();
  for (const key of groups.keys())
    if (key) {
      destinations.add(key);
      visibleMachines.add(key);
    }
  if (host)
    tasks.push(host.lsp(destinations.size ? { ...msg, paths: groups.get(null) ?? [] } : msg));
  for (const machine of destinations)
    tasks.push(callsOn(machine).lsp({ ...msg, paths: groups.get(machine) ?? [] }));
  const answers = await Promise.all(tasks);
  return answers.find((answer) => answer && 'ok' in answer && answer.ok === false) ?? { ok: true };
}
/** Language-server channel (spec docs/specs/archive/2026-09-22-language-server-go.md §3.2). */
export function lspInvoke<K extends LspCallType>(msg: LspMessage<K>): Promise<LspResult<K>> {
  const input: LspMessage = msg;
  if (input.type === 'lsp:visible') return visiblePaths(input) as Promise<LspResult<K>>;
  if (input.type === 'lsp:cancel') {
    const target = lspRequests.get(input.requestId);
    if (target) return callsOn(target).lsp(input) as Promise<LspResult<K>>;
  }
  // The host's reply is typed for the whole channel; the message type picked its shape.
  const route = createRoute();
  const request = mapShape(msg, { path: true, paths: true, promptId: true }, route.strip);
  const machine = route.machine;
  if (machine && input.type === 'lsp:request') lspRequests.set(input.requestId, machine);
  if (machine)
    return callsOn(machine)
      .lsp(request)
      .then(
        (result) =>
          mapShape(
            result,
            { serverKey: true, locations: { path: true }, targets: { path: true }, promptId: true },
            (v) => qualify(machine, v),
          ) as LspResult<K>,
      )
      .finally(() => {
        if (input.type === 'lsp:request' && lspRequests.get(input.requestId) === machine)
          lspRequests.delete(input.requestId);
      });
  if (host) return host.lsp(msg) as Promise<LspResult<K>>;
  if (browserVersion && (input.type === 'lsp:restart' || input.type === 'lsp:trustRevoke')) {
    emit({ type: 'error', message: 'Choose a machine to change language server settings.' });
    return Promise.resolve({ ok: false } as LspResult<K>);
  }
  return Promise.resolve(LSP_PREVIEW[msg.type]);
}

/**
 * Create / rename / delete a file or folder via the host bridge. In the browser preview
 * (no host) this drives an in-memory directory store so the inline-edit
 * UX round-trips without a real fs.
 */
export function fsMutate(req: FsMutationRequest): Promise<MutationResult> {
  return onOneMachine<MutationResult>(() => {
    const route = createRoute();
    const request = mapShape(req, { path: true, from: true, to: true }, route.strip);
    if (route.machine)
      return callsOn(route.machine)
        .fsMutate(request)
        .then((result) => mapShape(result, { path: true }, (v) => qualify(route.machine, v)));
    if (host) return host.fsMutate(req);
    if (browserVersion)
      return Promise.resolve({ ok: false, error: 'Choose a machine before changing files.' });
    return fakeShell().then((shell) => shell.mutate(req));
  });
}

/**
 * Move a file or folder via the host bridge (drag-and-drop, D5). Safe no-op in the
 * browser preview (no host); the tree refreshes on re-focus regardless.
 */
export function fsDndMove(from: string, to: string, opts?: DndOpts): Promise<DndResult> {
  return onOneMachine<DndResult>(() => {
    const route = createRoute();
    const src = route.strip(from);
    const dest = route.strip(to);
    if (route.machine)
      return callsOn(route.machine)
        .fsMove(src, dest, opts)
        .then((result) => mapShape(result, { path: true }, (v) => qualify(route.machine, v)));
    if (host) return host.fsMove(from, to, opts);
    return Promise.resolve({ ok: false, error: 'No host: cannot move in the browser preview.' });
  });
}

/** Copy a file or folder via the host bridge (drag-and-drop with Ctrl, D5). No-op in preview. */
export function fsDndCopy(from: string, to: string, opts?: DndOpts): Promise<DndResult> {
  return onOneMachine<DndResult>(() => {
    const route = createRoute();
    const src = route.strip(from);
    const dest = route.strip(to);
    if (route.machine)
      return callsOn(route.machine)
        .fsCopy(src, dest, opts)
        .then((result) => mapShape(result, { path: true }, (v) => qualify(route.machine, v)));
    if (host) return host.fsCopy(from, to, opts);
    return Promise.resolve({ ok: false, error: 'No host: cannot copy in the browser preview.' });
  });
}

/**
 * Import (copy) OS files/folders dragged from outside the app into `targetDir`. No-op in
 * the browser preview (no host filesystem).
 */
export function fsDndImport(
  sources: string[],
  targetDir: string,
  opts?: { onConflict?: ConflictPolicy },
): Promise<ImportResult> {
  if (split(targetDir).machine || sources.some((path) => split(path).machine))
    return Promise.resolve({
      ok: false,
      error: 'Use file upload to copy files to another machine.',
    });
  if (host) return host.fsImport(sources, targetDir, opts);
  return Promise.resolve({ ok: false, error: 'No host: cannot import in the browser preview.' });
}

const previewCliStatus = (cli: AgentCli): CliInstallStatus => ({
  cli,
  found: false,
  user: { state: 'not-found', path: '' },
  project: null,
});

/** Install state of the four agent CLIs. The browser preview has no CLIs: all not-found. */
export function mcpInstallStatus(projectPath: string | null): Promise<McpInstallStatus> {
  if (host) return host.mcpInstall.status(projectPath);
  return Promise.resolve({ clis: AGENT_CLIS.map(previewCliStatus) });
}

const mcpInstallListeners = new Set<() => void>();

/** Runs after any install action that succeeded, so views that read install status can re-read. */
export function onMcpInstallChanged(cb: () => void): () => void {
  mcpInstallListeners.add(cb);
  return () => {
    mcpInstallListeners.delete(cb);
  };
}

/** Install/uninstall Conduit for one CLI via the host. The preview refuses with ENOSYS. */
export async function mcpInstallAct(req: McpInstallRequest): Promise<McpInstallResult> {
  if (!host) return { ok: false, status: previewCliStatus(req.cli), errorCode: 'ENOSYS' };
  const result = await host.mcpInstall.act(req);
  if (result.ok) for (const cb of [...mcpInstallListeners]) cb();
  return result;
}

/** Read on each call, as every other bridge accessor does: a host installed after import (Storybook) must be seen. */
export const getLibraryBridge = () => host?.library;

export const agentSetupStatus = () => host?.mcpSetup?.status() ?? Promise.resolve(null);

export async function agentSetupPlan(request: SetupRequest): Promise<SetupPlan> {
  if (!host?.mcpSetup) throw new Error('ENOSYS');
  return host.mcpSetup.plan(request);
}

export async function agentSetupApply(id: string): Promise<SetupResult[]> {
  if (!host?.mcpSetup) throw new Error('ENOSYS');
  const result = await host.mcpSetup.apply(id);
  for (const cb of [...mcpInstallListeners]) cb();
  return result;
}

/**
 * Resolve a dropped `File`'s absolute OS path via the host (`webUtils.getPathForFile`).
 * Returns '' in the preview or if the host can't resolve it.
 */
export function pathForDroppedFile(file: File): string {
  if (host?.getPathForFile) {
    try {
      return host.getPathForFile(file);
    } catch {
      return '';
    }
  }
  return '';
}

/** True when a real host filesystem is available to save to (false in preview). */
export let canSave = _isHosted;

let agentLinks: ((url: string) => boolean) | undefined;
/** `take` opens a link whose `localhost` is the shown agent's machine; false for every other. */
export function onAgentLink(take: (url: string) => boolean) {
  agentLinks = take;
  return () => {
    if (agentLinks === take) agentLinks = undefined;
  };
}
export const takeAgentLink = (url: string) => agentLinks?.(url) ?? false;
/** For a link an agent's terminal or files hold. Conduit's own links use `openExternal`. */
export const openLink = (url: string) => takeAgentLink(url) || openExternal(url);

/** Desktop only: a partition whose pages reach that session's `localhost`. */
export async function requestLocalhost(
  machine: string,
  session: string,
): Promise<NetworkResult<DesktopLocalhostOffer>> {
  return (
    desktopAccount?.localhost(machine, session) ?? { ok: false as const, error: 'machine_offline' }
  );
}

/**
 * Open an external URL in the user's real browser via the host bridge. Returns false
 * in the preview (no host) so callers can fall back to a normal anchor instead of a
 * destructive in-window navigation.
 */
export function openExternal(url: string): boolean {
  if (host) {
    host.openExternal(url);
    return true;
  }
  if (
    browserVersion &&
    URL.canParse(url) &&
    ['https:', 'http:', 'mailto:'].includes(new URL(url).protocol)
  ) {
    window.open(url, '_blank', 'noopener,noreferrer');
    return true;
  }
  return false;
}

// Surface uncaught webview errors into the host log instead of the (hidden) console.
if (host) {
  window.addEventListener('error', (e) => {
    logToHost('window error', {
      level: 'error',
      data: { error: describeError(e.error), line: e.lineno, column: e.colno },
    });
  });
  window.addEventListener('unhandledrejection', (e) => {
    const reason = (e as PromiseRejectionEvent).reason;
    if (isMonacoCancellation(reason)) {
      e.preventDefault();
      return;
    }
    logToHost('unhandled rejection', { level: 'error', data: { error: describeError(reason) } });
  });
}

// Only Desktop has somewhere to write the transport's records; a plain browser drops them.
function writes(level: LogLevel) {
  return (scope: string, message: string, data: Record<string, unknown>) =>
    logToHost(message, { level, scope, data });
}
const hostLog = { info: writes('info'), warn: writes('warn'), debug: writes('debug') };

export const desktopAccount = host?.network
  ? createDesktopHost(host.network, { ...networkEvents, log: hostLog }, installTransport)
  : undefined;
export const desktopNetwork = desktopAccount?.network;
if (host && desktopNetwork) {
  setHandleDisplayHost(desktopNetwork);
  spaces = createCloudSpaces(desktopNetwork, emit, () => {}, host.post);
}
