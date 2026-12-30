import type { StuckScreen } from '@conduit/workspace/cli-stuck-screens';
import type {
  ReportedRecord,
  ReportedStatus,
  RuntimeEvent,
  TerminalRuntime,
} from '@conduit/workspace/contracts/terminal-runtime';
import type { AgentStatusText, AttentionReason } from '@conduit/workspace/types';
import type {
  AttentionEdge,
  AttentionPort,
  NeedsYouFact,
  ServerAttentionSnapshot,
} from '../contracts/server-ports';
import { type BellScanState, countBareBells } from '../sessions/ansi';
import { SessionActivity } from '../sessions/session-activity';
import { scanInertOutput } from '../sessions/terminal-output';

/** Today's sweep cadence: at most half the busy window, so idle detection lags ≤ 750 ms. */
const ATTENTION_SWEEP_MS = 750;
const STATUS_TEXT_RESEND_MS = 250;
/** As long as a program may be quiet and still count as busy. */
const QUIET_MS = 1500;
/** Terminals that can't be looked up must not look busy forever. */
const FIND_MS = 10_000;

interface Reported {
  status: Exclude<ReportedStatus, null>;
  needsAttention: boolean;
  /** Episode latch, as SessionActivity's: one edge until acknowledged. */
  armed: boolean;
  completedRun: boolean;
}

export interface ServerAttentionDeps {
  runtime: Pick<TerminalRuntime, 'on'>;
  now?: () => number;
  sweepMs?: number;
  sessionName?: (sessionId: string) => string | undefined;
}

const sameText = (a: AgentStatusText | undefined, b: AgentStatusText | undefined) =>
  a?.text === b?.text && a?.more === b?.more;

const RING_NUMBER_MS = 1000;

function recordText(
  record: Pick<ReportedRecord, 'title' | 'msg'>,
  duplicateTitle?: readonly (string | undefined)[],
) {
  const title = duplicateTitle?.includes(record.title) ? undefined : record.title;
  return [title, record.msg].filter(Boolean).join(' · ');
}

function blockedReport(status: ReportedStatus | undefined) {
  if (status?.state === 'blocked') return status;
  const children = status?.records?.filter((child) => child.state === 'blocked') ?? [];
  return children.sort((a, b) => (a.id < b.id ? -1 : 1))[0];
}

const childOrder = { blocked: 0, error: 1, working: 2, idle: 3, done: 4 } as const;

function statusTextOf(
  status: NonNullable<ReportedStatus>,
  duplicateTitle: readonly (string | undefined)[],
): AgentStatusText | undefined {
  const root = recordText(status, duplicateTitle);
  if (root) return { text: root };
  const children = [...(status.records ?? [])]
    .filter((child) => recordText(child))
    .sort((a, b) => childOrder[a.state] - childOrder[b.state] || (a.id < b.id ? -1 : 1));
  const child = children[0];
  if (!child || childOrder[child.state] > childOrder.working) return undefined;
  return { text: recordText(child), ...(children.length > 1 ? { more: children.length - 1 } : {}) };
}

/**
 * All of attention (C7 AttentionPort). A program's OSC 7501 report drives it wherever it reports;
 * the output heuristics (bells, the inert scan) apply only to programs that don't (D34).
 */
export class ServerAttention implements AttentionPort {
  private readonly activity = new SessionActivity();
  private readonly reported = new Map<string, Reported>();
  private readonly bells = new Map<string, BellScanState>();
  private readonly inertTails = new Map<string, string>();
  /**
   * The sidebar's facts (docs/specs/archive/2026-11-02-sidebar-agent-tree.md §4). Completions outlive
   * spawn/exit resets on purpose, so a relaunch never resurrects an unseen run as new.
   */
  private readonly completions = new Map<string, number>();
  private readonly finished = new Map<string, AgentStatusText>();
  /** The number of the latest finish or ring, so that seeing one never clears a later one. */
  private readonly episodes = new Map<string, number>();
  /**
   * Numbers start at the time the engine started, not at 1: a mark a device held over a restart
   * would otherwise name, and clear, a new finish.
   */
  private readonly episodeBase: number;
  private readonly seenCompletions = new Map<string, number>();
  private readonly ringNumbered = new Map<string, number>();
  private readonly terminalTitles = new Map<string, string>();
  private readonly publishedText = new Map<
    string,
    Pick<ServerAttentionSnapshot, 'statusText' | 'blockedStatusText' | 'finishedMessage'>
  >();
  private readonly textSentAt = new Map<string, number>();
  private readonly textTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly reasons = new Map<string, Exclude<AttentionReason, null>>();
  /** Kept apart from `reasons`: visibility acknowledges those, but not a screen still stuck. */
  private readonly stuck = new Map<string, StuckScreen>();
  /**
   * The Limit monitor's "needs you" (auto-resume can't proceed). Apart from `stuck` because the
   * host's screen pass clears that one, and it survives a PTY exit (spec 2026-11-13 R1).
   */
  private readonly resumeIssues = new Map<string, string>();
  /** Window ids presence reported, so clearAll can drop every one of them. */
  private readonly windows = new Set<number>();
  private readonly edgeListeners = new Set<(edge: AttentionEdge) => void>();
  private readonly changeListeners = new Set<() => void>();
  /**
   * Programs that ran before this engine did, until they show what they do; the time ends the wait. Only a report outlives
   * an engine, so a quiet one could be at work.
   */
  private readonly unknown = new Map<string, number>();
  /** While the terminals are looked up: those that are known already. Every other one is unknown. */
  private finding: { known: Set<string>; until: number } | undefined;
  private readonly now: () => number;
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly off: () => void;

  constructor(private readonly deps: ServerAttentionDeps) {
    this.now = deps.now ?? Date.now;
    this.episodeBase = this.now();
    this.finding = { known: new Set(), until: this.now() + FIND_MS };
    this.off = deps.runtime.on((e) => this.record(e));
    this.timer = setInterval(() => this.sweep(), deps.sweepMs ?? ATTENTION_SWEEP_MS);
    this.timer.unref();
  }

  statusOf(sessionId: string): ServerAttentionSnapshot {
    const stuckReason = this.resumeIssues.get(sessionId) ?? this.stuck.get(sessionId)?.reason;
    const facts = {
      attentionReason:
        stuckReason !== undefined ? ('stuck' as const) : (this.reasons.get(sessionId) ?? null),
      ...(stuckReason !== undefined ? { stuckReason } : {}),
      completions: this.completions.get(sessionId) ?? 0,
      ...(this.episodes.has(sessionId) ? { episode: this.episodes.get(sessionId) } : {}),
      ...(this.seenCompletions.has(sessionId)
        ? { seenCompletions: this.seenCompletions.get(sessionId) }
        : {}),
      ...(this.isUnknown(sessionId) ? { activityUnknown: true as const } : {}),
      ...this.publishedText.get(sessionId),
    };
    const base = this.activity.statusOf(sessionId);
    const r = this.reported.get(sessionId);
    if (!r) return { ...base, ...facts };
    return {
      busy: r.status.state === 'working',
      needsAttention:
        r.needsAttention ||
        (r.status.state !== 'blocked' && this.reasons.get(sessionId) === 'blocked'),
      completedRun: base.completedRun || r.completedRun,
      ...facts,
    };
  }

  /** Every terminal that still runs was found. */
  found(): void {
    if (!this.finding) return;
    this.finding = undefined;
    this.changed();
  }

  private isUnknown(sessionId: string): boolean {
    return this.unknown.has(sessionId) || this.finding?.known.has(sessionId) === false;
  }

  private known(sessionId: string): boolean {
    const was = this.isUnknown(sessionId);
    this.unknown.delete(sessionId);
    this.finding?.known.add(sessionId);
    return was;
  }

  needsYouFacts(): NeedsYouFact[] {
    const ids = new Set<string>([...this.reported.keys(), ...this.resumeIssues.keys()]);
    return [...ids].map((sessionId) => {
      const blocked = blockedReport(this.reported.get(sessionId)?.status);
      const statusText = this.publishedText.get(sessionId)?.blockedStatusText?.text;
      return {
        sessionId,
        blocked: blocked ? blocked.kind : false,
        ...(statusText ? { statusText } : {}),
        visible: this.activity.isVisible(sessionId),
        resumeIssue: this.resumeIssues.get(sessionId) ?? null,
      };
    });
  }

  lastOutputAt(sessionId: string): number | undefined {
    return this.activity.lastOutputAt(sessionId);
  }

  setStuck(sessionId: string, stuck: StuckScreen | null): void {
    const prev = this.stuck.get(sessionId);
    if (stuck === null) {
      if (!prev) return;
      this.stuck.delete(sessionId);
    } else {
      if (prev?.kind === stuck.kind && prev.reason === stuck.reason) return;
      this.stuck.set(sessionId, stuck);
    }
    this.changed();
  }

  setVisible(windowId: number, ids: readonly string[]): boolean {
    this.windows.add(windowId);
    const factBefore = this.factKey();
    let changed = this.activity.setVisible(windowId, ids);
    for (const id of ids) {
      if (this.acknowledgeReported(id)) changed = true;
      if (this.reasons.delete(id)) changed = true;
    }
    if (changed || factBefore !== this.factKey()) this.changed();
    return changed;
  }

  dropWindow(windowId: number): void {
    const factBefore = this.factKey();
    this.windows.delete(windowId);
    this.activity.dropWindow(windowId);
    if (factBefore !== this.factKey()) this.changed();
  }

  /**
   * Typing is not an acknowledgment, only seeing a session is (v0.51): input sent into a hidden
   * session keeps its badge. See docs/specs/archive/2026-08-21-attention-signal-quality.md.
   */
  recordInput(_sessionId: string, _now: number): void {}

  clearAll(): void {
    for (const windowId of [...this.windows]) this.dropWindow(windowId);
  }

  onEdge(listener: (edge: AttentionEdge) => void): () => void {
    this.edgeListeners.add(listener);
    return () => this.edgeListeners.delete(listener);
  }

  /** statusOf changed: compose re-sends `sessions.changed`, as today's scheduleActivityBroadcast. */
  onChange(listener: () => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  dispose(): void {
    clearInterval(this.timer);
    this.off();
    for (const timer of this.textTimers.values()) clearTimeout(timer);
    this.textTimers.clear();
  }

  setResumeIssue(sessionId: string, reason: string | null): void {
    if (reason === null) {
      if (!this.resumeIssues.delete(sessionId)) return;
    } else {
      if (this.resumeIssues.get(sessionId) === reason) return;
      this.resumeIssues.set(sessionId, reason);
    }
    this.changed();
  }

  forgetSession(sessionId: string): void {
    const factBefore = this.factKey();
    this.reset(sessionId);
    this.resumeIssues.delete(sessionId);
    this.completions.delete(sessionId);
    this.episodes.delete(sessionId);
    this.seenCompletions.delete(sessionId);
    this.ringNumbered.delete(sessionId);
    this.finished.delete(sessionId);
    this.publishedText.delete(sessionId);
    this.textSentAt.delete(sessionId);
    this.activity.forget(sessionId);
    this.unknown.delete(sessionId);
    if (factBefore !== this.factKey()) this.changed();
  }

  /** Blocked and stuck are not for looking at: they stay until the agent goes on. */
  seen(sessionId: string, episode: number): void {
    if (this.episodes.get(sessionId) !== episode) return;
    let changed = false;
    if (this.reasons.get(sessionId) === 'bell') changed = this.reasons.delete(sessionId);
    const completions = this.completions.get(sessionId) ?? 0;
    if (completions > (this.seenCompletions.get(sessionId) ?? 0)) {
      this.seenCompletions.set(sessionId, completions);
      changed = true;
    }
    if (changed) this.changed();
  }

  sweep(): void {
    const now = this.now();
    const swept = this.activity.sweep(now);
    let changed = swept.changed;
    if (this.finding && now >= this.finding.until) this.found();
    for (const [id, until] of this.unknown) if (now >= until && this.known(id)) changed = true;
    for (const edge of swept.edges)
      if (!this.reported.has(edge.id)) this.edge({ sessionId: edge.id, kind: edge.kind });
    // A reporting program's report is authoritative, so its output never counts twice.
    for (const id of swept.completedIds)
      if (!this.reported.has(id)) {
        this.complete(id);
        this.publishText(id);
        changed = true;
      }
    if (changed) this.changed();
  }

  private record(e: RuntimeEvent): void {
    if (e.type === 'spawned') {
      this.reset(e.sessionId);
      this.publishText(e.sessionId);
      this.activity.recordSpawn(e.sessionId, this.now());
      if (e.resumed) this.unknown.set(e.sessionId, this.now() + QUIET_MS);
      else this.known(e.sessionId);
      this.changed();
    } else if (e.type === 'exit') {
      this.reset(e.sessionId);
      this.publishText(e.sessionId);
      this.activity.recordExit(e.sessionId);
      this.known(e.sessionId);
      this.changed();
    } else if (e.type === 'data') this.output(e.sessionId, e.data);
    else if (e.type === 'status') this.status(e.sessionId, e.status);
    else if (e.type === 'title') {
      this.terminalTitles.set(e.sessionId, e.title);
      this.queueText(e.sessionId);
    }
  }

  private output(sessionId: string, data: string): void {
    // The busy clock still runs for a reporting program: the notice gate reads lastOutputAt; its
    // heuristic edges are dropped in sweep and its flags come from the report.
    const scan = countBareBells(data, this.bells.get(sessionId));
    this.bells.set(sessionId, scan.state);
    const inert = scanInertOutput(this.inertTails.get(sessionId) ?? '', data);
    this.inertTails.set(sessionId, inert.tail);
    if (inert.inert) return;
    const becameBusy = this.activity.recordOutput(sessionId, this.now(), data.length, scan.bells);
    // The bell reason has no episode latch, unlike the legacy edge: every unseen bell raises it,
    // and the next run of output (Working again) puts it down. Heuristics only (D34).
    let reasonChanged = false;
    if (!this.reported.has(sessionId)) {
      if (scan.bells > 0 && !this.activity.isVisible(sessionId)) {
        // A program may ring without end, and each number is news to every client: while a ring
        // stands unseen, later ones get a number at most once a second.
        const now = this.now();
        if (
          this.reasons.get(sessionId) !== 'bell' ||
          now - (this.ringNumbered.get(sessionId) ?? 0) >= RING_NUMBER_MS
        ) {
          this.ringNumbered.set(sessionId, now);
          this.nextEpisode(sessionId);
          reasonChanged = true;
          this.reasons.set(sessionId, 'bell');
        }
      } else if (becameBusy && this.reasons.get(sessionId) === 'bell') {
        this.reasons.delete(sessionId);
        reasonChanged = true;
      }
    }
    const becameKnown = this.known(sessionId);
    if (becameBusy || reasonChanged || becameKnown) this.changed();
  }

  private status(sessionId: string, status: ReportedStatus): void {
    const before = this.statusOf(sessionId);
    const factBefore = this.factKey();
    this.applyStatus(sessionId, status);
    if (status) this.known(sessionId);
    const after = this.statusOf(sessionId);
    if (
      before.busy !== after.busy ||
      before.activityUnknown !== after.activityUnknown ||
      before.needsAttention !== after.needsAttention ||
      before.attentionReason !== after.attentionReason ||
      before.completions !== after.completions ||
      factBefore !== this.factKey()
    ) {
      this.publishText(sessionId);
      this.changed();
    } else this.queueText(sessionId);
  }

  private textOf(sessionId: string) {
    const status = this.reported.get(sessionId)?.status;
    const blocked = blockedReport(status);
    const child = blocked && 'id' in blocked ? blocked : undefined;
    const childText = child && recordText(child);
    const otherText = status?.records?.filter(
      (child) => child !== blocked && recordText(child),
    ).length;
    const visible =
      status &&
      (blocked ||
        status.state === 'working' ||
        status.state === 'error' ||
        ((status.state === 'idle' || status.state === 'unreported') &&
          status.records?.some((child) => child.state === 'working')));
    const statusText = childText
      ? { text: childText, ...(otherText ? { more: otherText } : {}) }
      : visible
        ? this.reportText(sessionId, status)
        : undefined;
    return {
      statusText,
      blockedStatusText: blocked && (!child || childText) ? statusText : undefined,
      finishedMessage: this.finished.get(sessionId),
    };
  }

  private reportText(sessionId: string, status: NonNullable<ReportedStatus>) {
    return statusTextOf(status, [
      this.deps.sessionName?.(sessionId),
      this.terminalTitles.get(sessionId),
    ]);
  }

  private clearTextTimer(sessionId: string): void {
    clearTimeout(this.textTimers.get(sessionId));
    this.textTimers.delete(sessionId);
  }

  private publishText(sessionId: string): boolean {
    this.clearTextTimer(sessionId);
    const before = this.publishedText.get(sessionId);
    const after = this.textOf(sessionId);
    if (
      sameText(before?.statusText, after.statusText) &&
      sameText(before?.blockedStatusText, after.blockedStatusText) &&
      sameText(before?.finishedMessage, after.finishedMessage)
    )
      return false;
    this.publishedText.set(sessionId, after);
    this.textSentAt.set(sessionId, this.now());
    return true;
  }

  private queueText(sessionId: string): void {
    if (this.textTimers.has(sessionId)) return;
    const wait =
      STATUS_TEXT_RESEND_MS - (this.now() - (this.textSentAt.get(sessionId) ?? -Infinity));
    if (wait <= 0) {
      if (this.publishText(sessionId)) this.changed();
      return;
    }
    const timer = setTimeout(() => {
      if (this.publishText(sessionId)) this.changed();
    }, wait);
    timer.unref();
    this.textTimers.set(sessionId, timer);
  }

  /**
   * Compared, not tracked per path: visibility and membership move through several paths. Only
   * facts that can raise or resolve a request count, so a plain idle/working report stays quiet.
   */
  private factKey(): string {
    return JSON.stringify(
      this.needsYouFacts().filter((f) => f.blocked !== false || f.resumeIssue !== null),
    );
  }

  private applyStatus(sessionId: string, status: ReportedStatus): void {
    const prev = this.reported.get(sessionId);
    // Evidence gathered under the other authority must not complete a run under this one, or a
    // program that stops reporting right after a reported Done would count that run twice.
    if ((prev === undefined) !== (status === null))
      this.activity.resetCompletionEvidence(sessionId);
    if (!status) {
      this.reported.delete(sessionId);
      this.reasons.delete(sessionId);
      return;
    }
    const r: Reported = prev ?? {
      status,
      needsAttention: false,
      armed: false,
      completedRun: false,
    };
    const wasWorking = prev?.status.state === 'working';
    const wasBlocked = blockedReport(prev?.status) !== undefined;
    const blocked = blockedReport(status);
    r.status = status;
    this.reported.set(sessionId, r);
    if (!blocked) this.reasons.delete(sessionId);
    else if (!wasBlocked && !this.activity.isVisible(sessionId))
      this.reasons.set(sessionId, 'blocked');
    const completed = wasWorking && (status.state === 'done' || status.state === 'idle');
    if (completed) this.complete(sessionId);
    if (completed || (status.state === 'done' && this.completions.has(sessionId))) {
      const text = this.reportText(sessionId, status);
      if (text) this.finished.set(sessionId, text);
      else this.finished.delete(sessionId);
    }
    if (status.state === 'working') {
      r.needsAttention = false;
      r.armed = false;
    } else {
      if (wasWorking) r.completedRun = true;
      // Only an entry into waiting arms: a repeated `blocked` report is the same episode.
      const waiting =
        wasWorking || (status.state === 'blocked' && prev?.status.state !== 'blocked');
      if (waiting && !r.armed && !this.activity.isVisible(sessionId)) {
        r.needsAttention = true;
        r.armed = true;
        this.edge({ sessionId, kind: 'run-end' });
      }
    }
  }

  private acknowledgeReported(sessionId: string): boolean {
    const r = this.reported.get(sessionId);
    if (!r) return false;
    r.armed = false;
    if (!r.needsAttention) return false;
    r.needsAttention = false;
    return true;
  }

  private complete(sessionId: string): void {
    this.finished.delete(sessionId);
    this.completions.set(sessionId, (this.completions.get(sessionId) ?? 0) + 1);
    this.nextEpisode(sessionId);
  }

  private nextEpisode(sessionId: string): void {
    this.episodes.set(sessionId, (this.episodes.get(sessionId) ?? this.episodeBase) + 1);
  }

  private reset(sessionId: string): void {
    this.clearTextTimer(sessionId);
    this.terminalTitles.delete(sessionId);
    this.reported.delete(sessionId);
    this.reasons.delete(sessionId);
    this.stuck.delete(sessionId);
    this.bells.delete(sessionId);
    this.inertTails.delete(sessionId);
  }

  private edge(edge: AttentionEdge): void {
    for (const listener of this.edgeListeners) listener(edge);
  }

  private changed(): void {
    for (const listener of this.changeListeners) listener();
  }
}
