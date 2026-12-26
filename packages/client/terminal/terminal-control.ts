import { isCountedInput } from '@conduit/workspace/conduit-mcp/draft-input';
import { split } from '@conduit/workspace/contracts/machine-id';
import type { ControlCommand } from '@conduit/workspace/contracts/terminal-control';
import { controlTerminal, post, subscribe, subscribeTerminal } from '../bridge';
import type { TerminalEvent } from '../host/remote-session';

interface Request {
  person: string;
  until: number;
}
export interface ControlState {
  /** Who types to this agent, or null when nobody does. */
  person: string | null;
  you: boolean;
  asked: readonly Request[];
  /** Until when this window waits for an answer to its own request. */
  waiting: number | null;
  /** Counts the keys pressed without control: each one points at the button. */
  missed: number;
  /** Counts this window's requests that ended while somebody else kept control. */
  kept: number;
}
/** How long the machine keeps a request. It then answers by itself, so this only ends a lost one. */
const REQUEST_MS = 30_000;

export function createTerminalControl(
  send: (id: string, command: ControlCommand) => void,
  input: (id: string, data: string) => void = () => {},
) {
  const states = new Map<string, ControlState>();
  const submitReady = new Set<string>();
  // Not in the control state: that goes when the connection does, which is when text is lost.
  // It may be a password, so it stays in memory: never logged, stored or written to the terminal.
  const unsent = new Map<string, string>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const listeners = new Set<() => void>();
  function change(id: string, next: ControlState | undefined) {
    if (next) states.set(id, next);
    else states.delete(id);
    for (const listener of listeners) listener();
  }
  function patch(id: string, some: Partial<ControlState>) {
    const now = states.get(id);
    if (now) change(id, { ...now, ...some });
  }
  function keep(id: string, data: string) {
    unsent.set(id, (unsent.get(id) ?? '') + data);
    for (const listener of listeners) listener();
  }
  function forget(id: string) {
    if (unsent.delete(id)) for (const listener of listeners) listener();
  }
  function needsControl(id: string) {
    const state = states.get(id);
    return !state?.you && (state?.person != null || split(id).machine !== null);
  }
  /** Drops what has lapsed, and comes back when the next one does. */
  function lapse(id: string) {
    clearTimeout(timers.get(id));
    timers.delete(id);
    const state = states.get(id);
    if (!state) return;
    const now = Date.now();
    const asked = state.asked.filter(({ until }) => until > now);
    const waiting = state.waiting !== null && state.waiting > now ? state.waiting : null;
    if (asked.length !== state.asked.length || waiting !== state.waiting)
      patch(id, { asked, waiting });
    const ends = [...asked.map(({ until }) => until), ...(waiting === null ? [] : [waiting])];
    if (!ends.length) return;
    timers.set(
      id,
      setTimeout(() => lapse(id), Math.min(...ends) - now),
    );
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get: (id: string) => states.get(id),
    /** Only control lets this window type and set the size. Here, that is while somebody else has it. */
    needsControl,
    submitReady: (id: string) => split(id).machine === null || submitReady.has(id),
    /** Typed here and perhaps never received, until the person sends or discards it. */
    unsent: (id: string) => unsent.get(id) ?? '',
    keep,
    /** Discards it, or lets it go with its session. */
    forgetUnsent: forget,
    forgetAllUnsent() {
      for (const id of [...unsent.keys()]) forget(id);
    },
    /** Gone from here before it is typed, so a second press finds nothing and later keys follow it. */
    sendUnsent(id: string) {
      const data = unsent.get(id);
      if (!data || needsControl(id)) return;
      forget(id);
      input(id, data);
    },
    receive(id: string, event: TerminalEvent) {
      const before = states.get(id);
      switch (event.t) {
        case 'unsent':
          return keep(id, event.data);
        case 'submit-ready':
          if (event.ready) submitReady.add(id);
          else submitReady.delete(id);
          for (const listener of listeners) listener();
          return;
        case 'control': {
          const { person, you } = event;
          const asked = before?.asked ?? [];
          change(id, {
            person,
            you,
            asked: asked.filter((request) => request.person !== person),
            waiting: you ? null : (before?.waiting ?? null),
            missed: before?.missed ?? 0,
            kept: before?.kept ?? 0,
          });
          break;
        }
        case 'asked': {
          const { person, until } = event;
          if (!before) return;
          const others = before.asked.filter((request) => request.person !== person);
          const now = Date.now();
          if (until === 0 || (until <= now && split(id).machine === null)) {
            patch(id, { asked: others });
            break;
          }
          // The other machine's clock may be off, and its question must still show.
          const left = until > now ? Math.min(until - now, REQUEST_MS) : REQUEST_MS;
          patch(id, { asked: [...others, { person, until: now + left }] });
          break;
        }
        case 'refused':
          if (event.error === 'no_access' || event.error === 'session_ended') forget(id);
          if (event.error !== 'controlled_by_other') {
            submitReady.delete(id);
            change(id, undefined);
          } else if (before?.waiting != null)
            patch(id, { waiting: null, kept: before.kept + (before.person === null ? 0 : 1) });
          break;
        case 'ended':
          submitReady.delete(id);
          change(id, undefined);
          break;
        default:
          return;
      }
      lapse(id);
    },
    /**
     * Whether these keys may go to the agent. What the terminal answers by itself is no key, so it is
     * only dropped. Until the machine has said who is in control, it decides.
     */
    mayType(id: string, data: string, source?: 'pointer') {
      const state = states.get(id);
      if (!state) return true;
      if (!needsControl(id)) return true;
      if (source !== 'pointer' && isCountedInput(data)) patch(id, { missed: state.missed + 1 });
      return false;
    },
    take(id: string) {
      const state = states.get(id);
      if (!state || state.you) return;
      send(id, { t: 'take' });
      patch(id, { waiting: Date.now() + REQUEST_MS });
      lapse(id);
    },
    /** Gives control up, or takes back the request for it. */
    release(id: string) {
      patch(id, { waiting: null });
      lapse(id);
      send(id, { t: 'release' });
    },
    answer(id: string, person: string, allow: boolean) {
      send(id, { t: 'answer', person, allow });
    },
  };
}

export const terminalControl = createTerminalControl(
  (id, command) => {
    if (split(id).machine === null) post({ type: 'term:control', sessionId: id, command });
    else controlTerminal(id, command);
  },
  (id, data) => post({ type: 'term:input', sessionId: id, data }),
);
subscribeTerminal(terminalControl.receive);
subscribe((message) => {
  if (message.type === 'term:control') terminalControl.receive(message.sessionId, message.event);
});

/** Types into an agent as its person would: only with control. */
export function typeToAgent(sessionId: string, data: string) {
  if (terminalControl.mayType(sessionId, data)) post({ type: 'term:input', sessionId, data });
}
