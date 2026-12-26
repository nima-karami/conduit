import { split } from '@conduit/workspace/contracts/machine-id';
import { useCallback, useSyncExternalStore } from 'react';
import { AGENTS_STR } from '../dashboard/agents/agents-strings';
import { pushToast } from '../overlays/toast-store';
import { useDirectory } from '../shell/seams';
import { terminalControl } from '../terminal/terminal-control';
import { AgentControl } from './agent-control';

/** An agent's place in the agent bar for who types to it. Empty while nobody else could. */
export function SessionControl({
  sessionId,
  onTaken,
  phone = false,
}: {
  sessionId: string;
  phone?: boolean;
  onTaken(sessionId: string): void;
}) {
  const directory = useDirectory();
  const state = useSyncExternalStore(terminalControl.subscribe, () =>
    terminalControl.get(sessionId),
  );
  const { machine, id } = split(sessionId);
  const onKept = useCallback((message: string) => pushToast({ message, variant: 'info' }), []);
  if (!state) return null;
  const access = directory?.sessions.find(
    (entry) => entry.machine === machine && entry.session === id,
  )?.access;
  // Here a key takes control as long as nobody else has it, so there is nothing to press.
  const mayTake =
    machine === null ? state.person !== null : access !== undefined && access !== 'view';
  if (phone && !(mayTake && !state.you) && state.asked.length === 0) return null;
  return (
    <AgentControl
      state={state}
      me={directory?.me ?? null}
      personOf={(person) => ({
        id: person,
        name:
          directory?.people.find((entry) => entry.id === person)?.name ?? AGENTS_STR.someoneElse,
      })}
      mayTake={mayTake}
      onTake={() => {
        terminalControl.take(sessionId);
        onTaken(sessionId);
      }}
      onRelease={() => terminalControl.release(sessionId)}
      onAnswer={(person, allow) => terminalControl.answer(sessionId, person, allow)}
      onKept={onKept}
    />
  );
}
