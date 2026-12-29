import { type AttentionEntry, remoteQuieted, type SnoozeMap } from '@conduit/workspace/attention';
import type { QuietState } from '@conduit/workspace/conduit-mcp/ui-types';
import { split } from '@conduit/workspace/contracts/machine-id';
import type { RemoteAgent } from '@conduit/workspace/network/agent-alerts';

/** The bell takes agents on other machines from the directory alone, as the Dock does. */
export function withRemoteNeeds(
  entries: readonly AttentionEntry[],
  agents: readonly RemoteAgent[],
  snoozed: SnoozeMap,
  /** What the owner snoozed or muted on the machines heard from, keyed as the agents are. */
  quiet?: QuietState,
): AttentionEntry[] {
  const now = Date.now();
  const needing = agents.filter(
    (a) => a.needsYou && (snoozed.get(a.key) ?? 0) <= now && !remoteQuieted(a, 'needs', quiet, now),
  );
  const listed = new Set(needing.map((a) => a.key));
  return [
    ...entries.filter(
      // News of an agent there, a ring, has no line in the directory: its own row is all there is.
      ({ kind, sessionId, news }) =>
        kind !== 'session' ||
        !sessionId ||
        split(sessionId).machine === null ||
        (news === true && !listed.has(sessionId)),
    ),
    ...needing.map(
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
