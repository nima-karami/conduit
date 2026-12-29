import { split } from '../contracts/machine-id';
import type { Session } from '../types';

/** `machine` is null for a session on the machine that holds the record. */
export interface SessionParent {
  machine: string | null;
  session: string;
}

/** `parentOf`, for what only a lead may do: null too when another person made that agent its parent. */
export const leadOf = (
  session: Pick<Session, 'openedBy' | 'treeParentId' | 'parentByOther'>,
): SessionParent | null => (session.parentByOther ? null : parentOf(session));

/**
 * The agent that directs a session now. Who opened it is history and only the starting value: a person
 * can move it. See docs/specs/2026-12-26-cross-machine-subagents.md §3.
 */
export function parentOf(
  session: Pick<Session, 'openedBy' | 'treeParentId'>,
): SessionParent | null {
  const { openedBy, treeParentId } = session;
  if (treeParentId === null) return null;
  if (treeParentId !== undefined) {
    const { machine, id } = split(treeParentId);
    return { machine, session: id };
  }
  if (!openedBy) return null;
  return openedBy.sessionId === undefined
    ? { machine: openedBy.machineId, session: openedBy.handle }
    : { machine: null, session: openedBy.sessionId };
}
