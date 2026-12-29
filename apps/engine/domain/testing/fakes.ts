import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentIdentityAdapter } from '@conduit/workspace/contracts/agent-identity';
import type {
  ServerEvent,
  ServerEvents,
  ServerMethods,
} from '@conduit/workspace/contracts/server-protocol';
import type { ConduitLabels } from '@conduit/workspace/contracts/session-identity';
import type { FirstPaint } from '@conduit/workspace/contracts/terminal-link';
import type {
  AdoptedTerminal,
  LaunchIds,
  RuntimeEvent,
  RuntimeTerminal,
  SpawnResult,
  TerminalRuntime,
} from '@conduit/workspace/contracts/terminal-runtime';
import type { TermGeometry } from '@conduit/workspace/protocol';
import type { AgentDefinition, SpawnSpec } from '@conduit/workspace/types';
import type { SubmitOutcome } from '../../sessions/pty-writer';
import { RpcFault } from '../../transport/pipe';
import type { CodexWatch, CodexWatchDeps } from '../codex-rollout-watch';
import { createDomain, type Domain, type DomainDeps } from '../index';

export interface SpawnCall {
  sessionId: string;
  spec: SpawnSpec;
  labels: ConduitLabels;
  ids: LaunchIds;
}

/** C1 for unit tests: spawns answer from `nextSpawn`, events are pushed with `fire`. */
export class FakeRuntime implements TerminalRuntime {
  readonly calls: string[] = [];
  readonly spawns: SpawnCall[] = [];
  readonly terminals = new Map<string, RuntimeTerminal>();
  /** The rendered rows `screen()` answers with, per session (the Limit monitor's rules scan). */
  readonly screens = new Map<string, string[]>();
  private listeners: ((e: RuntimeEvent) => void)[] = [];
  /** Default: a live terminal at 80x24. */
  nextSpawn?: (call: SpawnCall) => Promise<SpawnResult>;

  fire(e: RuntimeEvent): void {
    for (const l of this.listeners) l(e);
  }

  live(
    sessionId: string,
    generation: number,
    launchId: string,
    size: TermGeometry,
  ): RuntimeTerminal {
    const terminal: RuntimeTerminal = {
      sessionId,
      generation,
      launchId,
      state: 'live',
      size,
      target: { hcSession: 'conduit-test', terminal: `t-${launchId}` },
    };
    this.terminals.set(sessionId, terminal);
    return terminal;
  }

  async reconcile(): Promise<AdoptedTerminal[]> {
    return [];
  }
  async spawn(
    sessionId: string,
    spec: SpawnSpec,
    labels: ConduitLabels,
    ids: LaunchIds,
  ): Promise<SpawnResult> {
    this.calls.push('spawn');
    const call = { sessionId, spec, labels, ids };
    this.spawns.push(call);
    if (this.nextSpawn) return this.nextSpawn(call);
    const terminal = this.live(sessionId, ids.generation, ids.launchId, { cols: 80, rows: 24 });
    this.fire({ type: 'spawned', sessionId, generation: ids.generation, size: terminal.size });
    return { ok: true, terminal };
  }
  async discardLaunch(sessionId: string, launchId: string): Promise<void> {
    this.calls.push(`discardLaunch:${sessionId}:${launchId}`);
  }
  async beginStopping(): Promise<void> {}
  input(): boolean {
    return true;
  }
  resize(): void {}
  facts(): void {}
  get(sessionId: string): RuntimeTerminal | undefined {
    return this.terminals.get(sessionId);
  }
  async observe(sessionId: string) {
    const terminal = this.terminals.get(sessionId);
    return terminal ? { firstPaint: '', size: terminal.size, close() {} } : null;
  }
  async screen(sessionId: string) {
    const lines = this.screens.get(sessionId);
    return lines ? { lines, cursorY: lines.length - 1, cursorX: 0, cursorRowStyles: '' } : null;
  }
  async kill(sessionId: string): Promise<void> {
    this.calls.push(`kill:${sessionId}`);
    this.terminals.delete(sessionId);
  }
  async retire(sessionId: string): Promise<void> {
    this.calls.push(`retire:${sessionId}`);
    this.terminals.delete(sessionId);
  }
  async close(): Promise<void> {}
  on(listener: (e: RuntimeEvent) => void): () => void {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== listener);
    };
  }
}

const SHELL: AgentDefinition = {
  id: 'sh',
  label: 'sh',
  command: 'sh',
  args: [],
  icon: 'terminal',
  color: 'terminal.ansiWhite',
  cwdStrategy: 'workspaceFolder',
};
const CLAUDE: AgentDefinition = {
  id: 'claude',
  label: 'Claude',
  command: 'claude',
  args: [],
  icon: 'sparkle',
  color: 'terminal.ansiYellow',
  cwdStrategy: 'workspaceFolder',
};

export interface RecordedEvent {
  type: ServerEvent;
  data: unknown;
}

export interface HarnessOptions {
  identityAdapters?: readonly AgentIdentityAdapter[];
  /** Files written into userData before the domain is created. */
  files?: Record<string, string>;
  userData?: string;
  runtime?: FakeRuntime;
  replay?: FirstPaint | null;
  /** ScrollbackPort.replayBeforeLaunch's answer. */
  before?: FirstPaint | null;
  stopping?: boolean;
  e2e?: boolean;
  env?: Record<string, string>;
  /** Replaces the feed gap's Stop-time size lookup. */
  transcriptSize?: (path: string) => Promise<number>;
  platform?: NodeJS.Platform;
  resolveCommand?: (command: string) => string | undefined;
  /** Default true: the first reconcile (`adopted([])`) has run, so starts can spawn. */
  reconciled?: boolean;
  /** Args LaunchPort.prepareLaunch appends, as the MCP host does (e.g. Claude's `--settings`). */
  launchArgs?: (sessionId: string, userData: string) => string[];
  /** LaunchPort.closeHeard: null unless given. */
  closeHeard?: (sessionId: string) => Promise<void> | null;
  clis?: AgentDefinition[];
  firstMessageRefusal?: 'message-invalid' | 'messaging-off';
  firstMessageError?: string;
}

const tempDirs: string[] = [];
const domains: Domain[] = [];

/** For afterEach: disposes every harness's domain and removes the temp dirs harnesses made. */
export async function disposeHarnesses(): Promise<void> {
  await Promise.all(domains.splice(0).map((d) => d.dispose()));
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

/** A domain over fakes for every port, in a fresh temp userData (posix paths on CI). */
export function harness(opts: HarnessOptions = {}) {
  let userData = opts.userData;
  if (!userData) {
    userData = mkdtempSync(join(tmpdir(), 'conduit-w4-'));
    tempDirs.push(userData);
  }
  const home = join(userData, 'home');
  mkdirSync(home, { recursive: true });
  for (const [name, text] of Object.entries(opts.files ?? {}))
    writeFileSync(join(userData, name), text);
  const runtime = opts.runtime ?? new FakeRuntime();
  const calls = runtime.calls;
  const events: RecordedEvent[] = [];
  const shown: { sessionId: string; data: string }[] = [];
  const recorded: { sessionId: string; data: string }[] = [];
  /** W6's runtime.lastSizeOf, which C1 does not carry. */
  const lastSizes = new Map<string, TermGeometry>();
  const written: { sessionId: string; data: string; generation?: number }[] = [];
  const drafts: { sessionId: string; data: string }[] = [];
  const observed: { sessionId: string; cli: string; entry: unknown }[] = [];
  let codexWatchDeps: CodexWatchDeps | null = null;
  const codexWatchCalls: string[] = [];
  const submitted: {
    sessionId: string;
    text: string;
    bracketed?: boolean;
    settle?: 'gap' | 'quiet';
  }[] = [];
  const resumeIssues = new Map<string, string | null>();
  const attentionListeners = new Set<() => void>();
  const state = {
    stopping: opts.stopping ?? false,
    busy: false,
    replay: opts.replay ?? null,
    before: opts.before ?? null,
  };
  const firstMessages: { sessionId: string; body: string }[] = [];
  const logs: string[] = [];
  const log = (level: string) => (scope: string, msg: string, data?: { file?: unknown }) =>
    logs.push([level, scope, msg, data?.file].filter(Boolean).join(' '));
  const deps: DomainDeps = {
    userData,
    homeDir: home,
    platform: opts.platform ?? process.platform,
    instance: 'inst',
    identityAdapters: opts.identityAdapters,
    e2e: opts.e2e ?? false,
    env: opts.env ?? {},
    transcriptSize: opts.transcriptSize,
    runtime,
    launch: {
      whenLaunchReady: async () => {
        calls.push('whenLaunchReady');
      },
      prepareNativeLaunch: (_id, _def, spec) => ({ ok: true, spec }),
      prepareLaunch: (id, _def, spec, ids) => {
        calls.push(`prepareLaunch:${ids.generation}`);
        return {
          ...spec,
          args: [...spec.args, ...(opts.launchArgs?.(id, userData) ?? [])],
          env: { ...spec.env, CONDUIT_SESSION_TOKEN: 't' },
        };
      },
      closeHeard: (id) => opts.closeHeard?.(id) ?? null,
      onSessionDeleted: async (id) => {
        calls.push(`onSessionDeleted:${id}`);
      },
    },
    drafts: { noteHostInput: (sessionId, data) => drafts.push({ sessionId, data }) },
    observed: {
      record: (sessionId, cli, entry) => observed.push({ sessionId, cli, entry }),
    },
    createCodexWatch: (watchDeps): CodexWatch => {
      codexWatchDeps = watchDeps;
      return {
        track: (id) => codexWatchCalls.push(`track:${id}`),
        untrack: (id) => codexWatchCalls.push(`untrack:${id}`),
        boundFile: () => null,
        linkPosture: () => false,
        getPosture: () => null,
        unlinkPosture: () => undefined,
        dispose: () => undefined,
      };
    },
    scrollback: {
      replayForColdStart: (id) => {
        calls.push(`replay:${id}`);
        return state.replay;
      },
      replayForView: (id) => {
        calls.push(`view:${id}`);
        return state.replay;
      },
      replayBeforeLaunch: (id) => {
        calls.push(`before:${id}`);
        return state.before ?? null;
      },
      show: (sessionId, data) => {
        calls.push('show');
        shown.push({ sessionId, data });
      },
      record: (sessionId, data) => {
        calls.push('record');
        recorded.push({ sessionId, data });
      },
      forget: (id) => calls.push(`forget:${id}`),
    },
    attention: {
      statusOf: () => ({
        busy: state.busy,
        needsAttention: false,
        completedRun: false,
        attentionReason: null,
        completions: 0,
      }),
      onChange: (listener) => {
        attentionListeners.add(listener);
        return () => attentionListeners.delete(listener);
      },
      setResumeIssue: (sessionId, reason) => {
        resumeIssues.set(sessionId, reason);
      },
    },
    typing: {
      submit: async (sessionId, text, o): Promise<SubmitOutcome> => {
        submitted.push({
          sessionId,
          text,
          ...(o?.bracketed === undefined ? {} : { bracketed: o.bracketed }),
          ...(o?.settle === undefined ? {} : { settle: o.settle }),
        });
        return 'submitted';
      },
      submitEnter: async (): Promise<SubmitOutcome> => 'submitted',
      sequence: async (_id, write): Promise<SubmitOutcome> =>
        write() ? 'submitted' : 'write-failed',
      write: (sessionId, data, o) => {
        written.push({
          sessionId,
          data,
          ...(o?.generation === undefined ? {} : { generation: o.generation }),
        });
        return true;
      },
      forget: () => {},
    },
    closeWhenDone: async (id) => {
      calls.push(`closeWhenDone:${id}`);
      await domain.domain.closeSession(id, {});
    },
    firstMessage: {
      refusal: async () => opts.firstMessageRefusal ?? null,
      send: async (sessionId, _def, body) => {
        firstMessages.push({ sessionId, body });
        return opts.firstMessageError ?? null;
      },
    },
    parents: {
      here: () => null,
      midTask: () => state.busy,
      hasEnded: () => false,
      parentElsewhere: () => null,
      mayDirect: () => true,
      byOther: () => false,
      moved: () => {},
    },
    placementRefusal: () => null,
    placementAgreed: () => [],
    placed: () => {},
    openedBeside: () => {},
    spaceRuleChanges: () => [],
    emit: <E extends ServerEvent>(type: E, data: ServerEvents[E]) => {
      events.push({ type, data });
    },
    stopping: () => state.stopping,
    installState: () => 'not-installed',
    detectShells: () => [SHELL],
    detectClis: () => opts.clis ?? [CLAUDE],
    resolveCommand: opts.resolveCommand ?? ((c) => c),
    lastSizeOf: (id) => lastSizes.get(id),
    log: { debug: log('debug'), info: log('info'), warn: log('warn'), error: log('error') },
  };
  const domain: Domain = createDomain(deps);
  domains.push(domain);
  if (opts.reconciled ?? true) domain.adopted([]);
  /** One C2 request; a refusal rejects with the RpcFault. */
  const call = async (method: string, params: Record<string, unknown> = {}): Promise<unknown> => {
    const answer = domain.handle({ id: 1, method, params });
    if (!answer) throw new Error(`not a domain method: ${method}`);
    const a = await answer;
    if ('error' in a) throw a.error;
    if ('reply' in a) return undefined;
    return a.result;
  };
  const create = async (extra: Record<string, unknown> = {}): Promise<string> => {
    const r = (await call('sessions.create', {
      agentId: 'sh',
      home,
      ...extra,
    })) as ServerMethods['sessions.create']['result'];
    if (r.refusal) throw new Error(`Unexpected create refusal: ${r.refusal.reason}`);
    return r.sessionId;
  };
  const types = () => events.map((e) => e.type);
  return {
    userData,
    home,
    runtime,
    calls,
    events,
    types,
    shown,
    recorded,
    lastSizes,
    written,
    drafts,
    observed,
    codexWatch: {
      calls: codexWatchCalls,
      deps: (): CodexWatchDeps => {
        if (codexWatchDeps === null) throw new Error('the domain created no codex watch');
        return codexWatchDeps;
      },
    },
    submitted,
    resumeIssues,
    firstMessages,
    /** Tells the domain attention changed (after flipping `state.busy`). */
    attentionChanged: () => {
      for (const l of attentionListeners) l();
    },
    state,
    logs,
    deps,
    domain,
    call,
    create,
  };
}

export const isFault = (e: unknown, kind: string): boolean =>
  e instanceof RpcFault && e.kind === kind;

export function fakeIdentity(id: AgentIdentityAdapter['id'] = 'claude') {
  const observers: Parameters<AgentIdentityAdapter['observe']>[1][] = [];
  const writes: { conversationId: string; name: string; revision: number }[] = [];
  let exists: Awaited<ReturnType<AgentIdentityAdapter['exists']>> = 'present';
  const adapter: AgentIdentityAdapter = {
    id,
    capabilities: { coupledNaming: true, exactResume: true },
    fresh: async (launch) => ({ argv: [...launch.argv, '--fake-new-conversation'] }),
    resume: async (launch, ref) => ({
      argv: [...launch.argv, '--fake-resume', ref.conversationId],
    }),
    exists: async () => exists,
    setName: async (ref, name, revision) => {
      writes.push({ conversationId: ref.conversationId, name, revision });
    },
    observe: async (_launch, observer) => {
      observers.push(observer);
      observer.bind('conversation-fixture');
    },
  };
  return {
    adapter,
    observers,
    writes,
    setExists: (value: typeof exists) => {
      exists = value;
    },
  };
}
