import type { NetworkErrorCode } from '@conduit/protocol/network/result';
import { split } from '@conduit/workspace/contracts/machine-id';
import type { ServerUiState } from '@conduit/workspace/protocol';
import { useLayoutEffect, useState } from 'react';
import { subscribeTerminal } from '../bridge';
import { reason } from '../host/remote-session';

const RECONNECTING = 'Reconnecting — input paused';
type Link = 'up' | 'down' | NetworkErrorCode;

/** A terminal of this computer waits for its service. One on another machine asks at once: the
 *  transport keeps the question and asks again when the machine is back. */
export function mayStart(sessionId: string, server: ServerUiState): boolean {
  return split(sessionId).machine !== null || server.state === 'connected';
}

/** Why this terminal can't take input now; null when it can. An agent on another machine depends on
 *  its own channel, never on this computer's service. */
export function useInputPaused(sessionId: string, server: ServerUiState): string | null {
  const remote = split(sessionId).machine !== null;
  const [seen, setSeen] = useState<{ id: string; link: Link }>({ id: sessionId, link: 'down' });
  // Before the terminal asks to start: a machine that is offline refuses at once.
  useLayoutEffect(() => {
    if (!remote) return;
    return subscribeTerminal((id, event) => {
      if (id !== sessionId) return;
      if (event.t === 'snapshot') setSeen({ id, link: 'up' });
      else if (event.t === 'refused' && event.error !== 'controlled_by_other')
        setSeen({ id, link: event.error === 'machine_offline' ? 'down' : event.error });
    });
  }, [remote, sessionId]);

  if (!remote) {
    if (server.state === 'connected') return null;
    return server.state === 'connecting' || server.state === 'reconnecting'
      ? RECONNECTING
      : "Input paused — background service isn't running";
  }
  const link = seen.id === sessionId ? seen.link : 'down';
  if (link === 'up') return null;
  return link === 'down' ? RECONNECTING : reason(link);
}
