import { split } from '@conduit/workspace/contracts/machine-id';
import type { Session } from '@conduit/workspace/types';

/** The newest running session among `added`, skipping ids an MCP open asked to keep in the
 *  background (spec 2026-10-27-conduit-mcp-control-tools §3.1, focus). */
export function pickAutoSwitch(
  added: readonly Pick<Session, 'id' | 'status' | 'createdAt'>[],
  suppressed: ReadonlySet<string>,
): string | undefined {
  let best: Pick<Session, 'id' | 'createdAt'> | undefined;
  for (const s of added) {
    // A remote snapshot can introduce every agent on the machine. Only explicit
    // navigation in this window should choose one of them.
    if (split(s.id).machine !== null) continue;
    if (s.status !== 'running' || suppressed.has(s.id)) continue;
    if (!best || s.createdAt > best.createdAt) best = s;
  }
  return best?.id;
}

/** A remote directory snapshot can add rows without the person opening any of them. */
export function keepActiveSession(
  sessions: readonly Pick<Session, 'id'>[],
  active: string | undefined,
): string | undefined {
  if (active !== undefined && sessions.some(({ id }) => id === active)) return active;
  return sessions.find(({ id }) => split(id).machine === null)?.id;
}
