import {
  LIBRARY_LIMITS,
  type LibraryCaller,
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
  LIBRARY_MIN_MINOR,
  LINK_FRAME_MAX_BYTES,
  type LinkFrame,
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

async function dispatch(
  library: LibraryServer,
  caller: LibraryCaller,
  { op, args }: CallFrame,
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
      if (
        typeof child !== 'string' ||
        child.length === 0 ||
        child.length > 64 ||
        /\p{Cc}/u.test(child)
      ) {
        return failure('invalid_args', 'child is not a valid session ID');
      }
      const parsed = parseAssignArgs(collections);
      return parsed.ok
        ? library.assign(
            caller,
            { machine: caller.machine, sessionId: child },
            parsed.value.collections,
          )
        : parsed;
    }
    case 'index':
      return { ok: true, value: { text: library.indexText(caller) } };
  }
}

export function createLibraryLink(deps: LibraryLinkDeps): LibraryLink {
  const pending = new Map<string, { machineId: string; finish(outcome: Outcome): void }>();
  const controller = () => deps.controllers()[0] ?? null;
  const unreachable = failure('unreachable', 'The library controller is unreachable.');
  const notFound = failure('not_found', 'Library item not found.');
  let stopped = false;

  const reply = (machineId: string, id: string, outcome: LibraryOutcome<object>) => {
    const frame: ResultFrame = outcome.ok
      ? { t: 'library.result', id, ok: true, result: { ...outcome.value } }
      : { t: 'library.result', id, ok: false, error: outcome.error };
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
      const library = deps.library();
      if (!library) {
        reply(machineId, frame.id, notFound);
        return;
      }
      const caller = { machine: machineId, sessionId: frame.sessionId, handle: frame.handle };
      const send = (outcome: LibraryOutcome<object>) => {
        if (!stopped) reply(machineId, frame.id, outcome);
      };
      void dispatch(library, caller, frame).then(send, () =>
        send(failure('unreachable', 'The library could not answer the call.')),
      );
    },
    onResult(machineId, frame) {
      const call = pending.get(frame.id);
      if (call?.machineId !== machineId) return;
      call.finish(frame.ok ? { ok: true, value: frame.result } : { ok: false, error: frame.error });
    },
    linkChanged(machineId, live) {
      if (live) return;
      for (const call of pending.values()) {
        if (call.machineId === machineId) call.finish(unreachable);
      }
    },
    stop() {
      stopped = true;
      for (const call of pending.values()) call.finish(unreachable);
    },
  };
}
