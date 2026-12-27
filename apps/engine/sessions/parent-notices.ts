import type { SessionParent } from '@conduit/workspace/session-parent';
import type { ParentChange } from './parent-moves';

export interface ParentNotice {
  to: SessionParent;
  text: string;
}
/** How `reader`'s machine names an agent: its own by handle, any other by full address. */
type NameOf = (agent: SessionParent, reader: string | null) => string;

/** One message for each agent that a move concerns. The person's move is a fact to them, not a request. */
export function parentNotices({ session, from, to }: ParentChange, name: NameOf): ParentNotice[] {
  const agent: SessionParent = { machine: null, session };
  const ofAgent = to
    ? `Your parent is now ${name(to, null)}: it directs this session.`
    : 'You have no parent agent now. You answer to the human.';
  const task = from
    ? ` ${name(from, null)} no longer directs you. If it gave you a task that is still open, report that one to it.`
    : '';
  const notices: ParentNotice[] = [{ to: agent, text: `The human moved you. ${ofAgent}${task}` }];
  if (to)
    notices.push({
      to,
      text: `${name(agent, to.machine)} is now your subagent. The human moved it to you${
        from ? ` from ${name(from, to.machine)}` : ''
      }.`,
    });
  if (from)
    notices.push({
      to: from,
      text: `${name(agent, from.machine)} is no longer your subagent. The human moved it. ${
        to ? `${name(to, from.machine)} directs it now.` : 'It has no parent now.'
      } A task you gave it that is still open stays yours.`,
    });
  return notices;
}
