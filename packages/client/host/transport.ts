import { ChannelClosed } from '@conduit/protocol/network/channel';
import type { terminalUp } from '@conduit/protocol/network/channel-messages';
import type { Directory, MachineEntry, SessionEntry } from '@conduit/protocol/network/directory';
import { finality, type NetworkErrorCode } from '@conduit/protocol/network/result';
import { isCountedInput } from '@conduit/workspace/conduit-mcp/draft-input';
import type {
  HostCallName,
  HostTransport,
  ShellCapabilities,
} from '@conduit/workspace/contracts/client-host';
import type { FindRequest } from '@conduit/workspace/contracts/find';
import { CALL_RULES, HOST_RULES } from '@conduit/workspace/contracts/host-rules';
import type { ConfigOp } from '@conduit/workspace/contracts/machine-config';
import { qualify, split } from '@conduit/workspace/contracts/machine-id';
import type { PermissionOp } from '@conduit/workspace/contracts/machine-permissions';
import { awaited, documentReadKey, noAnswer } from '@conduit/workspace/contracts/no-answer';
import { sentBy } from '@conduit/workspace/contracts/sent-by';
import { reviewWriteId } from '@conduit/workspace/contracts/workbench-replies';
import type { HostToWebview, WebviewToHost } from '@conduit/workspace/protocol';
import { reportFileBytes } from '../files/file-progress';
import { refuseAction } from './browser-actions';
import { machineBack, machineStatus } from './machine-store';
import {
  createRemoteCalls,
  createRemoteSession,
  READING,
  type RemotePeer,
  reason,
  STOPPED_SEARCH,
  type TerminalEvent,
  type TerminalLog,
  UNKNOWN,
  type Unsure,
} from './remote-session';
import { qualifyMessage, routeMessage, wholeSet } from './router';
import { unobtrusive } from './unobtrusive';

/** A machine seen only through shared sessions is there when one of them is. */
export function machineReachable(
  directory: Pick<Directory, 'machines' | 'sessions'> | null,
  id: string,
): boolean {
  const machine = directory?.machines.find((item) => item.id === id);
  return machine && machine.access !== 'locked'
    ? machine.online && machine.remoteAccess
    : (directory?.sessions.some((row) => row.machine === id && row.online) ?? false);
}

const browser: ShellCapabilities = {
  tray: false,
  globalShortcut: false,
  systemPicker: false,
  webTabs: false,
  startWithComputer: false,
  windowControls: false,
  nativeDrag: false,
};
type Listener = Parameters<HostTransport['subscribe']>[0];
/** How long a view waits for a picture or a page. */
const ANSWER_MS = 15_000;
const READ_MS = 30_000;
/** A machine that hasn't heard of new access by then won't soon. */
const HEARD_MS = 30_000;
const HEARD_PAUSE_MS = 4000;
/** With the pauses between them, about as long. */
const REFUSED_ALONE = 10;
/** An update takes a person or a restart, and most often shows as the machine going away and coming back. */
const SLOW_RETRY_MS = 5 * 60_000;
const ATTACH_MS = 30_000;
const READS = new Set<WebviewToHost['type']>(['readFile', 'readDir', 'readDiff']);
/** The rules of these are for this computer. A terminal's own channel also wants the right to type for a new size. */
const TYPING = new Set<WebviewToHost['type']>(['term:input', 'term:resize', 'term:facts']);
/** The sessions this message would change. */
function changes(message: WebviewToHost): string[] {
  const rule = HOST_RULES[message.type];
  if (rule.owner !== 'engine') return [];
  if (READING.has(rule.action) && !TYPING.has(message.type)) return [];
  const values = new Map<string, unknown>(Object.entries(message));
  return Object.entries(rule.fields).flatMap(([field, kind]) => {
    const value = kind === 'session' ? values.get(field) : undefined;
    return (Array.isArray(value) ? value : [value]).filter((id) => typeof id === 'string');
  });
}
/**
 * The calls only a person's own act makes. Every other one the app reads or repeats by itself, or its name
 * can't say which: the folder browser asks for the list again on a timer, and a save may be an auto save.
 */
const PERSON_CALLS = new Set<HostCallName>([
  'gitAction',
  'fsMutate',
  'fsMove',
  'fsCopy',
  'pasteFiles',
  'upload',
  'readFileChunk',
  'folders.create',
  'folders.search',
  'machine.change',
  'machine.update',
  'machine.setUp',
  'library.connect',
  'library.disconnect',
  'library.confirm',
  'library.resolve',
  'library.off',
  'library.discard',
]);
const PERSON_CONFIG = new Set<ConfigOp['op']>([
  'settings.set',
  'file.set',
  'launchers.rescan',
  'launchers.add',
  'launchers.remove',
  'projectSetup.plan',
  'projectSetup.apply',
  'setup.plan',
  'setup.apply',
  'sessionRules.set',
  'policy.set',
  'policy.retry',
  'grant.revoke',
]);
const PERSON_PERMISSIONS = new Set<PermissionOp['op']>([
  'requests.answer',
  'activity.allowOnce',
  'grant.extend',
  'grant.renew',
  'grant.revokeWithUndo',
  'grant.undo',
]);
function personMade(name: HostCallName, args: unknown[]) {
  if (name === 'config') return PERSON_CONFIG.has((args[0] as ConfigOp).op);
  if (name === 'permissions') return PERSON_PERMISSIONS.has((args[0] as PermissionOp).op);
  // Taking back what a failed upload left is the app's own tidying.
  if (name === 'upload') return (args[0] as { entry: string }).entry !== 'cancel';
  return PERSON_CALLS.has(name);
}
type Options = {
  peer: RemotePeer;
  local?: HostTransport;
  online(machine: string): boolean;
  closeViews(machine: string, reason: string): void;
  /** Reads the directory now. It decides whether a machine that says no is right. */
  askDirectory?(): void;
  /** This computer in the directory. Its agents ask here without a network. */
  here?: string | null;
  owner?(machine: string): boolean;
  closeSession?(id: string, reason: string): void;
  terminal?(id: string, event: TerminalEvent): void;
  log?: TerminalLog;
  /** A request, as that machine names things, went out on this connection. */
  left?(machine: string, message: WebviewToHost, connection: string): void;
};
/** A restore follows the workbench connection until the saved tab or its access goes away. */
export type AttachFor = 'person' | 'app' | 'restore';
interface AttachInterest {
  result: Promise<boolean>;
  resolve(ok: boolean): void;
  deadline: number;
}
interface Attach {
  wantedBy: Map<AttachFor, AttachInterest>;
  lastFailure?: Parameters<typeof reason>[0];
  add(wantedBy: AttachFor): Promise<boolean>;
  leave(wantedBy: AttachFor): boolean;
  settle(ok: boolean): void;
}
interface Waiting {
  machine: string;
  /** What to ask again when the machine is back. */
  again: WebviewToHost | null;
  /** Somebody has to hear it when no answer comes. */
  owed: boolean;
  timer?: ReturnType<typeof setTimeout>;
  /** Something of the answer came, so the time for it starts again. */
  goesOn(): void;
  /** Ends the wait of the view, or returns what to tell the person instead. */
  fail(code: Parameters<typeof reason>[0]): string | null;
}
export function createTransport({
  peer,
  local,
  online,
  closeViews,
  askDirectory,
  here = null,
  terminal,
  owner,
  closeSession,
  log,
  left,
}: Options) {
  const listeners = new Set<Listener>();
  const snapshots = new Map<string, Extract<HostToWebview, { type: 'state' }>>();
  const incoming = new Map<string, Attach>();
  const launches = new Map<string, ReturnType<typeof setTimeout>>();
  function finishLaunch(key: string) {
    clearTimeout(launches.get(key));
    launches.delete(key);
  }
  function launch(
    machine: string,
    session: ReturnType<typeof createRemoteSession>,
    message: Extract<WebviewToHost, { type: 'openRepo' }>,
  ) {
    const start = { ...message, launchId: message.launchId ?? crypto.randomUUID() };
    if (start.requestId !== undefined) {
      const key = qualify(machine, String(start.requestId));
      finishLaunch(key);
      const deadline = Date.now() + 25000;
      // Only a launch with an id is safe to send twice. A fresh press gets a new id.
      function retryLaunch() {
        if (disposed || revoked.has(machine) || Date.now() >= deadline) return finishLaunch(key);
        launches.set(key, setTimeout(retryLaunch, 5000));
        remote(machine)?.post(start);
      }
      launches.set(key, setTimeout(retryLaunch, 5000));
    }
    session.post(start);
  }
  /** What a view asked for and has no answer to yet. */
  const waiting = new Map<string, Waiting>();
  const waitingAt = (machine: string) =>
    [...waiting].filter(([, request]) => request.machine === machine);
  const deliver = (message: HostToWebview, machine: string | null) => {
    for (const cb of listeners) cb(message, machine);
  };
  function awaitAnswer(machine: string, asked: WebviewToHost, message: WebviewToHost) {
    const question = awaited(asked);
    if (!question) return null;
    const key = qualify(machine, question);
    const before = waiting.get(key);
    clearTimeout(before?.timer);
    const again =
      READS.has(asked.type) && !(asked.type === 'readFile' && asked.requestId !== undefined);
    const request: Waiting = {
      machine,
      again: again ? message : null,
      // Once a person asked, they hear about it when the read fails.
      // A tree that waits for its first list shows why none came, whoever asked for it.
      owed: !again || asked.type === 'readDir' || sentBy(asked) !== 'app' || before?.owed === true,
      goesOn() {
        clearTimeout(request.timer);
        if (!request.owed) return;
        request.timer = setTimeout(
          () => {
            const word = request.fail('timeout');
            if (word) deliver({ type: 'error', message: word }, machine);
          },
          again ? READ_MS : ANSWER_MS,
        );
      },
      fail(code) {
        clearTimeout(request.timer);
        if (!again) waiting.delete(key);
        if (!request.owed) return null;
        request.owed = false;
        const why = reason(code);
        const failure = noAnswer(asked, why, code);
        if (!failure) return why;
        deliver(failure, machine);
        // A folder that was opened by hand keeps what it showed, so the word is all there is.
        return asked.type === 'readDir' && sentBy(asked) !== 'app' ? why : null;
      },
    };
    request.goesOn();
    waiting.set(key, request);
    return request;
  }
  function readOf(machine: string, path: string) {
    const question = awaited({ type: 'readFile', path: qualify(machine, path) });
    const key = question && qualify(machine, question);
    return { key, request: key ? waiting.get(key) : undefined };
  }
  /** The machine doesn't answer these any more. When their agent is shown again, they are asked for again. */
  function forgetClosed(machine: string, before: WebviewToHost | undefined, now: string[]) {
    if (before?.type !== 'watchFiles') return;
    for (const path of before.paths) {
      const { key, request } = readOf(machine, path);
      if (!key || !request?.owed || now.includes(path)) continue;
      clearTimeout(request.timer);
      waiting.delete(key);
    }
  }
  function abandon(
    machine: string,
    code: Parameters<typeof reason>[0] = 'machine_offline',
    unsure: Unsure = null,
  ) {
    const gone = code === 'no_access' || code === 'remote_off' || code === 'signed_out';
    const away = code === 'machine_offline' || code === 'cloud_unreachable';
    let word = unsure && !gone ? reason(code) : null;
    for (const [key, request] of waitingAt(machine)) {
      const said = request.fail(code);
      // Asked again when the line is back; until then its agent, tab and panel show why.
      if (!(away && request.again)) word = said ?? word;
      if (gone) waiting.delete(key);
    }
    if (unsure === 'action' && !gone) word = UNKNOWN;
    if (word) deliver({ type: 'error', message: word }, machine);
    failOpening(machine, code);
  }
  /** What waits for an agent of that machine to open. */
  function failOpening(machine: string, code: NetworkErrorCode) {
    for (const [key, request] of incoming) {
      if (split(key).machine !== machine) continue;
      if (canKeepOpeningAfter(key, request, code)) {
        request.lastFailure = code;
        continue;
      }
      // While the directory still lets them in, only this can say why the click came to nothing.
      const refused = code === 'invalid' ? request.lastFailure : code;
      if (
        (refused === 'remote_off' || refused === 'no_access') &&
        request.wantedBy.has('person') &&
        knownAccess(machine, split(key).id)
      )
        deliver(
          { type: 'session:attachTimedOut', sessionId: key, message: reason(refused) },
          machine,
        );
      request.settle(false);
    }
  }
  function forget(machine: string, id?: string) {
    const state = snapshots.get(machine);
    if (!state) return;
    const sessions = id ? state.sessions.filter((s) => s.id !== id) : [];
    if (sessions.length !== state.sessions.length) emit({ ...state, sessions }, machine);
  }
  const emit = (message: HostToWebview, machine: string | null) => {
    if (machine && message.type === 'openRepo:result')
      finishLaunch(qualify(machine, String(message.requestId)));
    const answered = machine && awaited(message);
    if (machine && answered) {
      const key = qualify(machine, answered);
      clearTimeout(waiting.get(key)?.timer);
      waiting.delete(key);
    }
    if (machine && message.type === 'state') {
      for (const session of message.sessions) incoming.get(session.id)?.settle(true);
      if (message.sessions.length) snapshots.set(machine, message);
      else snapshots.delete(machine);
      // Nobody opened anything there, so its agents don't come into this window's list.
      if (background.has(machine)) return;
    }
    deliver(message, machine);
  };
  const sessions = new Map<string, ReturnType<typeof createRemoteSession>>();
  /** Machines with an agent that waits for an answer this person may give. */
  let asking = new Set<string>();
  /** Those of them that are connected for that alone. */
  const background = new Set<string>();
  /** The person does something there. From then on the connection stays, as any other. */
  function used(machine: string) {
    if (!background.delete(machine)) return;
    const state = snapshots.get(machine);
    if (state) deliver(state, machine);
  }
  function hangUp(machine: string) {
    resting.delete(machine);
    wasIn.delete(machine);
    forget(machine);
    background.delete(machine);
    refusing.delete(machine);
    retry.delete(machine);
    cancel(machine);
    const session = sessions.get(machine);
    sessions.delete(machine);
    session?.close('session_ended');
    machineStatus(machine, 'removed');
  }
  function hearQuestions(directory: DirectoryView) {
    const before = asking;
    asking = new Set(
      directory.sessions
        .filter((s) => s.state === 'needs_you' && s.access !== 'view')
        .map((s) => s.machine)
        .filter(
          (machine) =>
            machine !== here && !revoked.has(machine) && !offline.has(machine) && canDial(machine),
        ),
    );
    for (const machine of asking) {
      if (before.has(machine)) continue;
      if (!sessions.has(machine) && !retry.has(machine)) background.add(machine);
      // The engine tells what is waiting there after this message.
      const session = timers.has(machine) ? undefined : remote(machine);
      if (session) session.post({ type: 'visible', ids: shownAt(machine) });
      else retry.add(machine);
    }
    for (const machine of background) if (!asking.has(machine)) hangUp(machine);
  }
  type Start = Extract<WebviewToHost, { type: 'term:start' }>;
  /** Sessions this person may only look at. Everything else is asked of the machine. */
  let viewed = new Set<string>();
  const facts = new Map<string, Extract<WebviewToHost, { type: 'term:facts' }>>();
  const starts = new Map<string, Start>();
  /** The engine forgets these reads and their watches when the workbench connection closes. */
  const documents = new Map<string, Map<string, WebviewToHost>>();
  const subscriptions = new Map<string, Map<string, WebviewToHost>>();
  const visibility = new Map<string, unknown[]>();
  const offline = new Set<string>();
  /** With what the directory said, for whoever still asks. */
  const revoked = new Map<string, 'no_access' | 'remote_off'>();
  const retry = new Set<string>();
  const terminalRetry = new Set<string>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const delays = new Map<string, number>();
  const known = new Set<string>();
  function cancel(key: string, reset = true) {
    clearTimeout(timers.get(key));
    timers.delete(key);
    if (reset) delays.delete(key);
  }
  function schedule(key: string, queue: Set<string>, longest = 30000) {
    if (disposed || timers.has(key)) return;
    queue.add(key);
    const delay = Math.min(delays.get(key) ?? 500, longest);
    delays.set(key, Math.min(delay * 2, 30000));
    timers.set(
      key,
      setTimeout(() => {
        timers.delete(key);
        resting.delete(key);
        restore(key, queue);
      }, delay),
    );
  }
  function scheduleSlowly(key: string, queue: Set<string>) {
    if (timers.has(key)) return;
    delays.set(key, SLOW_RETRY_MS);
    schedule(key, queue, SLOW_RETRY_MS);
  }
  /**
   * How often a machine that lets the person in has refused one terminal, on one connection. Counted, as a
   * clock would also count a sleep.
   */
  const refusedAlone = new Map<string, number>();
  function forgetRefusals(machine: string) {
    for (const key of refusedAlone.keys())
      if (split(key).machine === machine) refusedAlone.delete(key);
  }
  function stopTerminal(key: string) {
    cancel(key);
    refusedAlone.delete(key);
    terminalRetry.delete(key);
    starts.delete(key);
    facts.delete(key);
  }
  let disposed = false;
  function endSession(machine: string, id: string, code: 'no_access' | 'session_ended') {
    const key = qualify(machine, id);
    const pending = incoming.get(key);
    pending?.settle(false);
    if (pending?.wantedBy.has('restore')) stopWorkbenchRetryIfUnused(machine);
    stopTerminal(key);
    if (code === 'session_ended')
      sessions.get(machine)?.post({ type: 'term:dispose', sessionId: id });
    forget(machine, key);
    closeSession?.(key, reason(code));
  }
  /** Only for what the directory says. A machine's own word is held until then. */
  function revoke(machine: string, code: 'no_access' | 'remote_off' = 'no_access') {
    if (revoked.has(machine)) return;
    revoked.set(machine, code);
    resting.delete(machine);
    wasIn.delete(machine);
    asking.delete(machine);
    background.delete(machine);
    refusing.delete(machine);
    for (const key of launches.keys()) if (split(key).machine === machine) finishLaunch(key);
    machineStatus(machine, 'removed');
    cancel(machine);
    abandon(machine, code);
    retry.delete(machine);
    subscriptions.delete(machine);
    visibility.delete(machine);
    for (const key of starts.keys()) if (split(key).machine === machine) stopTerminal(key);
    for (const key of facts.keys()) if (split(key).machine === machine) facts.delete(key);
    sessions.get(machine)?.close(code);
    forget(machine);
    closeViews(machine, reason(code));
  }
  /**
   * Machines that refuse a person the directory lets in. `told`: the person has heard that by now. `checked`: a
   * directory that came after the first refusal still lists the machine.
   */
  const refusing = new Map<string, { since: number; told: boolean; checked: boolean }>();
  /** Those of them that had let the person in. Whoever was at work there is not left waiting for a change. */
  const wasIn = new Set<string>();
  /**
   * Machines that are left alone for a while: a view that repeats its question reaches none of them. With what they
   * said, for whoever asks meanwhile. As long as the directory lists a machine it is asked again by itself, so each
   * of these has a timer: they are set and ended only here, by that timer, and with the machine itself.
   */
  const resting = new Map<string, NetworkErrorCode>();
  function rest(machine: string, word: NetworkErrorCode) {
    cancel(machine);
    resting.set(machine, word);
    scheduleSlowly(machine, retry);
  }
  /** News of it, a person or a new connection: it needn't wait for its timer. */
  function endRest(machine: string) {
    if (resting.delete(machine)) cancel(machine);
  }
  const whyNot = (machine: string) =>
    revoked.get(machine) ?? resting.get(machine) ?? offlineReason();
  /**
   * A machine hears of new access from the Cloud a little later than the person who was given it. While the
   * directory lets them in, a first refusal is taken for that, and the machine is asked again. After a while
   * it is asked every few minutes, or more often where the person had been let in: a machine that has just started
   * or slept can say no for a while. What was on screen stays, and nothing newer comes. "Off" is a setting of the
   * machine itself. Turning it on is news in the directory, but not when it was off too shortly to be reported.
   */
  function notHeardYet(machine: string, unsure: Unsure, code: NetworkErrorCode) {
    if (!refusing.has(machine)) askDirectory?.();
    const back = wasIn.has(machine);
    const off = code === 'remote_off';
    const word = off ? code : 'invalid';
    const refusal = refusing.get(machine) ?? {
      since: Date.now(),
      told: false,
      checked: false,
    };
    refusing.set(machine, refusal);
    for (const [key, request] of incoming)
      if (split(key).machine === machine) request.lastFailure = code;
    // Said as plainly as this, a click has its answer now. The machine is asked again all the same.
    if (off) failOpening(machine, code);
    if (off || Date.now() - refusal.since >= HEARD_MS) {
      if (back && !off) schedule(machine, retry);
      else rest(machine, word);
      const unsaid = !refusal.told && visibleAt(machine).length > 0;
      refusal.told = true;
      return abandon(machine, word, unsure || unsaid ? 'read' : null);
    }
    // A read is asked again and what a person waits for has its own limit. The rest was not done.
    let said = unsure ? reason(word) : null;
    for (const [, request] of waitingAt(machine))
      if (!request.again) said = request.fail(word) ?? said;
    // It may have been done before the line went.
    if (back && unsure === 'action') said = UNKNOWN;
    if (said) deliver({ type: 'error', message: said }, machine);
    schedule(machine, retry, HEARD_PAUSE_MS);
  }
  const machineAccess = new Set<string>();
  const sessionAccess = new Map<string, Set<string>>();
  function knownAccess(machine: string, session?: string) {
    return (
      machineAccess.has(machine) ||
      (session !== undefined && !!sessionAccess.get(machine)?.has(session))
    );
  }
  /** Why nothing may be asked of a machine that the directory gives no access to. */
  const shutOut = (machine: string) => revoked.get(machine) ?? 'no_access';
  function listed(machine: string) {
    return !revoked.has(machine) && (machineAccess.has(machine) || sessionAccess.has(machine));
  }
  /**
   * A machine's own "off" or "no" may be older than what it would say now, and the directory need not change
   * for that. So it is asked again for what a person asks, while the directory still lets them reach it.
   */
  function personAsks(machine: string, session?: string) {
    if (!knownAccess(machine, session)) return;
    revoked.delete(machine);
    endRest(machine);
    if (refusing.has(machine)) cancel(machine);
    // Its timer may be gone now, and not everyone who calls this asks the machine something next.
    if (retry.has(machine)) restore(machine, retry);
  }
  function canDial(machine: string) {
    return (!machineAccess.has(machine) && sessionAccess.has(machine)) || online(machine);
  }
  function canKeepOpeningAfter(key: string, request: Attach, code: Parameters<typeof reason>[0]) {
    if (
      !(request.wantedBy.has('restore') || request.wantedBy.has('person')) ||
      (code !== 'machine_offline' && code !== 'cloud_unreachable')
    )
      return false;
    const { machine, id } = split(key);
    return machine !== null && listed(machine) && knownAccess(machine, id);
  }
  const offlineReason = () =>
    peer.state() === 'online' ? ('machine_offline' as const) : ('cloud_unreachable' as const);
  function holdTerminal(key: string, error: NetworkErrorCode = offlineReason()) {
    terminalRetry.add(key);
    terminal?.(key, { t: 'refused', error });
  }
  function holdTerminals(machine: string, error?: NetworkErrorCode) {
    for (const key of starts.keys()) if (split(key).machine === machine) holdTerminal(key, error);
  }
  function remote(machine: string) {
    if (
      disposed ||
      offline.has(machine) ||
      revoked.has(machine) ||
      peer.state() !== 'online' ||
      !canDial(machine)
    )
      return;
    let session = sessions.get(machine);
    if (!session) {
      // It said no a moment ago. Its next turn comes by itself, or when a person asks.
      if (resting.has(machine) || (refusing.has(machine) && timers.has(machine))) return;
      known.add(machine);
      let previousRefusal: string | undefined;
      let reported = false;
      let letIn = false;
      const made = createRemoteSession(machine, peer, {
        log,
        left: (message, connection) => left?.(machine, message, connection),
        owner: () => owner?.(machine) ?? false,
        progress: (path) => readOf(machine, path).request?.goesOn(),
        loaded: (path, bytes) => reportFileBytes(qualify(machine, path), bytes),
        emit(event) {
          const shown = owner?.(machine) ? event : unobtrusive(event);
          if (shown) emit(qualifyMessage(machine, shown), machine);
        },
        typing: (id, event) => terminal?.(qualify(machine, id), event),
        terminal(id, event) {
          const key = qualify(machine, id);
          // Anything less, such as the first word of a connection, is no sign that this one works.
          if (event.t === 'snapshot') {
            cancel(key);
            terminalRetry.delete(key);
            refusedAlone.delete(key);
          }
          if (event.t === 'ended') {
            stopTerminal(key);
          }
          if (event.t === 'refused') {
            // The workbench finds out whether the machine lets this person in at all. If it does and goes on
            // refusing this one, that is its word on its own agent.
            const refusals = refusedAlone.get(key) ?? 0;
            const settledNo = letIn && refusals >= REFUSED_ALONE;
            if (
              event.error === 'no_access' &&
              !settledNo &&
              listed(machine) &&
              knownAccess(machine, id) &&
              starts.has(key)
            ) {
              holdTerminal(key);
              if (!letIn) sessions.get(machine)?.reconnect();
              else {
                if (refusals === 0) askDirectory?.();
                refusedAlone.set(key, refusals + 1);
                schedule(key, terminalRetry, HEARD_PAUSE_MS);
              }
              return;
            }
            if (event.error === 'no_access' || event.error === 'session_ended')
              endSession(machine, id, event.error);
            else if (finality(event.error, 'call') === 'passing' && starts.has(key))
              schedule(key, terminalRetry);
            // With `controlled_by_other` it is still attached.
            else if (event.error !== 'controlled_by_other' && starts.has(key))
              scheduleSlowly(key, terminalRetry);
          }
          terminal?.(
            key,
            event.t === 'refused' && event.error === 'machine_offline'
              ? { ...event, error: offlineReason() }
              : event,
          );
        },
        workbench(ready, code, unsure) {
          if (ready) {
            machineBack(machine);
            letIn = true;
            wasIn.delete(machine);
            refusing.delete(machine);
            previousRefusal = undefined;
            reported = false;
            cancel(machine);
            if (retry.has(machine)) restore(machine, retry);
            for (const key of terminalRetry)
              if (split(key).machine === machine) restore(key, terminalRetry);
            return;
          }
          forgetRefusals(machine);
          const wasOpening = hasPendingOpen(machine);
          machineStatus(machine, 'offline');
          abandon(machine, code ?? offlineReason(), unsure);
          // A single invalid frame is discarded. Repeated refusals need an explanation.
          if (code !== previousRefusal) reported = false;
          if (
            !reported &&
            !background.has(machine) &&
            (code === 'machine_needs_update' ||
              code === 'limit' ||
              (code === 'invalid' && previousRefusal === code))
          ) {
            emit({ type: 'error', message: reason(code) }, machine);
            reported = true;
          }
          previousRefusal = code;
          if (code === 'machine_needs_update') {
            cancel(machine);
            retry.delete(machine);
            if (!hasWorkbenchDemand(machine)) return;
            scheduleSlowly(machine, retry);
            return;
          }
          if (!wasOpening || hasWorkbenchDemand(machine)) schedule(machine, retry);
        },
        end(code, unsure) {
          // Let go on purpose.
          if (sessions.get(machine) !== made) return;
          sessions.delete(machine);
          forgetRefusals(machine);
          const claim = code === 'no_access' || code === 'remote_off';
          if (claim && !disposed && listed(machine)) {
            if (letIn) wasIn.add(machine);
            let endedRestore = false;
            for (const [key, request] of incoming) {
              if (split(key).machine === machine && request.leave('restore')) endedRestore = true;
            }
            if (endedRestore && !hasWorkbenchDemand(machine)) {
              stopWorkbenchRetryIfUnused(machine);
              return;
            }
            holdTerminals(machine, code === 'remote_off' ? code : undefined);
            return notHeardYet(machine, unsure, code);
          }
          abandon(machine, code, unsure);
          if (claim) return revoke(machine, code);
          if (disposed) return;
          machineStatus(machine, 'offline');
          if (letIn) wasIn.add(machine);
          retry.add(machine);
          holdTerminals(machine);
        },
      });
      session = made;
      sessions.set(machine, session);
    }
    return session;
  }
  function hasWorkbenchDemand(machine: string) {
    return (
      shownAt(machine).length > 0 ||
      asking.has(machine) ||
      snapshots.has(machine) ||
      subscriptions.has(machine) ||
      documents.has(machine) ||
      waitingAt(machine).length > 0
    );
  }
  function stopWorkbenchRetryIfUnused(machine: string) {
    if (hasWorkbenchDemand(machine)) return false;
    const wasRetrying = retry.delete(machine);
    resting.delete(machine);
    cancel(machine);
    return wasRetrying;
  }
  function hasPendingOpen(machine: string) {
    return [...incoming].some(
      ([key, request]) =>
        split(key).machine === machine &&
        (request.wantedBy.has('restore') || request.wantedBy.has('person')),
    );
  }
  function restore(key: string, queue: Set<string>) {
    const machine = queue === retry ? key : split(key).machine;
    if (!machine) return;
    // They follow once the machine lets this person in.
    if (queue === terminalRetry && refusing.has(machine)) return;
    const session = remote(machine);
    if (!session) return;
    queue.delete(key);
    cancel(key, false);
    if (queue === terminalRetry) {
      const start = starts.get(key);
      if (start) session.post(start);
      return;
    }
    session.reconnect();
    for (const [id, display] of facts)
      if (split(id).machine === machine && !viewed.has(id)) session.post(display);
    const asked = subscriptions.get(machine);
    for (const message of asked?.values() ?? [])
      if (message.type !== 'visible') session.post(message);
    const ids = shownAt(machine);
    // The machine sends its list only after this, and this window may still show the one from before.
    if (asked?.has('visible') || ids.length || asking.has(machine) || snapshots.has(machine))
      session.post({ type: 'visible', ids });
    for (const message of documents.get(machine)?.values() ?? []) session.post(message);
    for (const [, { again }] of waitingAt(machine)) if (again) session.post(again);
    const paths = visibility.get(machine);
    // It fails when the connection drops again, and the next one sends it again.
    if (paths) void session.invoke('lsp:visible', paths).catch(() => {});
  }
  type DirectoryView = {
    revision?: number;
    machines: (Pick<MachineEntry, 'id' | 'access'> & {
      online?: boolean;
      remoteAccess?: boolean;
    })[];
    sessions: (Pick<SessionEntry, 'machine' | 'session' | 'access'> &
      Partial<Pick<SessionEntry, 'state' | 'online'>>)[];
  };
  let previous: DirectoryView | null = null;
  /** The directory was read on the connection there is now. */
  let upToDate = false;
  const accessTo = (machine: string, view: DirectoryView) =>
    JSON.stringify([
      view.machines.find(({ id }) => id === machine)?.access,
      view.sessions
        .filter((s) => s.machine === machine)
        .map((s) => [s.session, s.access])
        .sort(),
    ]);
  const entryOf = (machine: string, view: DirectoryView) => {
    const entry = view.machines.find(({ id }) => id === machine);
    // Who has only agents of a machine sees on their rows whether it is there.
    const rows = view.sessions
      .filter((s) => s.machine === machine)
      .map((s) => [s.session, s.online])
      .sort();
    return JSON.stringify([entry?.online, entry?.remoteAccess, rows, accessTo(machine, view)]);
  };
  /** What was refused before can be allowed by now. */
  function askDocumentsAgain(before: DirectoryView, now: DirectoryView) {
    for (const [machine, asked] of documents) {
      if (retry.has(machine) || accessTo(machine, before) === accessTo(machine, now)) continue;
      const session = remote(machine);
      if (session) for (const message of asked.values()) session.post(message);
      else if (!revoked.has(machine)) retry.add(machine);
    }
  }
  function refresh(directory?: DirectoryView | null) {
    if (disposed) return;
    if (directory !== undefined) upToDate = directory !== null;
    if (directory && directory !== previous) {
      const earlier = previous;
      previous = directory;
      machineAccess.clear();
      sessionAccess.clear();
      const disabled = new Set<string>();
      const availability = new Map<string, boolean | undefined>();
      for (const m of directory.machines) {
        if (m.access === 'locked') continue;
        if (!m.remoteAccess) {
          disabled.add(m.id);
          continue;
        }
        machineAccess.add(m.id);
        availability.set(m.id, m.online);
      }
      for (const { machine, session, online } of directory.sessions) {
        if (disabled.has(machine)) continue;
        const entries = sessionAccess.get(machine) ?? new Set<string>();
        entries.add(session);
        sessionAccess.set(machine, entries);
        if (!machineAccess.has(machine) && (online !== undefined || !availability.has(machine)))
          availability.set(machine, online);
      }
      for (const [id, up] of availability) {
        known.add(id);
        revoked.delete(id);
        const refusal = refusing.get(id);
        // The first one after a refusal answers it. After that, only what changed about this machine is news of it.
        if (!earlier || !refusal?.checked || entryOf(id, earlier) !== entryOf(id, directory))
          endRest(id);
        if (refusal) refusal.checked = true;
        if (up !== false) offline.delete(id);
        else presence(id, false);
      }
      // Nothing of theirs is open, so there is only the reason to keep.
      for (const id of disabled) if (!known.has(id)) revoked.set(id, 'remote_off');
      for (const id of known)
        if (!availability.has(id)) revoke(id, disabled.has(id) ? 'remote_off' : 'no_access');
      for (const [key, request] of incoming) {
        const { machine, id } = split(key);
        if (
          machine &&
          (!knownAccess(machine, id) ||
            (offline.has(machine) && !canKeepOpeningAfter(key, request, 'machine_offline')))
        )
          request.settle(false);
      }
      for (const s of earlier?.sessions ?? [])
        if (availability.has(s.machine) && !sessionAccess.get(s.machine)?.has(s.session))
          endSession(s.machine, s.session, 'session_ended');
      if (earlier)
        for (const id of refusing.keys())
          if (accessTo(id, earlier) !== accessTo(id, directory)) refusing.delete(id);
      const before = viewed;
      viewed = new Set(
        directory.sessions
          .filter(({ access }) => access === 'view')
          .map((s) => qualify(s.machine, s.session)),
      );
      // Held back while they could only look. The terminal is drawn with these once they type.
      for (const [id, display] of facts)
        if (before.has(id) && !viewed.has(id)) sessions.get(split(id).machine ?? '')?.post(display);
      if (earlier) askDocumentsAgain(earlier, directory);
      hearQuestions(directory);
    }
    for (const key of terminalRetry) if (!timers.has(key)) restore(key, terminalRetry);
    for (const id of retry) if (!timers.has(id)) restore(id, retry);
  }
  function presence(machine: string, up: boolean) {
    if (up) {
      endRest(machine);
      if (offline.delete(machine)) refusing.delete(machine);
      refresh();
    } else {
      offline.add(machine);
      machineStatus(machine, 'offline');
      sessions.get(machine)?.close(offlineReason());
    }
  }
  const unsubscribe = local?.subscribe((message) => emit(message, null));
  let lastOfflineReason = offlineReason();
  const offState = peer.onState(() => {
    const code = offlineReason();
    // A terminal whose channel was already gone still needs the new reason.
    const held =
      code === lastOfflineReason
        ? []
        : [...terminalRetry].filter((key) => !sessions.has(split(key).machine ?? ''));
    lastOfflineReason = code;
    if (peer.state() === 'online') refresh();
    else {
      refusing.clear();
      for (const machine of [...resting.keys()]) endRest(machine);
      for (const session of sessions.values()) session.close(code);
    }
    for (const key of held) if (terminalRetry.has(key)) holdTerminal(key);
    // Before the first directory nobody knows more than that it takes a while.
    if (peer.state() === 'offline' && previous)
      for (const [key, request] of incoming) {
        if (canKeepOpeningAfter(key, request, code)) request.lastFailure = code;
        else request.settle(false);
      }
  });
  const offEvent = peer.onEvent((event) => {
    if (event.t === 'signed-out') close();
    if (event.t === 'presence') presence(event.machine, event.online);
    if (event.t === 'directory') {
      const { removed, changed } = event;
      if (!previous) {
        for (const machine of removed.machines) revoke(machine);
        for (const { machine, session } of removed.sessions)
          endSession(machine, session, 'session_ended');
        for (const entry of changed.machines ?? []) {
          if (entry.access === 'locked') {
            if (!changed.sessions?.some(({ machine }) => machine === entry.id)) revoke(entry.id);
          } else if (!entry.remoteAccess) revoke(entry.id, 'remote_off');
          else {
            revoked.delete(entry.id);
            presence(entry.id, entry.online);
          }
        }
        return;
      }
      if (event.from === 0 || (previous.revision !== undefined && previous.revision !== event.from))
        return;
      const machines = new Map(previous.machines.map((entry) => [entry.id, entry]));
      const sessions = new Map(
        previous.sessions.map((entry) => [qualify(entry.machine, entry.session), entry]),
      );
      for (const machine of removed.machines) machines.delete(machine);
      for (const { machine, session } of removed.sessions)
        sessions.delete(qualify(machine, session));
      for (const entry of changed.machines ?? []) machines.set(entry.id, entry);
      for (const entry of changed.sessions ?? [])
        sessions.set(qualify(entry.machine, entry.session), entry);
      refresh({
        revision: event.to,
        machines: [...machines.values()],
        sessions: [...sessions.values()],
      });
    }
  });
  function close() {
    if (disposed) return;
    disposed = true;
    offState();
    offEvent();
    unsubscribe?.();
    for (const session of sessions.values()) session.close('signed_out');
    for (const request of incoming.values()) request.settle(false);
    waiting.clear();
    facts.clear();
    documents.clear();
    starts.clear();
    retry.clear();
    for (const key of launches.keys()) finishLaunch(key);
    for (const key of timers.keys()) cancel(key);
    terminalRetry.clear();
    for (const machine of known) machineStatus(machine, 'removed');
    subscriptions.clear();
    visibility.clear();
    for (const machine of snapshots.keys()) forget(machine);
    listeners.clear();
  }
  function includeIncoming(machine: string, ids: string[]) {
    const all = new Set(ids);
    for (const key of incoming.keys()) {
      const addr = split(key);
      if (addr.machine === machine) all.add(addr.id);
    }
    return [...all];
  }
  /** Which agents this window needs from a machine, with those it still waits for. */
  function shownAt(machine: string) {
    return includeIncoming(machine, visibleAt(machine));
  }
  function visibleAt(machine: string) {
    const visible = subscriptions.get(machine)?.get('visible');
    return visible?.type === 'visible' ? visible.ids : [];
  }
  /** The person opened an agent of machine `to` since, which is told what is left by that. */
  function letGo(key: string, request: Attach, to: string) {
    request.leave('person');
    if (request.wantedBy.size) return;
    const { machine } = split(key);
    if (machine && machine !== to)
      sessions.get(machine)?.post({ type: 'visible', ids: shownAt(machine) });
  }
  function createAttach(key: string, machine: string): Attach {
    const owners = new Map<AttachFor, AttachInterest>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const request: Attach = {
      wantedBy: owners,
      add(wantedBy) {
        const existing = owners.get(wantedBy);
        if (existing) return existing.result;
        const { promise, resolve } = Promise.withResolvers<boolean>();
        const deadline = wantedBy === 'restore' ? Infinity : Date.now() + ATTACH_MS;
        owners.set(wantedBy, { result: promise, resolve, deadline });
        scheduleDeadline();
        return promise;
      },
      leave(wantedBy) {
        const interest = owners.get(wantedBy);
        if (!interest) return false;
        owners.delete(wantedBy);
        interest.resolve(false);
        if (owners.size) scheduleDeadline();
        else request.settle(false);
        return true;
      },
      settle(ok) {
        clearTimeout(timer);
        incoming.delete(key);
        for (const interest of owners.values()) interest.resolve(ok);
        owners.clear();
      },
    };
    function scheduleDeadline() {
      clearTimeout(timer);
      const deadline = Math.min(...[...owners.values()].map((interest) => interest.deadline));
      if (Number.isFinite(deadline)) timer = setTimeout(expire, Math.max(0, deadline - Date.now()));
    }
    function expire() {
      const now = Date.now();
      for (const [wantedBy, interest] of owners) {
        if (interest.deadline > now) continue;
        if (wantedBy === 'person') {
          const refusal = refusing.get(machine);
          if (refusal) refusal.told = true;
          deliver(
            {
              type: 'session:attachTimedOut',
              sessionId: key,
              // It answers, only too slowly, when nothing has failed.
              message: reason(
                request.lastFailure ??
                  (peer.state() === 'online' ? 'timeout' : 'cloud_unreachable'),
              ),
            },
            machine,
          );
        }
        request.leave(wantedBy);
      }
      if (!owners.size && !stopWorkbenchRetryIfUnused(machine))
        sessions.get(machine)?.post({ type: 'visible', ids: shownAt(machine) });
    }
    return request;
  }
  function attachSession(
    key: string,
    wantedBy: AttachFor = 'app',
    signal?: AbortSignal,
  ): Promise<boolean> {
    const { machine, id } = split(key);
    if (signal?.aborted || !machine || split(id).machine || (upToDate && !knownAccess(machine, id)))
      return Promise.resolve(false);
    used(machine);
    if (wantedBy === 'person') personAsks(machine, id);
    // A person waits for one agent at a time: the one they asked for last.
    if (wantedBy === 'person')
      for (const [other, request] of [...incoming])
        if (other !== key && request.wantedBy.has('person')) letGo(other, request, machine);
    const session = remote(machine);
    // What a person had open is asked for as the page loads, before the connection or the directory is there.
    const connecting =
      !disposed &&
      !offline.has(machine) &&
      !revoked.has(machine) &&
      (!previous || peer.state() === 'connecting' || (peer.state() === 'online' && !upToDate));
    const waitingForWorkbench =
      (wantedBy === 'restore' || (wantedBy === 'person' && !offline.has(machine))) &&
      !disposed &&
      listed(machine) &&
      knownAccess(machine, id);
    if (!session && !connecting && !waitingForWorkbench) return Promise.resolve(false);
    if (snapshots.get(machine)?.sessions.some((s) => s.id === key)) {
      // What is on screen can be from before the machine stopped answering.
      if (wantedBy === 'person' && retry.has(machine)) askNow(machine, session);
      return Promise.resolve(true);
    }
    const follow = (result: Promise<boolean>): Promise<boolean> => {
      if (!signal) return result;
      const discard = () => {
        const request = incoming.get(key);
        if (!request?.leave(wantedBy) || request.wantedBy.size) return;
        if (!stopWorkbenchRetryIfUnused(machine)) {
          sessions.get(machine)?.post({ type: 'visible', ids: shownAt(machine) });
        }
      };
      signal.addEventListener('abort', discard, { once: true });
      return result.finally(() => signal?.removeEventListener('abort', discard));
    };

    const current = incoming.get(key);
    if (current) {
      const alreadyWaiting = current.wantedBy.has(wantedBy);
      const result = current.add(wantedBy);
      if (wantedBy === 'person' && !alreadyWaiting) askNow(machine, session);
      return follow(result);
    }
    const request = createAttach(key, machine);
    const result = request.add(wantedBy);
    incoming.set(key, request);
    if (wantedBy === 'person') askNow(machine, session);
    else if (session && !timers.has(machine))
      session.post({ type: 'visible', ids: shownAt(machine) });
    else retry.add(machine);
    return follow(result);
  }
  /** Somebody waits, so what the machine said a while ago no longer counts. */
  function askNow(machine: string, session: ReturnType<typeof remote>) {
    refusing.delete(machine);
    if (!session) return retry.add(machine);
    cancel(machine);
    session.post({ type: 'visible', ids: shownAt(machine) });
  }
  function post(input: WebviewToHost) {
    if (disposed) return;
    const set = wholeSet(input);
    if (set) {
      const targets = new Set<string>();
      for (const id of set.groups.keys()) if (id) targets.add(id);
      local?.post(targets.size ? set.subset(set.groups.get(null) ?? []) : input);
      for (const [id, sets] of subscriptions) if (sets.has(input.type)) targets.add(id);
      for (const id of targets) {
        if (revoked.has(id)) continue;
        if (set.groups.has(id)) used(id);
        const subset = set.subset(set.groups.get(id) ?? []);
        const sets = subscriptions.get(id) ?? new Map<string, WebviewToHost>();
        if (subset.type === 'watchFiles') forgetClosed(id, sets.get('watchFiles'), subset.paths);
        if (set.groups.has(id)) sets.set(input.type, subset);
        else sets.delete(input.type);
        if (sets.size) subscriptions.set(id, sets);
        else subscriptions.delete(id);
        const session = remote(id);
        if (session)
          session.post(
            subset.type === 'visible'
              ? { type: 'visible', ids: includeIncoming(id, subset.ids) }
              : subset,
          );
        else if (sets.size) retry.add(id);
      }
      return;
    }
    const { machine, message, refused } = routeMessage(input);
    if (refused) return emit({ type: 'error', message: refused }, null);
    if (machine === null) return local?.post(message);
    // Nobody waits for it, so it connects nothing and isn't sent again.
    if (message.type === 'readDiff' && message.maxBytes !== undefined)
      return sessions.get(machine)?.post(message);
    // An answer ends the wait there, and the connection with it.
    if (message.type !== 'mcp:askAnswer') used(machine);
    const refusedHere = changes(message).some((id) => viewed.has(qualify(machine, id)));
    if (message.type === 'term:submit') {
      const session = sessions.get(machine);
      if (!refusedHere && session && online(machine)) session.post(message);
      else
        emit(
          { type: 'term:submitted', requestId: message.requestId, status: 'unavailable' },
          machine,
        );
      return;
    }
    if (
      message.type === 'term:input' ||
      message.type === 'term:resize' ||
      message.type === 'term:dispose'
    ) {
      const key = qualify(machine, message.sessionId);
      if (message.type === 'term:dispose') {
        stopTerminal(key);
      }
      const start = starts.get(key);
      if (message.type === 'term:resize' && start)
        starts.set(key, { ...start, cols: message.cols, rows: message.rows });
      const session = sessions.get(machine);
      if (!session && message.type === 'term:input' && isCountedInput(message.data))
        terminal?.(key, { t: 'unsent', data: message.data });
      return refusedHere ? undefined : session?.post(message);
    }
    if (sentBy(input) === 'person' && !refusedHere)
      personAsks(machine, 'sessionId' in message ? (message.sessionId ?? undefined) : undefined);
    if (message.type === 'term:facts' && !revoked.has(machine))
      facts.set(qualify(machine, message.sessionId), message);
    const document =
      message.type === 'review:loadNotes'
        ? JSON.stringify([message.type, message.root])
        : documentReadKey(message);
    if (document !== null && !revoked.has(machine)) {
      const asked = documents.get(machine) ?? new Map<string, WebviewToHost>();
      asked.delete(document);
      documents.set(machine, asked.set(document, message));
    }
    const review = reviewWriteId(message);
    if (refusedHere) {
      if (review !== undefined)
        emit({ type: 'review:writeResult', requestId: review, status: 'refused' }, machine);
      else if (message.type === 'mcp:personMessage') {
        const refusal = noAnswer(message, reason('no_access'), 'no_access');
        if (refusal) emit(refusal, machine);
      } else if (sentBy(message) !== 'app')
        emit({ type: 'error', message: 'You can only view this agent.' }, machine);
      return;
    }
    const rule = HOST_RULES[message.type];
    if (rule.owner === 'engine' && rule.on === 'machine' && upToDate && !knownAccess(machine))
      return refuseAction(message, reason(shutOut(machine)), (event) => emit(event, machine));
    if (message.type === 'term:start' && upToDate && !knownAccess(machine, message.sessionId)) {
      terminal?.(qualify(machine, message.sessionId), {
        t: 'refused',
        error: shutOut(machine),
      });
      return;
    }
    const session = remote(machine);
    if (message.type === 'term:start') {
      const key = qualify(machine, message.sessionId);
      cancel(key);
      terminalRetry.delete(key);
      if (!revoked.has(machine)) starts.set(key, message);
      if (!session) {
        if (!revoked.has(machine)) terminalRetry.add(key);
        terminal?.(key, {
          t: 'refused',
          error: whyNot(machine),
        });
        return;
      }
    }
    if (session && message.type === 'openRepo') return launch(machine, session, message);
    const request = awaitAnswer(machine, input, message);
    if (session) return session.post(message);
    const code = whyNot(machine);
    const why = reason(code);
    // Only here is it certain that the answer never left.
    if (input.type === 'mcp:requestAnswer') {
      const result = {
        ok: false,
        reason: 'peer_unreachable',
        message: `Not sent. ${why}`,
        request: null,
      } as const;
      emit({ type: 'mcp:requestResult', requestId: input.requestId, result }, null);
      if (!revoked.has(machine)) retry.add(machine);
      return;
    }
    if (review !== undefined) {
      if (revoked.has(machine))
        emit(
          { type: 'review:writeResult', requestId: review, status: 'refused', message: why },
          machine,
        );
      return;
    }
    if (request) {
      const word = request.fail(code);
      if (word) deliver({ type: 'error', message: word }, machine);
      if (!revoked.has(machine)) retry.add(machine);
      else for (const [key] of waitingAt(machine)) waiting.delete(key);
    } else if (document !== null && !revoked.has(machine)) {
      retry.add(machine);
    } else if (sentBy(message) === 'app') {
      if (!revoked.has(machine) && message.type === 'term:facts') retry.add(machine);
    } else refuseAction(message, why, (event) => emit(event, machine));
  }
  return {
    shell: local?.shell ?? browser,
    attachSession,
    /** The person opened something for the machine, or asked for it to be tried again. */
    personAsks: (machine: string) => personAsks(machine),
    post,
    refresh,
    close,
    subscribe(listener: Listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    calls(machine: string | null) {
      if (machine === null && local) return local.calls(null);
      return createRemoteCalls((name, args) => {
        if (machine && upToDate && CALL_RULES[name].on === 'machine' && !knownAccess(machine))
          return Promise.reject(new ChannelClosed(shutOut(machine)));
        if (name === 'find' && (args[0] as FindRequest).do === 'stop')
          return (
            (machine && sessions.get(machine)?.invoke(name, args)) ||
            (Promise.resolve(STOPPED_SEARCH) as Promise<never>)
          );
        if (name === 'readTree')
          return (
            (machine && sessions.get(machine)?.invoke(name, args)) ||
            Promise.reject(new ChannelClosed('machine_offline'))
          );
        if (machine) used(machine);
        if (machine && personMade(name, args)) personAsks(machine);
        if (machine && name === 'lsp:visible' && !revoked.has(machine))
          visibility.set(machine, args);
        const session = machine === null ? undefined : remote(machine);
        return session
          ? session.invoke(name, args)
          : Promise.reject(new ChannelClosed(machine ? whyNot(machine) : offlineReason()));
      });
    },
    control(
      value: string,
      command: Extract<
        ReturnType<typeof terminalUp.parse>,
        { t: 'take' | 'ask' | 'release' | 'answer' }
      >,
    ) {
      const { machine, id } = split(value);
      if (command.t !== 'release' && viewed.has(value)) return;
      if (machine) sessions.get(machine)?.terminal(id, command);
    },
  };
}
