import type { AccessCheck, Principal } from '@conduit/protocol/network/access';
import type { Job } from '@conduit/workspace/contracts/scheduler';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { z } from 'zod';
import { RpcFault } from '../transport/pipe';
import { allowed } from './config/config-part';
import { type ClientPart, parsed, typeOf } from './part';
import type { SessionEditsDeps } from './sessions/session-edits';

const id = z.string().min(1).max(128);
const trigger = z.union([
  z.strictObject({ kind: z.literal('in'), delayMs: z.number() }),
  z.strictObject({ kind: z.literal('at'), clock: z.string(), zone: z.string().optional() }),
  z.strictObject({ kind: z.literal('every'), everyMs: z.number(), maxRepeats: z.number() }),
]);
const timer = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('timer:set'),
    schedule: z.strictObject({
      id: id.optional(),
      sessionId: id,
      message: z.string(),
      trigger,
      origin: z.enum(['manual', 'limit']).optional(),
    }),
  }),
  z.strictObject({ type: z.literal('timer:sendOnce'), sessionId: id, message: z.string() }),
  z.strictObject({ type: z.literal('timer:sendNow'), id }),
  z.strictObject({ type: z.literal('timer:renew'), id }),
  z.strictObject({ type: z.literal('timer:cancel'), id }),
]);
const resume = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('timer:setSessionAutoResume'),
    sessionId: id,
    mode: z.enum(['on', 'off']),
  }),
  z.strictObject({
    type: z.literal('timer:offer'),
    sessionId: id,
    action: z.enum(['arm', 'dismiss']),
  }),
]);
type Edit = z.infer<typeof timer>;
type State = Extract<HostToWebview, { type: 'timer:state' }>;
type Fire = Extract<HostToWebview, { type: 'timer:fired' }>;

export interface TimersDeps {
  editTimer(edit: Edit, setter: NonNullable<Job['setter']>): Promise<void>;
  timerSession(id: string): string | undefined;
  timerState(): State;
  setterName(id: string): string | undefined;
}

function timerSessions(message: Edit, ownerOf: TimersDeps['timerSession']): string[] {
  if (message.type === 'timer:sendOnce') return [message.sessionId];
  if (message.type === 'timer:set') {
    const { id, sessionId } = message.schedule;
    if (id === undefined) return [sessionId];
    // Editing a schedule touches both the previous and the new session.
    const previous = ownerOf(id);
    return previous ? [previous, sessionId] : [];
  }
  const session = ownerOf(message.id);
  return session ? [session] : [];
}
export function timerResources(
  message: unknown,
  lookup: TimersDeps['timerSession'],
): string[] | null {
  const result = timer.safeParse(message);
  return result.success ? timerSessions(result.data, lookup) : null;
}

export function createTimersPart(
  d: TimersDeps &
    Pick<SessionEditsDeps, 'run'> & {
      who: Principal;
      access: Pick<AccessCheck, 'decide'> | null;
      machine(): string | null;
      later(make: () => HostToWebview | null): void;
      emit(message: HostToWebview): void;
    },
) {
  function allows(action: 'view' | 'type', session: string) {
    const machine = d.machine();
    return (
      machine !== null &&
      d.access?.decide(d.who, action, { kind: 'session', machine, session }).ok === true
    );
  }
  function state(): State {
    const view = d.timerState();
    const sees = (row: { sessionId: string }) => allows('view', row.sessionId);
    const controls = (sessionId: string) => allows('type', sessionId);
    return {
      ...view,
      schedules: view.schedules.filter(sees).map((row) => {
        const { setterName: _setterName, ...schedule } = row;
        if (!controls(row.sessionId)) return { ...schedule, message: '' };
        const setterName = d.setterName(row.id);
        return { ...schedule, ...(setterName && { setterName }) };
      }),
      jobs: view.jobs
        ?.filter(sees)
        .map(({ setter: _setter, ...job }) =>
          controls(job.sessionId) ? job : { ...job, action: { kind: 'send', message: '' } },
        ),
      offer: view.offer && allowed(d) ? view.offer : null,
      episodes: view.episodes?.filter(sees),
    };
  }
  let waiting = false;
  /** One waits at most: it is made as it leaves. */
  function changed() {
    if (waiting) return;
    waiting = true;
    d.later(() => {
      waiting = false;
      return state();
    });
  }
  async function edit(raw: unknown) {
    const message = parsed(timer, raw);
    const sessions = timerSessions(message, d.timerSession);
    if (d.who.via !== 'client' || !sessions.length || sessions.some((id) => !allows('type', id)))
      throw new RpcFault('refused', 'access-ended');
    const { person, device } = d.who;
    try {
      await d.editTimer(message, { person, device });
    } catch (error) {
      if (!(error instanceof RpcFault)) throw error;
      d.emit({ type: 'timer:error', message: error.message });
    }
  }
  /** Owner only: nobody is recorded as having armed a resume, so a guest's would outlast their access. */
  async function setResume(raw: unknown) {
    const message = parsed(resume, raw);
    if (!allowed(d)) throw new RpcFault('refused', 'access-ended');
    if (!d.run) throw new RpcFault('unavailable', 'The agent is unavailable');
    const { sessionId } = message;
    await (message.type === 'timer:offer'
      ? d.run('timers.offer', { sessionId, action: message.action })
      : d.run('scheduler.setSessionAutoResume', { sessionId, mode: message.mode }));
  }
  const supported = new Set([
    'timer:set',
    'timer:sendOnce',
    'timer:sendNow',
    'timer:renew',
    'timer:cancel',
  ]);
  const part: ClientPart = {
    post(message) {
      const type = typeOf(message);
      if (type === 'timer:setSessionAutoResume' || type === 'timer:offer')
        return setResume(message);
      return typeof type === 'string' && supported.has(type) ? edit(message) : null;
    },
    call: () => null,
    close() {},
  };
  return {
    part,
    changed,
    fired(event: Fire) {
      d.later(() =>
        (
          event.reason === 'accessEnded' || event.reason === 'accessUnavailable'
            ? allowed(d)
            : allows('type', event.sessionId)
        )
          ? event
          : null,
      );
    },
  };
}
