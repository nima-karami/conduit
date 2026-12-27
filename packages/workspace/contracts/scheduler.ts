// Scheduler jobs and limit episodes, persisted in userData/scheduler.json.
// see docs/specs/archive/2026-11-13-scheduler-auto-resume.md §3 "Job (persisted)"
import type { CliKind } from '../conduit-mcp/tool-policy';
import type { SignalSource } from './auto-resume';

export type JobTrigger =
  | { kind: 'in'; delayMs: number }
  | { kind: 'at'; clock: string; zone?: string }
  | { kind: 'every'; everyMs: number; maxRepeats: number }
  | { kind: 'limit-reset'; episodeId: string; resetAt: number; marginMs: number };

export type JobAction = { kind: 'send'; message: string };

/** `proposed` is R8's ask-mode state: it never fires until accepted. */
export type JobState =
  | 'proposed'
  | 'armed'
  | 'waiting'
  | 'checking'
  | 'sending'
  | 'verifying'
  | 'done'
  | 'skipped'
  | 'failed'
  | 'cancelled';

export const TERMINAL_JOB_STATES: readonly JobState[] = ['done', 'skipped', 'failed', 'cancelled'];
export const JOB_HISTORY_MAX = 20;

export interface JobHistoryEntry {
  at: number;
  state: JobState;
  reason?: string;
}

export interface Job {
  /** Absent on local jobs. A corrupt stored identity must never inherit the owner's access. */
  setter?: { person: string; device: string } | null;
  id: string;
  sessionId: string;
  origin: 'user' | 'limit' | 'mcp';
  trigger: JobTrigger;
  action: JobAction;
  nextAt: number;
  state: JobState;
  attempts: number;
  maxAttempts: number;
  createdAt: number;
  history: JobHistoryEntry[];
  /** Time jobs only (R9). */
  firedCount?: number;
  waitingSince?: number;
  /** Time jobs only: Conduit stopped while typing it. Kept until the person sends it again or lets it go. */
  unconfirmedAt?: number;
}

export interface LimitEpisode {
  id: string;
  sessionId: string;
  cli: CliKind | 'other';
  startedAt: number;
  resetAt: number | null;
  source: SignalSource;
  state: 'open' | 'resumed' | 'expired' | 'closed';
  /** Rule episodes: the notice's rule id + reset text, so a restart still knows the same notice. */
  ruleKey?: string;
}

export interface SchedulerFile {
  version: 2;
  jobs: Job[];
  episodes: LimitEpisode[];
  kind?: 'newer';
}

/**
 * `wait` (R13): the session is busy at fire time; the job goes `waiting` with the reason and the
 * Limit monitor calls `Scheduler.recheck` once output has been quiet, or when it gives up.
 */
export type PreFireVerdict =
  | { go: true }
  | { go: false; reason: string }
  | { go: 'wait'; reason: string };
export type DeliveryResult = { ok: true; joined: boolean } | { ok: false; reason: string };
export type AutoResumeMode = 'on' | 'ask' | 'off';
export type SessionAutoResume = 'inherit' | 'on' | 'off';
