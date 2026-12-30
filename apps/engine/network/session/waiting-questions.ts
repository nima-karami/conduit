import type { RequestView } from '@conduit/workspace/conduit-mcp/request-types';
import type { PendingAsk } from '@conduit/workspace/contracts/server-protocol';

type Asked = Pick<RequestView, 'session' | 'source' | 'kind'> & { remote?: unknown };

/** The sessions somebody is asked something for. Conduit's own `attend` row only says it is blocked. */
export function askedSessions(
  asks: readonly Pick<PendingAsk, 'callerSessionId'>[],
  requests: readonly Asked[],
): Set<string> {
  return new Set([
    ...asks.map((a) => a.callerSessionId),
    ...requests.flatMap(({ session, source, kind, remote }) =>
      remote || !session || (source === 'observed' && kind === 'attend') ? [] : [session],
    ),
  ]);
}

/**
 * What a session's directory row says: how many questions it has; 0 where it needs its owner with
 * nothing asked of them, the one need another device may snooze out of sight; else nothing.
 */
export function rowAsks(
  session: string,
  needsYou: boolean,
  waiting: ReadonlyMap<string, number>,
  asked: ReadonlySet<string>,
): number | undefined {
  return waiting.get(session) || (needsYou && !asked.has(session) ? 0 : undefined);
}

/**
 * The sessions of this machine that wait for an answer, each with how many questions another device's
 * bell lists for it: one for each permission asked. Zero where the agent is its only row there.
 */
export function waitingQuestions(
  asks: readonly Pick<PendingAsk, 'callerSessionId'>[],
  requests: readonly Asked[],
): Map<string, number> {
  const bySession = new Map<string, number>();
  for (const { callerSessionId } of asks)
    bySession.set(callerSessionId, (bySession.get(callerSessionId) ?? 0) + 1);
  for (const { session, source, remote } of requests)
    if (!remote && source !== 'message' && session && !bySession.has(session))
      bySession.set(session, 0);
  return bySession;
}
