import { type ArchDoc, seedArchitecture } from '../src/architecture';
import { type BoardData, seedBoard } from '../src/board';
import { formatCommandLine } from '../src/command-line';
import {
  AGENT_CLIS,
  type AgentCli,
  type CliInstallStatus,
  type McpInstallRequest,
  type McpInstallResult,
  type McpInstallStatus,
} from '../src/conduit-mcp/install-types';
import type {
  SetupPlan,
  SetupRequest,
  SetupResult,
  SetupStatus,
} from '../src/conduit-mcp/setup-types';
import { emptyPolicyUi } from '../src/conduit-mcp/ui-types';
import { type ContentSearchDeps, type Dirent, searchContent } from '../src/content-search';
import type {
  LibraryConfig,
  LibraryOutcome,
  LibraryUiState,
  PreviewEntry,
  SaveResult,
  SourceCheck,
} from '../src/contracts/library';
import type { DndOpts, DndResult } from '../src/fs-dnd';
import type { ImportConflictPolicy, ImportResult } from '../src/fs-import';
import type { FsMutationRequest, MutationResult } from '../src/fs-mutations';
import type { GitActionRequest, GitActionResult } from '../src/git-actions';
import { launchArgsFor } from '../src/launch-args';
import type { LogLevel } from '../src/logging';
import type { LspCallType, LspMessage, LspResult } from '../src/lsp-protocol';
import type { FileManagerStatus } from '../src/os-integration/status';
import type { WriteOptions, WriteResult } from '../src/path-guard';
import {
  appendQueueEntry,
  buildQueueEntry,
  emptyPipelineConfig,
  type PipelineConfig,
  type PipelineQueue,
} from '../src/pipeline';
import type { DirEntryDTO, HostToWebview, WebviewToHost, WindowsPtyInfo } from '../src/protocol';
import { summarizeQueue } from '../src/queue-summary';
import { applyNotePatch, type ReviewNote } from '../src/review-notes';
import { type AppSettings, DEFAULT_SETTINGS } from '../src/settings';
import type { SkillDestination, SkillInfo, SkillInstallResult } from '../src/skills';
import { buildSchedule, renew as renewSchedule, type TimedMessage } from '../src/timed-messages';
import { createMessageBus } from './message-bus';
import {
  mockAgents,
  changes as mockChanges,
  mockDiffFor,
  mockDir,
  mockFileText,
  mockMarkdown,
  mockProjects,
  mockRepos,
  mockSearch,
  mockSearchCorpus,
  mockSessions,
  mockSkills,
} from './mock';
import { isMonacoCancellation } from './monaco-cancellation';
import type {
  TerminalPastePayload,
  TerminalPasteResult,
  TerminalPasteTarget,
} from './terminal-paste';

export interface WinControls {
  minimize(): void;
  toggleMaximize(): void;
  close(): void;
  /** Open a new, empty Conduit window (multi-window Slice A). */
  new: () => void;
  isMaximized(): Promise<boolean>;
  onMaximizeChange(cb: (maximized: boolean) => void): () => void;
}

interface HostBridge {
  trayAvailable?: () => boolean;
  /** Persisted settings, available synchronously at boot (see electron/preload.ts). */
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
    opts?: { onConflict?: ImportConflictPolicy },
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
  skills: {
    list(projectRoot: string | null): Promise<SkillInfo[]>;
    install(
      id: string,
      dest: SkillDestination,
      projectRoot: string | null,
    ): Promise<SkillInstallResult>;
  };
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

type Listener = (msg: HostToWebview) => void;

// Messages can arrive before React mounts and subscribes (the host replies to `ready` fast).
// The bus buffers until subscribers exist, then fans the backlog out to ALL of them — see
// message-bus.ts for why the first-subscriber-only drain dropped the initial `state`.
const bus = createMessageBus<HostToWebview>();
const emit: Listener = (msg) => bus.emit(msg);

/** The Electron main-process bridge (exposed via preload), or undefined in the browser preview.
 *  Guard the `window` reference so this module can be imported in a non-DOM env (e.g. a unit
 *  test pulling in a renderer module that transitively imports the bridge). */
const host: HostBridge | undefined = typeof window !== 'undefined' ? window.agentDeck : undefined;

/** True inside the desktop app (real PTY available); false in the browser preview. */
const _isHosted = !!host;

/** True when running inside the Electron host (bridge present); false in the browser preview. */
export const isHosted = _isHosted;

/** Native window controls (minimize/maximize/close), or undefined in the preview. */
export const win: WinControls | undefined = host?.win;

/**
 * The settings the renderer boots on, before any host message has arrived. The preview has no
 * host to ask, so it starts on the defaults — the same set its mock state reports.
 */
export const initialSettings: AppSettings = host?.initialSettings ?? DEFAULT_SETTINGS;

/** The host's Windows pseudoconsole; the preview's fake shell has none. */
export const windowsPty: WindowsPtyInfo | undefined = host?.windowsPty;

export async function prepareTerminalPaste(
  target: TerminalPasteTarget,
  source: TerminalPastePayload,
): Promise<TerminalPasteResult> {
  if (host) return host.prepareTerminalPaste(target, source);
  if (source.kind !== 'clipboard') return { kind: 'none' };
  const text = await navigator.clipboard.readText();
  return text ? { kind: 'text', text } : { kind: 'none' };
}

export async function settleTerminalPaste(cleanupId: string, delivered: boolean): Promise<void> {
  await host?.settleTerminalPaste(cleanupId, delivered);
}

if (host) host.subscribe((msg) => emit(msg));

export function subscribe(cb: Listener): () => void {
  return bus.subscribe(cb);
}

export function post(msg: WebviewToHost): void {
  if (host) {
    host.post(msg);
  } else {
    mockHost(msg);
  }
}

/**
 * Send a diagnostic line to the host's leveled file logger. Bare calls default to
 * level `info` / scope `renderer` on the host (back-compatible). Pass `level`/`scope`
 * to funnel a renderer error (or other seam) at the right level.
 */
export function logToHost(
  message: string,
  opts?: { level?: LogLevel; scope?: string; data?: Record<string, unknown> },
): void {
  post({ type: 'log', message, ...opts });
}

/** Open the host logs folder in the OS file manager. No-op in the browser preview. */
export function revealLogs(): void {
  if (host) host.revealLogs();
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

/** The browser preview has no host to read it from: null. */
export function readChangelog(): Promise<string | null> {
  if (host) return host.readChangelog();
  return Promise.resolve(null);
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
  if (host) return host.writeFile(path, content, opts);
  return Promise.resolve({ ok: false, error: 'No host: cannot save in the browser preview.' });
}

/**
 * Run a git action via the host bridge. In the browser preview (no host) this resolves
 * `{ ok: true }` so the sections still render against the unchanged mock list.
 */
export function gitAction(req: GitActionRequest): Promise<GitActionResult> {
  if (host) return host.gitAction(req);
  return Promise.resolve({ ok: true });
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

/** Language-server channel (spec docs/specs/archive/2026-09-22-language-server-go.md §3.2). */
export function lspInvoke<K extends LspCallType>(msg: LspMessage<K>): Promise<LspResult<K>> {
  // The host's reply is typed for the whole channel; the message type picked its shape.
  if (host) return host.lsp(msg) as Promise<LspResult<K>>;
  return Promise.resolve(LSP_PREVIEW[msg.type]);
}

/**
 * Create / rename / delete a file or folder via the host bridge. In the browser preview
 * (no host) this drives an in-memory mock directory store (`mockMutate`) so the inline-edit
 * UX round-trips without a real fs.
 */
export function fsMutate(req: FsMutationRequest): Promise<MutationResult> {
  if (host) return host.fsMutate(req);
  return Promise.resolve(mockMutate(req));
}

/**
 * Move a file or folder via the host bridge (drag-and-drop, D5). Safe no-op in the
 * browser preview (no host); the tree refreshes on re-focus regardless.
 */
export function fsDndMove(from: string, to: string, opts?: DndOpts): Promise<DndResult> {
  if (host) return host.fsMove(from, to, opts);
  return Promise.resolve({ ok: false, error: 'No host: cannot move in the browser preview.' });
}

/** Copy a file or folder via the host bridge (drag-and-drop with Ctrl, D5). No-op in preview. */
export function fsDndCopy(from: string, to: string, opts?: DndOpts): Promise<DndResult> {
  if (host) return host.fsCopy(from, to, opts);
  return Promise.resolve({ ok: false, error: 'No host: cannot copy in the browser preview.' });
}

/**
 * Import (copy) OS files/folders dragged from outside the app into `targetDir`. No-op in
 * the browser preview (no host filesystem).
 */
export function fsDndImport(
  sources: string[],
  targetDir: string,
  opts?: { onConflict?: ImportConflictPolicy },
): Promise<ImportResult> {
  if (host) return host.fsImport(sources, targetDir, opts);
  return Promise.resolve({ ok: false, error: 'No host: cannot import in the browser preview.' });
}

/**
 * List the app's bundled skills with per-destination install status. In the browser preview
 * (no host) returns the mock catalog so the Skills panel renders.
 */
export function listSkills(projectRoot: string | null): Promise<SkillInfo[]> {
  if (host) return host.skills.list(projectRoot);
  return Promise.resolve(mockSkills());
}

/** Install a bundled skill into a destination via the host. No-op success in the preview. */
export function installSkill(
  id: string,
  dest: SkillDestination,
  projectRoot: string | null,
): Promise<SkillInstallResult> {
  if (host) return host.skills.install(id, dest, projectRoot);
  return Promise.resolve({ ok: true });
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
export const canSave = _isHosted;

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
  return false;
}

// Surface uncaught webview errors into the host log instead of the (hidden) console.
if (host) {
  window.addEventListener('error', (e) => {
    logToHost(`window error: ${e.message} @ ${e.filename}:${e.lineno}`, { level: 'error' });
  });
  window.addEventListener('unhandledrejection', (e) => {
    const reason = (e as PromiseRejectionEvent).reason;
    if (isMonacoCancellation(reason)) {
      e.preventDefault();
      return;
    }
    logToHost(`unhandled rejection: ${String(reason)}`, { level: 'error' });
  });
}

// Browser-preview fallback: a tiny fake shell so the terminal is visible in screenshots
// without a real desktop host. Never runs inside the app.
const lineBuf = new Map<string, string>();
// The ticket is a bridge-only preview fixture: seedBoard() is Conduit's own seed and must
// not gain one.
const previewSeed = seedBoard();
let mockBoard: BoardData = {
  ...previewSeed,
  cards: previewSeed.cards.map((c) =>
    c.id === 'seed-f9'
      ? { ...c, ticket: { key: 'CON-12', source: 'Local', status: 'Building' } }
      : c,
  ),
};
// Preview-only spec store (cardId → markdown) so the board's "Open spec" + has-spec
// indicator work without a real host.
const mockSpecs = new Map<string, string>();
let mockArch: ArchDoc = seedArchitecture('nextjs-portfolio');

// Preview-only agent PROPOSALS (N1) so the banner + diff + accept/reject flow is
// demonstrable without a real agent. `undefined` = not built yet (seed on first request);
// `null` = explicitly cleared.
let mockBoardProposal: BoardData | null | undefined;
let mockArchProposal: ArchDoc | null | undefined;

/** A demo board proposal: moved + edited + added at once, so the banner shows all three. */
function buildBoardProposal(): BoardData {
  const cards = mockBoard.cards.map((c) => ({ ...c }));
  if (cards[0]) cards[0] = { ...cards[0], stage: 'building' };
  const wishIdx = cards.findIndex((c) => c.stage === 'wishlist');
  if (wishIdx >= 0) cards[wishIdx] = { ...cards[wishIdx], notes: 'Agent: scoped + ready to plan.' };
  cards.push({
    id: 'card-proposed-demo',
    title: 'Proposed: telemetry opt-in',
    notes: 'Suggested by the overnight agent.',
    stage: 'wishlist',
  });
  return { ...mockBoard, cards };
}

/** A demo architecture proposal: renames the root, edits a node, and adds a node. */
function buildArchProposal(): ArchDoc {
  const root = mockArch.graphs[mockArch.rootGraph];
  if (!root) return mockArch;
  const nodes = root.nodes.map((n) => ({ ...n }));
  if (nodes[0]) nodes[0] = { ...nodes[0], description: 'Agent: holds no source of truth.' };
  nodes.push({
    id: 'node-proposed-demo',
    title: 'Proposed: Telemetry',
    subtitle: 'opt-in metrics',
    kind: 'service' as const,
    x: 620,
    y: 180,
  });
  return {
    ...mockArch,
    graphs: {
      ...mockArch.graphs,
      [root.id]: { ...root, title: `${root.title} (proposed)`, nodes },
    },
  };
}

function currentBoardProposal(): BoardData | null {
  if (mockBoardProposal === undefined) mockBoardProposal = buildBoardProposal();
  return mockBoardProposal;
}

function currentArchProposal(): ArchDoc | null {
  if (mockArchProposal === undefined) mockArchProposal = buildArchProposal();
  return mockArchProposal;
}
// Preview-only pipeline config + transition queue (G4/N3) so the Pipeline panel,
// on-move skill surfacing, and queue-depth badge work in the preview.
let mockPipeline: PipelineConfig = emptyPipelineConfig();
// Alternates each manual `updateCheck` between up-to-date and a full update flow so both
// outcomes are demonstrable. Starts up-to-date (the common real case).
let mockUpdateFlips = 0;
const MOCK_NOW = Date.now();
let mockQueue: PipelineQueue = {
  version: 1,
  entries: [
    buildQueueEntry(
      { id: 'card-f3', title: 'Go-to-definition' },
      'planning',
      'building',
      'writing-plans',
      MOCK_NOW - 120_000,
      'q-demo-1',
    ),
    buildQueueEntry(
      { id: 'card-f1', title: 'Tab bar' },
      'wishlist',
      'planning',
      'feature-spec',
      MOCK_NOW - 60_000,
      'q-demo-2',
    ),
    buildQueueEntry(
      { id: 'card-n3', title: 'Orchestration status' },
      'planning',
      'building',
      'writing-plans',
      MOCK_NOW - 5_000,
      'q-demo-3',
    ),
  ],
};

// Preview-only directory store for Explorer file-tree mutations (L2): absolute dir path →
// its entries. Seeded lazily from `mockDir`; create/rename/delete mutate this map so the
// inline-edit UX round-trips without a real fs.
const mockDirs = new Map<string, DirEntryDTO[]>();
const dirOf = (p: string) => p.replace(/[\\/]+$/, '').replace(/[\\/][^\\/]+$/, '');
const nameOf = (p: string) =>
  p
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .pop() ?? p;
const sortDir = (e: DirEntryDTO[]) =>
  [...e].sort((a, b) =>
    a.kind !== b.kind
      ? a.kind === 'dir'
        ? -1
        : 1
      : a.name.toLowerCase().localeCompare(b.name.toLowerCase()),
  );

function mockDirEntries(p: string): DirEntryDTO[] {
  const existing = mockDirs.get(p);
  if (existing) return existing;
  const seeded = sortDir(mockDir.map((e) => ({ ...e })));
  mockDirs.set(p, seeded);
  return seeded;
}

/** In-memory analogue of src/fs-mutations against the preview dir store. */
function mockMutate(req: FsMutationRequest): MutationResult {
  const target = req.op === 'rename' ? req.to : req.path;
  const parent = dirOf(target);
  const entries = mockDirEntries(parent);
  if (req.op === 'createFile' || req.op === 'createDir') {
    const name = nameOf(target);
    if (entries.some((e) => e.name.toLowerCase() === name.toLowerCase())) {
      return { ok: false, error: 'A file or folder with that name already exists.' };
    }
    mockDirs.set(
      parent,
      sortDir([...entries, { name, kind: req.op === 'createDir' ? 'dir' : 'file' }]),
    );
    return { ok: true, path: target };
  }
  if (req.op === 'rename') {
    const fromName = nameOf(req.from);
    const toName = nameOf(req.to);
    const node = entries.find((e) => e.name === fromName);
    if (!node) return { ok: false, error: 'Source no longer exists.' };
    if (entries.some((e) => e.name.toLowerCase() === toName.toLowerCase() && e.name !== fromName)) {
      return { ok: false, error: 'A file or folder with that name already exists.' };
    }
    mockDirs.set(
      parent,
      sortDir(entries.map((e) => (e.name === fromName ? { ...e, name: toName } : e))),
    );
    return { ok: true, path: req.to };
  }
  // remove / removePermanent
  const name = nameOf(target);
  mockDirs.set(
    parent,
    entries.filter((e) => e.name !== name),
  );
  return { ok: true, path: target };
}

// Flat ordered session list (global manual order), a mutable copy so the preview can drop
// sessions on `kill` and re-emit, mirroring the host's kill → remove → re-broadcast.
const allMockSessions = [...mockSessions];
let mockOrder = allMockSessions.map((s) => s.id);

function mockState() {
  const byId = new Map(allMockSessions.map((s) => [s.id, s]));
  const sessions = mockOrder
    .map((id) => byId.get(id))
    .filter((s): s is NonNullable<typeof s> => !!s);
  return {
    type: 'state' as const,
    agents: mockAgents,
    sessions,
    sessionsLoaded: true,
    projects: mockProjects,
    repos: mockRepos,
    launchers: mockAgents.map((a) => ({
      id: a.id,
      kind: a.id.startsWith('shell:') ? ('shell' as const) : ('config' as const),
      uses: 0,
    })),
    settings: DEFAULT_SETTINGS,
    about: {
      version: '0.1.0',
      author: 'Nima Karami',
      repoUrl: 'https://github.com/nima-karami/conduit',
      electronVersion: '42.x',
      nodeVersion: '22.x',
      chromeVersion: '130.x',
      isDev: false,
      e2e: false,
    },
    // Preview is a single fake window; a stable id so the move picker excludes "itself".
    windowId: 1,
  };
}

// Preview-only content-search deps: an in-memory fs over `mockSearchCorpus` so the bridge
// runs the REAL pure search core (toggles work without a host). Tree derived from corpus paths.
const MOCK_SEARCH_ROOT = 'G:/awby/projects/nextjs-portfolio';
function mockContentSearchDeps(): ContentSearchDeps {
  const dirs = new Map<string, Map<string, 'dir' | 'file'>>();
  const ensure = (abs: string) => {
    let m = dirs.get(abs);
    if (!m) {
      m = new Map();
      dirs.set(abs, m);
    }
    return m;
  };
  ensure(MOCK_SEARCH_ROOT);
  for (const rel of Object.keys(mockSearchCorpus)) {
    const parts = rel.split('/');
    let cur = MOCK_SEARCH_ROOT;
    for (let i = 0; i < parts.length; i++) {
      const name = parts[i];
      const isFile = i === parts.length - 1;
      ensure(cur).set(name, isFile ? 'file' : 'dir');
      cur = `${cur}/${name}`;
    }
  }
  const dirent = (name: string, kind: 'dir' | 'file'): Dirent => ({
    name,
    isDirectory: () => kind === 'dir',
    isFile: () => kind === 'file',
  });
  return {
    readdir: (p) => {
      const m = dirs.get(p.replace(/\/+$/, ''));
      if (!m) throw new Error(`ENOENT ${p}`);
      return [...m.entries()].map(([name, kind]) => dirent(name, kind));
    },
    readFile: (p) => {
      const rel = p.replace(`${MOCK_SEARCH_ROOT}/`, '');
      const content = mockSearchCorpus[rel];
      if (content === undefined) throw new Error(`ENOENT ${p}`);
      const bytes = [...new TextEncoder().encode(content)] as number[] & {
        toString(enc: 'utf8'): string;
      };
      bytes.toString = ((enc: string) => (enc === 'utf8' ? content : '')) as typeof bytes.toString;
      return bytes;
    },
    now: () => Date.now(),
  };
}

// Preview-only note store: the browser shell has no host, and a Review with permanently disabled
// note controls would misrepresent the surface (see the fake-shell note in CLAUDE.md).
const previewNotesByRoot = new Map<string, ReviewNote[]>();
const previewNotes = (root: string): ReviewNote[] => previewNotesByRoot.get(root) ?? [];

// Preview-only schedule store: the browser shell has no host, and a dialog whose Arm button
// did nothing would misrepresent the surface (see the fake-shell note in CLAUDE.md).
const previewSchedules: TimedMessage[] = [];
const emitTimerState = () =>
  setTimeout(
    () => emit({ type: 'timer:state', schedules: [...previewSchedules], offer: null }),
    15,
  );

function mockHost(msg: WebviewToHost) {
  if (msg.type === 'ready') {
    setTimeout(() => {
      emit(mockState());
      emit({ type: 'server:state', state: { state: 'connected' } });
      // Opens the mark controls' load gate in the preview shell (§4: they stay disabled until the
      // first review:marks arrives).
      emit({ type: 'review:marks', repos: [] });
      emit({ type: 'timer:state', schedules: [], offer: null });
      // The preview has no agents, so messaging is on and empty: the Messages tab's first run.
      emit({
        type: 'mcp:state',
        state: {
          enabled: true,
          storeError: null,
          native: {},
          nativeImpact: null,
          loading: false,
          sessions: {},
          threads: [],
          attention: [],
          youUnread: 0,
          youUrgent: 0,
          youUnreadByThread: [],
          switchable: [],
          notConnected: {},
          awaitingApproval: [],
          waitingAsks: 0,
          policy: emptyPolicyUi(),
          requests: {
            open: [],
            ended: [],
            presence: {
              state: 'here',
              since: new Date().toISOString(),
              until: null,
              lastAway: null,
            },
          },
        },
      });
    }, 20);
    return;
  }
  if (
    msg.type === 'server:retry' ||
    msg.type === 'server:restartService' ||
    msg.type === 'server:stopAllAndContinue' ||
    msg.type === 'server:restartAgentsToUpdate'
  ) {
    emit({ type: 'server:state', state: { state: 'connected' } });
    return;
  }
  if (
    msg.type === 'session:retryLaunch' ||
    msg.type === 'session:resolveConversationResume' ||
    msg.type === 'session:discardLaunch' ||
    msg.type === 'app:quitAndStopAgents'
  )
    return;
  if (msg.type === 'mcp:thread:get') {
    setTimeout(() => emit({ type: 'mcp:thread', requestId: msg.requestId, thread: null }), 5);
    return;
  }
  if (msg.type === 'mcp:compose') {
    setTimeout(
      () =>
        emit({
          type: 'mcp:sent',
          requestId: msg.requestId,
          result: {
            ok: true,
            value: {
              message_id: 'm_preview',
              thread_id: msg.threadId ?? 't_preview',
              recipients: msg.to.map((handle) => ({ handle, status: 'queued' as const })),
            },
          },
        }),
      5,
    );
    return;
  }
  if (msg.type === 'mcp:attachment:get') {
    setTimeout(
      () =>
        emit({
          type: 'mcp:attachment',
          requestId: msg.requestId,
          result: { ok: false, error: 'not_found' },
        }),
      5,
    );
    return;
  }
  if (msg.type === 'searchFiles') {
    setTimeout(() => emit({ type: 'searchResults', root: msg.root, results: mockSearch }), 15);
    return;
  }
  if (msg.type === 'contentSearch') {
    const r = searchContent(MOCK_SEARCH_ROOT, msg.query, mockContentSearchDeps());
    setTimeout(
      () =>
        emit({
          type: 'contentSearchResults',
          requestId: msg.requestId,
          root: msg.root,
          results: r.files,
          truncated: r.truncated,
          error: r.error,
        }),
      15,
    );
    return;
  }
  if (msg.type === 'requestBoard') {
    setTimeout(() => {
      emit({ type: 'board', path: msg.path, board: mockBoard });
      emit({ type: 'specsList', path: msg.path, cardIds: [...mockSpecs.keys()] });
      emit({ type: 'proposal', path: msg.path, kind: 'board', proposed: currentBoardProposal() });
      emit({ type: 'pipelineQueue', path: msg.path, summary: summarizeQueue(mockQueue.entries) });
    }, 15);
    return;
  }
  if (msg.type === 'requestSpec') {
    const content = mockSpecs.get(msg.cardId);
    setTimeout(
      () =>
        emit({
          type: 'spec',
          path: msg.path,
          cardId: msg.cardId,
          content: content ?? '',
          exists: content !== undefined,
        }),
      15,
    );
    return;
  }
  if (msg.type === 'saveSpec') {
    mockSpecs.set(msg.cardId, msg.content);
    setTimeout(
      () => emit({ type: 'specsList', path: msg.path, cardIds: [...mockSpecs.keys()] }),
      5,
    );
    return;
  }
  if (msg.type === 'indexProject') {
    setTimeout(
      () =>
        emit({
          type: 'projectFiles',
          root: msg.root,
          files: [],
          seq: 0,
          total: 0,
          done: true,
          skipped: 0,
          capped: 0,
        }),
      15,
    );
    return;
  }
  if (msg.type === 'updateBoard') {
    mockBoard = msg.board;
    return;
  }
  if (msg.type === 'requestArchitecture') {
    setTimeout(() => {
      emit({ type: 'architecture', path: msg.path, doc: mockArch });
      emit({
        type: 'proposal',
        path: msg.path,
        kind: 'architecture',
        proposed: currentArchProposal(),
      });
    }, 15);
    return;
  }
  if (msg.type === 'requestProposal') {
    setTimeout(() => {
      if (msg.kind === 'board')
        emit({ type: 'proposal', path: msg.path, kind: 'board', proposed: currentBoardProposal() });
      else
        emit({
          type: 'proposal',
          path: msg.path,
          kind: 'architecture',
          proposed: currentArchProposal(),
        });
    }, 10);
    return;
  }
  if (msg.type === 'acceptProposal') {
    setTimeout(() => {
      if (msg.kind === 'board') {
        const proposed = currentBoardProposal();
        if (proposed) mockBoard = proposed;
        mockBoardProposal = null;
        emit({ type: 'board', path: msg.path, board: mockBoard });
        emit({ type: 'proposal', path: msg.path, kind: 'board', proposed: null });
      } else {
        const proposed = currentArchProposal();
        if (proposed) mockArch = proposed;
        mockArchProposal = null;
        emit({ type: 'architecture', path: msg.path, doc: mockArch });
        emit({ type: 'proposal', path: msg.path, kind: 'architecture', proposed: null });
      }
    }, 10);
    return;
  }
  if (msg.type === 'rejectProposal') {
    setTimeout(() => {
      if (msg.kind === 'board') {
        mockBoardProposal = null;
        emit({ type: 'proposal', path: msg.path, kind: 'board', proposed: null });
      } else {
        mockArchProposal = null;
        emit({ type: 'proposal', path: msg.path, kind: 'architecture', proposed: null });
      }
    }, 10);
    return;
  }
  if (msg.type === 'updateArchitecture') {
    mockArch = msg.doc;
    return;
  }
  if (msg.type === 'requestPipeline') {
    setTimeout(() => emit({ type: 'pipeline', path: msg.path, config: mockPipeline }), 15);
    return;
  }
  if (msg.type === 'updatePipeline') {
    mockPipeline = msg.config;
    return;
  }
  if (msg.type === 'queueTransition') {
    mockQueue = appendQueueEntry(
      mockQueue,
      buildQueueEntry({ id: msg.cardId, title: msg.cardTitle }, msg.from, msg.to, msg.skill),
    );
    setTimeout(
      () =>
        emit({ type: 'pipelineQueue', path: msg.path, summary: summarizeQueue(mockQueue.entries) }),
      5,
    );
    return;
  }
  if (
    msg.type === 'updateSettings' ||
    msg.type === 'updateServerSettings' ||
    msg.type === 'term:facts' ||
    msg.type === 'revealInExplorer' ||
    msg.type === 'openExternalPath' ||
    msg.type === 'openWith' ||
    msg.type === 'duplicate' ||
    msg.type === 'log' ||
    msg.type === 'revealLogs' ||
    msg.type === 'win:new' ||
    msg.type === 'session:move' ||
    msg.type === 'session:dragEnd'
  ) {
    return; // no-op in preview
  }
  if (msg.type === 'getReleaseNotes') {
    emit({ type: 'releaseNotes', version: '0.1.0', notes: null, showToast: false });
    return;
  }
  if (msg.type === 'releaseNotesShown') return;
  if (msg.type === 'updateRelaunch') {
    return; // no-op in preview (the real host quits and installs)
  }
  if (msg.type === 'updateCheck') {
    // Preview analogue of the host's auto-update lifecycle (electron/updater.ts), which only
    // runs in a packaged build. Alternates per check between up-to-date and a full
    // checking → available → downloading → ready flow so both outcomes are visible.
    const flip = mockUpdateFlips++;
    emit({ type: 'updateStatus', status: 'checking' });
    if (flip % 2 === 0) {
      setTimeout(() => emit({ type: 'updateStatus', status: 'up-to-date' }), 700);
      return;
    }
    const v = '0.2.0';
    setTimeout(() => {
      emit({ type: 'updateStatus', status: 'available', version: v });
      let pct = 0;
      const tick = setInterval(() => {
        pct += 20;
        if (pct >= 100) {
          clearInterval(tick);
          emit({ type: 'updateStatus', status: 'ready', version: v });
        } else {
          emit({ type: 'updateStatus', status: 'downloading', version: v, percent: pct });
        }
      }, 500);
    }, 700);
    return;
  }
  if (msg.type === 'kill') {
    // Closing every session emits an empty list so the app falls back to the start state (J3).
    const i = allMockSessions.findIndex((s) => s.id === msg.id);
    if (i >= 0) allMockSessions.splice(i, 1);
    mockOrder = mockOrder.filter((id) => id !== msg.id);
    setTimeout(() => emit(mockState()), 10);
    return;
  }
  if (msg.type === 'openRepo') {
    // Append a running session for the repo; carry the cardId so the new session links back
    // to its originating board card and shows as a row there immediately.
    const id = `sess-${Date.now().toString(36)}`;
    // Mirror the host's SessionManager.create default: folder basename only, no suffix.
    const name =
      msg.path
        .replace(/[\\/]+$/, '')
        .split(/[\\/]/)
        .pop() || msg.path;
    const ts = Date.now();
    allMockSessions.push({
      id,
      name,
      agentId: msg.agentId,
      home: msg.path,
      roots: msg.roots ?? [],
      ...(msg.projectId ? { projectId: msg.projectId } : {}),
      status: 'running',
      createdAt: ts,
      lastActiveAt: ts,
      ...(msg.cardId ? { cardId: msg.cardId } : {}),
    });
    mockOrder = [...mockOrder, id];
    const { requestId } = msg;
    setTimeout(() => {
      emit(mockState());
      if (requestId !== undefined) {
        emit({ type: 'openRepo:result', requestId, sessionId: id, droppedRoots: [] });
      }
    }, 10);
    return;
  }
  if (msg.type === 'folder:pick') {
    const { requestId } = msg;
    setTimeout(() => emit({ type: 'folder:picked', requestId, path: null }), 10);
    return;
  }
  if (msg.type === 'session:locateFolder') {
    const { requestId } = msg;
    setTimeout(
      () => emit({ type: 'session:locateResult', requestId, ok: false, reason: 'cancelled' }),
      10,
    );
    return;
  }
  if (msg.type === 'folder:probe') {
    const { requestId } = msg;
    const results = msg.paths.map((path) => ({ path, exists: true }));
    setTimeout(() => emit({ type: 'folder:probeResult', requestId, results }), 10);
    return;
  }
  if (msg.type === 'launch:preview') {
    const { requestId, home } = msg;
    const def = mockAgents.find((a) => a.id === msg.agentId) ?? mockAgents[0];
    const { args, skippedAddDirRoots } = launchArgsFor(def, msg.roots, {
      platform: 'win32',
      resolvedCommand: def.command,
    });
    const spec = { command: def.command, args };
    setTimeout(
      () =>
        emit({
          type: 'launch:previewResult',
          requestId,
          cwd: home,
          ...spec,
          display: formatCommandLine(spec, 'win32'),
          skippedAddDirRoots,
        }),
      10,
    );
    return;
  }
  if (msg.type === 'launcher:addCustom') {
    const { requestId } = msg;
    setTimeout(
      () => emit({ type: 'launcher:added', requestId, error: 'Not available in preview' }),
      10,
    );
    return;
  }
  if (msg.type === 'visible') {
    // The host answers every `visible` with a full repoDelta per id; the first repo carries the
    // mock change list.
    for (const id of msg.ids) {
      const session = allMockSessions.find((s) => s.id === id);
      if (!session) continue;
      const repos = session.repos?.length ? session.repos.map((r) => r.root) : [session.home];
      setTimeout(
        () =>
          emit({
            type: 'repoDelta',
            sessionId: id,
            full: true,
            repos: Object.fromEntries(
              repos.map((root, i) => [
                root,
                { changes: i === 0 ? mockChanges : [], lines: true, refreshedAt: Date.now() },
              ]),
            ),
          }),
        20,
      );
    }
    return;
  }
  if (msg.type === 'reorderSessions') {
    const known = msg.order.filter((id) => mockOrder.includes(id));
    mockOrder = [...known, ...mockOrder.filter((id) => !known.includes(id))];
    setTimeout(() => emit(mockState()), 10);
    return;
  }
  if (msg.type === 'readDir') {
    setTimeout(
      () => emit({ type: 'dirEntries', path: msg.path, entries: mockDirEntries(msg.path) }),
      15,
    );
    return;
  }
  if (msg.type === 'readFile') {
    const isMd = msg.path.endsWith('.md');
    setTimeout(
      () =>
        emit({
          type: 'fileContent',
          doc: {
            path: msg.path,
            content: isMd ? mockMarkdown : mockFileText,
            language: isMd ? 'markdown' : 'typescript',
            truncated: false,
            binary: false,
          },
        }),
      15,
    );
    return;
  }
  if (msg.type === 'md:image') {
    // Preview has no host filesystem, so a local markdown image can't be served — reply with an
    // error so MarkdownImage shows its broken-image affordance instead of loading forever.
    setTimeout(
      () =>
        emit({
          type: 'md:imageResult',
          requestId: msg.requestId,
          error: 'No host: images unavailable in the browser preview.',
        }),
      15,
    );
    return;
  }
  if (msg.type === 'git:blame') {
    // Preview (no host git): reply with no blame lines so the lens simply shows nothing, instead
    // of the toggle silently no-op'ing with a request that never gets an answer.
    setTimeout(
      () => emit({ type: 'git:blameResult', sessionId: msg.sessionId, path: msg.path, lines: [] }),
      15,
    );
    return;
  }
  if (msg.type === 'git:resolveRange') {
    // Preview (no host git): every quick-pick is unresolvable, so the picker shows only the rows
    // it can build itself instead of waiting on a reply that never comes.
    setTimeout(
      () =>
        emit({
          type: 'git:resolveRangeResult',
          sessionId: msg.sessionId,
          preset: msg.preset,
          requestId: msg.requestId,
          error: 'No repository',
        }),
      15,
    );
    return;
  }
  if (msg.type === 'review:setMark') {
    // Preview (no host store): echo the write back so the checkbox still answers the click.
    setTimeout(() => emit({ type: 'review:marks', repos: [{ root: msg.root, marks: [] }] }), 15);
    return;
  }
  if (msg.type === 'review:loadNotes') {
    setTimeout(
      () => emit({ type: 'review:notes', root: msg.root, notes: previewNotes(msg.root) }),
      15,
    );
    return;
  }
  if (msg.type === 'review:setNotes') {
    const next = applyNotePatch(previewNotes(msg.root), msg.patch);
    previewNotesByRoot.set(msg.root, next);
    setTimeout(() => emit({ type: 'review:notes', root: msg.root, notes: next }), 15);
    return;
  }
  if (msg.type === 'timer:set') {
    const built = buildSchedule(msg.schedule, Date.now(), { id: msg.schedule.id });
    if (!built.ok) {
      setTimeout(() => emit({ type: 'timer:error', message: built.error }), 15);
      return;
    }
    const i = previewSchedules.findIndex((s) => s.id === built.schedule.id);
    if (i >= 0) previewSchedules[i] = built.schedule;
    else previewSchedules.push(built.schedule);
    emitTimerState();
    return;
  }
  if (msg.type === 'timer:setSessionAutoResume') {
    const session = allMockSessions.find((s) => s.id === msg.sessionId);
    if (session) {
      session.autoResume = msg.mode;
      emit(mockState());
    }
    return;
  }
  if (msg.type === 'timer:cancel') {
    const i = previewSchedules.findIndex((s) => s.id === msg.id);
    if (i >= 0) previewSchedules.splice(i, 1);
    emitTimerState();
    return;
  }
  if (msg.type === 'timer:renew') {
    const i = previewSchedules.findIndex((s) => s.id === msg.id);
    const next = i >= 0 ? renewSchedule(previewSchedules[i], Date.now()) : null;
    if (next) previewSchedules[i] = next;
    emitTimerState();
    return;
  }
  if (
    msg.type === 'timer:sendNow' ||
    msg.type === 'timer:sendOnce' ||
    msg.type === 'timer:offer' ||
    msg.type === 'timer:test'
  ) {
    // No PTY in the preview shell, so there is nothing to deliver into and no detector running.
    emitTimerState();
    return;
  }
  if (msg.type === 'git:headBlob') {
    // Preview (no host git): answer with notRepo so the editor settles on `none` — no markers,
    // no error — instead of sitting in `loading` forever.
    setTimeout(
      () =>
        emit({
          type: 'git:headBlobResult',
          requestId: msg.requestId,
          path: msg.path,
          headSha: null,
          text: null,
          reason: 'notRepo',
        }),
      15,
    );
    return;
  }
  if (msg.type === 'git:history') {
    // Preview (no host): reply with an empty history so the graph view shows its neutral
    // "no history" state instead of spinning forever. The real graph needs a git repo.
    setTimeout(
      () =>
        emit({
          type: 'git:historyResult',
          sessionId: msg.sessionId,
          commits: [],
          layout: { rows: [], edges: [], laneCount: 0 },
          hasMore: false,
          state: 'empty',
        }),
      15,
    );
    return;
  }
  if (msg.type === 'git:commitDiff') {
    // Preview (no host git): answer through the error channel so the Review pane shows its
    // error state + Retry instead of loading forever — mirrors git:history above.
    setTimeout(
      () =>
        emit({
          type: 'git:commitDiffResult',
          sessionId: msg.sessionId,
          sha: msg.sha,
          files: [],
          error: 'Commit diffs need a real repository (preview shell)',
          requestId: msg.requestId,
          ...(msg.root ? { root: msg.root } : {}),
        }),
      15,
    );
    return;
  }
  if (msg.type === 'readDiff') {
    const { head, work } = mockDiffFor(msg.path, msg);
    setTimeout(
      () =>
        emit({
          type: 'fileDiff',
          doc: { path: msg.path, head, work, binary: false },
          // Echoed like the host does, or a scoped Review's cache lookup would never hit.
          ...(msg.base ? { base: msg.base } : {}),
          ...(msg.side ? { side: msg.side } : {}),
        }),
      15,
    );
    return;
  }
  if (msg.type === 'term:start') {
    const id = msg.sessionId;
    lineBuf.set(id, '');
    setTimeout(() => {
      emit({
        type: 'term:data',
        sessionId: id,
        data:
          '\x1b[38;5;209m✷ Claude Code\x1b[0m \x1b[2m(preview — fake shell)\x1b[0m\r\n' +
          '\x1b[2mType something and press Enter. In the app this is a real PTY.\x1b[0m\r\n\r\n' +
          '\x1b[38;5;209m❯\x1b[0m ',
      });
    }, 60);
  } else if (msg.type === 'term:input') {
    const id = msg.sessionId;
    const ch = msg.data;
    if (ch === '\r') {
      const cmd = (lineBuf.get(id) ?? '').trim();
      lineBuf.set(id, '');
      const out = cmd ? `\r\n\x1b[2myou typed:\x1b[0m ${cmd}\r\n` : '\r\n';
      emit({ type: 'term:data', sessionId: id, data: `${out}\x1b[38;5;209m❯\x1b[0m ` });
    } else if (ch === '\x7f') {
      const cur = lineBuf.get(id) ?? '';
      lineBuf.set(id, cur.slice(0, -1));
      emit({ type: 'term:data', sessionId: id, data: '\b \b' });
    } else {
      lineBuf.set(id, (lineBuf.get(id) ?? '') + ch);
      emit({ type: 'term:data', sessionId: id, data: ch });
    }
  }
}
