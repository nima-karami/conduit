import type { AgentNode } from '@conduit/workspace/agent-node';
import { agentOwnState } from '@conduit/workspace/sidebar-state';
import { useOptionalSidebarTreeState } from '../sessions/sidebar-tree-state';
import { markState } from './mark-state';
import type { MarkState } from './pose';

/** What the Editor's list remembers: how far each agent was seen, and who is asking. */
export interface SeenState {
  runtime: { seen: Readonly<Record<string, number>> };
  askSessionIds: ReadonlySet<string>;
}

/**
 * The state of an agent shown outside the Editor's list, by the same rule as its row there, so the
 * two never disagree. Without the list's memory of what was seen, nothing counts as unseen.
 */
export function markStateIn(session: AgentNode, list: SeenState | null): MarkState {
  return markState(
    agentOwnState(
      session,
      list?.runtime.seen[session.id] ?? Number.POSITIVE_INFINITY,
      list?.askSessionIds.has(session.id) ?? false,
    ),
    session.remote?.offline === true,
  );
}

export function useMarkStateOf(): (session: AgentNode) => MarkState {
  const tree = useOptionalSidebarTreeState();
  return (session) => markStateIn(session, tree);
}
