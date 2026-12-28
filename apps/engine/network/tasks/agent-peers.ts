import { ensureTrace } from '@conduit/node-support/trace';
import { type Channel, ChannelClosed } from '@conduit/protocol/network/channel';
import { agentDown } from '@conduit/protocol/network/channel-messages';
import type { NetworkPeer } from '@conduit/protocol/network/peer';
import type { NetworkErrorCode } from '@conduit/protocol/network/result';
import type { AgentCall, CallOutcome } from '@conduit/protocol/network/tasks';
import type { NetworkLog } from '../session/accept';
import { refuse } from './calls';

type Answer = CallOutcome | 'offline' | 'lost';
/** The other machine says `timeout` itself after a minute. This is for one that says nothing at all. */
const SILENT_MS = 75_000;
/** Tools at work on one machine at once. Its terminals share the link's 256 channels with them. */
const TOOLS_MAX = 64;
/** The machine is there, so nobody may read that it is offline. */
const refusals: readonly NetworkErrorCode[] = [
  'no_access',
  'remote_off',
  'machine_needs_update',
  'limit',
];

/** Calls to agents on other machines, over one channel for each machine. */
export function createAgentPeers(peer: Pick<NetworkPeer, 'open'>, log?: NetworkLog) {
  /** Machines already written down as away: a try after that is not news. */
  const away = new Set<string>();
  type Line = { channel: Channel; waiting: Map<string, (answer: Answer) => void> };
  const lines = new Map<string, Promise<Line>>();
  const rooms = new Map<string, { used: number; queue: Set<() => void> }>();
  function connect(machine: string, ended: () => void) {
    return peer.open(machine, 'rpc', 'agent').then((channel) => {
      const waiting: Line['waiting'] = new Map();
      channel.onMessage((body) => {
        const answer = agentDown.parse(JSON.parse(body));
        const settle = waiting.get(answer.id);
        // These say nothing about whether the call was carried out, or will be.
        if (!answer.ok && ['timeout', 'stale'].includes(answer.error)) return settle?.('lost');
        settle?.(
          answer.ok
            ? { ok: true, value: answer.value }
            : { ok: false, error: answer.error, message: answer.message },
        );
      });
      channel.onClose(() => {
        ended();
        for (const settle of [...waiting.values()]) settle('lost');
      });
      return { channel, waiting };
    });
  }
  function line(machine: string) {
    const known = lines.get(machine);
    if (known) return known;
    const opening = connect(machine, () => lines.delete(machine));
    lines.set(machine, opening);
    opening.catch(() => lines.delete(machine));
    return opening;
  }
  /** Resolves with false when no place came free in time, or its caller left. */
  function enter(machine: string, signal: AbortSignal) {
    if (signal.aborted) return Promise.resolve(false);
    const room = rooms.get(machine) ?? { used: 0, queue: new Set() };
    rooms.set(machine, room);
    if (room.used < TOOLS_MAX) {
      room.used++;
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
      const settle = (entered: boolean) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', giveUp);
        room.queue.delete(next);
        resolve(entered);
      };
      const next = () => settle(true);
      const giveUp = () => settle(false);
      const timer = setTimeout(giveUp, SILENT_MS);
      signal.addEventListener('abort', giveUp);
      room.queue.add(next);
    });
  }
  function leave(machine: string) {
    const room = rooms.get(machine);
    if (!room) return;
    const [next] = room.queue;
    if (next) next();
    else if (--room.used === 0) rooms.delete(machine);
  }
  /** Null when that took too long, or its caller left meanwhile. */
  async function inTime(opening: Promise<Line>, until: number, signal?: AbortSignal) {
    let giveUp = () => {};
    const over = new Promise<null>((resolve) => {
      giveUp = () => resolve(null);
    });
    const timer = setTimeout(giveUp, until - Date.now());
    signal?.addEventListener('abort', giveUp);
    if (signal?.aborted) giveUp();
    try {
      const open = await Promise.race([opening, over]);
      return signal?.aborted || Date.now() >= until ? null : open;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', giveUp);
    }
  }
  async function speak(
    opening: () => Promise<Line>,
    call: AgentCall,
    until: number,
    signal?: AbortSignal,
  ): Promise<Answer> {
    const line = opening();
    let open: Line | null;
    try {
      open = await inTime(line, until, signal);
    } catch (error) {
      if (!(error instanceof ChannelClosed)) throw error;
      const { code } = error;
      return code && refusals.includes(code) ? refuse(code) : 'offline';
    }
    if (!open) {
      // Nothing was sent, and nothing may be. The others go on using the common line.
      if (signal) void line.then(({ channel }) => channel.close()).catch(() => {});
      return 'offline';
    }
    const { channel, waiting } = open;
    const stop = () => channel.close();
    signal?.addEventListener('abort', stop);
    const answered = new Promise<Answer>((resolve) => {
      const timer = setTimeout(() => settle('lost'), until - Date.now());
      const settle = (answer: Answer) => {
        clearTimeout(timer);
        waiting.delete(call.id);
        resolve(answer);
      };
      waiting.set(call.id, settle);
      channel.send(JSON.stringify(call)).catch(() => settle('lost'));
    });
    if (!signal) return answered;
    return answered.finally(() => {
      signal.removeEventListener('abort', stop);
      channel.close();
    });
  }
  async function carry(machine: string, call: AgentCall, signal?: AbortSignal): Promise<Answer> {
    const until = Date.now() + SILENT_MS;
    if (!signal) return speak(() => line(machine), call, until);
    if (!(await enter(machine, signal))) return refuse('limit');
    try {
      return await speak(() => connect(machine, () => {}), call, until, signal);
    } finally {
      leave(machine);
    }
  }
  return {
    /** With `signal` it has a channel to itself. Closing that is how the other machine learns to stop. */
    ask(machine: string, call: AgentCall, signal?: AbortSignal): Promise<Answer> {
      return ensureTrace(async () => {
        const since = Date.now();
        const answer = await carry(machine, call, signal);
        const result = typeof answer === 'string' ? answer : answer.ok ? 'ok' : answer.error;
        const quiet = result === 'ok' || (result === 'offline' && away.has(machine));
        if (result === 'offline') away.add(machine);
        else away.delete(machine);
        log?.[quiet ? 'debug' : 'warn']('network', 'A call to another machine ended', {
          callId: call.id,
          tool: call.body.tool === 'run' ? call.body.name : call.body.tool,
          result,
          durationMs: Date.now() - since,
        });
        return answer;
      });
    },
  };
}
