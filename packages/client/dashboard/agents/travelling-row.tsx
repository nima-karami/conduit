import type { SessionEntry } from '@conduit/protocol/network/directory';
import { qualify } from '@conduit/workspace/contracts/machine-id';
import { type HTMLAttributes, useRef } from 'react';
import { agentRow, useTraveller } from '../../motion/travellers';

/**
 * A row that stands for an agent. It goes along to wherever the next page lists the same agent; the
 * id is the one the Editor knows it by.
 */
export function TravellingRow({
  as: Tag = 'div',
  agent,
  ...rest
}: HTMLAttributes<HTMLElement> & { as?: 'div' | 'li'; agent: string }) {
  const row = useRef<HTMLDivElement & HTMLLIElement>(null);
  useTraveller(row, agentRow(agent));
  return <Tag ref={row} {...rest} data-agent={agent} />;
}

export const agentId = (
  at: Pick<SessionEntry, 'machine' | 'session'>,
  thisMachine: string | null,
): string => qualify(at.machine === thisMachine ? null : at.machine, at.session);
