import type { AttentionEntry } from '@conduit/workspace/attention';
import type { Session } from '@conduit/workspace/types';

/** The center footer's facts (docs/specs/archive/2026-11-02-sidebar-agent-tree.md §7). Pure. */
export interface StatusBarModel {
  /** Where the shown agent runs; null in a browser that shows none. */
  machine: string | null;
  branch: string | null;
  worktree: string | null;
  liveCount: number;
  attentionCount: number;
  firstAttention: AttentionEntry | null;
  /** The soonest deadline of a call blocked on a request (ISO), for the footer's countdown. */
  waitingUntil: string | null;
  showCommandHint: boolean;
}

/** `entries` is the needYouEntries projection only, never the legacy attentionEntries. */
export function buildStatusBarModel(input: {
  sessions: readonly Session[];
  activeId: string | undefined;
  machine: string | null;
  entries: readonly AttentionEntry[];
  waitingUntil?: string | null;
}): StatusBarModel {
  const { sessions } = input;
  const entries = input.entries.filter((entry) => !entry.news);
  const active = sessions.find((s) => s.id === input.activeId);
  const root = active?.activeRepoRoot;
  const git = root === undefined ? undefined : active?.repoGit?.[root];
  const linked = git?.isWorktree && git.worktreeName ? git.worktreeName : null;
  return {
    machine: input.machine,
    branch: git?.kind === 'branch' && git.branch ? git.branch : null,
    worktree: active ? (active.worktree ?? linked) : null,
    liveCount: sessions.filter((s) => s.status === 'running').length,
    attentionCount: entries.length,
    firstAttention: entries[0] ?? null,
    waitingUntil: input.waitingUntil ?? null,
    showCommandHint: active !== undefined,
  };
}
