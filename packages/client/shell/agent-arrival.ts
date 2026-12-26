import type { Directory } from '@conduit/protocol/network/directory';
import type { NetworkErrorCode } from '@conduit/protocol/network/result';
import { split } from '@conduit/workspace/contracts/machine-id';
import { sessionMachine } from '../sessions/session-machine';
import type { NetworkStore } from './seams';

/** Quicker than this reads as an ordinary click. */
export const SAY_AFTER_MS = 400;
/** The transport gives up on an attach after as long. */
export const ARRIVAL_LIMIT_MS = 30_000;

/** `left`: the person asked for another one meanwhile. */
type Arrival = 'here' | 'failed' | 'left';
export interface AgentArrivalDeps {
  /** This window holds the agent, so it can be opened. */
  has(id: string): boolean;
  /** Asks the agent's machine for it. False: refused or unreachable. */
  attach(id: string): Promise<boolean>;
  /** Says that it is still loading. Returns what takes the notice away. */
  say(id: string): () => void;
}

/** Waits for the agent a person asked for last, before this window holds it. */
export function createAgentArrival({ has, attach, say }: AgentArrivalDeps) {
  let waiting: { id: string; result: Promise<Arrival>; settle(how: Arrival): void } | null = null;

  function wait(id: string): Promise<Arrival> {
    if (waiting?.id === id) return waiting.result;
    waiting?.settle('left');
    const { promise, resolve } = Promise.withResolvers<Arrival>();
    let hide: (() => void) | undefined;
    const notice = setTimeout(() => {
      hide = say(id);
    }, SAY_AFTER_MS);
    const deadline = Date.now() + ARRIVAL_LIMIT_MS;
    let limit: ReturnType<typeof setTimeout> | undefined;
    const mine = { id, result: promise, settle };
    function settle(how: Arrival) {
      if (waiting !== mine) return;
      waiting = null;
      clearTimeout(notice);
      clearTimeout(limit);
      hide?.();
      resolve(how);
    }
    waiting = mine;
    // One on this computer comes with the state by itself.
    const limitRemaining = () => {
      limit = setTimeout(() => settle('failed'), Math.max(0, deadline - Date.now()));
    };
    if (split(id).machine === null) limitRemaining();
    else
      void attach(id).then(
        (ok) => {
          if (!ok) return settle('failed');
          changed();
          // Once the workbench answered, only delivery of its state can still be late.
          if (waiting === mine) limitRemaining();
        },
        () => settle('failed'),
      );
    return promise;
  }
  /** The agents this window holds changed. */
  function changed() {
    if (waiting && has(waiting.id)) waiting.settle('here');
  }
  return { wait, changed };
}

/** Why an agent that was asked for didn't come. It has ended only when its machine no longer lists it. */
export function whyNotHere(
  id: string,
  directory: Directory | null,
  status: ReturnType<NetworkStore['status']>,
): NetworkErrorCode {
  const at = split(id);
  if (at.machine === null) return 'session_ended';
  if (status !== 'online' || !directory) return 'cloud_unreachable';
  const machine = directory.machines.find((one) => one.id === at.machine);
  const session = directory.sessions.find(
    (one) => one.machine === at.machine && one.session === at.id,
  );
  if (!session && (!machine || machine.access === 'locked')) return 'no_access';
  if (sessionMachine(machine, session).online === false) return 'machine_offline';
  if (machine && machine.access !== 'locked' && !machine.remoteAccess) return 'remote_off';
  return session && session.state !== 'ended' ? 'invalid' : 'session_ended';
}
