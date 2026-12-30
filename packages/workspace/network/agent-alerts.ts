/** Which agents on other machines alert and count, on Desktop and in the browser (spec core §5 "Alerts"). */
import type { Directory } from '@conduit/protocol/network/directory';
import { remoteQuieted } from '../attention';
import type { QuietState } from '../conduit-mcp/ui-types';
import { qualify, split } from '../contracts/machine-id';

export interface RemoteAgent {
  /** The id the app knows this session by. */
  key: string;
  machine: string;
  session: string;
  title: string;
  machineName: string;
  needsYou: boolean;
  working: boolean;
  turns: number | undefined;
  /** Its open questions; 0 where it needs you for another reason. */
  questions: number;
  /** Its machine says that nothing is asked of its owner, so snooze may take it out of sight. */
  quietable: boolean;
}

/** A timer stands still while the computer sleeps, so none waits longer than this. */
export const wakeIn = (at: number, now: number) => Math.min(60_000, Math.max(0, at - now));

/** Questions that wait on another machine for its owner, of agents that run elsewhere. */
export interface WaitingMachine {
  machine: string;
  machineName: string;
  questions: number;
}

export type AgentAlert = Pick<RemoteAgent, 'key' | 'machine' | 'title' | 'machineName'> & {
  /** Null for a question waiting on the machine, whose agent isn't named. */
  session: string | null;
  finished: boolean;
};

function reachable(directory: Directory) {
  return new Map(
    directory.machines.flatMap((machine) =>
      machine.access !== 'locked' && machine.online && machine.remoteAccess
        ? [[machine.id, machine] as const]
        : [],
    ),
  );
}

/** Mine on every other machine and those I have Control of, where the machine answers. */
export function myAgents(directory: Directory | null, thisMachine: string | null): RemoteAgent[] {
  if (!directory) return [];
  const online = reachable(directory);
  const listed = new Set(directory.machines.map(({ id }) => id));
  return directory.sessions.flatMap((row) => {
    if (row.machine === thisMachine || row.access === 'view' || row.state === 'ended') return [];
    const machine = online.get(row.machine);
    // A single shared session comes without its machine's row.
    if (!machine && (listed.has(row.machine) || !row.online)) return [];
    return [
      {
        key: qualify(row.machine, row.session),
        machine: row.machine,
        session: row.session,
        title: row.title,
        machineName: machine?.name ?? row.machineName ?? 'another machine',
        needsYou: row.state === 'needs_you',
        working: row.state === 'working',
        turns: row.turns,
        questions: row.asks ?? 0,
        quietable: row.asks === 0,
      },
    ];
  });
}

/** This computer's own come from its engine, so it is left out. */
export function waitingMachines(
  directory: Directory | null,
  thisMachine: string | null,
): WaitingMachine[] {
  if (!directory) return [];
  return [...reachable(directory).values()].flatMap(({ id, owner, name, asks }) =>
    id !== thisMachine && owner === directory.me && asks
      ? [{ machine: id, machineName: name, questions: asks }]
      : [],
  );
}

export const agentAlertText = ({
  title,
  session,
  machineName,
  finished,
}: Pick<AgentAlert, 'title' | 'session' | 'machineName' | 'finished'>): string =>
  session === null
    ? `A question is waiting on ${machineName}`
    : `${title} on ${machineName} ${finished ? 'finished' : 'is waiting'}`;

/**
 * Compares each directory with the one before. `null` means the directory can't be read: what is there
 * next was already there, so it alerts nothing. `ended` are alerts that no longer hold.
 */
export function createAgentAlerts() {
  let previous: {
    agents: Map<string, RemoteAgent>;
    machines: Set<string>;
    questions: Map<string, number>;
  } | null = null;
  /** Machines whose waiting questions were alerted. */
  const asked = new Set<string>();
  /** Alerts still standing, each with whether the agent waited when it was raised. */
  const standing = new Map<string, boolean>();
  /** Needs that started during a snooze, each with when that ends: they alert then, once. */
  const deferred = new Map<string, number>();
  return {
    next(
      directory: Directory | null,
      thisMachine: string | null,
      /** Where it is known: what the owner snoozed or muted on those machines. */
      quiet?: QuietState,
    ): { alerts: AgentAlert[]; ended: string[]; wakeAt?: number } {
      if (!directory) {
        previous = null;
        return { alerts: [], ended: [] };
      }
      const agents = new Map(myAgents(directory, thisMachine).map((a) => [a.key, a]));
      const ended = [...standing].flatMap(([key, waited]) => {
        const now = agents.get(key);
        return !now || (waited ? !now.needsYou : now.working) ? [key] : [];
      });
      for (const key of ended) standing.delete(key);
      const alerts: AgentAlert[] = [];
      const questions = new Map<string, number>();
      for (const { machine, machineName, questions: count } of waitingMachines(
        directory,
        thisMachine,
      )) {
        questions.set(machine, count);
        if (!previous?.machines.has(machine) || count <= (previous.questions.get(machine) ?? 0))
          continue;
        asked.add(machine);
        const key = `machine:${machine}`;
        alerts.push({ key, machine, session: null, title: '', machineName, finished: false });
      }
      for (const machine of asked)
        if (!questions.has(machine)) {
          asked.delete(machine);
          ended.push(`machine:${machine}`);
        }
      const alert = ({ key, machine, session, title, machineName, needsYou }: RemoteAgent) => {
        standing.set(key, needsYou);
        return { key, machine, session, title, machineName };
      };
      const answering = reachable(directory);
      const now = Date.now();
      for (const [key, until] of deferred) {
        const agent = agents.get(key);
        // A machine that is gone for now may still wait when it is back.
        if (!agent && !answering.has(split(key).machine as string)) continue;
        const kept = quiet?.sessions[key];
        const end = typeof kept === 'number' && kept > now ? kept : until;
        if (!agent?.needsYou || kept === 'muted') deferred.delete(key);
        else if (agent.quietable && end > now) deferred.set(key, end);
        else {
          deferred.delete(key);
          alerts.push({ ...alert(agent), finished: false });
        }
      }
      for (const agent of agents.values()) {
        if (!previous?.machines.has(agent.machine)) continue;
        const before = previous.agents.get(agent.key);
        // Unseen on another person's machine is access just given, not a question just asked.
        if (
          !before &&
          directory.machines.find((m) => m.id === agent.machine)?.owner !== directory.me
        )
          continue;
        const finished =
          before?.turns !== undefined && agent.turns !== undefined && agent.turns > before.turns;
        if (!finished && !(agent.needsYou && !before?.needsYou)) continue;
        if (remoteQuieted(agent, agent.needsYou ? 'needs' : 'news', quiet, now)) {
          const until = quiet?.sessions[agent.key];
          if (agent.needsYou && !before?.needsYou && typeof until === 'number')
            deferred.set(agent.key, until);
          continue;
        }
        alerts.push({ ...alert(agent), finished });
      }
      previous = { agents, machines: new Set(answering.keys()), questions };
      return {
        alerts,
        ended,
        ...(deferred.size ? { wakeAt: Math.min(...deferred.values()) } : {}),
      };
    },
  };
}
