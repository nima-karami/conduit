import type { AttentionEntry, SnoozeMap } from '@conduit/workspace/attention';
import { split } from '@conduit/workspace/contracts/machine-id';
import type { RemoteAgent } from '@conduit/workspace/network/agent-alerts';

/** The bell takes agents on other machines from the directory alone, as the Dock does. */
export function withRemoteNeeds(
  entries: readonly AttentionEntry[],
  agents: readonly RemoteAgent[],
  snoozed: SnoozeMap,
): AttentionEntry[] {
  const now = Date.now();
  return [
    ...entries.filter(
      ({ kind, sessionId }) =>
        kind !== 'session' || !sessionId || split(sessionId).machine === null,
    ),
    ...agents
      .filter((a) => a.needsYou && (snoozed.get(a.key) ?? 0) <= now)
      .map(
        (a): AttentionEntry => ({
          key: `session:${a.key}`,
          kind: 'session',
          sessionId: a.key,
          threadId: null,
          reason: null,
          handle: null,
          agentStatus: { name: `${a.title} on ${a.machineName}`, text: 'Needs you' },
          questions: a.questions,
        }),
      ),
  ];
}
