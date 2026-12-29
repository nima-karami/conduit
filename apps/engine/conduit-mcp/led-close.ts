// A lead closes the sessions it leads, on any machine. Each machine answers only from its own record of
// who directs a session: docs/specs/2026-12-26-cross-machine-subagents.md §2.6.

import { type SessionAddress, sessionAddress } from '@conduit/protocol/network/directory';
import { TASK_CHAIN_MAX } from '@conduit/protocol/network/tasks';
import type { Result } from '@conduit/workspace/conduit-mcp/types';
import type { SessionParent } from '@conduit/workspace/session-parent';
import { z } from 'zod';
import { type Fail, fail } from './control-tools';
import type { StructuredOutput } from './tools';

/** From the session right under the lead down to the one to close. */
type Way = readonly SessionParent[];

/** The agents a request already crossed, the first caller first, without the one that sends it now. */
const crossed = z.array(sessionAddress).max(TASK_CHAIN_MAX);
/** What one machine sends another beside `session`. A version without it refuses the call as invalid_args. */
const ledArgs = z.strictObject({
  session: z.string(),
  led: z.literal(true),
  path: z.array(sessionAddress).max(TASK_CHAIN_MAX - 1),
  via: crossed,
});
/** Read before the request is checked, so only for an agent of the same owner. */
export const crossedBefore = (args: unknown): SessionAddress[] =>
  z.object({ led: z.literal(true), via: crossed }).safeParse(args).data?.via ?? [];

/** Why the way as a lead did not work, when the way without it still may. */
type Fallback = 'not_led' | 'needs_update';
export const mayTryWithoutLeading = (r: Result<unknown>): boolean =>
  !r.ok && (['not_led', 'needs_update'] satisfies Fallback[]).some((why) => why === r.error.reason);

const notLed = (): Fail =>
  fail('out_of_reach', 'You do not lead that session, as far as its machine knows.', {
    reason: 'not_led' satisfies Fallback,
    hint: 'close it alone with session',
  });

export interface LedCloseDeps {
  /** This machine in the network, or null while signed out. */
  here(): string | null;
  exists(session: string): boolean;
  /** From this machine's record. */
  leadOf(session: string): SessionParent | null;
  /** From the directory: good for finding the way, never for deciding. */
  leadElsewhere(agent: SessionParent): SessionParent | null;
  /** The machine belongs to the owner of this one. */
  owns(machine: string): boolean;
  machineName(machine: string): string;
  /** close_session on that machine, as the agent in `from`. */
  ask(
    machine: string,
    args: Record<string, unknown>,
    from: string,
    signal: AbortSignal,
  ): Promise<Result<StructuredOutput>>;
}

type End =
  /** The session is on this machine, and every step to it held. */
  | { at: 'here'; session: string }
  | { at: 'away'; from: string; to: SessionParent & { machine: string }; rest: Way };

export function createLedClose(d: LedCloseDeps) {
  const local = ({ machine, session }: SessionParent): SessionParent => ({
    machine: machine === d.here() ? null : machine,
    session,
  });
  const same = (a: SessionParent | null, b: SessionParent) =>
    a !== null && a.machine === b.machine && a.session === b.session;
  const leadHere = (session: string) => {
    const lead = d.leadOf(session);
    return lead && local(lead);
  };

  function wayTo(lead: string, target: SessionParent): Way | null {
    const way: SessionParent[] = [];
    let at: SessionParent | null = local(target);
    while (at && !(at.machine === null && at.session === lead)) {
      const here: SessionParent = at;
      if (way.length === TASK_CHAIN_MAX || way.some((step) => same(step, here))) return null;
      if (here.machine !== null && !d.owns(here.machine)) return null;
      way.unshift(here);
      const up = here.machine === null ? leadHere(here.session) : d.leadElsewhere(here);
      at = up && local(up);
    }
    return at && way.length > 0 ? way : null;
  }

  /** Checks the steps that this machine records. Null: one of them doesn't hold. */
  function follow(lead: SessionParent, way: Way): End | null {
    let at = local(lead);
    for (const [i, step] of way.entries()) {
      const next = local(step);
      if (next.machine !== null)
        return at.machine === null && d.owns(next.machine)
          ? {
              at: 'away',
              from: at.session,
              to: { machine: next.machine, session: next.session },
              rest: way.slice(i + 1),
            }
          : null;
      if (!d.exists(next.session) || !same(leadHere(next.session), at)) return null;
      at = next;
    }
    return at.machine === null ? { at: 'here', session: at.session } : null;
  }

  /** The other machine's answer, in words that name it. */
  async function forward(
    { from, to, rest }: Extract<End, { at: 'away' }>,
    via: readonly SessionAddress[],
    signal: AbortSignal,
  ): Promise<Result<StructuredOutput>> {
    const here = d.here();
    const path = rest.map(({ machine, session }) => ({ machine: machine ?? here, session }));
    const out = await d.ask(
      to.machine,
      { session: to.session, led: true, path, via },
      from,
      signal,
    );
    if (out.ok) return out;
    const name = d.machineName(to.machine);
    if (out.error.code === 'invalid_args')
      return fail(
        'peer_incompatible',
        `Update Conduit on ${name}, or close it alone with session.`,
        {
          reason: 'needs_update' satisfies Fallback,
        },
      );
    if (out.error.reason === 'machine_offline')
      return fail(
        'peer_unreachable',
        rest.length === 0
          ? `${name} is offline. Nothing was closed.`
          : `${name} is offline, so it can’t confirm that you lead this session. Nothing was closed.`,
      );
    if (out.error.reason === 'timeout')
      return fail(
        'timed_out',
        `${name} did not answer in time. It may have closed. Check list_sessions.`,
      );
    return out;
  }

  return {
    wayTo,
    /** For an agent on another machine: every step up to it is recorded here. */
    isBelow(lead: { machine: string; session: string; own: boolean }, session: string): boolean {
      const seen = new Set<string>();
      let at = session;
      while (lead.own && d.exists(at) && !seen.has(at) && seen.size < TASK_CHAIN_MAX) {
        seen.add(at);
        const up = leadHere(at);
        if (!up) return false;
        if (up.machine !== null) return same(up, lead);
        at = up.session;
      }
      return false;
    },
    /** Every step is recorded on this machine, so nobody else has to be asked. */
    isLocal: (way: Way) => way.every(({ machine }) => machine === null),
    async close(lead: string, way: Way, signal: AbortSignal): Promise<Result<StructuredOutput>> {
      const end = follow({ machine: null, session: lead }, way);
      const here = d.here();
      if (end?.at !== 'away' || !here) return notLed();
      return forward(end, end.from === lead ? [] : [{ machine: here, session: lead }], signal);
    },
    /** What an agent on another machine of the same owner asks as a lead. */
    received(from: { machine: string; session: string; own: boolean }, args: unknown) {
      const asked = ledArgs.safeParse(args);
      if (!asked.success) return fail('invalid_args', 'That is not a close as a lead.');
      const { session, path, via } = asked.data;
      const known = () => via.every(({ machine }) => machine === d.here() || d.owns(machine));
      const way = [{ machine: null, session }, ...path];
      const now = () => (from.own && known() ? follow(from, way) : null);
      const end = now();
      if (!end) return notLed();
      return {
        ok: true as const,
        end,
        /** Who asked first. */
        first: via[0] ?? { machine: from.machine, session: from.session },
        /** A closed session has no lead any more, and it did not change hands. */
        still: () => (end.at === 'here' && !d.exists(end.session)) || now() !== null,
        forward: async (signal: AbortSignal) => {
          const next = now();
          const sender = { machine: from.machine, session: from.session };
          return next?.at === 'away' ? forward(next, [...via, sender], signal) : notLed();
        },
      };
    },
  };
}
