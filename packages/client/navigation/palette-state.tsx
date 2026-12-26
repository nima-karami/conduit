import { resolveSessionIcon } from '@conduit/workspace/session-icon';
import type { AgentDefinition, Session } from '@conduit/workspace/types';
import { LiveMark } from '../agent-marks/live-mark';
import { markStateIn, type SeenState } from '../agent-marks/use-mark-state';

/** How a palette row's short tag reads, such as a quick-open file's folder. */
export type PaletteBadgeTone = 'accent' | 'neutral';

/**
 * What a session's row in the search shows of the session itself. Its state is its mark, read by the
 * same rule as its row in the Editor's list, so the two never disagree.
 */
export function sessionRow(
  session: Session,
  agents: AgentDefinition[],
  activeId: string | null | undefined,
  seen: SeenState | null,
) {
  return {
    icon: (
      <LiveMark
        icon={resolveSessionIcon(session, agents)}
        state={markStateIn(session, seen)}
        size={18}
      />
    ),
    current: session.id === activeId,
  };
}
