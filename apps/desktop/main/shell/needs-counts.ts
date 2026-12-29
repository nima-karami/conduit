import { split } from '@conduit/workspace/contracts/machine-id';
import type { RuntimeHealth } from '@conduit/workspace/contracts/server-protocol';
import { TRAY_LIMITS, type TrayCounts } from '@conduit/workspace/contracts/tray-protocol';
import type { SessionStateFields } from '@conduit/workspace/session-icon';
import { type TrayNeeds, trayCounts } from '@conduit/workspace/tray-counts';
import type { ServerLifecycleState } from '../engine/server-lifecycle';

export interface NeedsCounts {
  accessRequests(count: number): void;
  libraryApprovals(count: number): void;
  remoteAgents(list: NonNullable<TrayNeeds['remoteAgents']>, machineQuestions: number): void;
  /** Snoozes and mutes of agents on other machines, as the window heard them from there. */
  quietThere(sessions: NonNullable<TrayNeeds['quiet']>['sessions']): void;
  /** Messages on other machines that need the owner, as the windows heard them from there. */
  messagesThere(ids: readonly string[]): void;
  sessions(list: readonly (SessionStateFields & { id: string })[]): void;
  needs(state: {
    requests: { open: TrayNeeds['openRequests'] };
    waitingAsks: number;
    awaitingApproval?: TrayNeeds['awaitingApproval'];
    remoteAsks?: readonly unknown[] | undefined;
    attention?: TrayNeeds['attention'];
    quiet?: TrayNeeds['quiet'];
  }): void;
  health(state: RuntimeHealth['state']): void;
  connection(state: ServerLifecycleState['state']): void;
  dispose(): void;
}

const same = (a: TrayCounts, b: TrayCounts) =>
  a.running === b.running && a.needsYou === b.needsYou && a.health === b.health;

/**
 * The counts the Dock and the status icon show, from events main already receives (mac-app spec
 * §5). Zeros would claim that no agent is running, so they always come with a health that says why.
 */
export function createNeedsCounts(d: {
  publish(counts: TrayCounts): void;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}): NeedsCounts {
  let published: TrayCounts = { running: 0, needsYou: 0, health: 'starting', stopping: null };
  let sessions: Parameters<NeedsCounts['sessions']>[0] | null = null;
  let needs: TrayNeeds | null = null;
  let health: RuntimeHealth['state'] | null = null;
  let accessRequests = 0;
  let libraryApprovals = 0;
  let remoteAgents: NonNullable<TrayNeeds['remoteAgents']> = [];
  let machineQuestions = 0;
  let there: NonNullable<TrayNeeds['quiet']>['sessions'] = {};
  let messages: readonly string[] = [];
  let timer: unknown = null;
  let disposed = false;

  const current = () => {
    if (!sessions || !needs || !health) return null;
    return trayCounts(sessions, health, null, {
      ...needs,
      quiet: {
        sessions: { ...there, ...needs.quiet?.sessions },
        threads: needs.quiet?.threads ?? {},
      },
      accessCount: accessRequests,
      libraryCount: libraryApprovals,
      remoteAgents,
      machineQuestions,
      messagesThere: messages,
    });
  };
  const publish = (next: TrayCounts | null) => {
    if (timer !== null) d.clearTimer(timer);
    timer = null;
    if (disposed || !next || same(next, published)) return;
    published = next;
    d.publish(next);
  };
  const changed = () => {
    if (disposed) return;
    timer ??= d.setTimer(() => publish(current()), TRAY_LIMITS.countsCoalesceMs);
  };

  d.publish(published);
  return {
    accessRequests(count) {
      accessRequests = count;
      changed();
    },
    libraryApprovals(count) {
      libraryApprovals = count;
      changed();
    },
    remoteAgents(list, questions) {
      remoteAgents = list;
      machineQuestions = questions;
      changed();
    },
    quietThere(list) {
      // Only other machines': this one's comes from its engine, which ends entries itself.
      there = Object.fromEntries(
        Object.entries(list).filter(([key]) => split(key).machine !== null),
      );
      changed();
    },
    messagesThere(ids) {
      messages = ids;
      changed();
    },
    sessions(list) {
      sessions = list;
      changed();
    },
    needs(state) {
      needs = {
        openRequests: state.requests.open,
        waitingAsks: state.waitingAsks,
        awaitingApproval: state.awaitingApproval,
        remoteAskCount: state.remoteAsks?.length,
        attention: state.attention,
        quiet: state.quiet,
      };
      changed();
    },
    health(state) {
      health = state;
      changed();
    },
    connection(state) {
      // Counts resume with the snapshot that follows a connect.
      if (state === 'connected') return;
      const last = current() ?? published;
      if (state === 'connecting' && last.health === 'starting') return;
      sessions = null;
      needs = null;
      health = null;
      publish({ ...last, health: 'unavailable' });
    },
    dispose() {
      disposed = true;
      publish(null);
    },
  };
}
