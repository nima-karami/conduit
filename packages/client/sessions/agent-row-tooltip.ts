import { NATIVE_LAUNCH_REFUSAL_MESSAGES } from '@conduit/workspace/contracts/native-launch';
import type { Session } from '@conduit/workspace/types';
import {
  CANT_START_TITLE,
  MISSING_HOME_TITLE,
  notFoundSegments,
  resumeRefusalMessage,
} from '../agent-setup/agent-scope-copy';

type RowField = 'agent' | 'path' | 'worktree';

/** One fact of the row tooltip ('' = nothing to show). */
export function fieldValue(session: Session, agentLabel: string, field: RowField): string {
  switch (field) {
    case 'agent':
      return agentLabel;
    case 'path':
      return session.cwd ?? session.home;
    case 'worktree':
      return session.worktree ?? '';
  }
}

/** Why a stopped session will not start, for the row's tooltip. */
export function cantStartReason(session: Session): string {
  if (session.homeMissing) return `${CANT_START_TITLE}: ${MISSING_HOME_TITLE}`;
  if (session.startRefusal?.reason === 'native_permissions')
    return `${CANT_START_TITLE}: ${NATIVE_LAUNCH_REFUSAL_MESSAGES[session.startRefusal.problem]}`;
  if (session.startRefusal?.reason === 'conversation-resume')
    return resumeRefusalMessage[session.startRefusal.problem];
  if (session.startRefusal?.reason === 'unresolvable')
    return `${CANT_START_TITLE}: ${notFoundSegments(session.startRefusal.command)
      .map((s) => s.text)
      .join('')}`;
  return '';
}

/** The agent row's tooltip: the facts the row has no room for, one per line. */
export function agentRowTooltip(o: {
  session: Session;
  agentLabel: string;
  state: string;
  space?: string;
  extra?: readonly (string | undefined)[];
}): string {
  const { session } = o;
  const worktree = fieldValue(session, o.agentLabel, 'worktree');
  return [
    session.name,
    [o.state, o.space].filter(Boolean).join(' · '),
    fieldValue(session, o.agentLabel, 'agent'),
    fieldValue(session, o.agentLabel, 'path'),
    worktree ? `worktree ${worktree}` : '',
    cantStartReason(session),
    ...(o.extra ?? []),
  ]
    .filter(Boolean)
    .join('\n');
}
