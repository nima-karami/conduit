import {
  type AssignResult,
  LIBRARY_LIMITS,
  type LibraryCaller,
  type LibraryError,
  type LibraryErrorCode,
  type LibraryOutcome,
  type LibraryServer,
  type LibraryWireOp,
  parseAssignArgs,
  parseBrowseArgs,
  parseReadArgs,
  parseSearchArgs,
} from '../../src/contracts/library';
import {
  isBareHandle,
  isWireSessionId,
  LIBRARY_MIN_MINOR,
  LINK_FRAME_MAX_BYTES,
  type LinkFrame,
  parseLinkFrame,
} from '../../src/contracts/link-protocol';
import { frameSize } from '../../src/network/frame-codec';

type CallFrame = Extract<LinkFrame, { t: 'library.call' }>;
type ResultFrame = Extract<LinkFrame, { t: 'library.result' }>;
type Outcome = LibraryOutcome<Record<string, unknown>>;

export interface LibraryLinkDeps {
  send(machineId: string, frame: LinkFrame): boolean | null;
  controllers(): string[];
  isDialedSsh(machineId: string): boolean;
  peerMinor(machineId: string): number | null;
  linkState(machineId: string): 'up' | 'degraded' | 'down' | null;
  sessionsOf(machineId: string): string[] | null;
  onSnapshot(listener: (machineId: string) => void): () => void;
  library(): LibraryServer | null;
  newId(): string;
  now(): number;
  setTimer(fn: () => void, ms: number): () => void;
}

export interface LibraryLink {
  controller(): string | null;
  forward(
    caller: { sessionId: string; handle: string },
    op: LibraryWireOp,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<Outcome>;
  serve(machineId: string, frame: CallFrame): void;
  onResult(machineId: string, frame: ResultFrame): void;
  linkChanged(machineId: string, live: boolean): void;
  stop(): void;
}

const failure = (code: LibraryErrorCode, message: string): LibraryOutcome<never> => ({
  ok: false,
  error: { code, message },
});

const notFound = failure('not_found', 'Library item not found.');
const serviceUnavailable = {
  code: 'unreachable',
  message: 'The library could not answer the call.',
} as const;
const ASSIGN_SNAPSHOT_MS = 3000;
const WIRE_ERROR_TEXT_MAX = 1024;

function cleanErrorText(value: unknown): string {
  return typeof value === 'string'
    ? value.replace(/\p{Cc}/gu, '').slice(0, WIRE_ERROR_TEXT_MAX)
    : '';
}

function wireError(id: string, error: LibraryError): ResultFrame {
  const message = cleanErrorText(error.message) || serviceUnavailable.message;
  const hint = cleanErrorText(error.hint);
  const frame = {
    t: 'library.result',
    id,
    ok: false,
    error: { code: error.code, message, ...(hint ? { hint } : {}) },
  } as const;
  return parseLinkFrame(frame) ? frame : { ...frame, error: serviceUnavailable };
}

async function dispatch(
  library: LibraryServer,
  caller: LibraryCaller,
  { op, args }: CallFrame,
  assign: (child: string, collections: string[]) => Promise<LibraryOutcome<AssignResult>>,
): Promise<LibraryOutcome<object>> {
  switch (op) {
    case 'browse': {
      const parsed = parseBrowseArgs(args);
      return parsed.ok ? library.browse(caller, parsed.value) : parsed;
    }
    case 'search': {
      const parsed = parseSearchArgs(args);
      return parsed.ok ? library.search(caller, parsed.value) : parsed;
    }
    case 'read': {
      const parsed = parseReadArgs(args);
      return parsed.ok ? library.read(caller, parsed.value) : parsed;
    }
    case 'assign': {
      const { child, ...collections } = args;
      if (!isWireSessionId(child))
        return failure('invalid_args', 'child is not a valid session ID');
      const parsed = parseAssignArgs(collections);
      return parsed.ok ? assign(child, parsed.value.collections) : parsed;
    }
    case 'index':
      if (Object.keys(args).length > 0) return failure('invalid_args', 'index takes no arguments');
      return { ok: true, value: { text: library.indexText(caller) } };
  }
}

export function createLibraryLink(deps: LibraryLinkDeps): LibraryLink {
  const pending = new Map<string, { machineId: string; finish(outcome: Outcome): void }>();
  const controller = () => deps.controllers()[0] ?? null;
  const unreachable = failure('unreachable', 'The library controller is unreachable.');
  const waiting = new Set<{ machineId: string; cancel(): void }>();
  const waitForChild = (machineId: string, child: string): Promise<boolean> =>
    new Promise((resolve) => {
      const finish = (found: boolean) => {
        waiting.delete(waiter);
        unsubscribe();
        cancelTimer();
        resolve(found);
      };
      const waiter = { machineId, cancel: () => finish(false) };
      const unsubscribe = deps.onSnapshot((peer) => {
        if (peer === machineId && deps.sessionsOf(machineId)?.includes(child)) finish(true);
      });
      const cancelTimer = deps.setTimer(waiter.cancel, ASSIGN_SNAPSHOT_MS);
      waiting.add(waiter);
    });
  let stopped = false;

  const reply = (machineId: string, id: string, outcome: LibraryOutcome<object>) => {
    const frame: ResultFrame = outcome.ok
      ? { t: 'library.result', id, ok: true, result: { ...outcome.value } }
      : wireError(id, outcome.error);
    if (frameSize(frame) > LINK_FRAME_MAX_BYTES - 4096) {
      const error = { code: 'too_large', message: 'The library result is too large.' } as const;
      deps.send(machineId, { t: 'library.result', id, ok: false, error });
    } else {
      deps.send(machineId, frame);
    }
  };

  return {
    controller,
    async forward(caller, op, args, signal) {
      const machineId = controller();
      if (stopped || signal.aborted || machineId === null) return unreachable;
      const state = deps.linkState(machineId);
      if (state === 'down' || state === null) return unreachable;
      const minor = deps.peerMinor(machineId);
      if (minor === null) return unreachable;
      if (minor < LIBRARY_MIN_MINOR)
        return failure('not_supported', `Update Conduit on ${machineId} to use the library.`);
      if (Buffer.byteLength(JSON.stringify(args)) > LIBRARY_LIMITS.argsMaxBytes)
        return failure('invalid_args', 'The library arguments are too large.');

      return new Promise<Outcome>((resolve) => {
        const id = deps.newId();
        const onAbort = () => finish(unreachable);
        const cancelTimer = deps.setTimer(
          () => finish(failure('timed_out', 'The library controller did not answer in time.')),
          LIBRARY_LIMITS.callMs,
        );
        const finish = (outcome: Outcome) => {
          if (!pending.delete(id)) return;
          cancelTimer();
          signal.removeEventListener('abort', onAbort);
          resolve(outcome);
        };
        pending.set(id, { machineId, finish });
        signal.addEventListener('abort', onAbort, { once: true });
        const sent = deps.send(machineId, {
          t: 'library.call',
          id,
          op,
          sessionId: caller.sessionId,
          handle: caller.handle,
          args,
        });
        // A false write can mean backpressure after enqueue. A closed link settles via linkChanged.
        if (sent === null) finish(unreachable);
      });
    },
    serve(machineId, frame) {
      if (stopped) return;
      if (!deps.isDialedSsh(machineId) || !deps.sessionsOf(machineId)?.includes(frame.sessionId)) {
        reply(machineId, frame.id, notFound);
        return;
      }
      if (!isBareHandle(frame.handle)) {
        reply(machineId, frame.id, failure('invalid_args', 'handle is not a valid bare handle'));
        return;
      }
      const library = deps.library();
      if (!library) {
        reply(machineId, frame.id, notFound);
        return;
      }
      const caller = { machine: machineId, sessionId: frame.sessionId, handle: frame.handle };
      const send = (outcome: LibraryOutcome<object>) => {
        if (!stopped) reply(machineId, frame.id, outcome);
      };
      const assign = async (child: string, collections: string[]) => {
        if (!deps.sessionsOf(machineId)?.includes(child) && !(await waitForChild(machineId, child)))
          return notFound;
        const sessions = deps.sessionsOf(machineId);
        if (
          stopped ||
          !deps.isDialedSsh(machineId) ||
          !sessions?.includes(caller.sessionId) ||
          !sessions.includes(child)
        )
          return notFound;
        return library.assign(caller, { machine: machineId, sessionId: child }, collections);
      };
      void dispatch(library, caller, frame, assign).then(send, () =>
        send({ ok: false, error: serviceUnavailable }),
      );
    },
    onResult(machineId, frame) {
      const call = pending.get(frame.id);
      if (call?.machineId !== machineId) return;
      call.finish(frame.ok ? { ok: true, value: frame.result } : { ok: false, error: frame.error });
    },
    linkChanged(machineId, live) {
      if (live) return;
      for (const waiter of waiting) {
        if (waiter.machineId === machineId) waiter.cancel();
      }
      for (const call of pending.values()) {
        if (call.machineId === machineId) call.finish(unreachable);
      }
    },
    stop() {
      stopped = true;
      for (const waiter of waiting) waiter.cancel();
      for (const call of pending.values()) call.finish(unreachable);
    },
  };
}
