import type { Result } from '@conduit/workspace/conduit-mcp/types';
import type { SessionParent } from '@conduit/workspace/session-parent';
import type { createLedClose } from './led-close';
import type { StructuredOutput } from './tools';

/** One session a close_session call names. */
export interface PlannedClose {
  /** How results name it: a handle here, an address on another machine. */
  name: string;
  /** Steps below the caller; 0 when the caller doesn't lead it. A list closes the deepest first. */
  depth: number;
  /** Set when another machine has to close it, or to confirm the lead. */
  away?: (signal: AbortSignal) => Promise<Result<StructuredOutput>>;
}
/** What close_session's handler needs to know of the machines around it. */
export interface CloseHelp {
  /** The caller may close it as its lead, now. */
  leads(session: string): boolean;
  named(ref: string): PlannedClose | undefined;
  /** The caller's subagents that are on another machine. */
  childrenAway: readonly PlannedClose[];
  /** For a call with `session`, when it can't be closed from here alone. */
  single?: PlannedClose;
}

/** A session this machine's owner can see, here or on another machine. */
export interface SeenSession extends SessionParent {
  name: string;
  parent: SessionParent | null;
}
export interface ClosePlanDeps {
  led: ReturnType<typeof createLedClose>;
  exists(session: string): boolean;
  /** Machine null is this one, in the sessions and in their parents. */
  seen(): SeenSession[];
  /** A handle, an id or an address. Null when it names nothing known. */
  find(ref: string): SessionParent | null;
  /** close_session on another machine as before, without a word about leading. */
  askPlain(
    target: SessionParent,
    from: string,
    signal: AbortSignal,
  ): Promise<Result<StructuredOutput>>;
}

const MAX_NAMES = 8;
const keyOf = ({ machine, session }: SessionParent) => `${machine ?? ''} ${session}`;
const closedOf = (value: unknown) =>
  typeof value === 'object' && value !== null && 'closed' in value ? value : null;

export type ClosePlan = NonNullable<ReturnType<ReturnType<typeof createClosePlans>>>;

export function createClosePlans(d: ClosePlanDeps) {
  /** Null when the arguments make no sense, which the tool itself says. */
  return function plan(caller: string, args: Record<string, unknown>) {
    const { session, sessions, children } = args;
    if (Object.keys(args).length !== 1) return null;
    const seen = d.seen();
    const names = new Map(seen.map((s) => [keyOf(s), s.name]));
    const entry = (ref: string, target: SessionParent | null) => ({
      ref,
      target,
      name: (target && names.get(keyOf(target))) ?? ref,
      way: target && d.led.wayTo(caller, target),
    });
    const isText = (v: unknown): v is string => typeof v === 'string';
    const refs =
      typeof session === 'string'
        ? [session]
        : Array.isArray(sessions) && sessions.every(isText)
          ? sessions
          : null;
    if (!refs && children !== true) return null;
    const entries = refs
      ? refs.map((ref) => entry(ref, d.find(ref)))
      : seen
          .filter(({ parent }) => parent?.machine === null && parent.session === caller)
          .map((s) => entry(s.name, { machine: s.machine, session: s.session }));
    const only = typeof session === 'string' ? entries[0] : undefined;
    const isLocal = ({ way }: (typeof entries)[number]) => !!way && d.led.isLocal(way);
    /** Everything under each named session, before any of them closes. */
    const below = new Map(
      entries.flatMap(({ name, target }) => {
        if (!target) return [];
        const found = new Map([[keyOf(target), target]]);
        for (const at of found.values())
          for (const s of seen)
            if (s.parent && keyOf(s.parent) === keyOf(at) && !found.has(keyOf(s)))
              found.set(keyOf(s), s);
        found.delete(keyOf(target));
        return [[name, [...found.keys()]] as const];
      }),
    );
    const noteFor = (name: string, closed: ReadonlySet<string>) => {
      const now = new Map(d.seen().map((s) => [keyOf(s), s.name]));
      const open = (below.get(name) ?? []).flatMap((key) =>
        closed.has(key) ? [] : (now.get(key) ?? []),
      );
      if (open.length === 0) return {};
      const more = open.length - MAX_NAMES;
      const list = open.slice(0, MAX_NAMES).join(', ') + (more > 0 ? ` and ${more} more` : '');
      return {
        note: `${open.length} ${open.length === 1 ? 'session below it is' : 'sessions below it are'} still open: ${list}`,
      };
    };

    return {
      led: entries.length > 0 && entries.every(({ way }) => way),
      /** Of `session` alone: where the machines it needs are. */
      crosses: only?.way && !isLocal(only) ? { targetAway: !!only.target?.machine } : null,
      /** What this machine can tell by itself. Another machine checks its own part as it closes. */
      still: () =>
        entries.every(
          (e) =>
            !isLocal(e) ||
            !e.target ||
            !d.exists(e.target.session) ||
            !!d.led.wayTo(caller, e.target),
        ),
      /** `prove`: the policy let it through because the caller leads, so each machine has to confirm it. */
      help(asLead: boolean, prove: boolean): CloseHelp {
        const planned = (e: (typeof entries)[number]): PlannedClose => {
          const { name, target, way } = e;
          const depth = way?.length ?? 0;
          if (!target) return { name, depth };
          if (asLead && way && !isLocal(e) && (prove || target.machine === null))
            return { name, depth, away: (signal) => d.led.close(caller, way, signal) };
          return target.machine === null
            ? { name, depth }
            : { name, depth, away: (signal) => d.askPlain(target, caller, signal) };
        };
        const byRef = new Map(entries.map((e) => [e.ref, planned(e)]));
        return {
          leads(id) {
            const way = asLead && d.led.wayTo(caller, { machine: null, session: id });
            return !!way && d.led.isLocal(way);
          },
          named: (ref) => byRef.get(ref),
          childrenAway: refs ? [] : [...byRef.values()].filter(({ away }) => away),
          ...(only && asLead && !isLocal(only) ? { single: planned(only) } : {}),
        };
      },
      /** Names what is still open under a session that closed, so its lead doesn't lose sight of it. */
      withBelow<T>(result: Result<T>): Result<T> {
        if (!result.ok || typeof result.value !== 'object' || result.value === null) return result;
        const { value } = result;
        const keys = new Map(entries.flatMap((e) => (e.target ? [[e.name, keyOf(e.target)]] : [])));
        if ('results' in value && Array.isArray(value.results)) {
          const done = value.results.filter((r) => r.closed);
          const closed = new Set(done.flatMap((r) => keys.get(r.session) ?? []));
          const results = value.results.map((r) =>
            r.closed ? { ...r, ...noteFor(r.session, closed) } : r,
          );
          return { ok: true, value: { ...value, results } };
        }
        if (!only || !closedOf(value)) return result;
        return { ok: true, value: { ...value, ...noteFor(only.name, new Set()) } };
      },
    };
  };
}
