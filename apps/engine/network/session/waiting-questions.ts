import type { RequestView } from '@conduit/workspace/conduit-mcp/request-types';
import type { PendingAsk } from '@conduit/workspace/contracts/server-protocol';

/**
 * The sessions of this machine that wait for an answer, each with how many questions another device's
 * bell lists for it: one for each permission asked. Zero where the agent is its only row there.
 */
export function waitingQuestions(
  asks: readonly Pick<PendingAsk, 'callerSessionId'>[],
  requests: readonly (Pick<RequestView, 'session' | 'source'> & { remote?: unknown })[],
): Map<string, number> {
  const bySession = new Map<string, number>();
  for (const { callerSessionId } of asks)
    bySession.set(callerSessionId, (bySession.get(callerSessionId) ?? 0) + 1);
  for (const { session, source, remote } of requests)
    if (!remote && source !== 'message' && session && !bySession.has(session))
      bySession.set(session, 0);
  return bySession;
}
