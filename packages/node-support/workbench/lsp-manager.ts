// Every language server, every synced doc, every client, and the lifecycle between them.
// Process-facing collaborators are injected so the whole state machine unit-tests with a fake
// server and a fake clock. Rules: docs/specs/archive/2026-09-22-language-server-go.md §2–§3,
// docs/plans/2026-09-22-language-server-go.plan.md "lsp-manager" invariants, ADR 0006.
import { randomUUID } from 'node:crypto';
import { posix, win32 } from 'node:path';
import type { HostPlatform, ResolvedServer } from '@conduit/workspace/lsp-binary';
import {
  type LspCalls,
  type LspCallType,
  type LspMessage,
  type LspOp,
  type LspReply,
  type LspResult,
  type LspServerState,
  type LspServerStatus,
  type LspTrustChoice,
  type LspTrustPrompt,
  type LspTrustState,
  parseLspEnvelope,
} from '@conduit/workspace/lsp-protocol';
import {
  type LanguageServerSpec,
  languageInfo,
  primaryLanguageId,
  type ServerWeight,
  serverSpecFor,
} from '@conduit/workspace/lsp-registry';
import { toHover, toLocations, toNavTree } from './lsp-convert';
import {
  DORMANT_MS,
  isDormant,
  isEvictable,
  planEvictions,
  type ResidencyServer,
} from './lsp-residency';
import { nextRestart } from './lsp-restart-budget';
import {
  isEscapedRoot,
  isWithin,
  type RootResolution,
  type ServerRoot,
  serverKeyFor,
  toLexicalPath,
} from './lsp-root';
import type { LspLog, LspServerHandle } from './lsp-server';
import { LspRequestError } from './lsp-server';
import { pathToFileUri } from './lsp-uri';
import type { LspWatcherHandle, WatchedChange } from './lsp-watcher';
import {
  addTrusted,
  addTrustedLink,
  isTrusted,
  isTrustedAt,
  parentFolder,
  removeTrusted,
  sameFolder,
  type TrustStore,
  trustedFolders,
} from './workspace-trust';

export interface LspManagerDeps {
  registry: readonly LanguageServerSpec[];
  platform: HostPlatform;
  workspaceRoots(): string[];
  /** Engine clients run separate processes. Even a hover on another file can quote an unsaved buffer. */
  documentIdentity?(path: string): string;
  realRoot?(path: string): string | null;
  person?(id: number): string | undefined;
  canPrompt?(id: number): boolean;
  canUse?(id: number, file: string, root: string): boolean;
  resolveBinary(
    spec: LanguageServerSpec,
    active: () => boolean,
    id?: number,
  ): Promise<ResolvedServer | null>;
  resolveRoot(path: string, spec: LanguageServerSpec, id?: number): Promise<RootResolution>;
  startServer(o: {
    id?: number;
    spec: LanguageServerSpec;
    resolved: ResolvedServer;
    root: string;
  }): LspServerHandle;
  watchRoot(
    root: string,
    spec: LanguageServerSpec,
    onChanges: (c: WatchedChange[]) => void,
    onMarker: () => void,
    /** The root vanished or its watch failed: the handle is dead, and the next launch re-arms. */
    onGone: () => void,
  ): LspWatcherHandle;
  /** null if > 2 MB, unreadable, or not a regular file. */
  readTarget(path: string, clientId?: number): Promise<string | null>;
  broadcastStatus(s: LspServerStatus, recipient?: number): void;
  log: LspLog;
  /** The Workspace Trust store — `set` persists it (userData, never a repo). */
  trustStore: { get(): TrustStore; set(s: TrustStore): void };
  broadcastTrust(state: LspTrustState): void;
  /** Never offered as a "Trust Parent Folder" target (workspace-trust.ts parentFolder). */
  homeDir: string;
}

export const IDLE_GRACE_MS = 60_000;
export const ABSENT_TTL_MS = 30_000;
export const NAV_TIMEOUT_MS = 10_000;
export const NAV_LOADING_TIMEOUT_MS = 90_000;
export const HOVER_TIMEOUT_MS = 3_000;
export const SYMBOLS_TIMEOUT_MS = 5_000;
export const INIT_WAIT_SHORT_MS = 3_000;
export const ORIGIN_LRU_MAX = 2_000;
export const TARGETS_MAX = 200;
/** How long a launch waits for an evicted server's process to be gone before spawning anyway. */
export const EVICT_EXIT_WAIT_MS = 2_000;
const TARGET_BYTES_MAX = 16 * 1024 * 1024;

const SCOPE = 'lsp';

type ClientKey = string;
const clientId = (key: ClientKey) => Number(key.slice(0, key.indexOf(':')));

interface DocEntry {
  key: string;
  client?: ClientKey;
  identity?: string;
  path: string;
  spec: LanguageServerSpec;
  /** The doc's own id (`c` for a header clangd serves as `cpp`); didOpen carries it. */
  languageId: string;
  text: string;
  lspVersion: number;
  serverKey: string | null;
  /** No server because its module's folder resolves outside the workspace (lsp-root). */
  escapesWorkspace: boolean;
  clients: Map<ClientKey, { refs: number; version: number; text: string }>;
}

interface ServerRecord {
  limited?: boolean;
  client?: ClientKey;
  publicKey: string;
  key: string;
  spec: LanguageServerSpec;
  realRoot: string;
  lexicalRoot: string;
  /** The folder a Workspace Trust decision is asked about (the writeRoot holding the root). */
  workspaceRoot: string;
  realWorkspace: string;
  adHoc: boolean;
  state: LspServerState;
  progress: string | undefined;
  handle: LspServerHandle | null;
  /** A stopped process that has not exited yet: it still counts toward the residency caps. */
  lingering: LspServerHandle | null;
  /** `initialized` resolved AND the didOpen replay has been sent. */
  live: boolean;
  /** Set by every host-initiated stop so its exit is never read as a crash (spec §2.2). */
  stopping: boolean;
  /** Bumped per launch; callbacks from an older process are ignored. */
  generation: number;
  restartHistory: number[];
  restartTimer: ReturnType<typeof setTimeout> | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
  watcher: LspWatcherHandle | null;
  waiters: Set<() => void>;
  /** Residency bookkeeping (spec 2026-10-08-language-coverage §2.6), kept by refreshResidency. */
  visible: boolean;
  hiddenSince: number;
  lastActivity: number;
  dormantTimer: ReturnType<typeof setTimeout> | null;
}

type LaunchReason = 'visible' | 'request' | 'trust';

const NAV_OPS: ReadonlySet<LspOp> = new Set([
  'definition',
  'typeDefinition',
  'implementation',
  'references',
]);

const LSP_METHOD: Record<LspOp, string> = {
  definition: 'textDocument/definition',
  typeDefinition: 'textDocument/typeDefinition',
  implementation: 'textDocument/implementation',
  references: 'textDocument/references',
  hover: 'textDocument/hover',
  documentSymbol: 'textDocument/documentSymbol',
};

function failureFor(type: unknown): LspResult<LspCallType> {
  switch (type) {
    case 'lsp:open':
      return { serverKey: null, state: 'no-root' };
    case 'lsp:request':
      return { kind: 'unavailable', reason: 'server-error' };
    case 'lsp:statusSnapshot':
      return { servers: [], languages: [] };
    default:
      return { ok: false };
  }
}

const EMPTY: LspReply = { kind: 'empty', adHocRoot: false };
/** Abort reason a trust revoke gives the requests it cuts off. */
const RESTRICTED = 'restricted';

function abortedReply(signal: AbortSignal): LspReply {
  return signal.reason === RESTRICTED ? { kind: 'unavailable', reason: 'restricted' } : EMPTY;
}

export class LspManager {
  private readonly writers = new Map<string, DocEntry>();
  private scoped(client: ClientKey | undefined, key: string) {
    return client && this.deps.documentIdentity ? JSON.stringify([client, key]) : key;
  }
  private readonly docs = new Map<string, DocEntry>();
  private readonly servers = new Map<string, ServerRecord>();
  private readonly chains = new Map<string, Promise<unknown>>();
  private readonly currentEpoch = new Map<number, string>();
  private readonly retired = new Set<ClientKey>();
  private readonly gone = new Set<number>();
  private readonly pending = new Map<string, AbortController>();
  /** The server each in-flight request is bound to, so a revoke can answer them first. */
  private readonly inFlight = new Map<AbortController, string>();
  private readonly originLru = new Map<string, string>();
  /** By primary language id. */
  private readonly absentUntil = new Map<string, number>();
  /** By primary language id: a wake or relaunch doesn't re-probe (spec 2026-10-08-language-coverage §2.5). */
  private readonly resolved = new Map<string, ResolvedServer>();
  /** Pending trust questions by folder, oldest first; the first is the one shown. */
  private readonly prompts = new Map<string, LspTrustPrompt>();
  /** Folders the user answered "Don't Trust" this app session. */
  private readonly denied = new Set<string>();
  /** The paths each client shows; a minimized window's count as none. */
  private readonly visibleByClient = new Map<ClientKey, ReadonlySet<string>>();
  private readonly minimized = new Set<number>();
  /** An eviction can wait on a slow process. Only that person's starts should wait behind it. */
  private readonly launchQueues = new Map<string | undefined, Promise<void>>();
  /** Stopped processes of pruned records, until they exit; keyed by handle. */
  private readonly orphans = new Map<LspServerHandle, { key: string; weight: ServerWeight }>();
  private softCapLogged = false;
  private disposed = false;

  constructor(private readonly deps: LspManagerDeps) {}

  handle(webContentsId: number, raw: unknown): Promise<LspResult<LspCallType>> {
    const env = parseLspEnvelope(raw);
    const rawType = (raw as { msg?: { type?: unknown } } | null)?.msg?.type;
    if (!env) return Promise.resolve(failureFor(rawType));
    const client = this.admitClient(webContentsId, env.epoch);
    if (client === null || this.disposed) return Promise.resolve(failureFor(env.msg.type));
    return this.dispatch(client, env.msg);
  }

  dropDocument(id: number, path: string) {
    const epoch = this.currentEpoch.get(id);
    if (!epoch) return;
    const client = `${id}:${epoch}`;
    const key = this.scoped(client, path);
    const visible = this.visibleByClient.get(client);
    if (visible?.has(key))
      this.visibleByClient.set(client, new Set([...visible].filter((k) => k !== key)));
    void this.enqueue(path, () => {
      const doc = this.docs.get(key);
      if (doc?.clients.delete(client)) this.afterRefsDropped(doc, true);
    });
  }

  dropWebContents(webContentsId: number): void {
    const epoch = this.currentEpoch.get(webContentsId);
    this.currentEpoch.delete(webContentsId);
    this.minimized.delete(webContentsId);
    if (epoch !== undefined) this.retireClient(`${webContentsId}:${epoch}`);
    // One entry per destroyed webContents replaces every retired epoch it accumulated.
    this.gone.add(webContentsId);
    const prefix = `${webContentsId}:`;
    for (const c of this.retired) if (c.startsWith(prefix)) this.retired.delete(c);
  }

  /** From the host window's minimize/restore — the renderer's own visibilityState is `hidden`
   *  for occluded and e2e windows too (plan 2026-10-08-language-coverage, Spec staleness). */
  setWindowMinimized(webContentsId: number, minimized: boolean): void {
    if (minimized) this.minimized.add(webContentsId);
    else this.minimized.delete(webContentsId);
    this.refreshResidency();
  }

  statuses(): LspServerStatus[] {
    return [...this.servers.values()]
      .filter((r) => r.state !== 'stopped')
      .map((r) => this.statusOf(r));
  }

  killAllSync(): void {
    this.disposed = true;
    for (const ac of this.pending.values()) ac.abort();
    this.pending.clear();
    for (const rec of this.servers.values()) {
      this.clearTimers(rec);
      rec.watcher?.close();
      rec.watcher = null;
      if (rec.handle) {
        rec.stopping = true;
        rec.live = false;
        rec.handle.killSync();
      }
    }
  }

  // ---------- clients (plan finding #2) ----------

  private admitClient(webContentsId: number, epoch: string): ClientKey | null {
    const key = `${webContentsId}:${epoch}`;
    if (this.gone.has(webContentsId) || this.retired.has(key)) return null;
    const current = this.currentEpoch.get(webContentsId);
    if (current !== undefined && current !== epoch)
      this.retireClient(`${webContentsId}:${current}`);
    this.currentEpoch.set(webContentsId, epoch);
    return key;
  }

  private retireClient(client: ClientKey): void {
    this.retired.add(client);
    // A last close may already have detached the documents and armed the idle timer.
    for (const rec of this.servers.values())
      if (rec.client === client && !rec.stopping && !this.hasDocs(rec)) void this.stopRecord(rec);
    this.visibleByClient.delete(client);
    this.refreshResidency();
    for (const [k, ac] of this.pending) if (k.startsWith(`${client}:`)) ac.abort();
    for (const doc of this.docs.values()) {
      if (!doc.clients.has(client)) continue;
      void this.enqueue(doc.path, () => {
        const d = this.docs.get(doc.key);
        if (!d?.clients.delete(client)) return;
        this.afterRefsDropped(d, true);
      });
    }
  }

  private isCurrentClient(client: ClientKey): boolean {
    const separator = client.indexOf(':');
    const id = Number(client.slice(0, separator));
    const epoch = this.currentEpoch.get(id);
    return epoch !== undefined && `${id}:${epoch}` === client;
  }

  // ---------- dispatch ----------

  private dispatch(client: ClientKey, msg: LspMessage): Promise<LspResult<LspCallType>> {
    switch (msg.type) {
      case 'lsp:open':
        return this.enqueue(msg.path, () => this.open(client, msg));
      case 'lsp:change':
        return this.enqueue(msg.path, () => this.change(client, msg));
      case 'lsp:close':
        return this.enqueue(msg.path, () => this.close(client, msg));
      case 'lsp:request':
        return this.request(client, msg);
      case 'lsp:cancel': {
        const ac = this.pending.get(`${client}:${msg.requestId}`);
        ac?.abort();
        return Promise.resolve({ ok: ac !== undefined });
      }
      case 'lsp:statusSnapshot':
        return Promise.resolve({
          servers: [...this.servers.values()]
            .filter((r) => r.state !== 'stopped' && (!r.client || r.client === client))
            .map((r) => {
              const status = r.handle?.serverStatus;
              return {
                ...this.statusOf(r),
                busy: r.handle?.busy ?? false,
                ...(status
                  ? {
                      health: status.health,
                      quiescent: status.quiescent,
                      ...(status.message === undefined ? {} : { statusMessage: status.message }),
                    }
                  : {}),
              };
            }),
          languages: this.deps.registry.map((s) => languageInfo(s, this.deps.platform)),
        });
      case 'lsp:restart':
        this.restartLanguage(msg.languageId);
        return Promise.resolve({ ok: true });
      case 'lsp:trustState':
        return Promise.resolve(this.trustState());
      case 'lsp:trustRequest':
        return Promise.resolve(this.requestTrust(msg.path, msg.languageId));
      case 'lsp:trustAnswer':
        return Promise.resolve({ ok: this.answerTrust(msg.promptId, msg.choice) });
      case 'lsp:trustRevoke':
        this.revokeTrust(msg.path);
        return Promise.resolve({ ok: true });
      case 'lsp:visible':
        this.visibleByClient.set(client, new Set(msg.paths.map((p) => this.scoped(client, p))));
        this.refreshResidency();
        return Promise.resolve({ ok: true });
    }
  }

  // ---------- Workspace Trust (docs/specs/archive/2026-09-23-workspace-trust.md) ----------

  private isRootTrusted(rec: ServerRecord): boolean {
    return this.isFolderTrusted(rec.lexicalRoot);
  }

  /** By its name and by where that leads now: a link must not carry trust to another folder. */
  private isFolderTrusted(folder: string): boolean {
    const store = this.deps.trustStore.get();
    if (!this.deps.realRoot) return isTrusted(store, folder, this.deps.platform);
    const real = this.deps.realRoot(folder);
    return !!real && isTrustedAt(store, folder, real, this.deps.platform);
  }

  /** A server runs by its folder's name, so a link that moved takes it to another folder. */
  private stoppedByMove(rec: ServerRecord): boolean {
    if (this.isRootTrusted(rec)) {
      // The folder is back: no trust question would ever start it again.
      if (rec.state === 'restricted' && !rec.handle) this.setState(rec, 'stopped');
      return false;
    }
    if (!rec.handle) return false;
    // Already on its way out: its trust was removed, and that was an answer.
    if (rec.stopping) return true;
    this.applyTrust();
    // Nobody declined the folder that the link leads to now.
    this.denied.delete(this.folderId(rec.workspaceRoot));
    return true;
  }

  /** Where a folder leads when that isn't itself; null when it leads nowhere. */
  private linkedTo(folder: string): string | undefined | null {
    if (!this.deps.realRoot) return undefined;
    const real = this.deps.realRoot(folder);
    return real && sameFolder(real, folder, this.deps.platform) ? undefined : real;
  }

  private trustState(): LspTrustState {
    return {
      trusted: trustedFolders(this.deps.trustStore.get()),
      prompt: this.prompts.values().next().value ?? null,
    };
  }

  private publishTrust(): void {
    this.deps.broadcastTrust(this.trustState());
  }

  private folderId(folder: string): string {
    return this.deps.platform === 'win32' ? folder.toLowerCase() : folder;
  }

  /** `force` is a user asking (Trust Folder…, Trust Current Folder); without it a folder the user
   *  declined this session is not asked again. */
  private raisePrompt(folder: string, spec: LanguageServerSpec, force: boolean): string | null {
    const id = this.folderId(folder);
    const pending = this.prompts.get(id);
    if (pending) return pending.id;
    if (!force && this.denied.has(id)) return null;
    const real = this.linkedTo(folder);
    if (real === null) return null;
    this.denied.delete(id);
    const prompt: LspTrustPrompt = {
      id: randomUUID(),
      folder,
      ...(real === undefined ? {} : { real }),
      // A link's parent says nothing about the folder it leads to.
      parent:
        real === undefined ? parentFolder(folder, this.deps.platform, this.deps.homeDir) : null,
      languageId: primaryLanguageId(spec),
      displayName: spec.displayName,
      // Trust is per folder, so granting it lets every registry server start there.
      runsTools: this.deps.registry.map((s) => s.runsTools),
    };
    this.prompts.set(id, prompt);
    this.publishTrust();
    return prompt.id;
  }

  /** The renderer can only point at a path; the host decides which folder that asks about, and
   *  refuses anything outside every workspace root. Replies with the id of THAT folder's prompt
   *  (null when it is already trusted), so the renderer focuses the prompt it asked for — not
   *  whichever one happens to be showing. */
  private requestTrust(path: string, languageId: string): LspResult<'lsp:trustRequest'> {
    const spec = serverSpecFor(languageId, this.deps.registry);
    const platform = this.deps.platform;
    const folder = this.deps
      .workspaceRoots()
      .filter((w) => isWithin(path, w, platform))
      .sort((a, b) => b.length - a.length)[0];
    if (!spec || folder === undefined) return { ok: false, promptId: null };
    if (this.isFolderTrusted(folder)) return { ok: true, promptId: null };
    const promptId = this.raisePrompt(folder, spec, true);
    return { ok: promptId !== null, promptId };
  }

  private answerTrust(promptId: string, choice: LspTrustChoice): boolean {
    const entry = [...this.prompts].find(([, p]) => p.id === promptId);
    if (!entry) return false;
    const [id, prompt] = entry;
    // The renderer can't widen the parent bound: no parent was offered, so none is accepted.
    if (choice === 'trustParent' && prompt.parent === null) return false;
    this.prompts.delete(id);
    if (choice === 'deny') {
      this.denied.add(id);
    } else {
      if (this.linkedTo(prompt.folder) !== prompt.real) {
        // Not the folder the question showed any more, so it is a new question.
        const spec = serverSpecFor(prompt.languageId, this.deps.registry);
        if (!spec || this.raisePrompt(prompt.folder, spec, true) === null) this.publishTrust();
        return false;
      }
      const { platform, trustStore } = this.deps;
      const path = choice === 'trustParent' && prompt.parent ? prompt.parent : prompt.folder;
      trustStore.set(
        prompt.real === undefined
          ? addTrusted(trustStore.get(), path, platform)
          : addTrustedLink(trustStore.get(), { path, real: prompt.real }, platform),
      );
    }
    this.publishTrust();
    this.applyTrust();
    return true;
  }

  private revokeTrust(path: string): void {
    this.deps.trustStore.set(removeTrusted(this.deps.trustStore.get(), path, this.deps.platform));
    this.publishTrust();
    this.applyTrust();
  }

  /** Start what became trusted; stop what no longer is (the ordered stop: PID-scoped tree kill). */
  private applyTrust(): void {
    if (this.disposed) return;
    for (const rec of [...this.servers.values()]) {
      const trusted = this.isRootTrusted(rec);
      if (trusted && rec.state === 'restricted' && this.hasDocs(rec)) {
        this.requestLaunch(rec, 'trust');
        // Trusted with nothing shown: no longer blocked, just not wanted yet.
        if (rec.state === 'restricted') this.setState(rec, 'stopped');
      } else if (!trusted && rec.state !== 'restricted' && rec.state !== 'absent') {
        // Revoked under a running server: Restricted now, and no automatic re-prompt.
        this.denied.add(this.folderId(rec.workspaceRoot));
        this.deps.log.info(SCOPE, 'server stopping: folder no longer trusted', {
          binary: rec.spec.binary,
          root: rec.lexicalRoot,
        });
        for (const [ac, key] of this.inFlight) if (key === rec.key) ac.abort(RESTRICTED);
        void this.stopRecord(rec).then(() => {
          if (this.servers.get(rec.key) === rec && this.hasDocs(rec)) {
            this.setState(rec, 'restricted');
          }
        });
      }
    }
  }

  /** Per-DOCUMENT intake chain: enqueued synchronously on arrival, so one path's messages reach
   *  the server in arrival order even though root resolution is async (plan "Ordering"). */
  private enqueue<T>(path: string, step: () => T | Promise<T>): Promise<T> {
    const prev = this.chains.get(path) ?? Promise.resolve();
    const next = prev.then(step, step);
    // The caller has the failure. The next step only waits for this one.
    const tail = next.catch(() => {});
    this.chains.set(path, tail);
    void tail.then(() => {
      if (this.chains.get(path) === tail) this.chains.delete(path);
    });
    return next;
  }

  // ---------- docs ----------

  private claim(doc: DocEntry) {
    if (!doc.identity) return true;
    const writer = this.writers.get(doc.identity);
    if (writer && writer !== doc) {
      if (
        !doc.client ||
        !writer.client ||
        !this.deps.canPrompt?.(clientId(doc.client)) ||
        this.deps.canPrompt(clientId(writer.client))
      )
        return false;
    }
    this.writers.set(doc.identity, doc);
    return true;
  }

  private async open(
    client: ClientKey,
    msg: LspMessage<'lsp:open'>,
  ): Promise<LspCalls['lsp:open']['res']> {
    if (this.disposed || !this.isCurrentClient(client))
      return { serverKey: null, state: 'no-root' };
    const spec = serverSpecFor(msg.languageId, this.deps.registry);
    if (!spec) return { serverKey: null, state: 'no-root' };
    let doc = this.docs.get(this.scoped(client, msg.path));
    let created = false;
    if (!doc || doc.languageId !== msg.languageId) {
      const { key, escapesWorkspace } = await this.keyFor(msg.path, spec, client);
      if (this.disposed || !this.isCurrentClient(client))
        return { serverKey: null, state: 'no-root' };
      doc = this.docs.get(this.scoped(client, msg.path));
      // Only once this open is sure to land: an early return above would drop the refs.
      let inherited: DocEntry['clients'] | null = null;
      if (doc && doc.languageId !== msg.languageId) {
        inherited = this.closeForReopen(doc, client);
        doc = undefined;
      }
      if (!doc) {
        doc = {
          key: this.scoped(client, msg.path),
          client: this.deps.documentIdentity ? client : undefined,
          identity: this.deps.documentIdentity?.(msg.path),
          path: msg.path,
          spec,
          languageId: msg.languageId,
          text: msg.text,
          lspVersion: 1,
          serverKey: key,
          escapesWorkspace,
          clients: inherited ?? new Map(),
        };
        this.docs.set(doc.key, doc);
        created = true;
      }
    }
    const server = doc.serverKey ? this.servers.get(doc.serverKey) : undefined;
    if (
      server &&
      this.deps.canUse &&
      !this.deps.canUse(clientId(client), msg.path, server.lexicalRoot)
    ) {
      if (created) this.docs.delete(doc.key);
      return { serverKey: null, state: 'restricted' };
    }
    const moved = server !== undefined && this.stoppedByMove(server);
    const clientText = msg.text;
    if (!this.claim(doc)) {
      const disk =
        (await this.deps.readTarget(doc.path, clientId(client)))?.replace(/^\uFEFF/, '') ?? null;
      if (disk === null || !this.isCurrentClient(client) || this.disposed) {
        if (created) this.docs.delete(doc.key);
        return { serverKey: null, state: 'restricted' };
      }
      msg = { ...msg, text: disk };
    }
    // A reopened doc arrives holding other windows' refs, but its server has never seen it.
    const wasOpen = !created && this.totalRefs(doc) > 0;
    const entry = doc.clients.get(client);
    if (entry) {
      entry.refs++;
      entry.version = msg.version;
      entry.text = clientText;
    } else {
      doc.clients.set(client, { refs: 1, version: msg.version, text: clientText });
    }
    const rec = doc.serverKey ? this.servers.get(doc.serverKey) : undefined;
    if (!wasOpen) {
      doc.text = msg.text;
      if (rec?.live) this.notifyOpen(rec, doc);
    } else if (msg.text !== doc.text) {
      this.acceptText(doc, msg.text, rec);
    }
    if (!rec) return { serverKey: null, state: 'no-root' };
    this.hold(rec);
    if (moved) return { serverKey: rec.publicKey, state: 'restricted' };
    this.requestLaunch(rec, 'visible');
    this.refreshResidency();
    return { serverKey: rec.publicKey, state: rec.state };
  }

  /** The document and what this client holds of it; nothing for one it never opened. */
  private held(client: ClientKey, path: string) {
    const doc = this.docs.get(this.scoped(client, path));
    const entry = doc?.clients.get(client);
    return doc && entry ? { doc, entry } : null;
  }

  private change(client: ClientKey, msg: LspMessage<'lsp:change'>): { ok: boolean } {
    const held = this.held(client, msg.path);
    if (!held) return { ok: false };
    const { doc, entry } = held;
    entry.version = msg.version;
    entry.text = msg.text;
    if (!this.claim(doc)) return { ok: false };
    const rec = doc.serverKey ? this.servers.get(doc.serverKey) : undefined;
    if (msg.text !== doc.text) this.acceptText(doc, msg.text, rec);
    if (rec) this.markActive(rec);
    return { ok: true };
  }

  private close(client: ClientKey, msg: LspMessage<'lsp:close'>): { ok: boolean } {
    const held = this.held(client, msg.path);
    if (!held) return { ok: false };
    const { doc, entry } = held;
    entry.refs--;
    if (entry.refs <= 0) doc.clients.delete(client);
    this.afterRefsDropped(doc);
    return { ok: true };
  }

  private acceptText(doc: DocEntry, text: string, rec: ServerRecord | undefined): void {
    doc.text = text;
    doc.lspVersion++;
    if (rec?.live) {
      rec.handle?.notify('textDocument/didChange', {
        textDocument: { uri: pathToFileUri(doc.path), version: doc.lspVersion },
        contentChanges: [{ text }],
      });
    }
  }

  private afterRefsDropped(doc: DocEntry, forced = false): void {
    if (this.totalRefs(doc) > 0) return;
    this.docs.delete(doc.key);
    if (doc.identity && this.writers.get(doc.identity) === doc) this.writers.delete(doc.identity);
    const rec = doc.serverKey ? this.servers.get(doc.serverKey) : undefined;
    if (!rec) return;
    if (rec.live) {
      rec.handle?.notify('textDocument/didClose', {
        textDocument: { uri: pathToFileUri(doc.path) },
      });
    }
    if (forced && rec.client && !this.hasDocs(rec)) void this.stopRecord(rec);
    else this.armIdle(rec);
    this.refreshResidency();
  }

  /** The doc's language changed under it (a shebang edited, a rename): the old server lets it
   *  go and the caller opens it fresh. Returns the other clients' refs for the new entry. */
  private closeForReopen(doc: DocEntry, client: ClientKey): DocEntry['clients'] {
    const rec = doc.serverKey ? this.servers.get(doc.serverKey) : undefined;
    if (rec?.live) {
      rec.handle?.notify('textDocument/didClose', {
        textDocument: { uri: pathToFileUri(doc.path) },
      });
    }
    this.docs.delete(doc.key);
    if (doc.identity && this.writers.get(doc.identity) === doc) this.writers.delete(doc.identity);
    if (rec) this.armIdle(rec);
    const others = new Map(doc.clients);
    others.delete(client);
    return others;
  }

  private totalRefs(doc: DocEntry): number {
    let n = 0;
    for (const c of doc.clients.values()) n += c.refs;
    return n;
  }

  private notifyOpen(rec: ServerRecord, doc: DocEntry): void {
    rec.handle?.notify('textDocument/didOpen', {
      textDocument: {
        uri: pathToFileUri(doc.path),
        languageId: doc.languageId,
        version: doc.lspVersion,
        text: doc.text,
      },
    });
  }

  /** resolveRoot first, then the out-of-root origin LRU (spec §2.3); ensures the record. */
  private async keyFor(
    path: string,
    spec: LanguageServerSpec,
    client: ClientKey,
  ): Promise<{ key: string | null; escapesWorkspace: boolean }> {
    const root = await this.deps.resolveRoot(path, spec, clientId(client));
    if (this.disposed || !this.isCurrentClient(client))
      return { key: null, escapesWorkspace: false };
    if (isEscapedRoot(root)) return { key: null, escapesWorkspace: true };
    if (root) return { key: this.ensureRecord(root, spec, client).key, escapesWorkspace: false };
    const origin = this.originLru.get(this.scoped(client, path));
    const key = origin !== undefined && this.servers.has(origin) ? origin : null;
    return { key, escapesWorkspace: false };
  }

  // ---------- servers ----------

  /** A link that moved leaves a server of the same name behind for a while. */
  private publicKeyFor(name: string, client?: ClientKey): string {
    const own = [...this.servers.values()].filter((rec) => rec.client === client);
    const taken = new Set(own.map((rec) => rec.publicKey));
    let key = name;
    for (let n = 2; taken.has(key); n++) key = `${name}#${n}`;
    return key;
  }

  private ensureRecord(
    root: ServerRoot,
    spec: LanguageServerSpec,
    client?: ClientKey,
  ): ServerRecord {
    const key = this.scoped(client, root.key);
    const existing = this.servers.get(key);
    if (existing) {
      // Another name for the folder can be trusted when the one it was opened by no longer is.
      if (existing.state === 'restricted' && !existing.handle) {
        existing.lexicalRoot = root.root;
        existing.workspaceRoot = root.workspaceRoot;
        existing.realWorkspace = root.realWorkspace;
      }
      return existing;
    }
    const owner = this.deps.documentIdentity ? client : undefined;
    const rec: ServerRecord = {
      key,
      // Not `root.key`: that says where a link leads.
      publicKey: this.publicKeyFor(serverKeyFor(primaryLanguageId(spec), root.root), owner),
      client: owner,
      spec,
      realRoot: root.realRoot,
      lexicalRoot: root.root,
      workspaceRoot: root.workspaceRoot,
      realWorkspace: root.realWorkspace,
      adHoc: root.adHoc,
      state: 'stopped',
      progress: undefined,
      handle: null,
      lingering: null,
      live: false,
      stopping: false,
      generation: 0,
      restartHistory: [],
      restartTimer: null,
      idleTimer: null,
      watcher: null,
      waiters: new Set(),
      visible: false,
      hiddenSince: Date.now(),
      lastActivity: 0,
      dormantTimer: null,
    };
    this.servers.set(key, rec);
    return rec;
  }

  /** Any open or request for the key: cancel the idle stop. */
  private hold(rec: ServerRecord): void {
    if (rec.idleTimer) {
      clearTimeout(rec.idleTimer);
      rec.idleTimer = null;
    }
  }

  /** The one gate that starts a non-running record; only the crash-restart timer bypasses it.
   *  A doc nobody is looking at never starts a server — a request does (D7). */
  private requestLaunch(rec: ServerRecord, reason: LaunchReason): void {
    if (this.disposed) return;
    if (reason !== 'request' && !this.hasVisibleDoc(rec)) return;
    const absentExpired =
      rec.state === 'absent' &&
      Date.now() >= (this.absentUntil.get(primaryLanguageId(rec.spec)) ?? 0);
    const startable =
      rec.state === 'stopped' ||
      absentExpired ||
      (reason === 'trust' && rec.state === 'restricted');
    if (!startable) return;
    rec.limited = false;
    this.setState(rec, 'starting');
    void this.launch(rec);
  }

  // ---------- residency (spec 2026-10-08-language-coverage §2.6) ----------

  private visibleUnion(): Set<string> {
    const union = new Set<string>();
    for (const [client, paths] of this.visibleByClient) {
      if (this.minimized.has(clientId(client))) continue;
      for (const p of paths) union.add(p);
    }
    return union;
  }

  private hasVisibleDoc(rec: ServerRecord, union = this.visibleUnion()): boolean {
    for (const d of this.docs.values()) {
      if (d.serverKey === rec.key && union.has(d.key) && this.totalRefs(d) > 0) return true;
    }
    return false;
  }

  private inFlightCount(rec: ServerRecord): number {
    let n = 0;
    for (const key of this.inFlight.values()) if (key === rec.key) n++;
    return n;
  }

  private residencyOf(rec: ServerRecord, union: Set<string>): ResidencyServer {
    return {
      key: rec.key,
      weight: rec.spec.weight,
      state: rec.state,
      // Until its process has exited, on every stop path — so the caps hold even transiently.
      live: (rec.handle !== null && !rec.stopping) || rec.lingering !== null,
      visible: this.hasVisibleDoc(rec, union),
      hiddenSince: rec.hiddenSince,
      lastActivity: rec.lastActivity,
      inFlight: this.inFlightCount(rec),
    };
  }

  private residencySnapshot(): ResidencyServer[] {
    const union = this.visibleUnion();
    return [
      ...[...this.servers.values()].map((r) => this.residencyOf(r, union)),
      ...this.orphanEntries(),
    ];
  }

  /** The single place visibility edges are taken: called after every event that can change
   *  what is shown or which docs a record holds. */
  private refreshResidency(): void {
    if (this.disposed) return;
    let hidden = false;
    const union = this.visibleUnion();
    const now = Date.now();
    for (const rec of [...this.servers.values()]) {
      const visible = this.hasVisibleDoc(rec, union);
      if (visible !== rec.visible) {
        rec.visible = visible;
        if (visible) {
          rec.lastActivity = now;
          this.requestLaunch(rec, 'visible');
        } else {
          rec.hiddenSince = now;
          hidden = true;
        }
      }
      this.armDormant(rec);
    }
    if (hidden) this.retryLimited(true);
  }

  private markActive(rec: ServerRecord): void {
    rec.lastActivity = Date.now();
    this.armDormant(rec);
  }

  private armDormant(rec: ServerRecord): void {
    if (rec.dormantTimer) clearTimeout(rec.dormantTimer);
    rec.dormantTimer = null;
    if (this.disposed || rec.visible || rec.handle === null || rec.stopping) return;
    const now = Date.now();
    const due = Math.max(rec.lastActivity, rec.hiddenSince) + DORMANT_MS;
    // Overdue but busy (a request, a load): the request's end or the state change re-arms.
    if (due <= now && !isDormant(this.residencyOf(rec, this.visibleUnion()), now)) return;
    rec.dormantTimer = setTimeout(() => {
      rec.dormantTimer = null;
      if (isDormant(this.residencyOf(rec, this.visibleUnion()), Date.now())) {
        this.deps.log.info(SCOPE, 'server stopping: dormant', {
          binary: rec.spec.binary,
          root: rec.lexicalRoot,
        });
        void this.stopRecord(rec).then(() => this.afterResidencyStop(rec));
      } else {
        this.armDormant(rec);
      }
    }, due - now);
  }

  /** A doc shown while the stop ran wants the server straight back. */
  private afterResidencyStop(rec: ServerRecord): void {
    if (this.servers.get(rec.key) === rec) this.requestLaunch(rec, 'visible');
  }

  /** `stop()` returns when taskkill does, not when the tree is gone (AC-C1 counts pids): wait for
   *  the exit, bounded, and proceed with a warning rather than hold a launch hostage. */
  private async awaitExit(handle: LspServerHandle, binary: string, why: string): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const exited = await Promise.race([
      handle.exited.then(() => true),
      new Promise<boolean>((r) => {
        timer = setTimeout(() => r(false), EVICT_EXIT_WAIT_MS);
      }),
    ]);
    clearTimeout(timer);
    if (!exited) {
      this.deps.log.warn(SCOPE, 'server still running after its stop wait', {
        binary,
        why,
        waitMs: EVICT_EXIT_WAIT_MS,
        pid: handle.pid,
      });
    }
  }

  private async evict(rec: ServerRecord): Promise<void> {
    // An already-stopped record is evicted by waiting out the process it left behind.
    const handle = rec.handle ?? rec.lingering;
    this.deps.log.info(SCOPE, 'server evicted', { binary: rec.spec.binary, root: rec.lexicalRoot });
    await this.stopRecord(rec);
    if (handle) await this.awaitExit(handle, rec.spec.binary, 'eviction');
    this.afterResidencyStop(rec);
  }

  /** A stopped process whose record was pruned still counts until it exits. */
  private orphanEntries(): ResidencyServer[] {
    return [...this.orphans.values()].map((o) => ({
      key: o.key,
      weight: o.weight,
      state: 'stopped',
      live: true,
      visible: false,
      // Already stopped: the first thing to wait out, never protected by the hysteresis.
      hiddenSince: 0,
      lastActivity: 0,
      inFlight: 0,
    }));
  }

  // Include processes still exiting, even after their window and server record are gone.
  private readonly processes = new Map<LspServerHandle, { person: string; rec: ServerRecord }>();
  private hasRoom(person: string) {
    const all = [...this.processes.values()];
    return (
      all.length < 24 &&
      all.filter((p) => p.person === person).length < 8 &&
      (person === 'owner' || all.filter((p) => p.person !== 'owner').length < 16)
    );
  }

  private async makeRoom(person: string) {
    if (this.hasRoom(person)) return;
    const all = [...this.processes.values()];
    const held = new Map<string, number>();
    for (const p of all) held.set(p.person, (held.get(p.person) ?? 0) + 1);
    const own = person === 'owner' || (held.get(person) ?? 0) >= 8;
    const pool = all.filter((p) => (own ? p.person === person : p.person !== 'owner'));
    // An exit releases its place and retries waiters. Don't stop another process for it.
    if (pool.some((p) => p.rec.stopping || !p.rec.handle)) return;
    const victim = pool
      .filter(
        ({ rec }) => !this.hasVisibleDoc(rec) && !this.inFlightCount(rec) && !rec.waiters.size,
      )
      .sort(
        (a, b) =>
          (held.get(b.person) ?? 0) - (held.get(a.person) ?? 0) ||
          a.rec.hiddenSince - b.rec.hiddenSince,
      )[0];
    if (!victim) return;
    if (victim.person === person) await this.evict(victim.rec);
    else void this.evict(victim.rec);
  }

  private releaseSlot(handle: LspServerHandle) {
    this.processes.delete(handle);
    this.retryLimited(false);
  }

  private retryLimited(hidden: boolean) {
    for (const rec of this.servers.values()) {
      if (!rec.limited || !rec.client) continue;
      const person = this.deps.person?.(clientId(rec.client));
      if (person !== undefined && (hidden || this.hasRoom(person)))
        this.requestLaunch(rec, 'visible');
    }
  }

  /** Makes room under the caps, then spawns — or doesn't, when nothing wants the server any
   *  more. Returns the new handle, or null. */
  private spawnWithinBudget(
    rec: ServerRecord,
    gen: number,
    resolved: ResolvedServer,
  ): Promise<LspServerHandle | null> {
    const current = () => !this.disposed && gen === rec.generation && !rec.stopping;
    const person = rec.client ? this.deps.person?.(clientId(rec.client)) : undefined;
    const step = async (): Promise<LspServerHandle | null> => {
      if (!current()) return null;
      // Its own old process counts as this record, once; a second one beside it would not.
      if (rec.lingering) await this.awaitExit(rec.lingering, rec.spec.binary, 'its stop');
      if (!current()) return null;
      const keys =
        person === undefined
          ? undefined
          : new Set(
              [...this.processes.values()].filter((p) => p.person === person).map((p) => p.rec.key),
            );
      const plan = planEvictions(
        { key: rec.key, weight: rec.spec.weight },
        this.residencySnapshot().filter((entry) => !keys || keys.has(entry.key)),
        Date.now(),
      );
      let overBudget: string | null = plan.overBudget ? 'nothing evictable' : null;
      for (const key of plan.evict) {
        const victim = this.servers.get(key);
        if (!victim) {
          const orphan = [...this.orphans].find(([, o]) => o.key === key)?.[0];
          if (orphan) await this.awaitExit(orphan, key, 'its record was dropped');
          continue;
        }
        if (!isEvictable(this.residencyOf(victim, this.visibleUnion()), Date.now())) {
          overBudget = `${key} was needed again before it could be evicted`;
          continue;
        }
        await this.evict(victim);
      }
      if (!current()) return null;
      if (!this.hasVisibleDoc(rec) && rec.waiters.size === 0 && this.inFlightCount(rec) === 0) {
        this.setState(rec, 'stopped');
        return null;
      }
      if (overBudget !== null && !this.softCapLogged) {
        this.softCapLogged = true;
        this.deps.log.info(SCOPE, 'language servers over budget; launching anyway (soft cap)', {
          launching: rec.key,
          reason: overBudget,
        });
      }
      if (person !== undefined) await this.makeRoom(person);
      // Other queues can spawn during the wait. Count again immediately before spawning.
      if (person !== undefined && !this.hasRoom(person)) {
        if (current()) {
          rec.limited = true;
          this.setState(rec, 'stopped');
        }
        return null;
      }
      if (!current() || !this.authorized(rec)) return null;
      if (!this.isRootTrusted(rec)) {
        this.setState(rec, 'restricted');
        return null;
      }
      const handle = this.deps.startServer({
        ...(rec.client ? { id: clientId(rec.client) } : {}),
        spec: rec.spec,
        resolved,
        root: rec.lexicalRoot,
      });
      if (person !== undefined) {
        this.processes.set(handle, { person, rec });
        void handle.exited.then(() => this.releaseSlot(handle));
      }
      rec.handle = handle;
      return handle;
    };
    const run = (this.launchQueues.get(person) ?? Promise.resolve()).then(step);
    const clear = () => {
      if (this.launchQueues.get(person) === tail) this.launchQueues.delete(person);
    };
    const tail = run.then(clear, clear);
    this.launchQueues.set(person, tail);
    return run;
  }

  // Recheck the clients that actually hold documents on this server. Another
  // window's permission alone cannot authorize a pending start or a retry.
  private authorized(rec: ServerRecord) {
    if (!this.deps.canUse) return true;
    for (const doc of this.docs.values()) {
      if (doc.serverKey !== rec.key) continue;
      for (const client of doc.clients.keys()) {
        if (
          this.isCurrentClient(client) &&
          this.deps.canUse(clientId(client), doc.path, rec.lexicalRoot)
        )
          return true;
      }
    }
    if (!rec.stopping) this.setState(rec, 'restricted');
    return false;
  }

  private async launch(rec: ServerRecord): Promise<void> {
    if (this.disposed) return;
    const gen = ++rec.generation;
    rec.stopping = false;
    rec.live = false;
    try {
      await this.startUp(rec, gen);
    } catch (err) {
      if (this.disposed || gen !== rec.generation || rec.stopping) return;
      this.deps.log.warn(SCOPE, 'server failed to start', { binary: rec.spec.binary, error: err });
      rec.generation++;
      rec.handle?.killSync();
      rec.handle = null;
      this.crash(rec);
    }
  }

  private async startUp(rec: ServerRecord, gen: number): Promise<void> {
    const languageId = primaryLanguageId(rec.spec);
    const active = () =>
      !this.disposed && gen === rec.generation && !rec.stopping && this.authorized(rec);
    if (!active()) return;
    const resolved =
      this.resolved.get(languageId) ??
      (Date.now() < (this.absentUntil.get(languageId) ?? 0)
        ? null
        : await this.deps.resolveBinary(
            rec.spec,
            active,
            rec.client ? clientId(rec.client) : undefined,
          ));
    if (!active()) return;
    if (!resolved) {
      this.resolved.delete(languageId);
      if (Date.now() >= (this.absentUntil.get(languageId) ?? 0)) {
        this.absentUntil.set(languageId, Date.now() + ABSENT_TTL_MS);
      }
      this.setState(rec, 'absent');
      return;
    }
    this.resolved.set(languageId, resolved);
    this.absentUntil.delete(languageId);
    // Checked after the binary: resolving it runs nothing from the repo, and a server that can't
    // start anyway is no trust question (spec 2026-09-23-workspace-trust §3).
    if (!this.isRootTrusted(rec)) {
      this.setState(rec, 'restricted');
      if (!rec.client || !this.deps.canPrompt || this.deps.canPrompt(clientId(rec.client)))
        this.raisePrompt(rec.workspaceRoot, rec.spec, false);
      return;
    }
    const handle = await this.spawnWithinBudget(rec, gen, resolved);
    if (!handle) return;
    this.setState(rec, rec.state === 'restarting' ? 'restarting' : 'starting');
    handle.onExit((e) => this.onExit(rec, gen, e));
    handle.onProgress((loading, title) => {
      if (gen !== rec.generation || !rec.live) return;
      this.setState(rec, loading ? 'loading' : 'ready', loading ? title : undefined);
    });
    if (!rec.watcher) {
      const watcher = this.deps.watchRoot(
        rec.lexicalRoot,
        rec.spec,
        (changes) => this.forwardWatched(rec, changes),
        () => this.rehome(rec),
        () => {
          if (rec.watcher === watcher) rec.watcher = null;
        },
      );
      rec.watcher = watcher;
    }
    await handle.initialized;
    if (this.disposed || gen !== rec.generation || rec.stopping) return;
    for (const doc of this.docs.values()) {
      if (doc.serverKey === rec.key && this.totalRefs(doc) > 0) this.notifyOpen(rec, doc);
    }
    rec.live = true;
    this.setState(rec, handle.loading ? 'loading' : 'ready');
    this.refreshResidency();
  }

  private onExit(
    rec: ServerRecord,
    gen: number,
    e: { code: number | null; signal: string | null; stderrTail: string[] },
  ): void {
    if (gen !== rec.generation) return;
    const wasLive = rec.live;
    rec.live = false;
    rec.handle = null;
    this.deps.log.info(SCOPE, 'server exited', {
      binary: rec.spec.binary,
      root: rec.lexicalRoot,
      code: e.code,
      signal: e.signal,
      stderr: e.stderrTail.join('\n'),
    });
    if (rec.stopping) {
      if (rec.state !== 'stopped') this.setState(rec, 'stopped');
      return;
    }
    if (this.disposed) return;
    // Exiting before `initialize` completed IS the initialize failure (spec §2.2 → crashed).
    // This exit owns it: the generation bump stops `launch`'s catch from handling it twice.
    const next = wasLive ? nextRestart(rec.restartHistory, Date.now()) : null;
    if (!wasLive) rec.generation++;
    if (!next) {
      this.crash(rec);
      return;
    }
    rec.restartHistory = next.history;
    this.setState(rec, 'restarting');
    rec.restartTimer = setTimeout(() => {
      rec.restartTimer = null;
      void this.launch(rec);
    }, next.delayMs);
  }

  /** Nothing restarts a crashed server but the palette, so its root needs no watching. */
  private crash(rec: ServerRecord): void {
    rec.watcher?.close();
    rec.watcher = null;
    this.setState(rec, 'crashed');
  }

  private hasDocs(rec: ServerRecord): boolean {
    for (const d of this.docs.values()) if (d.serverKey === rec.key) return true;
    return false;
  }

  private armIdle(rec: ServerRecord): void {
    for (const d of this.docs.values())
      if (d.serverKey === rec.key && this.totalRefs(d) > 0) return;
    if (rec.idleTimer) clearTimeout(rec.idleTimer);
    rec.idleTimer = setTimeout(
      () => {
        rec.idleTimer = null;
        void this.stopRecord(rec).then(() => this.afterResidencyStop(rec));
      },
      rec.client ? 1000 : IDLE_GRACE_MS,
    );
  }

  private async stopRecord(rec: ServerRecord): Promise<void> {
    this.clearTimers(rec);
    rec.stopping = true;
    rec.live = false;
    const handle = rec.handle;
    // This stop owns the outcome. The stopped process's own exit can land after `stop()` resolves
    // (taskkill returns first) and must not re-state the record — it overwrote 'restricted'.
    rec.generation++;
    this.wake(rec);
    if (handle) {
      rec.lingering = handle;
      void handle.exited.then(() => {
        if (rec.lingering === handle) rec.lingering = null;
        this.orphans.delete(handle);
      });
      await handle.stop();
    }
    if (rec.handle === handle) rec.handle = null;
    // A launch that began while the stop was in flight owns the record now.
    if (!rec.stopping) return;
    rec.watcher?.close();
    rec.watcher = null;
    if (rec.state !== 'stopped') this.setState(rec, 'stopped');
    // A stopped record no doc points at is dead weight; the next open recreates it.
    if (!rec.stopping) return;
    if (this.hasDocs(rec)) return;
    if (this.servers.get(rec.key) !== rec) return;
    this.servers.delete(rec.key);
    if (rec.lingering) {
      this.orphans.set(rec.lingering, {
        key: `${rec.key}#${rec.lingering.pid}`,
        weight: rec.spec.weight,
      });
    }
  }

  private restartLanguage(languageId: string): void {
    const spec = serverSpecFor(languageId, this.deps.registry);
    if (!spec) return;
    const primary = primaryLanguageId(spec);
    this.absentUntil.delete(primary);
    this.resolved.delete(primary);
    for (const rec of this.servers.values()) {
      if (primaryLanguageId(rec.spec) !== primary) continue;
      rec.restartHistory = [];
      if (rec.state !== 'stopped') void this.stopRecord(rec);
    }
  }

  private clearTimers(rec: ServerRecord): void {
    if (rec.idleTimer) clearTimeout(rec.idleTimer);
    if (rec.restartTimer) clearTimeout(rec.restartTimer);
    if (rec.dormantTimer) clearTimeout(rec.dormantTimer);
    rec.idleTimer = null;
    rec.restartTimer = null;
    rec.dormantTimer = null;
  }

  private forwardWatched(rec: ServerRecord, changes: WatchedChange[]): void {
    if (!rec.live) return;
    rec.handle?.notify('workspace/didChangeWatchedFiles', {
      changes: changes.map((c) => ({ uri: pathToFileUri(c.path), type: c.type })),
    });
  }

  /** A root marker changed under this server: recompute keys for its docs (spec §2.2). */
  private rehome(rec: ServerRecord): void {
    for (const doc of [...this.docs.values()]) {
      if (doc.serverKey !== rec.key) continue;
      void this.enqueue(doc.path, async () => {
        const root = await this.deps.resolveRoot(
          doc.path,
          doc.spec,
          doc.client ? clientId(doc.client) : undefined,
        );
        if (
          this.disposed ||
          !root ||
          isEscapedRoot(root) ||
          this.scoped(doc.client, root.key) === doc.serverKey
        )
          return;
        if (this.docs.get(doc.key) !== doc) return;
        if (
          doc.client &&
          this.deps.canUse &&
          !this.deps.canUse(clientId(doc.client), doc.path, root.root)
        )
          return;
        const old = doc.serverKey ? this.servers.get(doc.serverKey) : undefined;
        if (old?.live) {
          old.handle?.notify('textDocument/didClose', {
            textDocument: { uri: pathToFileUri(doc.path) },
          });
        }
        const next = this.ensureRecord(root, doc.spec, doc.client);
        doc.serverKey = next.key;
        if (next.live) this.notifyOpen(next, doc);
        this.hold(next);
        this.requestLaunch(next, 'visible');
        if (old) this.armIdle(old);
        this.refreshResidency();
      });
    }
  }

  private setState(rec: ServerRecord, state: LspServerState, progress?: string): void {
    rec.state = state;
    rec.progress = progress;
    this.wake(rec);
    // Leaving `loading` can be what unblocks a dormancy that came due mid-load.
    this.armDormant(rec);
    this.deps.broadcastStatus(this.statusOf(rec), rec.client ? clientId(rec.client) : undefined);
  }

  private wake(rec: ServerRecord): void {
    const waiters = [...rec.waiters];
    rec.waiters.clear();
    for (const w of waiters) w();
  }

  private statusOf(rec: ServerRecord): LspServerStatus {
    const s: LspServerStatus = {
      serverKey: rec.publicKey,
      languageId: primaryLanguageId(rec.spec),
      root: rec.lexicalRoot,
      state: rec.state,
      pid: rec.handle?.pid ?? null,
    };
    if (rec.progress !== undefined) s.progress = rec.progress;
    return s;
  }

  // ---------- requests (plan finding #8) ----------

  private async request(client: ClientKey, msg: LspMessage<'lsp:request'>): Promise<LspReply> {
    const pendingKey = `${client}:${msg.requestId}`;
    const ac = new AbortController();
    this.pending.set(pendingKey, ac);
    const startedAt = Date.now();
    try {
      const prepared = await this.enqueue(msg.path, () => this.prepareRequest(client, msg, ac));
      if ('kind' in prepared) return prepared;
      const { rec, doc } = prepared;
      const isNav = NAV_OPS.has(msg.op);
      const waitMs = isNav ? NAV_LOADING_TIMEOUT_MS : INIT_WAIT_SHORT_MS;
      const ready = await this.waitLive(rec, startedAt + waitMs, ac.signal);
      if (ac.signal.aborted) return abortedReply(ac.signal);
      if (ready !== 'live') {
        if (rec.limited) return { kind: 'unavailable', reason: 'server-error' };
        if (ready === 'crashed') return { kind: 'unavailable', reason: 'crashed' };
        if (ready === 'absent') return { kind: 'unavailable', reason: 'missing' };
        if (ready === 'restricted') return { kind: 'unavailable', reason: 'restricted' };
        return isNav ? { kind: 'unavailable', reason: 'loading-timeout' } : EMPTY;
      }
      if (this.deps.canUse && !this.deps.canUse(clientId(client), msg.path, rec.lexicalRoot))
        return { kind: 'unavailable', reason: 'restricted' };
      if (this.stoppedByMove(rec)) return { kind: 'unavailable', reason: 'restricted' };
      const current = () => {
        const entry = doc.clients.get(client);
        return entry?.version === msg.version && entry.text === doc.text;
      };
      if (doc.identity && !current()) return { kind: 'stale' };
      const reply = await this.send(client, msg, rec, doc, startedAt, ac.signal);
      if (doc.identity && !current() && !ac.signal.aborted) return { kind: 'stale' };
      return ac.signal.aborted ? abortedReply(ac.signal) : reply;
    } finally {
      this.pending.delete(pendingKey);
      const key = this.inFlight.get(ac);
      this.inFlight.delete(ac);
      const rec = key === undefined ? undefined : this.servers.get(key);
      if (rec) this.armDormant(rec);
    }
  }

  private async prepareRequest(
    client: ClientKey,
    msg: LspMessage<'lsp:request'>,
    ac: AbortController,
  ): Promise<LspReply | { rec: ServerRecord; doc: DocEntry }> {
    const doc = this.docs.get(this.scoped(client, msg.path));
    const entry = doc?.clients.get(client);
    if (!doc || !entry) return EMPTY;
    if (msg.version !== entry.version) return { kind: 'stale' };
    const rec = doc.serverKey ? this.servers.get(doc.serverKey) : undefined;
    if (!rec) {
      return { kind: 'unavailable', reason: doc.escapesWorkspace ? 'root-escapes' : 'no-root' };
    }
    if (this.deps.canUse && !this.deps.canUse(clientId(client), msg.path, rec.lexicalRoot))
      return { kind: 'unavailable', reason: 'restricted' };
    if (this.stoppedByMove(rec)) return { kind: 'unavailable', reason: 'restricted' };
    if (doc.identity && this.writers.get(doc.identity) !== doc) {
      const disk =
        (await this.deps.readTarget(doc.path, clientId(client)))?.replace(/^\uFEFF/, '') ?? null;
      if (disk === null || !this.isCurrentClient(client) || ac.signal.aborted) return EMPTY;
      if (disk !== doc.text) this.acceptText(doc, disk, rec);
    }
    if (entry.text !== doc.text || msg.version !== entry.version) return { kind: 'stale' };
    // Before the launch: its queue step asks "still wanted?" and may run before this request
    // reaches waitLive. `request`'s finally drops it on every path.
    this.inFlight.set(ac, rec.key);
    this.hold(rec);
    this.markActive(rec);
    this.requestLaunch(rec, 'request');
    if (rec.state === 'crashed') return { kind: 'unavailable', reason: 'crashed' };
    if (rec.state === 'absent') return { kind: 'unavailable', reason: 'missing' };
    if (rec.state === 'restricted') return { kind: 'unavailable', reason: 'restricted' };
    return { rec, doc };
  }

  private waitLive(
    rec: ServerRecord,
    deadline: number,
    signal: AbortSignal,
  ): Promise<'live' | 'timeout' | 'crashed' | 'absent' | 'restricted'> {
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const finish = (r: 'live' | 'timeout' | 'crashed' | 'absent' | 'restricted') => {
        if (timer) clearTimeout(timer);
        rec.waiters.delete(check);
        signal.removeEventListener('abort', onAbort);
        resolve(r);
      };
      const onAbort = () => finish('timeout');
      const check = () => {
        if (rec.limited) return finish('timeout');
        if (rec.live) return finish('live');
        if (rec.state === 'crashed') return finish('crashed');
        if (rec.state === 'absent') return finish('absent');
        if (rec.state === 'restricted') return finish('restricted');
        if (Date.now() >= deadline || this.disposed) return finish('timeout');
        if (rec.state === 'stopped') {
          // An idle stop means the record's last tab closed: relaunching for this request would
          // start a server no tab holds, on a record that may already be pruned from `servers`.
          if (this.servers.get(rec.key) !== rec || !this.hasDocs(rec)) return finish('timeout');
          // An ordered stop finished under this request: it still wants an answer, so it starts
          // the server again rather than waiting out its whole budget on one that is gone.
          rec.waiters.add(check);
          this.hold(rec);
          this.requestLaunch(rec, 'request');
          return;
        }
        rec.waiters.add(check);
      };
      timer = setTimeout(() => finish('timeout'), Math.max(0, deadline - Date.now()));
      signal.addEventListener('abort', onAbort);
      check();
    });
  }

  private async send(
    client: ClientKey,
    msg: LspMessage<'lsp:request'>,
    rec: ServerRecord,
    doc: DocEntry,
    startedAt: number,
    signal: AbortSignal,
  ): Promise<LspReply> {
    const handle = rec.handle;
    if (!handle) return { kind: 'unavailable', reason: 'server-error' };
    const isNav = NAV_OPS.has(msg.op);
    const loadingAtSend = rec.state === 'loading';
    const timeoutMs = isNav
      ? loadingAtSend
        ? Math.max(1, startedAt + NAV_LOADING_TIMEOUT_MS - Date.now())
        : NAV_TIMEOUT_MS
      : msg.op === 'hover'
        ? HOVER_TIMEOUT_MS
        : SYMBOLS_TIMEOUT_MS;
    const textDocument = { uri: pathToFileUri(msg.path) };
    const position = { line: msg.line, character: msg.character };
    const params =
      msg.op === 'documentSymbol'
        ? { textDocument }
        : msg.op === 'references'
          ? { textDocument, position, context: { includeDeclaration: true } }
          : { textDocument, position };
    let result: unknown;
    try {
      result = await handle.request(LSP_METHOD[msg.op], params, { timeoutMs, signal });
    } catch (err) {
      const reason = err instanceof LspRequestError ? err.reason : 'server-error';
      if (reason === 'cancelled') return EMPTY;
      if (reason === 'timeout') {
        return {
          kind: 'unavailable',
          reason: isNav && loadingAtSend ? 'loading-timeout' : 'timeout',
        };
      }
      return { kind: 'unavailable', reason: 'server-error', detail: String(err) };
    }
    if (msg.op === 'hover') {
      const hover = toHover(result as Parameters<typeof toHover>[0]);
      return hover ? { kind: 'hover', ...hover } : EMPTY;
    }
    if (msg.op === 'documentSymbol') {
      const base = (this.deps.platform === 'win32' ? win32 : posix).basename(doc.path);
      return {
        kind: 'symbols',
        tree: toNavTree(result as Parameters<typeof toNavTree>[0], doc.text, base),
      };
    }
    return this.locationsReply(client, rec, result as Parameters<typeof toLocations>[0], signal);
  }

  /** Another module of the same project is outside this server's root. */
  private asOpened(rec: ServerRecord, path: string): string {
    const { platform } = this.deps;
    return isWithin(path, rec.realRoot, platform)
      ? toLexicalPath(path, rec.realRoot, rec.lexicalRoot, platform)
      : toLexicalPath(path, rec.realWorkspace, rec.workspaceRoot, platform);
  }

  private async locationsReply(
    client: ClientKey,
    rec: ServerRecord,
    result: Parameters<typeof toLocations>[0],
    signal: AbortSignal,
  ): Promise<LspReply> {
    const locations = toLocations(result).map((l) => ({
      path: this.asOpened(rec, l.path),
      range: l.range,
    }));
    if (locations.length === 0) return { kind: 'empty', adHocRoot: rec.adHoc };
    for (const l of locations) this.rememberOrigin(this.scoped(client, l.path), rec.key);
    const distinct = [...new Set(locations.map((l) => l.path))].filter(
      (p) => !this.docs.get(this.scoped(client, p))?.clients.has(client),
    );
    const targets: { path: string; text: string }[] = [];
    let dropped = Math.max(0, distinct.length - TARGETS_MAX);
    let bytes = 0;
    const candidates = distinct.slice(0, TARGETS_MAX);
    for (const [i, path] of candidates.entries()) {
      if (signal.aborted) return abortedReply(signal);
      if (bytes >= TARGET_BYTES_MAX) {
        dropped += candidates.length - i;
        break;
      }
      const text = await this.deps.readTarget(path, clientId(client));
      if (signal.aborted) return abortedReply(signal);
      if (text === null) dropped++;
      else {
        bytes += Buffer.byteLength(text, 'utf8');
        if (bytes > TARGET_BYTES_MAX) {
          dropped += candidates.length - i;
          break;
        }
        targets.push({ path, text });
      }
    }
    return { kind: 'locations', locations, targets, dropped };
  }

  private rememberOrigin(path: string, key: string): void {
    this.originLru.delete(path);
    this.originLru.set(path, key);
    if (this.originLru.size > ORIGIN_LRU_MAX) {
      const oldest = this.originLru.keys().next().value;
      if (oldest !== undefined) this.originLru.delete(oldest);
    }
  }
}
