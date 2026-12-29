import type { Job } from '@conduit/workspace/contracts/scheduler';
import type {
  FireFailure,
  LimitOffer,
  TimedMessage,
  TimedMessageInput,
} from '@conduit/workspace/protocol';
import { describeNext } from '@conduit/workspace/timed-messages';
import { post, subscribe } from '../bridge';
import { createMachineStore } from '../host/machine-store';

/**
 * Renderer mirror of the host's timed messages (spec 2026-08-28-timed-messages §3). A
 * module-singleton external store, mirroring review-marks-store.ts: the bar, the dialog, the
 * stale card and the rail read it with useSyncExternalStore, and the host stays the single owner.
 *
 * `loaded` is the LOAD GATE: every control is disabled until the first push lands, so a click
 * during startup can't be silently dropped or overwritten by the snapshot that follows.
 *
 * Nothing is applied optimistically. Unlike a review mark — a local toggle the host echoes — a
 * schedule's `nextAt` is DERIVED host-side (§3), so a local guess would show a time the host
 * never agreed to.
 */

export interface FireRecord {
  id: string;
  sessionId: string;
  at: number;
  scheduledAt?: number;
  late: boolean;
  delivered: boolean;
  reason?: FireFailure;
}

export interface TimerSnapshot {
  loaded: boolean;
  stale?: ReadonlySet<string>;
  offers?: readonly LimitOffer[];
  schedules: readonly TimedMessage[];
  jobs: readonly Job[];
  offer: LimitOffer | null;
  /** The most recent fire per session — the bar's `late` flash reads this. */
  fires: ReadonlyMap<string, FireRecord>;
}

/**
 * What just happened, as opposed to what is true now. `timer:state` alone cannot distinguish an
 * auto-arm from an edit from a fire, and §10 allows exactly six announcements — so the diff is
 * done here, once, rather than in every consumer.
 */
export type TimerEvent =
  | { kind: 'armed'; schedule: TimedMessage }
  | { kind: 'autoArmed'; schedule: TimedMessage }
  | { kind: 'cancelled'; schedule: TimedMessage }
  | { kind: 'waiting'; schedule: TimedMessage }
  | { kind: 'fired'; fire: FireRecord; schedule?: TimedMessage }
  | { kind: 'error'; message: string };

type Listener = () => void;
type EventListener = (e: TimerEvent) => void;

const EMPTY: TimerSnapshot = {
  loaded: false,
  schedules: [],
  jobs: [],
  offer: null,
  fires: new Map(),
};

let snapshot: TimerSnapshot = EMPTY;
const listeners = new Set<Listener>();
const eventListeners = new Set<EventListener>();

function emit(e: TimerEvent): void {
  eventListeners.forEach((l) => {
    l(e);
  });
}

function notify(next: TimerSnapshot): void {
  snapshot = next;
  listeners.forEach((l) => {
    l();
  });
}

const states = createMachineStore<{
  schedules: TimedMessage[];
  jobs: Job[];
  offer: LimitOffer | null;
  fires: ReadonlyMap<string, FireRecord>;
}>((values, stale) => {
  const offers = values.flatMap((v) => (v.offer ? [v.offer] : []));
  notify({
    loaded: values.length > 0,
    stale,
    offers,
    offer: offers[0] ?? null,
    schedules: values.flatMap((v) => v.schedules),
    jobs: values.flatMap((v) => v.jobs),
    fires: new Map(values.flatMap((v) => [...v.fires])),
  });
});
function applyState(
  machine: string | null,
  schedules: TimedMessage[],
  offer: LimitOffer | null,
  jobs: Job[] = [],
): void {
  const previous = states.get(machine);
  states.set(machine, { schedules, jobs, offer, fires: previous?.fires ?? new Map() });
  // The FIRST push is the restore, not news: a schedule that came back waiting was announced
  // when it happened, in the run that armed it.
  if (!previous) return;
  const before = new Map(previous.schedules.map((s) => [s.id, s]));
  for (const s of schedules) {
    const was = before.get(s.id);
    if (!was && s.state !== 'done') {
      emit(
        s.origin === 'limit' ? { kind: 'autoArmed', schedule: s } : { kind: 'armed', schedule: s },
      );
    } else if (s.state === 'waiting' && was?.state !== 'waiting') {
      emit({ kind: 'waiting', schedule: s });
    }
  }
  const now = new Set(schedules.map((s) => s.id));
  // A record that simply vanished was cancelled — cancel deletes, there is no cancelled state.
  for (const was of previous.schedules) {
    if (!now.has(was.id)) emit({ kind: 'cancelled', schedule: was });
  }
}

subscribe((msg, machine = null) => {
  if (msg.type === 'timer:state') {
    applyState(machine, msg.schedules, msg.offer, msg.jobs);
    return;
  }
  if (msg.type === 'timer:fired') {
    // The next projection can advance the job to a repeat or a verification deadline.
    const schedule = snapshot.schedules.find((s) => s.id === msg.id);
    const scheduledAt = snapshot.jobs.find((job) => job.id === msg.id)?.nextAt ?? schedule?.nextAt;
    const fire: FireRecord = {
      id: msg.id,
      sessionId: msg.sessionId,
      at: msg.at,
      scheduledAt,
      late: msg.late,
      delivered: msg.delivered,
      ...(msg.reason ? { reason: msg.reason } : {}),
    };
    const current = states.get(machine) ?? {
      schedules: [],
      jobs: [],
      offer: null,
      fires: new Map<string, FireRecord>(),
    };
    const fires = new Map(current.fires);
    fires.set(fire.sessionId, fire);
    states.set(machine, { ...current, fires });
    emit({ kind: 'fired', fire, schedule });
    return;
  }
  if (msg.type === 'timer:error') emit({ kind: 'error', message: msg.message });
});

export function subscribeTimers(cb: Listener): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function subscribeTimerEvents(cb: EventListener): () => void {
  eventListeners.add(cb);
  return () => {
    eventListeners.delete(cb);
  };
}

export function getTimerSnapshot(): TimerSnapshot {
  return snapshot;
}

export function schedulesFor(snap: TimerSnapshot, sessionId: string): TimedMessage[] {
  return snap.schedules.filter((s) => s.sessionId === sessionId);
}

/** Everything still on the clock — what the bar renders from. */
export function liveSchedulesFor(snap: TimerSnapshot, sessionId: string): TimedMessage[] {
  return snap.schedules.filter((s) => s.sessionId === sessionId && s.state !== 'done');
}

/** The armed message that is sent first. */
export const nextArmedFor = (snap: TimerSnapshot, sessionId: string): TimedMessage | null =>
  liveSchedulesFor(snap, sessionId)
    .filter((s) => s.state === 'armed')
    .reduce<TimedMessage | null>((best, s) => (!best || s.nextAt < best.nextAt ? s : best), null);

/** When that is, as the session's bar and its menu both say it. */
export const describeArmed = (next: TimedMessage, now: number): string =>
  describeNext(next, now, (at) =>
    new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(at)),
  );

/** The Waiting count behind the stale card's line and the rail badge (§2 "Waiting"). */
export function waitingCountFor(snap: TimerSnapshot, sessionId: string): number {
  return snap.schedules.filter((s) => s.sessionId === sessionId && s.state === 'waiting').length;
}

export function armTimedMessage(schedule: TimedMessageInput): void {
  post({ type: 'timer:set', schedule });
}

export function cancelTimedMessage(id: string): void {
  post({ type: 'timer:cancel', id });
}

export function renewTimedMessage(id: string): void {
  post({ type: 'timer:renew', id });
}

export function sendTimedMessageNow(id: string): void {
  post({ type: 'timer:sendNow', id });
}

export function sendMessageOnce(sessionId: string, message: string): void {
  post({ type: 'timer:sendOnce', sessionId, message });
}

export function resolveLimitOffer(sessionId: string, action: 'arm' | 'dismiss'): void {
  post({ type: 'timer:offer', sessionId, action });
}

/** Test-only: reset the singleton between cases. */
export function __resetTimerStoreForTest(): void {
  states.clear();
  snapshot = EMPTY;
  listeners.clear();
  eventListeners.clear();
}
